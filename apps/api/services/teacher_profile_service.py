"""apps/api/services/teacher_profile_service.py
Business logic for per-teacher profiles: listing, lazy creation (/me), and role-locked updates.
"""
import json
import uuid
from datetime import datetime
from typing import Any, Dict, List, Optional

from fastapi import HTTPException, status

from database import Session
from models.teacher_profile import (
    DEFAULT_TEACHER_PROFILE_ID,
    DEFAULT_TEACHER_USER_ID,
    TeacherProfileModel,
)
from models.user import User
from schemas.teacher_profile import (
    ClassShowcaseItemSchema,
    TeacherProfileCreateRequest,
    TeacherProfileResponse,
    TeacherProfileUpdateRequest,
)

PROFILE_NOT_FOUND_DETAIL = "找不到指定的師資檔案"
NAME_LOCKED_DETAIL = "權限不足：教師不可修改姓名與英文姓名"
NOT_OWNER_DETAIL = "權限不足：教師僅可編輯本人的師資檔案"
TEACHER_ONLY_DETAIL = "僅限教師角色存取本人師資檔案"
NAME_REQUIRED_DETAIL = "教師姓名不可為空"
EDITOR_ROLE_DETAIL = "權限不足：僅限教師或管理員編輯師資檔案"

_SCALAR_FIELDS = ("title", "quote", "bio", "avatar_initials", "studio_location", "contact_note")


def _load_list(raw: Optional[str]) -> List[Any]:
    try:
        value = json.loads(raw) if raw else []
    except (json.JSONDecodeError, TypeError):
        return []
    return value if isinstance(value, list) else []


def _dump_list(items: List[Any]) -> str:
    return json.dumps(items, ensure_ascii=False)


def _clean_strings(values: List[str]) -> List[str]:
    return [v.strip() for v in values if v and v.strip()]


def _clean_showcase(items: List[ClassShowcaseItemSchema]) -> List[Dict[str, Any]]:
    cleaned: List[Dict[str, Any]] = []
    for item in items:
        entry = {
            "id": item.id.strip(),
            "title": item.title.strip(),
            "level": item.level.strip(),
            "schedule": item.schedule.strip(),
            "focusPoints": _clean_strings(item.focus_points),
        }
        if entry["title"] or entry["level"] or entry["schedule"] or entry["focusPoints"]:
            cleaned.append(entry)
    used_ids = {entry["id"] for entry in cleaned if entry["id"]}
    for index, entry in enumerate(cleaned, start=1):
        if not entry["id"]:
            candidate = index
            while f"showcase-{candidate}" in used_ids:
                candidate += 1
            entry["id"] = f"showcase-{candidate}"
            used_ids.add(entry["id"])
    return cleaned


def derive_avatar_initials(display_name: Optional[str]) -> str:
    """'Cynthia Lin' -> 'CL'; '陳雅筑' -> '陳雅'; '' -> ''."""
    words = (display_name or "").split()
    if len(words) >= 2:
        return (words[0][0] + words[1][0]).upper()
    if words:
        return words[0][:2].upper()
    return ""


class TeacherProfileService:
    """Teacher profile reads, lazy creation, and ownership/name-lock enforcement."""

    @staticmethod
    def to_response(profile: TeacherProfileModel) -> TeacherProfileResponse:
        return TeacherProfileResponse(
            id=profile.id,
            user_id=profile.user_id,
            name=profile.name or "",
            english_name=profile.english_name or "",
            title=profile.title or "",
            quote=profile.quote or "",
            bio=profile.bio or "",
            avatar_initials=profile.avatar_initials or "",
            years_of_experience=int(profile.years_of_experience or 0),
            total_students_taught=int(profile.total_students_taught or 0),
            credentials=_load_list(profile.credentials_json),
            specialties=_load_list(profile.specialties_json),
            philosophy_points=_load_list(profile.philosophy_points_json),
            timeline=_load_list(profile.timeline_json),
            showcase_classes=_load_list(profile.showcase_classes_json),
            studio_location=profile.studio_location or "",
            contact_note=profile.contact_note or "",
        )

    @staticmethod
    def list_profiles(db: Session) -> List[TeacherProfileResponse]:
        profiles = db.query(TeacherProfileModel).all()
        profiles.sort(key=lambda p: (p.id != DEFAULT_TEACHER_PROFILE_ID, p.id))
        return [TeacherProfileService.to_response(p) for p in profiles]

    @staticmethod
    def get_profile_by_id(db: Session, profile_id: str) -> TeacherProfileResponse:
        profile = db.get(TeacherProfileModel, profile_id)
        if profile is None:
            raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail=PROFILE_NOT_FOUND_DETAIL)
        return TeacherProfileService.to_response(profile)

    @staticmethod
    def get_or_create_my_profile(db: Session, current_user: User) -> TeacherProfileResponse:
        if current_user.role != "teacher":
            raise HTTPException(status_code=status.HTTP_403_FORBIDDEN, detail=TEACHER_ONLY_DETAIL)

        existing = (
            db.query(TeacherProfileModel)
            .filter(TeacherProfileModel.user_id == current_user.id)
            .first()
        )
        if existing is not None:
            return TeacherProfileService.to_response(existing)

        profile_id = f"tp-{current_user.id}"
        if (
            current_user.id == DEFAULT_TEACHER_USER_ID
            and db.get(TeacherProfileModel, DEFAULT_TEACHER_PROFILE_ID) is None
        ):
            profile_id = DEFAULT_TEACHER_PROFILE_ID

        display_name = (current_user.display_name or "").strip()
        profile = TeacherProfileModel(
            id=profile_id,
            user_id=current_user.id,
            name=display_name or "新任教師",
            avatar_initials=derive_avatar_initials(display_name),
        )
        db.add(profile)
        db.commit()
        db.refresh(profile)
        return TeacherProfileService.to_response(profile)

    @staticmethod
    def create_teacher_profile(
        db: Session,
        payload: TeacherProfileCreateRequest,
    ) -> TeacherProfileResponse:
        """Admin gate is enforced by the router. Creates a placeholder teacher User and its profile in one commit."""
        # Full uuid4 hex: commit() upserts ON CONFLICT(id), so a short id could overwrite an existing user.
        user_id = f"usr-{uuid.uuid4().hex}"
        new_user = User(
            id=user_id,
            line_user_id=None,
            display_name=payload.name,
            role="teacher",
            is_linked=0,
            student_id=None,
        )
        new_profile = TeacherProfileModel(
            id=f"tp-{user_id}",
            user_id=user_id,
            name=payload.name,
            english_name=payload.english_name,
            avatar_initials=derive_avatar_initials(payload.english_name or payload.name),
        )
        db.add(new_user)
        db.add(new_profile)
        try:
            db.commit()
        except Exception:
            db.rollback()
            raise
        db.refresh(new_profile)
        return TeacherProfileService.to_response(new_profile)

    @staticmethod
    def update_profile(
        db: Session,
        profile_id: str,
        payload: TeacherProfileUpdateRequest,
        current_user: User,
    ) -> TeacherProfileResponse:
        """Role gate (teacher/admin) is enforced by the router; this checks existence, ownership, name lock."""
        profile = db.get(TeacherProfileModel, profile_id)
        if profile is None:
            raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail=PROFILE_NOT_FOUND_DETAIL)

        new_name = payload.name.strip() if payload.name is not None else None
        new_english_name = payload.english_name.strip() if payload.english_name is not None else None

        # All checks run before any mutation so a rejected request never half-writes.
        if current_user.role == "admin":
            if new_name is not None and not new_name:
                raise HTTPException(status_code=status.HTTP_400_BAD_REQUEST, detail=NAME_REQUIRED_DETAIL)
        elif current_user.role == "teacher":
            if profile.user_id != current_user.id:
                raise HTTPException(status_code=status.HTTP_403_FORBIDDEN, detail=NOT_OWNER_DETAIL)
            name_changed = new_name is not None and new_name != (profile.name or "")
            english_changed = new_english_name is not None and new_english_name != (profile.english_name or "")
            if name_changed or english_changed:
                raise HTTPException(status_code=status.HTTP_403_FORBIDDEN, detail=NAME_LOCKED_DETAIL)
        else:
            raise HTTPException(status_code=status.HTTP_403_FORBIDDEN, detail=EDITOR_ROLE_DETAIL)

        if new_name is not None:
            profile.name = new_name
        if new_english_name is not None:
            profile.english_name = new_english_name

        for field in _SCALAR_FIELDS:
            value = getattr(payload, field)
            if value is not None:
                setattr(profile, field, value.strip())

        if payload.years_of_experience is not None:
            profile.years_of_experience = payload.years_of_experience
        if payload.total_students_taught is not None:
            profile.total_students_taught = payload.total_students_taught

        if payload.credentials is not None:
            profile.credentials_json = _dump_list(_clean_strings(payload.credentials))
        if payload.specialties is not None:
            profile.specialties_json = _dump_list(_clean_strings(payload.specialties))
        if payload.philosophy_points is not None:
            points = []
            for point in payload.philosophy_points:
                entry = {"title": point.title.strip(), "description": point.description.strip()}
                if entry["title"] or entry["description"]:
                    points.append(entry)
            profile.philosophy_points_json = _dump_list(points)
        if payload.timeline is not None:
            milestones = []
            for milestone in payload.timeline:
                entry = {
                    "year": milestone.year.strip(),
                    "title": milestone.title.strip(),
                    "organization": milestone.organization.strip(),
                    "description": milestone.description.strip(),
                }
                if any(entry.values()):
                    milestones.append(entry)
            profile.timeline_json = _dump_list(milestones)
        if payload.showcase_classes is not None:
            profile.showcase_classes_json = _dump_list(_clean_showcase(payload.showcase_classes))

        profile.updated_at = datetime.now().isoformat()
        db.commit()
        db.refresh(profile)
        return TeacherProfileService.to_response(profile)
