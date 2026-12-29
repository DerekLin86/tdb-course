"""apps/api/tests/test_student_records.py
What a student sees of their own record: no staff notes, and a class history without signatures,
remarks, costs or other students.
"""
from typing import Dict
import pytest
from fastapi.testclient import TestClient
from database import Session
from models.attendance import AttendanceRecord
from models.session import ClassSession
from models.student import Student
from models.user import User
from services.auth_service import AuthService

HISTORY_KEYS = {
    "id", "sessionId", "status", "signedAt", "deductedCount", "leaveRequestedAt",
    "sessionDate", "sessionStartTime", "sessionTitle", "courseId",
}


@pytest.fixture
def own_headers(db_session: Session) -> Dict[str, str]:
    """A login linked to stu-own, whose record carries staff notes."""
    db_session.add(Student(id="stu-own", name="本人", notes="教師備註", registered_at="2026-01-01"))
    db_session.add(Student(id="stu-other", name="他人", registered_at="2026-01-01"))
    user = User(id="usr-s", display_name="學員", role="student", is_linked=1, student_id="stu-own")
    db_session.add(user)
    db_session.commit()
    return {"Authorization": f"Bearer {AuthService.create_access_token(user)}"}


def _add_class(db: Session, session_id: str, day: str, start: str, student_id: str, **record: object) -> None:
    """One class and one student's attendance row for it."""
    db.add(ClassSession(
        id=session_id, date=day, day_of_week="週日", start_time=start, end_time="21:00",
        title=f"課堂 {session_id}", venue_name="測試教室", course_id=record.pop("course_id", None),
    ))
    db.add(AttendanceRecord(
        id=f"att-{session_id}-{student_id}", session_id=session_id, student_id=student_id,
        student_name="測試", **record,
    ))
    db.commit()


def test_student_does_not_see_notes_and_reading_does_not_erase_them(
    client: TestClient, staff_client: TestClient, db_session: Session, own_headers: Dict[str, str]
) -> None:
    """Notes are null for the student only; the stored notes survive a later commit."""
    own = client.get("/api/v1/students/stu-own", headers=own_headers)
    assert own.status_code == 200
    assert own.json()["name"] == "本人"
    assert own.json()["notes"] is None
    db_session.commit()

    stored = db_session.engine.get_connection().execute("SELECT notes FROM students WHERE id = 'stu-own'")
    assert stored.fetchone()[0] == "教師備註"
    assert staff_client.get("/api/v1/students/stu-own").json()["notes"] == "教師備註"


def test_student_cannot_clear_their_own_notes(
    client: TestClient, db_session: Session, own_headers: Dict[str, str]
) -> None:
    """A student's update is refused with 403 and the stored notes stay."""
    resp = client.put("/api/v1/students/stu-own", json={"notes": None}, headers=own_headers)
    assert resp.status_code == 403
    db_session.commit()

    stored = db_session.engine.get_connection().execute("SELECT notes FROM students WHERE id = 'stu-own'")
    assert stored.fetchone()[0] == "教師備註"


def test_history_is_newest_first_with_exactly_the_agreed_fields(
    client: TestClient, staff_client: TestClient, db_session: Session, own_headers: Dict[str, str]
) -> None:
    """Sorted by class date and start time; only the caller's rows, without private fields."""
    _add_class(
        db_session, "s-old", "2026-03-01", "19:00", "stu-own", status="attended", deducted_count=1,
        signed_at="18:55:00", signature_data_url="data:image/png;base64,AAAA", remark="內部備註",
        course_id="course-1",
    )
    _add_class(db_session, "s-late", "2026-03-08", "19:00", "stu-own", status="registered")
    _add_class(
        db_session, "s-early", "2026-03-08", "10:00", "stu-own", status="leave_advance",
        leave_requested_at="2026-03-01T09:00:00", leave_reason="私人原因",
    )
    _add_class(db_session, "s-other", "2026-03-09", "10:00", "stu-other", status="attended")

    resp = client.get("/api/v1/students/stu-own/attendance", headers=own_headers)

    assert resp.status_code == 200
    assert resp.headers["cache-control"] == "no-store"
    items = resp.json()
    assert [item["sessionId"] for item in items] == ["s-late", "s-early", "s-old"]
    assert all(set(item) == HISTORY_KEYS for item in items)
    assert items[2] == {
        "id": "att-s-old-stu-own", "sessionId": "s-old", "status": "attended",
        "signedAt": "18:55:00", "deductedCount": 1, "leaveRequestedAt": None,
        "sessionDate": "2026-03-01", "sessionStartTime": "19:00", "sessionTitle": "課堂 s-old",
        "courseId": "course-1",
    }
    assert items[1]["leaveRequestedAt"] == "2026-03-01T09:00:00"
    assert items[1]["courseId"] is None
    assert staff_client.get("/api/v1/students/stu-own/attendance").json() == items


def test_history_omits_records_without_a_class_and_may_be_empty(
    client: TestClient, staff_client: TestClient, db_session: Session, own_headers: Dict[str, str]
) -> None:
    """An attendance row whose class is gone is left out."""
    db_session.add(AttendanceRecord(
        id="att-gone", session_id="s-gone", student_id="stu-own", student_name="本人", status="attended",
    ))
    db_session.commit()

    assert client.get("/api/v1/students/stu-own/attendance", headers=own_headers).json() == []
    assert staff_client.get("/api/v1/students/no-such-student/attendance").status_code == 404
