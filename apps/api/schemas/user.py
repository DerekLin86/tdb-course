"""apps/api/schemas/user.py
Pydantic schemas for User and Authentication.
"""
from typing import Literal, Optional
from pydantic import field_validator
from .base import CamelModel

UserRole = Literal["admin", "teacher", "student"]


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


class AuthCallbackRequest(CamelModel):
    code: str
    state: str
    redirect_uri: Optional[str] = None


class LineAuthUrlResponse(CamelModel):
    auth_url: str
    state: str
