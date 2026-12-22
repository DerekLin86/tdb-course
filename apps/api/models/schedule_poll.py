"""Database models for REQ-002: Schedule Polls, Time Slots, Poll Responses, and Student Links."""
from datetime import datetime
from database import (
    Base,
    Column,
    DateTime,
    ForeignKey,
    Integer,
    String,
    Text,
    UniqueConstraint,
)


class SchedulePoll(Base):
    """Aggregate Root representing a schedule availability poll for class openings."""

    __tablename__ = "schedule_polls"

    id = Column(String(), primary_key=True, index=True)
    # Nullable at DB level so the SQLite auto-ALTER can add it; legacy rows stay NULL.
    # Required on create via SchedulePollCreate.course_id.
    course_id = Column(String(), nullable=True, index=True, foreign_key="courses.id")
    title = Column(String(), nullable=False)
    description = Column(Text(), nullable=True, default="")
    start_date = Column(String(), nullable=False)
    end_date = Column(String(), nullable=False)
    min_threshold = Column(Integer(), nullable=True, default=0)
    status = Column(String(), nullable=False, default="open")  # "open" | "closed"
    # Deprecated single-slot field kept in sync (= first confirmed slot) for legacy readers.
    selected_slot_id = Column(String(), nullable=True, default=None)
    # JSON list of confirmed slot ids, e.g. '["slot-1","slot-2"]'. NULL on legacy rows;
    # "[]" means the poll was closed without confirming any slot.
    selected_slot_ids = Column(Text(), nullable=True, default=None)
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
    # Set once when the confirmed slots are imported as class sessions; NULL = not imported.
    imported_at = Column(DateTime(), nullable=True, default=None)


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


class PollStudentLink(Base):
    """Personal, unguessable poll link of one student: one row per (poll, student).

    The home-made ORM emits no FOREIGN KEY DDL, so ``ondelete`` is documentation only and
    rows are removed explicitly when their poll is deleted.
    """

    __tablename__ = "poll_student_links"
    __table_args__ = (
        UniqueConstraint("poll_id", "student_id", name="uq_poll_student_link"),
    )

    id = Column(String(), primary_key=True, index=True)
    poll_id = Column(
        String(),
        nullable=False,
        index=True,
        foreign_key=ForeignKey("schedule_polls.id", ondelete="CASCADE"),
    )
    student_id = Column(
        String(),
        nullable=False,
        index=True,
        foreign_key=ForeignKey("students.id", ondelete="CASCADE"),
    )
    token = Column(String(), nullable=False, unique=True, index=True)
    created_at = Column(
        DateTime(),
        default=lambda: datetime.now().isoformat(),
        nullable=False,
    )
