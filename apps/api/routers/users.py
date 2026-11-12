"""apps/api/routers/users.py
User Management Router: Listing, Role Elevation, and Student Account Binding.
Protected by require_admin.
"""
from datetime import datetime
from typing import List, Optional
from fastapi import APIRouter, Depends, HTTPException, Query, status

from database import Session, get_db
from models.student import Student
from models.user import User
from schemas.user import (
    UserBindStudent,
    UserResponse,
    UserUpdateRole,
)
from services.auth_service import require_admin

router = APIRouter(prefix="/users", tags=["User Management"])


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


@router.get("", response_model=List[UserResponse])
@router.get("/", response_model=List[UserResponse])
def get_users(
    is_linked: Optional[bool] = Query(None, description="Filter by account binding status"),
    role: Optional[str] = Query(None, description="Filter by role: admin, teacher, student"),
    admin: User = Depends(require_admin),
    db: Session = Depends(get_db),
):
    """List all registered users. Supports filtering by is_linked (pending approvals) and role."""
    query = db.query(User)
    if is_linked is not None:
        query = query.filter(User.is_linked == (1 if is_linked else 0))
    if role is not None:
        query = query.filter(User.role == role)

    users = query.all()
    return [_to_user_response(db, u) for u in users]


@router.put("/{user_id}/role", response_model=UserResponse)
@router.patch("/{user_id}/role", response_model=UserResponse)
def update_user_role(
    user_id: str,
    req: UserUpdateRole,
    admin: User = Depends(require_admin),
    db: Session = Depends(get_db),
):
    """Update role for a user (admin only)."""
    user = db.query(User).filter(User.id == user_id).first()
    if not user:
        raise HTTPException(
            status_code=status.HTTP_404_NOT_FOUND,
            detail=f"找不到使用者 ID: {user_id}",
        )

    # Safeguard against accidental self-demotion
    if user.id == admin.id and req.role != "admin":
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail="無法變更自己的管理員權限",
        )

    user.role = req.role
    user.updated_at = datetime.now().isoformat()
    db.commit()
    db.refresh(user)
    return _to_user_response(db, user)


@router.put("/{user_id}/bind", response_model=UserResponse)
@router.post("/{user_id}/bind-student", response_model=UserResponse)
def bind_student(
    user_id: str,
    req: UserBindStudent,
    admin: User = Depends(require_admin),
    db: Session = Depends(get_db),
):
    """Bind or rebind a LINE user to a student record (admin only)."""
    user = db.query(User).filter(User.id == user_id).first()
    if not user:
        raise HTTPException(
            status_code=status.HTTP_404_NOT_FOUND,
            detail=f"找不到使用者 ID: {user_id}",
        )

    if req.student_id:
        student = db.query(Student).filter(Student.id == req.student_id).first()
        if not student:
            raise HTTPException(
                status_code=status.HTTP_404_NOT_FOUND,
                detail=f"找不到學員檔案 ID: {req.student_id}",
            )

        existing = db.query(User).filter(User.student_id == req.student_id, User.id != user_id).first()
        if existing:
            raise HTTPException(
                status_code=status.HTTP_400_BAD_REQUEST,
                detail=f"此學員檔案已綁定至使用者「{existing.display_name}」({existing.id})",
            )

        user.student_id = req.student_id
        user.is_linked = 1
        # Sync line_user_id to student if student doesn't have it
        if user.line_user_id and not student.line_user_id:
            student.line_user_id = user.line_user_id
            db.merge(student)
    else:
        # Unbind if student_id is empty/None
        user.student_id = None
        user.is_linked = 0

    user.updated_at = datetime.now().isoformat()
    db.commit()
    db.refresh(user)
    return _to_user_response(db, user)


@router.post("/{user_id}/unbind-student", response_model=UserResponse)
def unbind_student(
    user_id: str,
    admin: User = Depends(require_admin),
    db: Session = Depends(get_db),
):
    """Unbind a student record from a user account (admin only)."""
    user = db.query(User).filter(User.id == user_id).first()
    if not user:
        raise HTTPException(
            status_code=status.HTTP_404_NOT_FOUND,
            detail=f"找不到使用者 ID: {user_id}",
        )

    user.student_id = None
    user.is_linked = 0
    user.updated_at = datetime.now().isoformat()
    db.commit()
    db.refresh(user)
    return _to_user_response(db, user)
