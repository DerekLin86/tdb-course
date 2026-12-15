"""apps/api/routers/auth.py
Authentication Router: LINE OAuth 2.0 flow, Dev Role Switcher, and Current User Profile.
"""
from datetime import datetime
from typing import Optional
from fastapi import APIRouter, Depends, HTTPException, Query, status

from database import Session, get_db, is_production
from models.student import Student
from models.user import User
from schemas.user import (
    AuthCallbackRequest,
    AuthTokenResponse,
    DevLoginRequest,
    LineAuthUrlResponse,
    PasswordLoginRequest,
    UserResponse,
)
from services.auth_service import AuthService, get_current_user

router = APIRouter(prefix="/auth", tags=["Authentication"])


def _to_user_response(db: Session, user: User) -> UserResponse:
    student_name = None
    if user.student_id:
        student = db.query(Student).filter(Student.id == user.student_id).first()
        if student:
            student_name = student.name
    return UserResponse(
        id=user.id,
        line_user_id=user.line_user_id,
        display_name=user.display_name,
        avatar_url=user.avatar_url,
        role=user.role,
        is_linked=bool(user.is_linked),
        student_id=user.student_id,
        student_name=student_name,
        created_at=str(user.created_at) if user.created_at else None,
        updated_at=str(user.updated_at) if user.updated_at else None,
    )


@router.get("/line/url", response_model=LineAuthUrlResponse)
@router.get("/line-url", response_model=LineAuthUrlResponse)
def get_line_auth_url(
    redirect_uri: str = Query("http://localhost:4200/auth/callback", description="LINE OAuth redirect URI"),
    state: Optional[str] = Query(None, description="Optional CSRF state"),
):
    """Generate LINE Login authorization URL with CSRF state."""
    auth_url, csrf_state = AuthService.get_line_auth_url(redirect_uri=redirect_uri, state=state)
    return LineAuthUrlResponse(auth_url=auth_url, state=csrf_state)


@router.post("/line/callback", response_model=AuthTokenResponse)
@router.post("/callback", response_model=AuthTokenResponse)
def line_callback(
    req: AuthCallbackRequest,
    db: Session = Depends(get_db),
):
    """Handle LINE Login authorization code callback, authenticate or register user."""
    redirect_uri = req.redirect_uri or "http://localhost:4200/auth/callback"
    profile = AuthService.exchange_line_code(req.code, redirect_uri)

    line_user_id = profile.get("line_user_id")
    if not line_user_id:
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail="無法從 LINE 取得使用者識別代碼",
        )

    user = AuthService.get_or_create_line_user(
        db=db,
        line_user_id=line_user_id,
        display_name=profile.get("display_name", "LINE User"),
        avatar_url=profile.get("avatar_url"),
    )

    token = AuthService.create_access_token(user)
    return AuthTokenResponse(
        access_token=token,
        token_type="bearer",
        user=_to_user_response(db, user),
    )


@router.post("/login", response_model=AuthTokenResponse)
def password_login(
    req: PasswordLoginRequest,
    db: Session = Depends(get_db),
):
    """Username + password login (all environments). Every failure returns the same 401."""
    user = AuthService.authenticate_with_password(db, req.username, req.password)
    if not user:
        raise HTTPException(
            status_code=status.HTTP_401_UNAUTHORIZED,
            detail="帳號或密碼錯誤",
        )

    token = AuthService.create_access_token(user)
    return AuthTokenResponse(
        access_token=token,
        token_type="bearer",
        user=_to_user_response(db, user),
    )


@router.post("/dev-login", response_model=AuthTokenResponse)
def dev_login(
    req: DevLoginRequest,
    db: Session = Depends(get_db),
):
    """Dev-only authentication endpoint allowing instant role impersonation."""
    if is_production():
        raise HTTPException(
            status_code=status.HTTP_403_FORBIDDEN,
            detail="開發用登入端點在正式環境中已停用 (Dev-login endpoint is disabled in production)",
        )

    user = None

    if req.user_id:
        user = db.query(User).filter(User.id == req.user_id).first()

    if not user:
        if req.role == "admin":
            user = db.query(User).filter(User.id == "usr-admin").first()
            if not user:
                user = db.query(User).filter(User.role == "admin").first()
        elif req.role == "teacher":
            user = db.query(User).filter(User.id == "usr-teacher").first()
            if not user:
                user = db.query(User).filter(User.role == "teacher").first()
        elif req.role == "student":
            want_linked = req.is_linked if req.is_linked is not None else True
            if want_linked:
                user = db.query(User).filter(User.id == "usr-student-linked").first()
                if not user:
                    user = db.query(User).filter(User.role == "student", User.is_linked == 1).first()
            else:
                user = db.query(User).filter(User.id == "usr-student-pending").first()
                if not user:
                    user = db.query(User).filter(User.role == "student", User.is_linked == 0).first()

    if not user:
        # Dynamically create dev user if seed user doesn't exist in current db
        is_linked = 1 if (req.is_linked if req.is_linked is not None else (req.role != "student" or False)) else 0
        if req.role in ("admin", "teacher"):
            is_linked = 1
        user_id = req.user_id or f"usr-dev-{req.role}"
        display_name = req.display_name or f"Dev {req.role.capitalize()}"
        user = User(
            id=user_id,
            line_user_id=f"U_dev_{req.role}",
            display_name=display_name,
            avatar_url=f"https://api.dicebear.com/7.x/bottts/svg?seed={user_id}",
            role=req.role,
            is_linked=is_linked,
            student_id=req.student_id,
        )
        db.add(user)
        db.commit()
        db.refresh(user)
    else:
        # Update user attributes if explicitly overridden
        changed = False
        if req.is_linked is not None:
            new_val = 1 if req.is_linked else 0
            if user.is_linked != new_val:
                user.is_linked = new_val
                changed = True
        if req.student_id is not None and user.student_id != req.student_id:
            user.student_id = req.student_id
            changed = True
        if req.display_name and user.display_name != req.display_name:
            user.display_name = req.display_name
            changed = True
        if changed:
            user.updated_at = datetime.now().isoformat()
            db.commit()
            db.refresh(user)

    token = AuthService.create_access_token(user)
    return AuthTokenResponse(
        access_token=token,
        token_type="bearer",
        user=_to_user_response(db, user),
    )


@router.get("/me", response_model=UserResponse)
def get_me(
    current_user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
):
    """Return currently authenticated user profile with linked student details."""
    return _to_user_response(db, current_user)
