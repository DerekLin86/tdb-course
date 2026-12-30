"""apps/api/tests/test_session_student_removal.py
Taking a student off one class: what may be removed, what stays untouched, and that enrolling the
student again does not bring the removed record back.
"""
import sqlite3
from typing import Any, Callable, Dict, List, Optional
import pytest
from fastapi.testclient import TestClient
from database import Session
from models.course import Course
from models.student import Student
from models.user import User
from services.auth_service import AuthService
from tests.builders import add_attendance, add_pack, add_session, enroll

COURSE_URL = "/api/v1/courses/course-1"
ENDED, REMOVED_FROM, OTHER = "ses-ended", "ses-1", "ses-2"
CHARGED_MESSAGE = "該學員本堂已有出勤或扣堂紀錄，請先改回「待簽到」再移出"
CANCELLED_MESSAGE = "本堂已停課，出勤紀錄予以保留，無法移出"


@pytest.fixture(autouse=True)
def _studio(db_session: Session, set_taipei_time: Callable[[str], None]) -> None:
    """course-1 has an ended class and two upcoming ones; stu-a is enrolled and on both of those."""
    set_taipei_time("2026-09-15 12:00")
    db_session.add(Course(id="course-1", title="測試期班"))
    add_session(db_session, ENDED, "2026-09-12", course_id="course-1")
    add_session(db_session, REMOVED_FROM, "2026-09-19", course_id="course-1")
    add_session(db_session, OTHER, "2026-09-26", course_id="course-1")
    db_session.add_all([
        Student(id="stu-a", name="學員甲", phone="0900-000-001", registered_at="2026-01-01"),
        Student(id="stu-b", name="學員乙", phone="0900-000-002", registered_at="2026-01-01"),
    ])
    enroll(db_session, "course-1", ["stu-a"])
    add_attendance(db_session, REMOVED_FROM, "stu-a", "registered")
    add_attendance(db_session, OTHER, "stu-a", "registered")
    add_pack(db_session, "pack-a", "stu-a")
    db_session.commit()


def _url(session_id: str = REMOVED_FROM, student_id: str = "stu-a") -> str:
    return f"/api/v1/sessions/{session_id}/attendance/{student_id}"


def _rows(db: Session, sql: str) -> List[tuple]:
    return [tuple(row) for row in db.engine.get_connection().execute(sql).fetchall()]


def _execute(db: Session, sql: str) -> None:
    """Changes stored rows without touching the session's cached instances."""
    conn = db.engine.get_connection()
    conn.execute(sql)
    conn.commit()


def _sessions_of(db: Session, student_id: str) -> List[str]:
    """The classes the student is stored on."""
    rows = _rows(
        db, f"SELECT session_id FROM attendance_records WHERE student_id = '{student_id}' ORDER BY 1"
    )
    return [row[0] for row in rows]


def _set_status(client: TestClient, status: str) -> None:
    assert client.put(_url(), json={"status": status}).status_code == 200


ENROLL_REQUESTS = [
    # path below the course, body for the student with this id and phone
    ("students", lambda student_id, phone: {"studentId": student_id}),
    ("students/batch", lambda student_id, phone: {"studentIds": [student_id]}),
    ("students/batch-import", lambda student_id, phone: {"students": [{"name": "學員", "phone": phone}]}),
]
every_enrollment_endpoint = pytest.mark.parametrize(
    "path, body", ENROLL_REQUESTS, ids=["single", "batch", "import"]
)


@pytest.mark.parametrize("status", ["registered", "leave_advance"])
def test_uncharged_record_is_removed_from_this_class_only(
    staff_client: TestClient, db_session: Session, status: str
) -> None:
    """The enrollment, the other class and the pack are the same afterwards."""
    _set_status(staff_client, status)
    others = [
        "SELECT * FROM course_enrollments", "SELECT * FROM ticket_packs",
        f"SELECT * FROM attendance_records WHERE session_id = '{OTHER}'",
    ]
    before = [_rows(db_session, sql) for sql in others]

    resp = staff_client.delete(_url())

    assert resp.status_code == 200
    assert set(resp.json()) == {"success", "message"}
    assert resp.json()["success"] is True
    assert staff_client.get(f"/api/v1/sessions/{REMOVED_FROM}/attendance").json() == []
    assert [_rows(db_session, sql) for sql in others] == before


@pytest.mark.parametrize("status", ["attended", "leave_late", "absent"])
def test_charged_record_is_kept_until_it_is_set_back(
    staff_client: TestClient, db_session: Session, status: str
) -> None:
    """The refusal changes nothing; setting the record back returns the ticket and allows removal."""
    _set_status(staff_client, status)
    before = _rows(db_session, "SELECT * FROM attendance_records ORDER BY id")

    resp = staff_client.delete(_url())
    db_session.commit()

    assert (resp.status_code, resp.json()["detail"]) == (400, CHARGED_MESSAGE)
    assert _rows(db_session, "SELECT * FROM attendance_records ORDER BY id") == before
    assert _rows(db_session, "SELECT remaining_count FROM ticket_packs") == [(9,)]

    _set_status(staff_client, "registered")
    assert staff_client.delete(_url()).status_code == 200
    assert _sessions_of(db_session, "stu-a") == [OTHER]
    assert _rows(db_session, "SELECT remaining_count FROM ticket_packs") == [(10,)]


@pytest.mark.parametrize(
    "changes", ["status = 'attended'", "status = 'registered', deducted_count = 1"],
    ids=["attended-without-ticket", "registered-with-ticket"],
)
def test_status_and_deduction_are_both_checked(
    staff_client: TestClient, db_session: Session, changes: str
) -> None:
    """Either one alone keeps the record."""
    _execute(db_session, f"UPDATE attendance_records SET {changes} WHERE session_id = '{REMOVED_FROM}'")

    resp = staff_client.delete(_url())

    assert (resp.status_code, resp.json()["detail"]) == (400, CHARGED_MESSAGE)
    assert _sessions_of(db_session, "stu-a") == [REMOVED_FROM, OTHER]


def test_missing_class_or_record_is_404(staff_client: TestClient) -> None:
    """Removing twice finds no record the second time."""
    assert staff_client.delete(_url(session_id="no-such-session")).status_code == 404
    assert staff_client.delete(_url(student_id="stu-b")).status_code == 404
    assert staff_client.delete(_url()).status_code == 200
    assert staff_client.delete(_url()).status_code == 404


@pytest.mark.parametrize("role", ["teacher", "admin"])
def test_teachers_and_admins_can_remove(client: TestClient, db_session: Session, role: str) -> None:
    user = User(id=f"usr-{role}-removal", display_name="測試帳號", role=role, is_linked=1)
    db_session.add(user)
    db_session.commit()
    headers = {"Authorization": f"Bearer {AuthService.create_access_token(user)}"}

    assert client.delete(_url(), headers=headers).status_code == 200


def test_record_left_by_a_deleted_student_can_be_removed(
    staff_client: TestClient, db_session: Session
) -> None:
    """The student row is not needed."""
    add_attendance(db_session, REMOVED_FROM, "stu-gone", "leave_advance")
    db_session.commit()

    assert staff_client.delete(_url(student_id="stu-gone")).status_code == 200
    assert _sessions_of(db_session, "stu-gone") == []


def test_cancelled_class_keeps_attendance_but_releases_reservations(
    staff_client: TestClient, db_session: Session
) -> None:
    """Attendance of a cancelled class cannot be set back, so the refusal says that it is kept."""
    add_attendance(db_session, REMOVED_FROM, "stu-b", "registered")
    db_session.commit()
    _set_status(staff_client, "attended")
    cancelled = staff_client.post(f"/api/v1/sessions/{REMOVED_FROM}/cancel-threshold", json={})
    assert cancelled.status_code == 200

    refused = staff_client.delete(_url())

    assert (refused.status_code, refused.json()["detail"]) == (400, CANCELLED_MESSAGE)
    assert _sessions_of(db_session, "stu-a") == [REMOVED_FROM, OTHER]
    assert staff_client.delete(_url(student_id="stu-b")).status_code == 200
    assert _sessions_of(db_session, "stu-b") == []


@pytest.mark.parametrize(
    "change, status, stored",
    [
        ("DELETE FROM attendance_records", 404, []),
        ("UPDATE attendance_records SET status = 'attended', deducted_count = 1", 400, [("attended", 1)]),
    ],
    ids=["deleted", "attended"],
)
def test_record_changed_after_load_is_read_again(
    staff_client: TestClient, db_session: Session, change: str, status: int, stored: List[tuple]
) -> None:
    """The cached record still says 'registered'; neither the check nor a later commit uses it."""
    _execute(db_session, f"{change} WHERE session_id = '{REMOVED_FROM}'")

    resp = staff_client.delete(_url())
    db_session.commit()

    assert resp.status_code == status
    assert _rows(
        db_session,
        f"SELECT status, deducted_count FROM attendance_records WHERE session_id = '{REMOVED_FROM}'",
    ) == stored


def test_failed_delete_is_rolled_back(staff_client: TestClient, db_session: Session) -> None:
    """The record stays, no transaction is left open, and a later commit does not delete it."""
    conn = db_session.engine.get_connection()
    _execute(
        db_session,
        "CREATE TRIGGER refuse_delete BEFORE DELETE ON attendance_records "
        "BEGIN SELECT RAISE(ABORT, 'delete failed'); END",
    )

    with pytest.raises(sqlite3.IntegrityError):
        staff_client.delete(_url())

    assert conn.in_transaction is False
    _execute(db_session, "DROP TRIGGER refuse_delete")
    db_session.commit()
    assert _sessions_of(db_session, "stu-a") == [REMOVED_FROM, OTHER]


@every_enrollment_endpoint
def test_enrolling_again_does_not_restore_a_removed_record(
    staff_client: TestClient, db_session: Session, path: str, body: Callable[[str, str], Dict[str, Any]]
) -> None:
    """The enrollment is still active, so no roster changes."""
    assert staff_client.delete(_url()).status_code == 200

    resp = staff_client.post(f"{COURSE_URL}/{path}", json=body("stu-a", "0900-000-001"))

    assert resp.status_code == 201
    assert _sessions_of(db_session, "stu-a") == [OTHER]


@every_enrollment_endpoint
@pytest.mark.parametrize("former", ["removed", "dropped"])
def test_joining_the_course_again_restores_the_upcoming_classes(
    staff_client: TestClient, db_session: Session, path: str,
    body: Callable[[str, str], Dict[str, Any]], former: str,
) -> None:
    """After leaving the course, by removal or by status, enrolling counts as a new start. The
    ended class stays as it was."""
    assert staff_client.delete(_url()).status_code == 200
    if former == "removed":
        assert staff_client.delete(f"{COURSE_URL}/students/stu-a").status_code == 200
    else:
        _execute(db_session, "UPDATE course_enrollments SET status = 'dropped'")

    resp = staff_client.post(f"{COURSE_URL}/{path}", json=body("stu-a", "0900-000-001"))

    assert resp.status_code == 201
    assert _rows(db_session, "SELECT status FROM course_enrollments") == [("active",)]
    assert _sessions_of(db_session, "stu-a") == [REMOVED_FROM, OTHER]


def _fail_roster_rows_of(db: Session, student_id: str) -> None:
    """Makes the second upcoming class refuse this student's record."""
    _execute(
        db,
        "CREATE TRIGGER fail_roster_insert BEFORE INSERT ON attendance_records "
        f"WHEN NEW.student_id = '{student_id}' AND NEW.session_id = '{OTHER}' "
        "BEGIN SELECT RAISE(ABORT, 'roster write failed'); END",
    )


@every_enrollment_endpoint
@pytest.mark.parametrize("former", [None, "dropped"], ids=["new", "reactivated"])
def test_enrollment_and_roster_are_saved_together(
    staff_client: TestClient, db_session: Session, path: str,
    body: Callable[[str, str], Dict[str, Any]], former: Optional[str],
) -> None:
    """A failing roster row leaves no active enrollment, and the retry stores both."""
    if former:
        enroll(db_session, "course-1", ["stu-b"], status=former)
        db_session.commit()
    active = "SELECT COUNT(*) FROM course_enrollments WHERE student_id = 'stu-b' AND status = 'active'"
    _fail_roster_rows_of(db_session, "stu-b")

    with pytest.raises(sqlite3.IntegrityError):
        staff_client.post(f"{COURSE_URL}/{path}", json=body("stu-b", "0900-000-002"))

    assert db_session.engine.get_connection().in_transaction is False
    assert _rows(db_session, active) == [(0,)]
    assert _sessions_of(db_session, "stu-b") == []

    _execute(db_session, "DROP TRIGGER fail_roster_insert")
    resp = staff_client.post(f"{COURSE_URL}/{path}", json=body("stu-b", "0900-000-002"))
    assert resp.status_code == 201
    assert _rows(db_session, active) == [(1,)]
    assert _sessions_of(db_session, "stu-b") == [REMOVED_FROM, OTHER]


@pytest.mark.parametrize("path", ["students/batch", "students/batch-import"])
def test_one_failing_student_leaves_the_earlier_ones_complete(
    staff_client: TestClient, db_session: Session, path: str
) -> None:
    """The student before the failure keeps enrollment and roster; a retry adds the failed one."""
    db_session.add(Student(id="stu-c", name="學員丙", phone="0900-000-003", registered_at="2026-01-01"))
    db_session.commit()
    body = {
        "students/batch": {"studentIds": ["stu-b", "stu-c"]},
        "students/batch-import": {"students": [
            {"name": "學員乙", "phone": "0900-000-002"}, {"name": "學員丙", "phone": "0900-000-003"},
        ]},
    }[path]
    _fail_roster_rows_of(db_session, "stu-c")
    enrolled = "SELECT student_id FROM course_enrollments WHERE status = 'active' ORDER BY 1"

    with pytest.raises(sqlite3.IntegrityError):
        staff_client.post(f"{COURSE_URL}/{path}", json=body)

    assert _rows(db_session, enrolled) == [("stu-a",), ("stu-b",)]
    assert _sessions_of(db_session, "stu-b") == [REMOVED_FROM, OTHER]
    assert _sessions_of(db_session, "stu-c") == []

    _execute(db_session, "DROP TRIGGER fail_roster_insert")
    resp = staff_client.post(f"{COURSE_URL}/{path}", json=body)
    assert (resp.status_code, resp.json()["enrolledCount"]) == (201, 1)
    assert _sessions_of(db_session, "stu-b") == _sessions_of(db_session, "stu-c") == [REMOVED_FROM, OTHER]


def test_removed_student_no_longer_counts_in_the_financials(
    staff_client: TestClient, db_session: Session
) -> None:
    """Expected attendees and estimated revenue drop although the enrollment is still active."""
    add_attendance(db_session, REMOVED_FROM, "stu-b", "registered")
    db_session.commit()
    url = f"/api/v1/sessions/{REMOVED_FROM}/financials"
    before = staff_client.get(url).json()
    assert (before["expectedAttendees"], before["effectiveRevenue"]) == (2, 500 + 600)

    assert staff_client.delete(_url()).status_code == 200

    after = staff_client.get(url).json()
    assert (after["expectedAttendees"], after["effectiveRevenue"]) == (1, 600)
