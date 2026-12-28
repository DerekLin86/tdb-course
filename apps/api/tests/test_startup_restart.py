"""apps/api/tests/test_startup_restart.py
Restarting the backend must leave stored ticket balances, attendance and enrollments untouched.
"""
from pathlib import Path
from typing import Dict, List, Optional
import pytest
import database
from database import Session, create_engine, sessionmaker
from models.attendance import AttendanceRecord
from models.course import Course
from models.course_enrollment import CourseEnrollment
from models.session import ClassSession
from models.student import Student, TicketPack
from routers.courses import remove_student_from_course
from services.ticket_service import TicketService

TABLES = ("ticket_packs", "attendance_records", "course_enrollments")


def _all_rows(engine: database.Engine) -> Dict[str, List[dict]]:
    """Every column of every row of the tables a restart must not change."""
    with engine._lock:
        cur = engine.get_connection().cursor()
        return {
            table: [dict(row) for row in cur.execute(f"SELECT * FROM {table} ORDER BY id")]
            for table in TABLES
        }


def _add_studio_data(db: Session) -> None:
    """One course with an attended and a pending class, one enrolled student and two packs."""
    db.add_all([
        Student(id="stu-restart", name="測試學員", registered_at="2026-01-01"),
        Course(id="course-restart", title="測試期班"),
        CourseEnrollment(
            id="enr-course-restart-stu-restart", course_id="course-restart",
            student_id="stu-restart", enrolled_at="2026-01-01", status="active",
        ),
        TicketPack(
            id="pack-restart", student_id="stu-restart", type="5_class", total_count=5,
            remaining_count=5, purchase_date="2026-01-01", expiry_date="2099-01-01",
            status="active",
        ),
        TicketPack(
            id="pack-restart-old", student_id="stu-restart", type="5_class", total_count=5,
            remaining_count=2, purchase_date="2025-01-01", expiry_date="2099-06-01",
            status="expired",
        ),
    ])
    for index, status in enumerate(("attended", "registered"), start=1):
        db.add(ClassSession(
            id=f"session-restart-{index}", date=f"2026-02-0{index}", day_of_week="週日",
            start_time="14:00", end_time="15:30", title=f"第 {index} 堂", venue_name="測試教室",
            course_id="course-restart",
        ))
        db.add(AttendanceRecord(
            id=f"att-session-restart-{index}-stu-restart",
            session_id=f"session-restart-{index}", student_id="stu-restart",
            student_name="測試學員", status=status,
            deducted_count=1 if status == "attended" else 0,
        ))
    db.commit()


@pytest.mark.parametrize("environment", [None, "production"])
def test_two_restarts_keep_balances_attendance_and_enrollments(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch, environment: Optional[str]
) -> None:
    """A pack adjusted by -2 and a student removed after attending are identical after two starts."""
    file_engine = create_engine(f"sqlite:///{tmp_path / 'restart.db'}")
    monkeypatch.setattr(database, "engine", file_engine)
    monkeypatch.setattr(database, "SessionLocal", sessionmaker(bind=file_engine))
    if environment is None:
        monkeypatch.delenv("ENVIRONMENT", raising=False)
    else:
        monkeypatch.setenv("ENVIRONMENT", environment)
    try:
        database.init_db()
        with database.SessionLocal() as db:
            _add_studio_data(db)
        for _ in range(2):
            with database.SessionLocal() as db:
                TicketService.adjust_pack(db, "pack-restart", -1)
        with database.SessionLocal() as db:
            remove_student_from_course("course-restart", "stu-restart", db=db)

        before = _all_rows(file_engine)
        packs = {row["id"]: row["remaining_count"] for row in before["ticket_packs"]}
        assert packs["pack-restart"] == 3
        assert "att-session-restart-1-stu-restart" in {r["id"] for r in before["attendance_records"]}
        assert "stu-restart" not in {r["student_id"] for r in before["course_enrollments"]}

        for _ in range(2):
            database.init_db()
            assert _all_rows(file_engine) == before
    finally:
        file_engine.close_all()
