"""apps/api/tests/builders.py
Rows shared by the revenue and attendance tests. Every function adds without committing.
"""
from typing import Any, Iterable
from database import Session
from models.attendance import AttendanceRecord
from models.course import Course
from models.course_enrollment import CourseEnrollment
from models.session import ClassSession
from models.student import Student, TicketPack


def add_students(db: Session, *student_ids: str) -> None:
    """Students named after their ids."""
    db.add_all([
        Student(id=student_id, name=f"學員 {student_id}", registered_at="2026-01-01")
        for student_id in student_ids
    ])


def add_session(db: Session, session_id: str, day: str, **changes: Any) -> ClassSession:
    """A 14:00-15:30 class with a fee of 600 and a venue cost of 1000."""
    values = {
        "day_of_week": "週六", "start_time": "14:00", "end_time": "15:30", "title": "測試課堂",
        "venue_name": "測試教室", "venue_cost": 1000, "fee_per_student": 600, "status": "scheduled",
        **changes,
    }
    session = ClassSession(id=session_id, date=day, **values)
    db.add(session)
    return session


def add_pack(db: Session, pack_id: str, student_id: str, **changes: Any) -> TicketPack:
    """An unused 10-class pack bought for 5000."""
    values = {
        "type": "10_class", "total_count": 10, "remaining_count": 10, "purchase_date": "2026-01-01",
        "expiry_date": "2099-01-01", "status": "active", "price_paid": 5000, **changes,
    }
    pack = TicketPack(id=pack_id, student_id=student_id, **values)
    db.add(pack)
    return pack


def add_attendance(
    db: Session, session_id: str, student_id: str, status: str, **changes: Any
) -> AttendanceRecord:
    """A record whose deducted_count follows from its status."""
    values = {
        "deducted_count": 1 if status in ("attended", "leave_late", "absent") else 0, **changes
    }
    record = AttendanceRecord(
        id=f"att-{session_id}-{student_id}", session_id=session_id, student_id=student_id,
        student_name=f"學員 {student_id}", status=status, **values,
    )
    db.add(record)
    return record


def enroll(db: Session, course_id: str, student_ids: Iterable[str], status: str = "active") -> None:
    """Enrollments without any attendance record."""
    db.add_all([
        CourseEnrollment(
            id=f"enr-{course_id}-{student_id}", course_id=course_id, student_id=student_id,
            enrolled_at="2026-01-01", status=status,
        )
        for student_id in student_ids
    ])


def enroll_in_own_course(db: Session, session: ClassSession, student_ids: Iterable[str]) -> None:
    """Puts a class that has no course into a new one with these students enrolled."""
    session.course_id = f"course-of-{session.id}"
    db.add(Course(id=session.course_id, title="測試期班"))
    enroll(db, session.course_id, student_ids)
