"""Pydantic v2 schemas for schedule polls, slot options, and voting contracts."""
from datetime import datetime
from typing import Annotated, List, Optional
from pydantic import Field, StringConstraints, field_validator, model_validator
from .base import CamelModel
from .session import ClassSessionResponse

MAX_VOTE_SLOT_IDS = 50
MAX_IMPORT_SESSIONS = 50

SlotIdStr = Annotated[str, StringConstraints(strip_whitespace=True, min_length=1, max_length=100)]
PollCommentStr = Annotated[str, StringConstraints(strip_whitespace=True, max_length=500)]
SessionDateStr = Annotated[
    str,
    StringConstraints(strip_whitespace=True, pattern=r"^[0-9]{4}-[0-9]{2}-[0-9]{2}$"),
]
SessionTimeStr = Annotated[
    str,
    StringConstraints(strip_whitespace=True, pattern=r"^[0-9]{1,2}:[0-9]{2}$"),
]
SessionVenueStr = Annotated[
    str,
    StringConstraints(strip_whitespace=True, min_length=1, max_length=120),
]


def _minutes_of_day(hhmm: str) -> int:
    """Convert "H:MM" / "HH:MM" to minutes after midnight; raise ValueError outside 00:00-23:59."""
    hours, minutes = (int(part) for part in hhmm.split(":"))
    if hours > 23 or minutes > 59:
        raise ValueError("時間須介於 00:00 與 23:59 之間")
    return hours * 60 + minutes


class PollTimeSlotInput(CamelModel):
    """Input payload for defining a time slot when creating a schedule poll."""

    id: Optional[str] = None
    date: str
    day_of_week: str
    start_time: str
    end_time: str
    venue_name: Optional[str] = "敦南日光舞蹈排練室 A 廳"


class PollTimeSlotResponse(CamelModel):
    """Detailed time slot response with enriched voting tallies and threshold status."""

    id: str
    poll_id: str
    date: str
    day_of_week: str
    start_time: str
    end_time: str
    venue_name: str
    vote_count: int = 0
    voter_names: List[str] = Field(default_factory=list)
    voter_student_ids: List[str] = Field(default_factory=list)
    meets_threshold: bool = False


class PollResponseItem(CamelModel):
    """Individual vote item record."""

    id: str
    poll_id: str
    slot_id: str
    student_id: Optional[str] = None
    student_name: str
    comment: Optional[str] = ""
    voted_at: Optional[str] = None


class SchedulePollCreate(CamelModel):
    """Payload for creating a new schedule poll."""

    id: Optional[str] = None
    course_id: str
    title: str
    description: Optional[str] = ""
    start_date: str
    end_date: str
    min_threshold: Optional[int] = 0
    slots: List[PollTimeSlotInput]


class SchedulePollVoteRequest(CamelModel):
    """Payload for student vote submission supporting multiple slot choices."""

    student_id: Optional[str] = None
    student_name: str
    slot_ids: List[str]
    comment: Optional[str] = ""


class SchedulePollCloseRequest(CamelModel):
    """Payload for closing a poll with zero or more teacher-confirmed slots.

    `selected_slot_ids` takes precedence; the legacy `selected_slot_id` is still accepted.
    """

    selected_slot_ids: Optional[List[str]] = None
    selected_slot_id: Optional[str] = None


class SchedulePollResponse(CamelModel):
    """Comprehensive schedule poll view containing all enriched slots and voter stats."""

    id: str
    course_id: Optional[str] = None
    course_title: Optional[str] = None
    title: str
    description: str = ""
    start_date: str
    end_date: str
    min_threshold: Optional[int] = 0
    status: str
    selected_slot_ids: List[str] = Field(default_factory=list)
    selected_slot_id: Optional[str] = None
    created_at: Optional[str] = None
    updated_at: Optional[str] = None
    slots: List[PollTimeSlotResponse] = Field(default_factory=list)
    total_voters: int = 0
    imported_at: Optional[str] = None


class StudentPollSlotView(CamelModel):
    """Student-facing slot view: aggregate tallies only, never voter identities."""

    id: str
    poll_id: str
    date: str
    day_of_week: str
    start_time: str
    end_time: str
    venue_name: str
    vote_count: int = 0
    meets_threshold: bool = False


class StudentSchedulePollResponse(CamelModel):
    """Student-facing poll view with the caller's own answer and no other voters' data."""

    id: str
    course_id: Optional[str] = None
    course_title: Optional[str] = None
    title: str
    description: str = ""
    start_date: str
    end_date: str
    min_threshold: Optional[int] = 0
    status: str
    selected_slot_ids: List[str] = Field(default_factory=list)
    selected_slot_id: Optional[str] = None
    created_at: Optional[str] = None
    updated_at: Optional[str] = None
    slots: List[StudentPollSlotView] = Field(default_factory=list)
    total_voters: int = 0
    my_slot_ids: List[str] = Field(default_factory=list)
    has_responded: bool = False
    my_comment: str = ""


class StudentCoursePollOverview(CamelModel):
    """Per-course overview for a student: newest open poll and newest closed poll."""

    course_id: str
    course_title: str = ""
    open_poll: Optional[StudentSchedulePollResponse] = None
    latest_closed_poll: Optional[StudentSchedulePollResponse] = None


class SchedulePollSummaryResponse(CamelModel):
    """Teacher decision summary ranking time slots and recommending optimal class time."""

    poll_id: str
    title: str
    status: str
    min_threshold: Optional[int] = 0
    selected_slot_ids: List[str] = Field(default_factory=list)
    selected_slot_id: Optional[str] = None
    total_voters: int
    recommended_slot_id: Optional[str] = None
    ranked_slots: List[PollTimeSlotResponse] = Field(default_factory=list)


class PollStudentLinkItem(CamelModel):
    """Staff view of one student's personal poll link and what that student answered."""

    student_id: str
    student_name: str
    phone: Optional[str] = None
    token: str
    has_responded: bool = False
    selected_slot_ids: List[str] = Field(default_factory=list)
    comment: str = ""
    voted_at: Optional[str] = None


class PollStudentLinksResponse(CamelModel):
    """Personal links of a poll's actively enrolled students with response totals."""

    poll_id: str
    course_id: Optional[str] = None
    total_students: int = 0
    responded_count: int = 0
    items: List[PollStudentLinkItem] = Field(default_factory=list)


class PublicStudentPollResponse(StudentSchedulePollResponse):
    """Poll view served through a personal link: the student view plus the link owner's name
    and the classes left across all their ticket packs with remaining classes."""

    student_name: str
    total_remaining_count: int = Field(ge=0)


class PublicPollVoteRequest(CamelModel):
    """Vote submitted through a personal link; the voter is always the link's student."""

    slot_ids: Annotated[List[SlotIdStr], Field(min_length=1, max_length=MAX_VOTE_SLOT_IDS)]
    comment: PollCommentStr = ""


class PollImportSessionDraft(CamelModel):
    """One class session to create from a confirmed poll slot; staff may edit date, time, venue."""

    source_slot_id: SlotIdStr
    date: SessionDateStr
    start_time: SessionTimeStr
    end_time: SessionTimeStr
    venue_name: SessionVenueStr

    @field_validator("date")
    @classmethod
    def _require_calendar_date(cls, value: str) -> str:
        datetime.strptime(value, "%Y-%m-%d")
        return value

    @field_validator("start_time", "end_time")
    @classmethod
    def _require_time_of_day(cls, value: str) -> str:
        minutes = _minutes_of_day(value)
        return f"{minutes // 60:02d}:{minutes % 60:02d}"

    @model_validator(mode="after")
    def _require_start_before_end(self) -> "PollImportSessionDraft":
        if _minutes_of_day(self.start_time) >= _minutes_of_day(self.end_time):
            raise ValueError("開始時間必須早於結束時間")
        return self


class PollImportSessionsRequest(CamelModel):
    """Session drafts to import for a closed poll, at most one per confirmed slot."""

    sessions: Annotated[List[PollImportSessionDraft], Field(max_length=MAX_IMPORT_SESSIONS)]


class PollImportSessionsResponse(CamelModel):
    """Result of importing a closed poll: the updated poll and the sessions created."""

    poll: SchedulePollResponse
    created_sessions: List[ClassSessionResponse] = Field(default_factory=list)
