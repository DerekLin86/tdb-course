"""apps/api/tests/test_ticket_attribution.py
Which pack a class was paid with is stored with the attendance record, and who is on a class's
roster after enrolling, a make-up entry or deleting the student.
"""
from pathlib import Path
import sqlite3
from typing import Any, Callable, Dict, List, Optional, Tuple
import pytest
from fastapi.testclient import TestClient
from database import Base, Session, create_engine, reconcile_student_ticket_packs
from models.course import Course
from models.user import User
from routers.students import delete_student
from services.attendance_service import AttendanceService
from services.auth_service import AuthService
from tests.builders import add_attendance, add_pack, add_session, add_students, enroll

DAY = "2026-09-19"
IDS = ("ses", "stu-a")
SIGNATURE = "data:image/png;base64," + "A" * 80


def _rows(db: Session, sql: str) -> List[tuple]:
    """Stored rows, read past cached objects."""
    return [tuple(row) for row in db.engine.get_connection().execute(sql).fetchall()]


def _record(db: Session) -> Tuple[str, int, Optional[str]]:
    rows = _rows(db, "SELECT status, deducted_count, ticket_pack_id FROM attendance_records")
    assert len(rows) == 1
    return rows[0]


@pytest.fixture
def two_packs(db_session: Session) -> Session:
    """stu-a with one ticket on pack-1, which is used first, and ten on pack-2."""
    add_students(db_session, "stu-a")
    add_session(db_session, "ses", DAY)
    add_pack(
        db_session, "pack-1", "stu-a", type="single", total_count=1, remaining_count=1,
        expiry_date="2098-01-01",
    )
    add_pack(db_session, "pack-2", "stu-a")
    db_session.commit()
    return db_session


def _check_in(db: Session) -> Any:
    return AttendanceService.check_in(db, *IDS, SIGNATURE)


def _leave(db: Session, hours: float) -> Any:
    return AttendanceService.request_leave(db, *IDS, simulation_hours=hours)


def _override(db: Session, status: str) -> Any:
    return AttendanceService.override_status(db, *IDS, status)


@pytest.mark.parametrize("with_reservation", [False, True], ids=["new-record", "reservation"])
@pytest.mark.parametrize(
    "charge, status",
    [
        (_check_in, "attended"),
        (lambda db: _leave(db, 2), "leave_late"),
        (lambda db: _override(db, "absent"), "absent"),
    ],
    ids=["check-in", "late-leave", "override"],
)
def test_a_charge_records_the_pack_it_used(
    two_packs: Session, with_reservation: bool, charge: Callable[[Session], Any], status: str
) -> None:
    """The pack is stored whether or not the record existed before."""
    if with_reservation:
        add_attendance(two_packs, *IDS, "registered")
        two_packs.commit()

    charge(two_packs)

    assert _record(two_packs) == (status, 1, "pack-1")


@pytest.mark.parametrize(
    "change, status",
    [
        (_check_in, "attended"),
        (lambda db: _leave(db, 2), "leave_late"),
        (lambda db: _override(db, "leave_late"), "leave_late"),
    ],
    ids=["check-in", "late-leave", "override"],
)
def test_a_change_without_a_new_charge_keeps_the_pack(
    two_packs: Session, change: Callable[[Session], Any], status: str
) -> None:
    """pack-1 is empty by then, so charging again would name pack-2."""
    _override(two_packs, "absent")

    change(two_packs)

    assert _record(two_packs) == (status, 1, "pack-1")
    assert _rows(two_packs, "SELECT SUM(remaining_count) FROM ticket_packs") == [(10,)]


@pytest.mark.parametrize(
    "charged_as, refund, status",
    [
        ("leave_late", lambda db: AttendanceService.cancel_leave(db, *IDS), "registered"),
        ("absent", lambda db: _leave(db, 48), "leave_advance"),
        ("attended", lambda db: _override(db, "registered"), "registered"),
        (
            "attended",
            lambda db: AttendanceService.cancel_session_due_to_threshold(db, "ses"), "attended",
        ),
    ],
    ids=["cancel-leave", "advance-leave", "override", "cancel-class"],
)
def test_a_refund_clears_the_pack(
    two_packs: Session, charged_as: str, refund: Callable[[Session], Any], status: str
) -> None:
    """A record that costs nothing names no pack."""
    _override(two_packs, charged_as)
    assert _record(two_packs) == (charged_as, 1, "pack-1")

    refund(two_packs)

    assert _record(two_packs) == (status, 0, None)


def test_reconciliation_clears_the_pack_of_uncharged_records(db_session: Session) -> None:
    """Reservations, advance leaves and cancelled classes lose it; a charged record keeps it."""
    add_students(db_session, "stu-a")
    add_pack(db_session, "pack-a", "stu-a", remaining_count=9)
    cases = [
        ("ses-1", "scheduled", "registered"), ("ses-2", "scheduled", "leave_advance"),
        ("ses-3", "cancelled", "attended"), ("ses-4", "scheduled", "attended"),
    ]
    for session_id, session_status, status in cases:
        add_session(db_session, session_id, DAY, status=session_status)
        add_attendance(
            db_session, session_id, "stu-a", status, deducted_count=1, ticket_pack_id="pack-a"
        )
    db_session.commit()

    reconcile_student_ticket_packs(db_session.engine)

    assert _rows(
        db_session,
        "SELECT session_id, deducted_count, ticket_pack_id FROM attendance_records ORDER BY session_id",
    ) == [("ses-1", 0, None), ("ses-2", 0, None), ("ses-3", 0, None), ("ses-4", 1, "pack-a")]


def test_an_older_database_gains_the_column_and_keeps_its_rows(tmp_path: Path) -> None:
    """Existing attendance rows are unchanged and name no pack; a second start changes nothing."""
    engine = create_engine(f"sqlite:///{tmp_path / 'old.db'}")
    try:
        conn = engine.get_connection()
        conn.execute(
            "CREATE TABLE attendance_records (id TEXT PRIMARY KEY, session_id TEXT NOT NULL, "
            "student_id TEXT NOT NULL, student_name TEXT NOT NULL, status TEXT NOT NULL, "
            "signature_data_url TEXT, signed_at TEXT, deducted_count INTEGER NOT NULL DEFAULT 0, "
            "leave_requested_at TEXT, leave_reason TEXT, remark TEXT, created_at TEXT NOT NULL, "
            "updated_at TEXT NOT NULL)"
        )
        conn.execute(
            "INSERT INTO attendance_records VALUES ('att-1', 'ses', 'stu-a', '學員', 'attended', "
            "'data:image/png;base64,AAAA', '13:55:00', 1, NULL, NULL, '備註', '2026-01-01', '2026-01-02')"
        )
        conn.commit()
        before = dict(conn.execute("SELECT * FROM attendance_records").fetchone())

        for _ in range(2):
            Base.metadata.create_all(bind=engine)
            after = dict(conn.execute("SELECT * FROM attendance_records").fetchone())
            assert after == {**before, "ticket_pack_id": None}
    finally:
        engine.close_all()


@pytest.mark.parametrize(
    "path, body",
    [
        ("students", {"studentId": "stu-a"}),
        ("students/batch", {"studentIds": ["stu-a"]}),
        ("students/batch-import", {"students": [{"name": "新生", "phone": "0900-000-101"}]}),
    ],
    ids=["single", "batch", "import"],
)
def test_enrolling_adds_the_student_to_classes_that_have_not_ended(
    staff_client: TestClient, db_session: Session, set_taipei_time: Callable[[str], None],
    path: str, body: Dict[str, Any],
) -> None:
    """At 15:00 the class ending 15:30 is included; one ending 15:00 and a completed one are not."""
    set_taipei_time(f"{DAY} 15:00")
    add_students(db_session, "stu-a")
    db_session.add(Course(id="course-1", title="甲"))
    add_session(db_session, "ses-ended", DAY, end_time="15:00", course_id="course-1")
    add_session(db_session, "ses-completed", "2026-09-26", status="completed", course_id="course-1")
    add_session(db_session, "ses-running", DAY, course_id="course-1")
    add_session(db_session, "ses-next", "2026-09-26", course_id="course-1")
    db_session.commit()

    assert staff_client.post(f"/api/v1/courses/course-1/{path}", json=body).status_code == 201

    assert _rows(
        db_session, "SELECT session_id, status FROM attendance_records ORDER BY session_id"
    ) == [("ses-next", "registered"), ("ses-running", "registered")]


def test_a_class_created_in_the_past_still_gets_its_roster(
    staff_client: TestClient, db_session: Session, set_taipei_time: Callable[[str], None]
) -> None:
    """Its students can then be signed in; until they are, nobody is billed."""
    set_taipei_time("2026-10-01 12:00")
    add_students(db_session, "stu-a")
    db_session.add(Course(id="course-1", title="甲"))
    enroll(db_session, "course-1", ["stu-a"])
    db_session.commit()
    body = {
        "id": "ses", "date": DAY, "dayOfWeek": "週六", "startTime": "14:00", "endTime": "15:30",
        "title": "補建課堂", "venueName": "測試教室", "courseId": "course-1",
    }

    assert staff_client.post("/api/v1/sessions", json=body).status_code == 201

    assert _record(db_session) == ("registered", 0, None)
    assert staff_client.get("/api/v1/sessions/ses/financials").json()["effectiveRevenue"] == 0


def _add_student_with_history(db: Session) -> None:
    """stu-a: one record of every status, two enrollments and a pack; stu-b shares each class."""
    add_students(db, "stu-a", "stu-b")
    db.add_all([Course(id="course-1", title="甲"), Course(id="course-2", title="乙")])
    enroll(db, "course-1", ["stu-a", "stu-b"])
    enroll(db, "course-2", ["stu-a"], status="dropped")
    add_pack(db, "pack-a", "stu-a", remaining_count=7)
    for status in ("attended", "leave_late", "absent", "leave_advance", "registered"):
        add_session(db, f"ses-{status}", DAY, course_id="course-1")
        charged = status in ("attended", "leave_late", "absent")
        add_attendance(
            db, f"ses-{status}", "stu-a", status, ticket_pack_id="pack-a" if charged else None
        )
        add_attendance(db, f"ses-{status}", "stu-b", "registered")
    db.commit()


def test_deleting_a_student_keeps_history_packs_and_revenue(
    staff_client: TestClient, db_session: Session
) -> None:
    """Enrollments and reservations go, for this student only."""
    _add_student_with_history(db_session)
    session_ids = [row[0] for row in _rows(db_session, "SELECT id FROM class_sessions")]

    def _revenue() -> Dict[str, int]:
        return {
            session_id: staff_client.get(f"/api/v1/sessions/{session_id}/financials").json()[
                "effectiveRevenue"
            ]
            for session_id in session_ids
        }

    before = _revenue()
    assert before["ses-attended"] == before["ses-leave_late"] == before["ses-absent"] == 500

    assert staff_client.delete("/api/v1/students/stu-a").status_code == 200

    assert _rows(db_session, "SELECT id FROM students") == [("stu-b",)]
    assert _rows(db_session, "SELECT student_id FROM course_enrollments") == [("stu-b",)]
    assert _rows(
        db_session,
        "SELECT status, ticket_pack_id FROM attendance_records WHERE student_id = 'stu-a' ORDER BY status",
    ) == [("absent", "pack-a"), ("attended", "pack-a"), ("leave_advance", None), ("leave_late", "pack-a")]
    assert _rows(
        db_session, "SELECT COUNT(*) FROM attendance_records WHERE student_id = 'stu-b'"
    ) == [(5,)]
    assert _rows(db_session, "SELECT remaining_count FROM ticket_packs") == [(7,)]
    assert _revenue() == before


def test_a_failed_student_deletion_changes_nothing(db_session: Session) -> None:
    """The student row is refused last, after the enrollments and reservations were deleted."""
    _add_student_with_history(db_session)
    conn = db_session.engine.get_connection()
    conn.execute(
        "CREATE TRIGGER refuse_student_delete BEFORE DELETE ON students "
        "BEGIN SELECT RAISE(ABORT, 'student delete refused'); END"
    )
    conn.commit()
    before = list(conn.iterdump())

    with pytest.raises(sqlite3.DatabaseError, match="student delete refused"):
        delete_student("stu-a", db=db_session)

    assert conn.in_transaction is False
    assert list(conn.iterdump()) == before
    db_session.commit()
    assert list(conn.iterdump()) == before


@pytest.fixture
def make_up(two_packs: Session, set_taipei_time: Callable[[str], None]) -> Session:
    """`two_packs` with the class in a course that stu-a is not enrolled in, after it ended."""
    two_packs.add(Course(id="course-1", title="甲"))
    two_packs.commit()
    two_packs.engine.get_connection().execute("UPDATE class_sessions SET course_id = 'course-1'")
    two_packs.engine.get_connection().commit()
    set_taipei_time("2026-10-01 12:00")
    return two_packs


def _headers(db: Session, role: str) -> Dict[str, str]:
    user = User(id=f"usr-{role}", display_name="測試", role=role, is_linked=1, student_id=None)
    if role == "student":
        user.student_id = "stu-a"
    db.add(user)
    db.commit()
    return {"Authorization": f"Bearer {AuthService.create_access_token(user)}"}


MAKE_UP_URL = "/api/v1/sessions/ses/attendance/stu-a"


@pytest.mark.parametrize("role", ["teacher", "admin"])
def test_make_up_for_an_ended_class_charges_one_ticket_once(
    client: TestClient, make_up: Session, role: str
) -> None:
    """The student joins that class only, is billed, and repeating the request charges nothing."""
    headers = _headers(make_up, role)
    for _ in range(2):
        resp = client.put(MAKE_UP_URL, json={"status": "attended"}, headers=headers)
        assert resp.status_code == 200
        assert (resp.json()["ticketPackId"], resp.json()["unitPrice"]) == ("pack-1", 5000)

    assert _record(make_up) == ("attended", 1, "pack-1")
    assert _rows(make_up, "SELECT SUM(remaining_count) FROM ticket_packs") == [(10,)]
    assert _rows(make_up, "SELECT COUNT(*) FROM course_enrollments") == [(0,)]
    financials = client.get("/api/v1/sessions/ses/financials", headers=headers).json()
    assert financials["effectiveRevenue"] == 5000


@pytest.mark.parametrize("role, status", [("student", 403), (None, 401)], ids=["student", "anonymous"])
def test_make_up_is_refused_without_a_staff_account(
    client: TestClient, make_up: Session, role: Optional[str], status: int
) -> None:
    """Nothing is stored or charged."""
    headers = _headers(make_up, role) if role else {}

    assert client.put(MAKE_UP_URL, json={"status": "attended"}, headers=headers).status_code == status

    assert _rows(make_up, "SELECT COUNT(*) FROM attendance_records") == [(0,)]
    assert _rows(make_up, "SELECT SUM(remaining_count) FROM ticket_packs") == [(11,)]


def test_make_up_without_tickets_is_refused(staff_client: TestClient, make_up: Session) -> None:
    """The reason is returned and no record is stored."""
    conn = make_up.engine.get_connection()
    conn.execute("UPDATE ticket_packs SET remaining_count = 0, status = 'depleted'")
    conn.commit()

    resp = staff_client.put(MAKE_UP_URL, json={"status": "attended"})

    assert (resp.status_code, resp.json()["detail"]) == (400, "票卡堂數已用罄，請先儲值！")
    assert _rows(make_up, "SELECT COUNT(*) FROM attendance_records") == [(0,)]


def test_make_up_for_an_upcoming_class_is_charged_at_check_in(
    staff_client: TestClient, make_up: Session, set_taipei_time: Callable[[str], None]
) -> None:
    """'registered' takes no ticket; the student then signs in, which takes one."""
    set_taipei_time(f"{DAY} 12:00")
    resp = staff_client.put(MAKE_UP_URL, json={"status": "registered"})
    assert (resp.status_code, resp.json()["unitPrice"]) == (200, None)
    assert _record(make_up) == ("registered", 0, None)
    assert _rows(make_up, "SELECT SUM(remaining_count) FROM ticket_packs") == [(11,)]

    signed = staff_client.post(
        "/api/v1/sessions/ses/check-in", json={"studentId": "stu-a", "signatureDataUrl": SIGNATURE}
    )

    assert signed.status_code == 200
    assert signed.json()["record"]["ticketPackId"] == "pack-1"
    assert _record(make_up) == ("attended", 1, "pack-1")
    assert _rows(make_up, "SELECT signature_data_url FROM attendance_records") == [(SIGNATURE,)]
    assert _rows(make_up, "SELECT SUM(remaining_count) FROM ticket_packs") == [(10,)]
