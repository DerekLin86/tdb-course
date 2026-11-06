"""Database models for REQ-002: Schedule Polls, Time Slots, and Poll Responses."""
from datetime import datetime
from database import Base, Column, DateTime, Integer, String, Text


class SchedulePoll(Base):
    """Aggregate Root representing a schedule availability poll for class openings."""

    __tablename__ = "schedule_polls"

    id = Column(String(), primary_key=True, index=True)
    title = Column(String(), nullable=False)
    description = Column(Text(), nullable=True, default="")
    start_date = Column(String(), nullable=False)
    end_date = Column(String(), nullable=False)
    min_threshold = Column(Integer(), nullable=False, default=4)
    status = Column(String(), nullable=False, default="open")  # "open" | "closed"
    selected_slot_id = Column(String(), nullable=True, default=None)
    created_at = Column(
        DateTime(),
        default=lambda: datetime.now().isoformat(),
        nullable=False,
    )
    updated_at = Column(
        DateTime(),
        default=lambda: datetime.now().isoformat(),
        nullable=False,
    )


class PollTimeSlot(Base):
    """Candidate time slot option within a schedule poll."""

    __tablename__ = "poll_time_slots"

    id = Column(String(), primary_key=True, index=True)
    poll_id = Column(
        String(),
        nullable=False,
        index=True,
        foreign_key="schedule_polls.id",
    )
    date = Column(String(), nullable=False)
    day_of_week = Column(String(), nullable=False)
    start_time = Column(String(), nullable=False)
    end_time = Column(String(), nullable=False)
    venue_name = Column(
        String(),
        nullable=False,
        default="敦南日光舞蹈排練室 A 廳",
    )


class PollResponse(Base):
    """Individual student vote response for a specific time slot."""

    __tablename__ = "poll_responses"

    id = Column(String(), primary_key=True, index=True)
    poll_id = Column(
        String(),
        nullable=False,
        index=True,
        foreign_key="schedule_polls.id",
    )
    slot_id = Column(
        String(),
        nullable=False,
        index=True,
        foreign_key="poll_time_slots.id",
    )
    student_id = Column(String(), nullable=True, default=None)
    student_name = Column(String(), nullable=False)
    comment = Column(Text(), nullable=True, default="")
    voted_at = Column(
        DateTime(),
        default=lambda: datetime.now().isoformat(),
        nullable=False,
    )
