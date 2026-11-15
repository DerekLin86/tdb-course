"""apps/api/schemas/teacher_profile.py
Pydantic v2 schemas for teacher profiles (camelCase contract = TS TeacherProfile + userId).
"""
from typing import Annotated, List, Optional

from pydantic import Field, StringConstraints

from .base import CamelModel

NonNegativeInt = Annotated[int, Field(ge=0, le=1_000_000)]
TeacherNameStr = Annotated[str, StringConstraints(strip_whitespace=True, min_length=1, max_length=50)]
EnglishNameStr = Annotated[str, StringConstraints(strip_whitespace=True, max_length=100)]


class TeacherPhilosophyPointSchema(CamelModel):
    title: str = ""
    description: str = ""


class CareerMilestoneSchema(CamelModel):
    year: str = ""
    title: str = ""
    organization: str = ""
    description: str = ""


class ClassShowcaseItemSchema(CamelModel):
    id: str = ""
    title: str = ""
    level: str = ""
    schedule: str = ""
    focus_points: List[str] = Field(default_factory=list)


class TeacherProfileResponse(CamelModel):
    id: str
    user_id: str
    name: str
    english_name: str
    title: str
    quote: str
    bio: str
    avatar_initials: str
    years_of_experience: int
    total_students_taught: int
    credentials: List[str] = Field(default_factory=list)
    specialties: List[str] = Field(default_factory=list)
    philosophy_points: List[TeacherPhilosophyPointSchema] = Field(default_factory=list)
    timeline: List[CareerMilestoneSchema] = Field(default_factory=list)
    showcase_classes: List[ClassShowcaseItemSchema] = Field(default_factory=list)
    studio_location: str
    contact_note: str


class TeacherProfileCreateRequest(CamelModel):
    """POST body (admin only). Whitespace is stripped before length checks; blank name or null englishName -> 422."""

    name: TeacherNameStr
    english_name: EnglishNameStr = ""


class TeacherProfileUpdateRequest(CamelModel):
    """PUT body. Omitted (null) fields are left unchanged. Only D9 validation applies."""

    name: Optional[str] = None
    english_name: Optional[str] = None
    title: Optional[str] = None
    quote: Optional[str] = None
    bio: Optional[str] = None
    avatar_initials: Optional[str] = None
    years_of_experience: Optional[NonNegativeInt] = None
    total_students_taught: Optional[NonNegativeInt] = None
    credentials: Optional[List[str]] = None
    specialties: Optional[List[str]] = None
    philosophy_points: Optional[List[TeacherPhilosophyPointSchema]] = None
    timeline: Optional[List[CareerMilestoneSchema]] = None
    showcase_classes: Optional[List[ClassShowcaseItemSchema]] = None
    studio_location: Optional[str] = None
    contact_note: Optional[str] = None
