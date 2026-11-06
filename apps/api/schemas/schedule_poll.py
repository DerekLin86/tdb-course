"""Pydantic v2 schemas for schedule polls, slot options, and voting contracts."""
from typing import List, Optional
from pydantic import Field
from .base import CamelModel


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
    title: str
    description: Optional[str] = ""
    start_date: str
    end_date: str
    min_threshold: int = 4
    slots: List[PollTimeSlotInput]


class SchedulePollVoteRequest(CamelModel):
    """Payload for student vote submission supporting multiple slot choices."""

    student_id: Optional[str] = None
    student_name: str
    slot_ids: List[str]
    comment: Optional[str] = ""


class SchedulePollCloseRequest(CamelModel):
    """Payload for closing a poll with a teacher-selected decision slot."""

    selected_slot_id: Optional[str] = None


class SchedulePollResponse(CamelModel):
    """Comprehensive schedule poll view containing all enriched slots and voter stats."""

    id: str
    title: str
    description: str = ""
    start_date: str
    end_date: str
    min_threshold: int
    status: str
    selected_slot_id: Optional[str] = None
    created_at: Optional[str] = None
    updated_at: Optional[str] = None
    slots: List[PollTimeSlotResponse] = Field(default_factory=list)
    total_voters: int = 0


class SchedulePollSummaryResponse(CamelModel):
    """Teacher decision summary ranking time slots and recommending optimal class time."""

    poll_id: str
    title: str
    status: str
    min_threshold: int
    selected_slot_id: Optional[str] = None
    total_voters: int
    recommended_slot_id: Optional[str] = None
    ranked_slots: List[PollTimeSlotResponse] = Field(default_factory=list)
