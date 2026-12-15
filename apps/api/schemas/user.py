"""apps/api/schemas/user.py
Pydantic schemas for User and Authentication.
"""
from typing import Annotated, Literal, Optional
from pydantic import StringConstraints, field_validator
from .base import CamelModel

UserRole = Literal["admin", "teacher", "student"]

USERNAME_MAX_LENGTH = 64
PASSWORD_MAX_LENGTH = 128
UsernameStr = Annotated[
    str,
    StringConstraints(strip_whitespace=True, min_length=1, max_length=USERNAME_MAX_LENGTH),
]
PasswordStr = Annotated[str, StringConstraints(min_length=1, max_length=PASSWORD_MAX_LENGTH)]


class UserBase(CamelModel):
    line_user_id: Optional[str] = None
    display_name: str
    avatar_url: Optional[str] = None
    role: UserRole = "student"
    is_linked: bool = False
    student_id: Optional[str] = None

    @field_validator("is_linked", mode="before")
    @classmethod
    def coerce_is_linked(cls, v):
        if isinstance(v, int):
            return bool(v)
        return v


class UserCreate(UserBase):
    id: Optional[str] = None


class UserResponse(UserBase):
    id: str
    student_name: Optional[str] = None
    created_at: Optional[str] = None
    updated_at: Optional[str] = None


class UserUpdateRole(CamelModel):
    role: UserRole


class UserBindStudent(CamelModel):
    student_id: Optional[str] = None  # None to unbind


class AuthTokenResponse(CamelModel):
    access_token: str
    token_type: str = "bearer"
    user: UserResponse


class DevLoginRequest(CamelModel):
    role: UserRole = "student"
    is_linked: Optional[bool] = None
    user_id: Optional[str] = None
    student_id: Optional[str] = None
    display_name: Optional[str] = None


class PasswordLoginRequest(CamelModel):
    """POST /auth/login body. Username is stripped before length checks; the password is used verbatim."""

    username: UsernameStr
    password: PasswordStr


class AuthCallbackRequest(CamelModel):
    code: str
    state: str
    redirect_uri: Optional[str] = None


class LineAuthUrlResponse(CamelModel):
    auth_url: str
    state: str
