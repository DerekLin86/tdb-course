"""apps/api/services/auth_service.py
Authentication & Role-Based Access Control (RBAC) Service.
Uses pure Python standard library for HS256 JWT handling and LINE OAuth 2.0 integration.
"""
from __future__ import annotations

import base64
import hashlib
import hmac
import json
import os
import random
import secrets
import time
from datetime import timedelta
from typing import Any, Callable, Dict, Optional
import urllib.parse
import urllib.request

from fastapi import Depends, HTTPException, status
from fastapi.security import HTTPAuthorizationCredentials, HTTPBearer

from database import Session, get_db, is_production
from models.user import User
from services.password_service import DUMMY_PASSWORD_HASH, verify_password


DEFAULT_JWT_SECRET = "triple-d-ballet-dev-secret-key-change-in-production"
MIN_PRODUCTION_JWT_SECRET_LENGTH = 32
JWT_SECRET = os.getenv("JWT_SECRET", DEFAULT_JWT_SECRET)
JWT_ALGORITHM = "HS256"
JWT_EXPIRATION_HOURS = int(os.getenv("JWT_EXPIRATION_HOURS", "72"))

LINE_CHANNEL_ID = os.getenv("LINE_CHANNEL_ID", "mock-channel-id")
LINE_CHANNEL_SECRET = os.getenv("LINE_CHANNEL_SECRET", "mock-channel-secret")
INITIAL_ADMIN_LINE_ID = os.getenv("INITIAL_ADMIN_LINE_ID", "U_demo_admin")

oauth2_scheme = HTTPBearer(auto_error=False)


def assert_production_config() -> None:
    """Refuse to start in production with the default or a short (< 32 characters) JWT secret."""
    if not is_production():
        return
    # Surrounding whitespace adds no strength: judge the stripped value. Signing is unchanged.
    secret = JWT_SECRET.strip()
    if secret == DEFAULT_JWT_SECRET or len(secret) < MIN_PRODUCTION_JWT_SECRET_LENGTH:
        raise RuntimeError(
            "正式環境必須設定至少 32 字元且非預設值的 JWT_SECRET "
            "(JWT_SECRET must be a non-default value of at least 32 characters in production)"
        )


def _base64url_encode(data: bytes) -> str:
    """Encode bytes to Base64URL string without padding."""
    return base64.urlsafe_b64encode(data).rstrip(b"=").decode("utf-8")


def _base64url_decode(input_str: str) -> bytes:
    """Decode Base64URL string with padding restoration."""
    rem = len(input_str) % 4
    if rem > 0:
        input_str += "=" * (4 - rem)
    return base64.urlsafe_b64decode(input_str.encode("utf-8"))


class AuthService:
    """Encapsulates JWT generation/validation, LINE OAuth, and user resolution."""

    @staticmethod
    def create_access_token(
        user: User,
        expires_delta: Optional[timedelta] = None,
    ) -> str:
        """Create a signed HS256 JWT token using Python standard library."""
        now = time.time()
        if expires_delta:
            exp = now + expires_delta.total_seconds()
        else:
            exp = now + (JWT_EXPIRATION_HOURS * 3600)

        header = {"alg": JWT_ALGORITHM, "typ": "JWT"}
        payload = {
            "sub": str(user.id),
            "line_user_id": user.line_user_id,
            "display_name": user.display_name,
            "role": user.role,
            "is_linked": bool(user.is_linked),
            "student_id": user.student_id,
            "iat": int(now),
            "exp": int(exp),
        }

        header_b64 = _base64url_encode(json.dumps(header, separators=(",", ":")).encode("utf-8"))
        payload_b64 = _base64url_encode(json.dumps(payload, separators=(",", ":")).encode("utf-8"))

        signing_input = f"{header_b64}.{payload_b64}".encode("utf-8")
        signature = hmac.new(JWT_SECRET.encode("utf-8"), signing_input, hashlib.sha256).digest()
        sig_b64 = _base64url_encode(signature)

        return f"{header_b64}.{payload_b64}.{sig_b64}"

    @staticmethod
    def decode_access_token(token: str) -> Dict[str, Any]:
        """Validate and decode a signed HS256 JWT token."""
        parts = token.strip().split(".")
        if len(parts) != 3:
            raise HTTPException(
                status_code=status.HTTP_401_UNAUTHORIZED,
                detail="憑證格式錯誤 (Invalid token format)",
                headers={"WWW-Authenticate": "Bearer"},
            )

        header_b64, payload_b64, sig_b64 = parts
        signing_input = f"{header_b64}.{payload_b64}".encode("utf-8")
        expected_sig = hmac.new(JWT_SECRET.encode("utf-8"), signing_input, hashlib.sha256).digest()
        expected_sig_b64 = _base64url_encode(expected_sig)

        # Compared as bytes: compare_digest raises TypeError on a str with non-ASCII characters.
        if not hmac.compare_digest(sig_b64.encode("utf-8"), expected_sig_b64.encode("utf-8")):
            raise HTTPException(
                status_code=status.HTTP_401_UNAUTHORIZED,
                detail="憑證簽名驗證失敗 (Invalid token signature)",
                headers={"WWW-Authenticate": "Bearer"},
            )

        try:
            payload_bytes = _base64url_decode(payload_b64)
            payload = json.loads(payload_bytes.decode("utf-8"))
            if not isinstance(payload, dict):
                raise ValueError("payload is not an object")
            exp = payload.get("exp")
            if exp is not None and (isinstance(exp, bool) or not isinstance(exp, (int, float))):
                raise ValueError("exp is not a number")
            if not isinstance(payload.get("sub", ""), str):
                raise ValueError("sub is not a string")
            # JSON can escape a lone surrogate, which SQLite cannot store or compare.
            payload.get("sub", "").encode("utf-8")
        except Exception:
            raise HTTPException(
                status_code=status.HTTP_401_UNAUTHORIZED,
                detail="憑證內容無法解析 (Invalid token payload)",
                headers={"WWW-Authenticate": "Bearer"},
            )

        if exp is not None and not exp >= time.time():  # NaN counts as expired
            raise HTTPException(
                status_code=status.HTTP_401_UNAUTHORIZED,
                detail="憑證已過期，請重新登入 (Token has expired)",
                headers={"WWW-Authenticate": "Bearer"},
            )

        return payload

    @staticmethod
    def verify_access_token(token: str) -> Dict[str, Any]:
        """Alias for decode_access_token."""
        return AuthService.decode_access_token(token)

    @staticmethod
    def get_line_auth_url(redirect_uri: str, state: Optional[str] = None) -> tuple[str, str]:
        """Generate LINE Login authorization URL with CSRF state."""
        csrf_state = state or secrets.token_urlsafe(16)
        params = {
            "response_type": "code",
            "client_id": LINE_CHANNEL_ID,
            "redirect_uri": redirect_uri,
            "state": csrf_state,
            "scope": "profile openid",
        }
        query_string = urllib.parse.urlencode(params)
        auth_url = f"https://access.line.me/oauth2/v2.1/authorize?{query_string}"
        return auth_url, csrf_state

    @staticmethod
    def exchange_line_code(code: str, redirect_uri: str) -> Dict[str, Any]:
        """Exchange authorization code for LINE profile information."""
        if not is_production():
            return {
                "line_user_id": f"U_{code}",
                "display_name": f"LINE User ({code})",
                "avatar_url": f"https://api.dicebear.com/7.x/bottts/svg?seed={code}",
            }

        # In production, mock/demo codes are strictly prohibited and cannot bypass LINE OAuth
        if code.startswith("mock-") or code.startswith("demo-"):
            raise HTTPException(
                status_code=status.HTTP_400_BAD_REQUEST,
                detail="正式環境不支援模擬授權碼 (Mock authorization codes are not allowed in production)",
            )

        token_url = "https://api.line.me/oauth2/v2.1/token"
        data = urllib.parse.urlencode({
            "grant_type": "authorization_code",
            "code": code,
            "redirect_uri": redirect_uri,
            "client_id": LINE_CHANNEL_ID,
            "client_secret": LINE_CHANNEL_SECRET,
        }).encode("utf-8")

        req = urllib.request.Request(
            token_url,
            data=data,
            headers={"Content-Type": "application/x-www-form-urlencoded"},
            method="POST",
        )

        try:
            with urllib.request.urlopen(req, timeout=10) as resp:
                token_data = json.loads(resp.read().decode("utf-8"))
        except Exception as e:
            raise HTTPException(
                status_code=status.HTTP_400_BAD_REQUEST,
                detail=f"LINE 授權憑證交換失敗: {e}",
            )

        access_token = token_data.get("access_token")
        if not access_token:
            raise HTTPException(
                status_code=status.HTTP_400_BAD_REQUEST,
                detail="無法取得 LINE Access Token",
            )

        profile_url = "https://api.line.me/v2/profile"
        prof_req = urllib.request.Request(
            profile_url,
            headers={"Authorization": f"Bearer {access_token}"},
            method="GET",
        )

        try:
            with urllib.request.urlopen(prof_req, timeout=10) as resp:
                profile_data = json.loads(resp.read().decode("utf-8"))
        except Exception as e:
            raise HTTPException(
                status_code=status.HTTP_400_BAD_REQUEST,
                detail=f"取得 LINE 個人檔案失敗: {e}",
            )

        return {
            "line_user_id": profile_data.get("userId"),
            "display_name": profile_data.get("displayName", "LINE User"),
            "avatar_url": profile_data.get("pictureUrl"),
        }

    @staticmethod
    def authenticate_with_password(db: Session, username: str, password: str) -> Optional[User]:
        """Return the user owning this username when the password matches, otherwise None.
        Always performs one PBKDF2 verification (against a dummy hash when the user is unknown
        or has no password) so the response time does not reveal which usernames exist.
        Picks the lowest id, the same row database.backfill_admin_account maintains.
        """
        user = db.query(User).filter(User.username == username).order_by(User.id).first()
        stored_hash = user.password_hash if user is not None else None
        password_ok = verify_password(password, stored_hash or DUMMY_PASSWORD_HASH)
        if user is None or not stored_hash or not password_ok:
            return None
        return user

    @staticmethod
    def get_or_create_line_user(
        db: Session,
        line_user_id: str,
        display_name: str,
        avatar_url: Optional[str] = None,
    ) -> User:
        """Find existing user by line_user_id or create new user."""
        user = db.query(User).filter(User.line_user_id == line_user_id).first()
        if user:
            changed = False
            if display_name and user.display_name != display_name:
                user.display_name = display_name
                changed = True
            if avatar_url and user.avatar_url != avatar_url:
                user.avatar_url = avatar_url
                changed = True
            if changed:
                user.updated_at = time.strftime("%Y-%m-%dT%H:%M:%S")
                db.commit()
                db.refresh(user)
            return user

        # Bootstrap first admin if matching INITIAL_ADMIN_LINE_ID
        is_initial_admin = (line_user_id == INITIAL_ADMIN_LINE_ID)
        role = "admin" if is_initial_admin else "student"
        is_linked = 1 if is_initial_admin else 0

        new_user_id = f"usr-{int(time.time() * 1000)}-{random.randint(100, 999)}"
        new_user = User(
            id=new_user_id,
            line_user_id=line_user_id,
            display_name=display_name,
            avatar_url=avatar_url,
            role=role,
            is_linked=is_linked,
            student_id=None,
        )
        db.add(new_user)
        db.commit()
        db.refresh(new_user)
        return new_user


def get_current_user_optional(
    db: Session = Depends(get_db),
    auth: Optional[HTTPAuthorizationCredentials] = Depends(oauth2_scheme),
) -> Optional[User]:
    """Extract and return authenticated user if Bearer token is provided.
    The user is detached from the session, so a later commit in the same request cannot overwrite
    a role, link or password changed meanwhile. Endpoints that modify a user query it again.
    """
    if not auth or not auth.credentials:
        return None

    payload = AuthService.decode_access_token(auth.credentials)
    user_id = payload.get("sub")
    if not user_id:
        return None

    user = db.query(User).filter(User.id == user_id).first()
    if user is not None:
        db.expunge(user)
    return user


def get_current_user(
    user: Optional[User] = Depends(get_current_user_optional),
) -> User:
    """Enforce authentication, returning current User or raising 401."""
    if not user:
        raise HTTPException(
            status_code=status.HTTP_401_UNAUTHORIZED,
            detail="未提供身份驗證憑證或憑證已失效，請重新登入",
            headers={"WWW-Authenticate": "Bearer"},
        )
    return user


def require_roles(*allowed_roles: str) -> Callable[[User], User]:
    """Dependency factory checking that current user has one of allowed roles."""
    def _role_checker(user: User = Depends(get_current_user)) -> User:
        if user.role not in allowed_roles:
            raise HTTPException(
                status_code=status.HTTP_403_FORBIDDEN,
                detail=f"權限不足：此操作需要 {' 或 '.join(allowed_roles)} 角色權限",
            )
        return user
    return _role_checker


require_admin = require_roles("admin")
require_teacher_or_admin = require_roles("admin", "teacher")


def require_staff_or_own_student(
    student_id: str, user: User = Depends(get_current_user)
) -> User:
    """Allow staff, or the student account linked to the student_id in the path.
    Everyone else gets the same 403 whether or not that student exists.
    """
    if user.role in ("admin", "teacher"):
        return user
    if user.role == "student" and user.is_linked and user.student_id == student_id:
        return user
    raise HTTPException(
        status_code=status.HTTP_403_FORBIDDEN,
        detail="權限不足：學員僅能查詢本人的資料",
    )


def require_linked_user(user: User = Depends(get_current_user)) -> User:
    """Enforce that student users are linked to an active student record."""
    if user.role in ("admin", "teacher"):
        return user

    if not user.is_linked or not user.student_id:
        raise HTTPException(
            status_code=status.HTTP_403_FORBIDDEN,
            detail="帳號審核中：您的 LINE 帳號尚未綁定學員檔案，請聯絡教室管理員開通權限",
        )
    return user
