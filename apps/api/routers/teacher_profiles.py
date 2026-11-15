"""apps/api/routers/teacher_profiles.py
REST router for teacher profiles: public reads, admin-only create, teacher-only /me, role-locked updates.
"""
from typing import List

from fastapi import APIRouter, Depends, status

from database import Session, get_db
from models.user import User
from schemas.teacher_profile import (
    TeacherProfileCreateRequest,
    TeacherProfileResponse,
    TeacherProfileUpdateRequest,
)
from services.auth_service import get_current_user, require_admin, require_teacher_or_admin
from services.teacher_profile_service import TeacherProfileService

router = APIRouter(prefix="/teacher-profiles", tags=["Teacher Profiles"])


@router.get("", response_model=List[TeacherProfileResponse])
def list_teacher_profiles(db: Session = Depends(get_db)) -> List[TeacherProfileResponse]:
    """Public: list all teacher profiles (teacher-1 first)."""
    return TeacherProfileService.list_profiles(db)


@router.post("", response_model=TeacherProfileResponse, status_code=status.HTTP_201_CREATED)
def create_teacher_profile(
    payload: TeacherProfileCreateRequest,
    db: Session = Depends(get_db),
    _admin: User = Depends(require_admin),
) -> TeacherProfileResponse:
    """Admin only: create a placeholder teacher account plus its profile. 401 anonymous, 403 non-admin."""
    return TeacherProfileService.create_teacher_profile(db, payload)


# Must stay declared before "/{profile_id}".
@router.get("/me", response_model=TeacherProfileResponse)
def get_my_teacher_profile(
    db: Session = Depends(get_db),
    current_user: User = Depends(get_current_user),
) -> TeacherProfileResponse:
    """Teacher only: return (or lazily create) the caller's own profile. 401 anonymous, 403 non-teacher."""
    return TeacherProfileService.get_or_create_my_profile(db, current_user)


@router.get("/{profile_id}", response_model=TeacherProfileResponse)
def get_teacher_profile(profile_id: str, db: Session = Depends(get_db)) -> TeacherProfileResponse:
    """Public: get one teacher profile."""
    return TeacherProfileService.get_profile_by_id(db, profile_id)


@router.put("/{profile_id}", response_model=TeacherProfileResponse)
def update_teacher_profile(
    profile_id: str,
    payload: TeacherProfileUpdateRequest,
    db: Session = Depends(get_db),
    current_user: User = Depends(require_teacher_or_admin),
) -> TeacherProfileResponse:
    """Admin: any profile, all fields. Teacher: own profile only, name/englishName locked (403)."""
    return TeacherProfileService.update_profile(db, profile_id, payload, current_user)
