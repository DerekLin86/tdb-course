"""apps/api/tests/test_refunds.py
Deleting a class or a course gives back the tickets it used, exactly once and within each pack's size.
"""
from typing import Dict, List, Tuple
import pytest
from fastapi.testclient import TestClient
from database import Session
from models.attendance import AttendanceRecord
from models.course import Course
from models.session import ClassSession
from models.student import Student, TicketPack
from services.attendance_service import AttendanceService
from services.ticket_service import TicketService

COURSE_ID = "course-refund"
Balance = Tuple[int, str]


def _add_course(db: Session, session_count: int) -> List[str]:
    """A course with session_count scheduled classes; returns their ids."""
    db.add(Course(id=COURSE_ID, title="退堂測試期班"))
    ids = [f"session-refund-{index}" for index in range(1, session_count + 1)]
    for index, session_id in enumerate(ids, start=1):
        db.add(ClassSession(
            id=session_id, date=f"2026-03-0{index}", day_of_week="週日", start_time="14:00",
            end_time="15:30", title=f"第 {index} 堂", venue_name="測試教室",
            course_id=COURSE_ID, session_index=index,
        ))
    db.commit()
    return ids


def _add_student(db: Session, student_id: str, packs: Dict[str, Tuple[int, int, str]]) -> None:
    """A student with packs given as {id: (remaining, total, expiry_date)}."""
    db.add(Student(id=student_id, name=f"學員 {student_id}", registered_at="2026-01-01"))
    for pack_id, (remaining, total, expiry) in packs.items():
        db.add(TicketPack(
            id=pack_id, student_id=student_id, type="5_class", total_count=total,
            remaining_count=remaining, purchase_date="2026-01-01", expiry_date=expiry,
            status="active" if remaining else "depleted",
        ))
    db.commit()


def _add_attendance(
    db: Session, session_id: str, student_id: str, status: str = "attended", deducted: int = 1
) -> None:
    db.add(AttendanceRecord(
        id=f"att-{session_id}-{student_id}", session_id=session_id, student_id=student_id,
        student_name=f"學員 {student_id}", status=status, deducted_count=deducted,
    ))
    db.commit()


def _balances(db: Session) -> Dict[str, Balance]:
    """Stored balances, read past the session's cached objects."""
    cur = db.engine.get_connection().cursor()
    cur.execute("SELECT id, remaining_count, status FROM ticket_packs")
    return {row["id"]: (row["remaining_count"], row["status"]) for row in cur.fetchall()}


def _count(db: Session, table: str) -> int:
    cur = db.engine.get_connection().cursor()
    return cur.execute(f"SELECT COUNT(*) FROM {table}").fetchone()[0]


def test_delete_session_refunds_every_deducted_student(staff_client: TestClient, db_session: Session) -> None:
    """Attended, absent and late-leave students get a ticket back; others keep their balance."""
    first, second = _add_course(db_session, 2)
    cases = {
        "attended": ("attended", 1, 3),
        "absent": ("absent", 1, 3),
        "late": ("leave_late", 1, 3),
        "advance": ("leave_advance", 0, 2),
        "registered": ("registered", 0, 2),
    }
    for name, (status, deducted, _) in cases.items():
        _add_student(db_session, f"stu-{name}", {f"pack-{name}": (2, 5, "2099-01-01")})
        _add_attendance(db_session, first, f"stu-{name}", status, deducted)

    resp = staff_client.delete(f"/api/v1/sessions/{first}")

    assert resp.status_code == 200
    assert resp.json()["success"] is True
    assert _balances(db_session) == {
        f"pack-{name}": (expected, "active") for name, (_, _, expected) in cases.items()
    }
    assert resp.json()["refundedCount"] == 3
    assert _count(db_session, "attendance_records") == 0
    remaining_session = staff_client.get(f"/api/v1/sessions/{second}").json()
    assert remaining_session["sessionIndex"] == 1


def test_delete_course_refunds_three_classes_across_two_packs(
    staff_client: TestClient, db_session: Session
) -> None:
    """Three used classes fill the usable pack first, then revive the depleted one."""
    session_ids = _add_course(db_session, 3)
    _add_student(db_session, "stu-a", {
        "pack-empty": (0, 5, "2099-01-01"),
        "pack-usable": (4, 5, "2099-02-01"),
    })
    for session_id in session_ids:
        _add_attendance(db_session, session_id, "stu-a")

    resp = staff_client.delete(f"/api/v1/courses/{COURSE_ID}")

    assert resp.status_code == 200
    assert resp.json()["success"] is True
    assert _balances(db_session) == {"pack-empty": (2, "active"), "pack-usable": (5, "active")}
    assert resp.json()["refundedCount"] == 3
    for table in ("courses", "class_sessions", "attendance_records"):
        assert _count(db_session, table) == 0


def test_delete_course_refunds_into_a_depleted_pack(staff_client: TestClient, db_session: Session) -> None:
    """A student whose only pack is used up gets it back as an active pack."""
    session_ids = _add_course(db_session, 3)
    _add_student(db_session, "stu-a", {"pack-empty": (0, 5, "2099-01-01")})
    for session_id in session_ids:
        _add_attendance(db_session, session_id, "stu-a")

    resp = staff_client.delete(f"/api/v1/courses/{COURSE_ID}")

    assert _balances(db_session) == {"pack-empty": (3, "active")}
    assert resp.json()["refundedCount"] == 3


def test_delete_course_does_not_refund_a_cancelled_class_twice(
    staff_client: TestClient, db_session: Session
) -> None:
    """Cancelling refunds one ticket; deleting the course then refunds only the other class."""
    first, second = _add_course(db_session, 2)
    _add_student(db_session, "stu-a", {"pack-a": (1, 5, "2099-01-01")})
    _add_attendance(db_session, first, "stu-a")
    _add_attendance(db_session, second, "stu-a")
    cancelled = staff_client.post(f"/api/v1/sessions/{first}/cancel-threshold", json={})
    assert cancelled.json()["refundedCount"] == 1
    assert _balances(db_session)["pack-a"] == (2, "active")

    resp = staff_client.delete(f"/api/v1/courses/{COURSE_ID}")

    assert _balances(db_session)["pack-a"] == (3, "active")
    assert resp.json()["refundedCount"] == 1


def test_cancelled_class_with_a_leftover_deduction_is_refunded_once(
    staff_client: TestClient, db_session: Session
) -> None:
    """A deduction still on the attendance row was never given back, so deleting the class does."""
    (session_id,) = _add_course(db_session, 1)
    _add_student(db_session, "stu-a", {"pack-a": (1, 5, "2099-01-01")})
    _add_attendance(db_session, session_id, "stu-a")
    session = db_session.get(ClassSession, session_id)
    session.status = "cancelled"
    db_session.commit()

    resp = staff_client.delete(f"/api/v1/sessions/{session_id}")

    assert _balances(db_session)["pack-a"] == (2, "active")
    assert resp.json()["refundedCount"] == 1


def test_bulk_refund_order_and_cap(db_session: Session) -> None:
    """Earliest usable pack first, then latest expiry; no pack exceeds its size."""
    _add_student(db_session, "stu-a", {
        "pack-1": (0, 2, "2099-01-01"),
        "pack-2": (1, 2, "2099-02-01"),
        "pack-3": (1, 3, "2099-03-01"),
    })

    assert TicketService.refund_tickets_bulk(db_session, "stu-a", 4) == 4
    db_session.commit()
    assert _balances(db_session) == {
        "pack-1": (1, "active"), "pack-2": (2, "active"), "pack-3": (3, "active"),
    }

    assert TicketService.refund_tickets_bulk(db_session, "stu-a", 9) == 1
    db_session.commit()
    assert _balances(db_session)["pack-1"] == (2, "active")
    assert TicketService.refund_tickets_bulk(db_session, "stu-without-packs", 2) == 0


def test_deleting_a_cancelled_class_refunds_nothing_more(
    staff_client: TestClient, db_session: Session
) -> None:
    """Cancel, then delete: one ticket back in total."""
    (session_id,) = _add_course(db_session, 1)
    _add_student(db_session, "stu-a", {"pack-a": (1, 5, "2099-01-01")})
    _add_attendance(db_session, session_id, "stu-a")
    cancelled = staff_client.post(f"/api/v1/sessions/{session_id}/cancel-threshold", json={})
    assert cancelled.json()["refundedCount"] == 1

    resp = staff_client.delete(f"/api/v1/sessions/{session_id}")

    assert _balances(db_session)["pack-a"] == (2, "active")
    assert resp.json()["refundedCount"] == 0


@pytest.mark.parametrize("path", ["sessions/session-refund-1", f"courses/{COURSE_ID}"])
def test_failed_delete_changes_nothing(
    staff_client: TestClient, db_session: Session, monkeypatch: pytest.MonkeyPatch, path: str
) -> None:
    """A failure on the second student's refund leaves rows and balances as they were, and the
    failed request's changes do not ride along with the session's next commit."""
    (session_id,) = _add_course(db_session, 1)
    for name in ("a", "b"):
        _add_student(db_session, f"stu-{name}", {f"pack-{name}": (2, 5, "2099-01-01")})
        _add_attendance(db_session, session_id, f"stu-{name}")
    before = _balances(db_session)
    real_refund = TicketService.refund_tickets_bulk

    def _fail_on_second(db: Session, student_id: str, count: int) -> int:
        if student_id == "stu-b":
            raise RuntimeError("simulated failure")
        return real_refund(db, student_id, count)

    with monkeypatch.context() as patched:
        patched.setattr(TicketService, "refund_tickets_bulk", staticmethod(_fail_on_second))
        with pytest.raises(RuntimeError):
            staff_client.delete(f"/api/v1/{path}")
    db_session.commit()

    assert _balances(db_session) == before
    assert _count(db_session, "courses") == 1
    assert _count(db_session, "class_sessions") == 1
    assert _count(db_session, "attendance_records") == 2

    assert staff_client.delete(f"/api/v1/{path}").json()["refundedCount"] == 2


def test_failed_cancellation_rolls_back_and_succeeds_once_on_retry(
    db_session: Session, monkeypatch: pytest.MonkeyPatch
) -> None:
    """Refunding a pack whose stored status is 'expired' must not persist a half-done cancellation."""
    (session_id,) = _add_course(db_session, 1)
    for name in ("a", "b"):
        _add_student(db_session, f"stu-{name}", {f"pack-{name}": (2, 5, "2099-01-01")})
        _add_attendance(db_session, session_id, f"stu-{name}")
        db_session.get(TicketPack, f"pack-{name}").status = "expired"
    db_session.commit()
    real_refund = TicketService.refund_ticket
    calls: List[str] = []

    def _fail_on_second(db: Session, student_id: str, count: int = 1, commit: bool = True) -> TicketPack:
        calls.append(student_id)
        if len(calls) == 2:
            raise RuntimeError("simulated failure")
        return real_refund(db, student_id, count=count, commit=commit)

    with monkeypatch.context() as patched:
        patched.setattr(TicketService, "refund_ticket", staticmethod(_fail_on_second))
        with pytest.raises(RuntimeError):
            AttendanceService.cancel_session_due_to_threshold(db_session, session_id)

    stored = db_session.query(ClassSession).filter(ClassSession.id == session_id).first()
    assert stored is not None and stored.status == "scheduled"
    assert {remaining for remaining, _ in _balances(db_session).values()} == {2}
    records = db_session.query(AttendanceRecord).all()
    assert [record.deducted_count for record in records] == [1, 1]

    result = AttendanceService.cancel_session_due_to_threshold(db_session, session_id)
    assert result["refunded_count"] == 2
    assert _balances(db_session) == {"pack-a": (3, "active"), "pack-b": (3, "active")}
    with pytest.raises(ValueError, match="已處於取消狀態"):
        AttendanceService.cancel_session_due_to_threshold(db_session, session_id)
