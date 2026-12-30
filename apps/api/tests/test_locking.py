"""apps/api/tests/test_locking.py
Writers read, check and commit as one step: a concurrent change is neither lost nor undone, and a
row deleted by another request is never written back.
"""
from pathlib import Path
import threading
from typing import Any, Callable, Generator, List, Optional
import pytest
from fastapi import HTTPException
from fastapi.testclient import TestClient
from database import Base, Engine, Session, create_engine
from models.attendance import AttendanceRecord
from models.course import Course
from models.course_enrollment import CourseEnrollment
from models.session import ClassSession
from models.student import Student, TicketPack
from models.user import User
from routers import courses, sessions, students
from schemas.course_enrollment import (
    CourseEnrollmentBatchCreate,
    CourseEnrollmentBatchImportCreate,
    CourseEnrollmentCreate,
)
from schemas.session import ClassSessionBatchCreate, ClassSessionCreate
from schemas.student import StudentUpdate
from services.attendance_service import AttendanceService
from services.ticket_service import TicketService

SIGNATURE = "data:image/png;base64," + "A" * 80
Operation = Callable[[Session], Any]


def _add_studio_data(db: Session) -> None:
    """Course with one class; stu-x is enrolled with 5 of 10 tickets left, stu-y is not enrolled."""
    db.add_all([
        Course(id="course-1", title="測試期班"),
        ClassSession(
            id="session-1", date="2026-05-01", day_of_week="週五", start_time="14:00",
            end_time="15:30", title="第 1 堂", venue_name="測試教室", course_id="course-1",
        ),
        Student(id="stu-x", name="學員甲", phone="0900-000-001", registered_at="2026-01-01"),
        Student(id="stu-y", name="學員乙", phone="0900-000-002", registered_at="2026-01-01"),
        CourseEnrollment(
            id="enr-course-1-stu-x", course_id="course-1", student_id="stu-x",
            enrolled_at="2026-01-01", status="active",
        ),
        AttendanceRecord(
            id="att-session-1-stu-x", session_id="session-1", student_id="stu-x",
            student_name="學員甲", status="registered", deducted_count=0,
        ),
        TicketPack(
            id="pack-x", student_id="stu-x", type="10_class", total_count=10, remaining_count=5,
            purchase_date="2026-01-01", expiry_date="2099-01-01", status="active",
        ),
    ])
    db.commit()


def _scalar(engine: Engine, sql: str) -> Any:
    """First column of the first stored row, or None."""
    with engine._lock:
        row = engine.get_connection().execute(sql).fetchone()
        return row[0] if row else None


@pytest.fixture
def file_engine(tmp_path: Path) -> Generator[Engine, None, None]:
    """A file database, so that each thread has its own connection as in the running app."""
    engine = create_engine(f"sqlite:///{tmp_path / 'locking.db'}")
    Base.metadata.create_all(bind=engine)
    with Session(engine) as db:
        _add_studio_data(db)
    yield engine
    engine.close_all()


def _run_interleaved(engine: Engine, first: Operation, second: Operation) -> None:
    """Runs second in another thread at the moment first is about to commit.
    If first leaves the lock free there, second completes in between; if first holds the lock,
    second is queued behind it. Both orders are reached without sleeping.
    """
    resume = threading.Event()
    failures: List[BaseException] = []

    def _second() -> None:
        try:
            if engine._lock.acquire(blocking=False):
                engine._lock.release()
            else:
                resume.set()
            with Session(engine) as db:
                second(db)
        except (HTTPException, ValueError):
            pass  # a rejected request is a valid outcome; the stored rows are asserted
        except BaseException as error:
            failures.append(error)
        finally:
            resume.set()

    thread = threading.Thread(target=_second)

    class _PausingSession(Session):
        def commit(self) -> None:
            if thread.ident is None:
                thread.start()
                assert resume.wait(timeout=10)
            super().commit()

    with _PausingSession(engine) as db:
        first(db)
    assert thread.ident is not None, "the first operation never committed"
    thread.join(timeout=10)
    assert not thread.is_alive()
    assert failures == []


def _check_in(db: Session) -> Any:
    return AttendanceService.check_in(db, "session-1", "stu-x", SIGNATURE)


def _late_leave(db: Session) -> Any:
    return AttendanceService.request_leave(db, "session-1", "stu-x", simulation_hours=2)


def _take_one(db: Session) -> Any:
    return TicketService.adjust_pack(db, "pack-x", -1)


def _new_session(session_id: str) -> ClassSessionCreate:
    return ClassSessionCreate(
        id=session_id, date="2026-05-08", day_of_week="週五", start_time="14:00",
        end_time="15:30", title="第 2 堂", venue_name="測試教室", course_id="course-1",
    )


def _enroll_y(db: Session) -> Any:
    return courses.enroll_student_in_course(
        "course-1", CourseEnrollmentCreate(student_id="stu-y"), db=db
    )


BALANCE_CASES = [
    # id, operation run beforehand, first operation, balance after it and a concurrent -1
    ("deduct", None, lambda db: TicketService.deduct_ticket(db, "stu-x"), 3),
    ("refund", None, lambda db: TicketService.refund_ticket(db, "stu-x"), 5),
    ("adjust", None, _take_one, 3),
    ("extend", None, lambda db: TicketService.extend_pack(db, "pack-x", 30), 4),
    ("check-in", None, _check_in, 3),
    ("late-leave", None, _late_leave, 3),
    ("cancel-leave", _late_leave, lambda db: AttendanceService.cancel_leave(db, "session-1", "stu-x"), 4),
    (
        "override", None,
        lambda db: AttendanceService.override_status(db, "session-1", "stu-x", "absent"), 3,
    ),
    (
        "cancel-threshold", _check_in,
        lambda db: AttendanceService.cancel_session_due_to_threshold(db, "session-1"), 4,
    ),
    ("delete-session", _check_in, lambda db: sessions.delete_session("session-1", db=db), 4),
    ("delete-course", _check_in, lambda db: courses.delete_course("course-1", db=db), 4),
]


@pytest.mark.parametrize(
    "before, first, expected", [case[1:] for case in BALANCE_CASES], ids=[c[0] for c in BALANCE_CASES]
)
def test_concurrent_adjustment_is_not_lost(
    file_engine: Engine, before: Optional[Operation], first: Operation, expected: int
) -> None:
    """A -1 made while another writer is running still counts once both are done."""
    if before:
        with Session(file_engine) as db:
            before(db)

    _run_interleaved(file_engine, first, _take_one)

    assert _scalar(file_engine, "SELECT remaining_count FROM ticket_packs WHERE id = 'pack-x'") == expected


def test_concurrent_trial_purchases_create_one_pack(file_engine: Engine) -> None:
    """The once-per-student trial check cannot be passed by two requests at the same time."""
    def _buy_trial(db: Session) -> Any:
        return TicketService.purchase_pack(db, "stu-y", "trial")

    _run_interleaved(file_engine, _buy_trial, _buy_trial)

    assert _scalar(file_engine, "SELECT COUNT(*) FROM ticket_packs WHERE student_id = 'stu-y'") == 1


def test_session_deleted_during_check_in_stays_deleted(file_engine: Engine) -> None:
    """The delete waits for the check-in, then removes it and refunds its ticket."""
    _run_interleaved(file_engine, _check_in, lambda db: sessions.delete_session("session-1", db=db))

    assert _scalar(file_engine, "SELECT COUNT(*) FROM class_sessions") == 0
    assert _scalar(file_engine, "SELECT COUNT(*) FROM attendance_records") == 0
    assert _scalar(file_engine, "SELECT remaining_count FROM ticket_packs") == 5


@pytest.mark.parametrize(
    "delete",
    [
        lambda db: sessions.delete_session("session-1", db=db),
        lambda db: courses.delete_course("course-1", db=db),
    ],
    ids=["session", "course"],
)
def test_check_in_during_a_delete_does_not_lose_a_ticket(file_engine: Engine, delete: Operation) -> None:
    """A check-in that arrives while its class is being deleted is rejected and costs nothing."""
    _run_interleaved(file_engine, delete, _check_in)

    assert _scalar(file_engine, "SELECT COUNT(*) FROM class_sessions") == 0
    assert _scalar(file_engine, "SELECT remaining_count FROM ticket_packs") == 5


def test_check_in_during_roster_removal_keeps_its_record(file_engine: Engine) -> None:
    """Removing a student cannot delete an attendance row that was signed in the meantime."""
    _run_interleaved(
        file_engine, lambda db: courses.remove_student_from_course("course-1", "stu-x", db=db), _check_in
    )

    assert _scalar(file_engine, "SELECT status FROM attendance_records") == "attended"
    assert _scalar(file_engine, "SELECT remaining_count FROM ticket_packs") == 4


def _remove_x_from_session(db: Session) -> Any:
    return AttendanceService.remove_from_session(db, "session-1", "stu-x")


@pytest.mark.parametrize(
    "first, second",
    [(_check_in, _remove_x_from_session), (_remove_x_from_session, _check_in)],
    ids=["check-in first", "removal first"],
)
def test_check_in_and_session_removal_do_not_lose_the_signed_record(
    file_engine: Engine, first: Operation, second: Operation
) -> None:
    """In either order the signed record is stored and exactly one ticket is used."""
    _run_interleaved(file_engine, first, second)

    assert _scalar(file_engine, "SELECT COUNT(*) FROM attendance_records") == 1
    assert _scalar(file_engine, "SELECT status FROM attendance_records") == "attended"
    assert _scalar(file_engine, "SELECT remaining_count FROM ticket_packs") == 4


def test_student_deleted_during_update_stays_deleted(file_engine: Engine) -> None:
    """Saving a student's details cannot insert the student again after a delete."""
    _run_interleaved(
        file_engine,
        lambda db: students.update_student("stu-y", StudentUpdate(name="新名字"), db=db),
        lambda db: students.delete_student("stu-y", db=db),
    )

    assert _scalar(file_engine, "SELECT COUNT(*) FROM students WHERE id = 'stu-y'") == 0


def test_check_in_during_student_deletion_is_rejected(file_engine: Engine) -> None:
    """A check-in that waits for the delete finds no student: no record is left and no ticket used."""
    _run_interleaved(file_engine, lambda db: students.delete_student("stu-x", db=db), _check_in)

    assert _scalar(file_engine, "SELECT COUNT(*) FROM students WHERE id = 'stu-x'") == 0
    assert _scalar(file_engine, "SELECT COUNT(*) FROM course_enrollments") == 0
    assert _scalar(file_engine, "SELECT COUNT(*) FROM attendance_records") == 0
    assert _scalar(file_engine, "SELECT remaining_count FROM ticket_packs") == 5


def test_student_deletion_during_check_in_keeps_the_charged_record(file_engine: Engine) -> None:
    """The delete sees the record as attended, not as the reservation it was before."""
    _run_interleaved(file_engine, _check_in, lambda db: students.delete_student("stu-x", db=db))

    assert _scalar(file_engine, "SELECT COUNT(*) FROM students WHERE id = 'stu-x'") == 0
    assert _scalar(file_engine, "SELECT status FROM attendance_records") == "attended"
    assert _scalar(file_engine, "SELECT remaining_count FROM ticket_packs") == 4


@pytest.mark.parametrize(
    "create",
    [
        lambda db: sessions.create_session(_new_session("session-2"), db=db),
        lambda db: sessions.create_sessions_batch(
            ClassSessionBatchCreate(sessions=[_new_session("session-2")]), db=db
        ),
    ],
    ids=["single", "batch"],
)
def test_student_enrolled_during_session_creation_is_on_its_roster(
    file_engine: Engine, create: Operation, set_taipei_time: Callable[[str], None]
) -> None:
    """A new upcoming class and a concurrent enrollment always see one another."""
    set_taipei_time("2026-04-30 12:00")
    _run_interleaved(file_engine, create, _enroll_y)

    assert _scalar(
        file_engine,
        "SELECT COUNT(*) FROM attendance_records WHERE session_id = 'session-2' AND student_id = 'stu-y'",
    ) == 1


@pytest.mark.parametrize(
    "enroll",
    [
        _enroll_y,
        lambda db: courses.enroll_students_batch(
            "course-1", CourseEnrollmentBatchCreate(student_ids=["stu-y"]), db=db
        ),
        lambda db: courses.batch_import_students_into_course(
            "course-1",
            CourseEnrollmentBatchImportCreate(students=[{"name": "學員丙", "phone": "0900-000-003"}]),
            db=db,
            current_user=User(id="usr-teacher", display_name="測試教師", role="teacher"),
        ),
    ],
    ids=["single", "batch", "import"],
)
def test_course_deleted_during_enrollment_stays_deleted(file_engine: Engine, enroll: Operation) -> None:
    """Enrolling cannot bring back a course, or its classes, deleted in the meantime."""
    _run_interleaved(file_engine, enroll, lambda db: courses.delete_course("course-1", db=db))

    assert _scalar(file_engine, "SELECT COUNT(*) FROM courses") == 0
    assert _scalar(file_engine, "SELECT COUNT(*) FROM class_sessions") == 0
    assert _scalar(file_engine, "SELECT COUNT(*) FROM attendance_records") == 0


def _delete_behind_session(db: Session, table: str, row_id: str) -> None:
    """Deletes a stored row while db still caches it, as a concurrent request would."""
    conn = db.engine.get_connection()
    conn.execute(f"DELETE FROM {table} WHERE id = ?", (row_id,))
    conn.commit()


CHECK_IN_BODY = {"studentId": "stu-x", "signatureDataUrl": SIGNATURE}
MISSING_ROW_CASES = [
    # method, path, body, status, model of the deleted row, its id
    ("POST", "sessions/session-1/check-in", CHECK_IN_BODY, 404, ClassSession, "session-1"),
    ("POST", "sessions/session-1/check-in", CHECK_IN_BODY, 404, Student, "stu-x"),
    ("POST", "sessions/session-1/leave", {"studentId": "stu-x"}, 404, ClassSession, "session-1"),
    ("POST", "sessions/session-1/cancel-leave", {"studentId": "stu-x"}, 404, AttendanceRecord, "att-session-1-stu-x"),
    ("PUT", "sessions/session-1/attendance/stu-x", {"status": "absent"}, 404, ClassSession, "session-1"),
    ("DELETE", "sessions/session-1/attendance/stu-x", None, 404, ClassSession, "session-1"),
    ("DELETE", "sessions/session-1/attendance/stu-x", None, 404, AttendanceRecord, "att-session-1-stu-x"),
    ("POST", "sessions/session-1/cancel-threshold", {}, 404, ClassSession, "session-1"),
    ("DELETE", "sessions/session-1", None, 404, ClassSession, "session-1"),
    ("DELETE", "courses/course-1", None, 404, Course, "course-1"),
    ("POST", "courses/course-1/students", {"studentId": "stu-y"}, 404, Course, "course-1"),
    ("POST", "courses/course-1/students", {"studentId": "stu-y"}, 404, Student, "stu-y"),
    ("POST", "courses/course-1/students/batch", {"studentIds": ["stu-y"]}, 201, Student, "stu-y"),
    ("DELETE", "courses/course-1/students/stu-x", None, 404, Course, "course-1"),
    ("PUT", "students/stu-y", {"name": "新名字"}, 404, Student, "stu-y"),
    ("DELETE", "students/stu-y", None, 404, Student, "stu-y"),
]


@pytest.mark.parametrize(
    "method, path, body, status, model, row_id",
    MISSING_ROW_CASES,
    ids=[f"{c[0]} {c[1]} without {c[5]}" for c in MISSING_ROW_CASES],
)
def test_row_deleted_after_load_is_not_written_back(
    staff_client: TestClient,
    db_session: Session,
    method: str,
    path: str,
    body: Optional[dict],
    status: int,
    model: Any,
    row_id: str,
) -> None:
    """The request sees that the row is gone, and no later commit of the session inserts it again."""
    _add_studio_data(db_session)
    assert db_session.get(model, row_id) is not None
    _delete_behind_session(db_session, model.__tablename__, row_id)

    resp = staff_client.request(method, f"/api/v1/{path}", json=body)
    db_session.commit()

    assert resp.status_code == status
    assert db_session.query(model).filter(model.id == row_id).count() == 0
    assert _scalar(db_session.engine, "SELECT remaining_count FROM ticket_packs") == 5


@pytest.mark.parametrize(
    "operation",
    [
        lambda db: TicketService.extend_pack(db, "pack-x", 30),
        lambda db: TicketService.adjust_pack(db, "pack-x", 1),
    ],
    ids=["extend", "adjust"],
)
def test_pack_deleted_after_load_is_not_written_back(db_session: Session, operation: Operation) -> None:
    """Changing a pack that no longer exists fails without storing it again."""
    _add_studio_data(db_session)
    _delete_behind_session(db_session, "ticket_packs", "pack-x")

    with pytest.raises((HTTPException, ValueError), match="查無票卡|404"):
        operation(db_session)
    db_session.commit()

    assert db_session.query(TicketPack).count() == 0


def test_reading_students_does_not_write_back_loaded_packs(file_engine: Engine) -> None:
    """A read that reactivates one pack keeps a refund made to another pack it loaded earlier."""
    with Session(file_engine) as db:
        db.add(TicketPack(
            id="pack-early", student_id="stu-x", type="5_class", total_count=5, remaining_count=1,
            purchase_date="2025-01-01", expiry_date="2030-01-01", status="expired",
        ))
        db.commit()

    with Session(file_engine) as reader:
        assert {pack.remaining_count for pack in reader.query(TicketPack).all()} == {1, 5}
        with Session(file_engine) as writer:
            TicketService.adjust_pack(writer, "pack-x", 1)
        active = TicketService.get_active_pack(reader, "stu-x")

    assert active is not None and (active.id, active.status) == ("pack-early", "active")
    assert _scalar(file_engine, "SELECT status FROM ticket_packs WHERE id = 'pack-early'") == "active"
    assert _scalar(file_engine, "SELECT remaining_count FROM ticket_packs WHERE id = 'pack-x'") == 6
