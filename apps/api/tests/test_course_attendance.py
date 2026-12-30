"""apps/api/tests/test_course_attendance.py
One request returns the attendance of every class of a course.
"""
from typing import List
import pytest
from fastapi.testclient import TestClient
from database import SelectQuery, Session
from models.attendance import AttendanceRecord
from models.course import Course
from models.session import ClassSession
from models.student import Student

RECORD_KEYS = {
    "id", "sessionId", "studentId", "studentName", "status", "signatureDataUrl", "signedAt",
    "deductedCount", "leaveRequestedAt", "leaveReason", "remark", "ticketPackId", "unitPrice",
}
STATUSES = ("attended", "absent", "leave_late", "leave_advance", "registered")
SIGNATURE = "data:image/png;base64,AAAA"


def _add_course(db: Session, course_id: str, session_count: int) -> List[dict]:
    """Adds a course whose classes each hold stu-a and stu-b with varying statuses, the third class
    being cancelled. Rows are inserted latest class first; returns them in the expected order."""
    db.add(Course(id=course_id, title=f"期班 {course_id}"))
    expected = []
    for index in range(session_count):
        session_id = f"{course_id}-s{index}"
        cancelled = index == 2
        # Two classes share each date, so the start time decides between them.
        session = ClassSession(
            id=session_id, date=f"2026-04-{index // 2 + 1:02d}", day_of_week="週三",
            start_time="10:00" if index % 2 == 0 else "19:00", end_time="21:00",
            title=f"第 {index + 1} 堂", venue_name="測試教室", course_id=course_id,
            status="cancelled" if cancelled else "scheduled",
        )
        rows = []
        for offset, student_id in enumerate(("stu-a", "stu-b")):
            status = STATUSES[(index + offset) % len(STATUSES)]
            charged = status in ("attended", "absent", "leave_late") and not cancelled
            rows.append({
                "id": f"att-{session_id}-{student_id}", "session_id": session_id,
                "student_id": student_id, "student_name": f"學員 {student_id}", "status": status,
                "deducted_count": 1 if charged else 0,
                "signature_data_url": SIGNATURE if status == "attended" else None,
            })
        expected.append((session, rows))
    for session, rows in reversed(expected):
        db.add(session)
        db.add_all([AttendanceRecord(**row) for row in reversed(rows)])
    db.commit()
    return [row for _, rows in expected for row in rows]


@pytest.fixture
def ten_sessions(db_session: Session) -> List[dict]:
    """A 10-class course with 20 records, next to another course with its own records."""
    db_session.add_all([
        Student(id=student_id, name=f"學員 {student_id}", registered_at="2026-01-01")
        for student_id in ("stu-a", "stu-b")
    ])
    _add_course(db_session, "course-other", 3)
    return _add_course(db_session, "course-ten", 10)


@pytest.mark.parametrize("mount", ["/api/v1", "/api"])
def test_returns_every_record_of_the_course_in_order(
    staff_client: TestClient, ten_sessions: List[dict], mount: str
) -> None:
    """All 20 rows of the 10 classes, cancelled one included, and none of the other course."""
    resp = staff_client.get(f"{mount}/courses/course-ten/attendance")

    assert resp.status_code == 200
    items = resp.json()
    assert len(items) == 20
    assert all(set(item) == RECORD_KEYS for item in items)
    assert [
        {
            "id": item["id"], "session_id": item["sessionId"], "student_id": item["studentId"],
            "student_name": item["studentName"], "status": item["status"],
            "deducted_count": item["deductedCount"], "signature_data_url": item["signatureDataUrl"],
        }
        for item in items
    ] == ten_sessions
    assert {item["status"] for item in items} == set(STATUSES)


def test_query_count_does_not_grow_with_the_course(
    staff_client: TestClient, ten_sessions: List[dict], monkeypatch: pytest.MonkeyPatch
) -> None:
    """The 3-class and the 10-class course take the same number of queries."""
    tables: List[str] = []
    real_execute = SelectQuery._execute

    def _recording(query: SelectQuery) -> list:
        tables.append(query.model_cls.__tablename__)
        return real_execute(query)

    monkeypatch.setattr(SelectQuery, "_execute", _recording)
    counts = []
    for course_id in ("course-other", "course-ten"):
        tables.clear()
        assert staff_client.get(f"/api/v1/courses/{course_id}/attendance").status_code == 200
        counts.append(sorted(tables))

    assert counts[0] == counts[1] == ["attendance_records", "class_sessions", "users"]


def test_course_without_classes_is_empty_and_unknown_course_is_404(
    staff_client: TestClient, db_session: Session
) -> None:
    """No classes gives an empty list; a course that does not exist gives 404."""
    db_session.add(Course(id="course-empty", title="尚未排課"))
    db_session.commit()

    empty = staff_client.get("/api/v1/courses/course-empty/attendance")
    assert (empty.status_code, empty.json()) == (200, [])
    missing = staff_client.get("/api/v1/courses/no-such-course/attendance")
    assert missing.status_code == 404
    assert "查無此課程" in missing.json()["detail"]
