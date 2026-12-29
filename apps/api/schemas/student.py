"""apps/api/schemas/student.py
Pydantic schemas for Student and TicketPack.
"""
from typing import Literal, Optional, List
from pydantic import Field, field_validator
from .base import CamelModel

TicketPackType = Literal['5_class', '10_class', 'single', 'trial']
TicketPackStatus = Literal['active', 'expired', 'depleted']


class TicketPackBase(CamelModel):
    student_id: str
    type: TicketPackType
    total_count: int
    remaining_count: int
    purchase_date: str  # YYYY-MM-DD
    expiry_date: str    # YYYY-MM-DD
    status: TicketPackStatus = 'active'
    price_paid: Optional[int] = None


class TicketPackCreate(CamelModel):
    id: Optional[str] = None
    student_id: str
    type: TicketPackType
    total_count: int = Field(ge=1, le=100)
    validity_days: int = Field(ge=1, le=3650)
    price_paid: Optional[int] = Field(default=None, ge=0, le=1_000_000)


class TicketPackExtendRequest(CamelModel):
    extra_days: int = Field(default=30, ge=1, le=3650, description="Number of days to extend expiration")


class TicketPackAdjustRequest(CamelModel):
    delta: int = Field(..., ge=-1, le=1, description="單次堂數調整量，僅允許 +1 或 -1")

    @field_validator("delta")
    @classmethod
    def reject_zero_delta(cls, v: int) -> int:
        if v == 0:
            raise ValueError("delta 僅允許 1 或 -1，不可為 0")
        return v


class TicketPackResponse(TicketPackBase):
    id: str


class StudentBase(CamelModel):
    name: str
    phone: Optional[str] = None
    emergency_contact: Optional[str] = None
    line_user_id: Optional[str] = None
    avatar_url: Optional[str] = None
    notes: Optional[str] = None
    registered_at: Optional[str] = None

    @field_validator("phone", "emergency_contact", mode="before")
    @classmethod
    def normalize_empty_to_none(cls, v: Optional[str]) -> Optional[str]:
        if isinstance(v, str):
            v_stripped = v.strip()
            return v_stripped if v_stripped else None
        return v


class StudentCreate(StudentBase):
    id: Optional[str] = None


class StudentUpdate(CamelModel):
    name: Optional[str] = None
    phone: Optional[str] = None
    emergency_contact: Optional[str] = None
    line_user_id: Optional[str] = None
    avatar_url: Optional[str] = None
    notes: Optional[str] = None

    @field_validator("phone", "emergency_contact", "notes", mode="before")
    @classmethod
    def normalize_empty_to_none(cls, v: Optional[str]) -> Optional[str]:
        if isinstance(v, str):
            v_stripped = v.strip()
            return v_stripped if v_stripped else None
        return v


class StudentResponse(StudentBase):
    id: str
    active_pack: Optional[TicketPackResponse] = None
    days_until_expiry: Optional[int] = None
    is_near_expiry: Optional[bool] = None
    ticket_packs: List[TicketPackResponse] = Field(default_factory=list)
    total_remaining_count: Optional[int] = None
