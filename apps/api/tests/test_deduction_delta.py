"""apps/api/tests/test_deduction_delta.py
A class costs a student at most one ticket, whatever order its attendance status changes in.
"""
from typing import Tuple
import pytest
from database import Session
from models.attendance import AttendanceRecord
from models.session import ClassSession
from models.student import Student, TicketPack
from services.attendance_service import AttendanceService


def _stored(db: Session, session_id: str, student_id: str) -> Tuple[str, int, int]:
    """Stored (attendance status, deducted count, tickets left), read past cached objects."""
    cur = db.engine.get_connection().cursor()
    record = cur.execute(
        "SELECT status, deducted_count FROM attendance_records WHERE session_id = ? AND student_id = ?",
        (session_id, student_id),
    ).fetchone()
    pack = cur.execute(
        "SELECT SUM(remaining_count) FROM ticket_packs WHERE student_id = ?", (student_id,)
    ).fetchone()
    return record[0], record[1], pack[0]


@pytest.fixture
def late_leave(
    db_session: Session, seed_session: ClassSession, seed_student: Student, seed_pack: TicketPack
) -> Tuple[str, str]:
    """A student with 7 tickets whose late leave took one; returns (session id, student id)."""
    ids = (seed_session.id, seed_student.id)
    AttendanceService.request_leave(db_session, *ids, simulation_hours=2)
    assert _stored(db_session, *ids) == ("leave_late", 1, 6)
    return ids


@pytest.fixture
def absent(
    db_session: Session, seed_session: ClassSession, seed_student: Student, seed_pack: TicketPack
) -> Tuple[str, str]:
    """A student with 7 tickets marked absent, which took one; returns (session id, student id)."""
    ids = (seed_session.id, seed_student.id)
    AttendanceService.override_status(db_session, *ids, "absent")
    assert _stored(db_session, *ids) == ("absent", 1, 6)
    return ids


def test_check_in_after_late_leave_takes_no_second_ticket(
    db_session: Session, late_leave: Tuple[str, str], sample_signature: str
) -> None:
    """The ticket the late leave took pays for the class."""
    result = AttendanceService.check_in(db_session, *late_leave, sample_signature)

    assert _stored(db_session, *late_leave) == ("attended", 1, 6)
    assert "簽到成功！剩餘 6 堂" in result["message"]


def test_check_in_after_absence_takes_no_second_ticket(
    db_session: Session, absent: Tuple[str, str], sample_signature: str
) -> None:
    """A student marked absent who then signs in is charged once."""
    AttendanceService.check_in(db_session, *absent, sample_signature)

    assert _stored(db_session, *absent) == ("attended", 1, 6)


def test_late_leave_after_absence_takes_no_second_ticket(
    db_session: Session, absent: Tuple[str, str]
) -> None:
    """The absence already took the ticket a late leave costs."""
    result = AttendanceService.request_leave(db_session, *absent, simulation_hours=2)

    assert _stored(db_session, *absent) == ("leave_late", 1, 6)
    assert result["deducted_count"] == 1


def test_advance_leave_after_absence_refunds_the_ticket(
    db_session: Session, absent: Tuple[str, str]
) -> None:
    """An advance leave is free, so the ticket the absence took goes back."""
    result = AttendanceService.request_leave(db_session, *absent, simulation_hours=48)

    assert _stored(db_session, *absent) == ("leave_advance", 0, 7)
    assert result["deducted_count"] == 0


@pytest.mark.parametrize("prior_status", ["leave_late", "absent"])
def test_already_charged_student_without_tickets_can_check_in(
    db_session: Session,
    seed_session: ClassSession,
    seed_student: Student,
    sample_signature: str,
    prior_status: str,
) -> None:
    """The last ticket was spent on this very class, so an empty pack does not block the check-in."""
    db_session.add(TicketPack(
        id="pack-empty", student_id=seed_student.id, type="single", total_count=1, remaining_count=0,
        purchase_date="2026-08-01", expiry_date="2026-12-15", status="depleted",
    ))
    db_session.add(AttendanceRecord(
        id=f"att-{seed_session.id}-{seed_student.id}", session_id=seed_session.id,
        student_id=seed_student.id, student_name=seed_student.name, status=prior_status,
        deducted_count=1,
    ))
    db_session.commit()

    result = AttendanceService.check_in(
        db_session, seed_session.id, seed_student.id, sample_signature
    )

    assert _stored(db_session, seed_session.id, seed_student.id) == ("attended", 1, 0)
    assert "剩餘 0 堂" in result["message"]


def test_uncharged_student_without_tickets_cannot_check_in(
    db_session: Session, seed_session: ClassSession, seed_student: Student, sample_signature: str
) -> None:
    """Without a ticket taken for this class, an empty balance still blocks the check-in."""
    with pytest.raises(ValueError, match="票卡堂數已用罄"):
        AttendanceService.check_in(db_session, seed_session.id, seed_student.id, sample_signature)
