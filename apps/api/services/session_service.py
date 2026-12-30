"""apps/api/services/session_service.py
Class-session helpers shared by the sessions router and the schedule-poll import:
roster population and filtering, chronological re-indexing, weekday naming, and class end times.
"""
import re
from datetime import datetime, timedelta, timezone
from typing import Iterable, List, Optional, Set

from database import Session
from models.attendance import AttendanceRecord
from models.course_enrollment import CourseEnrollment
from models.session import ClassSession
from models.student import Student

_WEEKDAYS_ZH = ("週一", "週二", "週三", "週四", "週五", "週六", "週日")
_DATE_AND_TIME = re.compile(r"[0-9]{4}-[0-9]{2}-[0-9]{2} [0-9]{2}:[0-9]{2}")
# A fixed offset: class times are Taipei wall-clock times, whatever the host's time zone data.
_TAIPEI = timezone(timedelta(hours=8))


def taipei_now() -> datetime:
    """The current time in UTC+8, independent of the host's time zone."""
    return datetime.now(_TAIPEI)


def has_session_ended(session: ClassSession, now: datetime) -> bool:
    """True when the class is completed or its end time in UTC+8 is at or before now, which must
    be timezone-aware. Only a zero-padded YYYY-MM-DD date and HH:MM time that really exist count;
    with anything else the class has not ended.
    """
    if session.status == "completed":
        return True
    end_text = f"{session.date} {session.end_time}"
    if not _DATE_AND_TIME.fullmatch(end_text):
        return False
    try:
        end = datetime.strptime(end_text, "%Y-%m-%d %H:%M")
    except ValueError:
        return False
    return end.replace(tzinfo=_TAIPEI) <= now


def existing_student_ids(db: Session, student_ids: Iterable[str]) -> Set[str]:
    """The given ids that belong to a stored student. One query; loads no row into the session."""
    ids = list(set(student_ids))
    if not ids:
        return set()
    placeholders = ", ".join("?" for _ in ids)
    with db.engine._lock:
        rows = db.engine.get_connection().execute(
            f"SELECT id FROM students WHERE id IN ({placeholders})", ids
        ).fetchall()
    return {row["id"] for row in rows}


def roster_records(db: Session, records: List[AttendanceRecord]) -> List[AttendanceRecord]:
    """The records that belong on a roster, in the given order. A 'registered' record needs a
    student who still exists; every other status is history and stays.
    """
    known = existing_student_ids(db, (r.student_id for r in records if r.status == "registered"))
    return [r for r in records if r.status != "registered" or r.student_id in known]


def compute_day_of_week_zh(date_str: str) -> str:
    """Return the weekday name (週一..週日) of a YYYY-MM-DD date; raise ValueError if malformed."""
    return _WEEKDAYS_ZH[datetime.strptime(date_str, "%Y-%m-%d").weekday()]


def populate_session_roster(db: Session, session: ClassSession) -> None:
    """Automatically populates attendance records (status='registered', deducted_count=0,
    remark='期班建立課堂自動帶入名冊') for all active enrolled students in the course.
    """
    if not session.course_id:
        return

    enrollments = db.query(CourseEnrollment).filter(
        CourseEnrollment.course_id == session.course_id,
        CourseEnrollment.status == "active"
    ).all()

    now_iso = datetime.now().isoformat()
    for enr in enrollments:
        student = db.get_fresh(Student, enr.student_id)
        if not student:
            continue

        existing_att = db.query(AttendanceRecord).filter(
            AttendanceRecord.session_id == session.id,
            AttendanceRecord.student_id == student.id
        ).first()

        if not existing_att:
            new_att = AttendanceRecord(
                id=f"att-{session.id}-{student.id}",
                session_id=session.id,
                student_id=student.id,
                student_name=student.name,
                status="registered",
                deducted_count=0,
                remark="期班建立課堂自動帶入名冊",
                created_at=now_iso,
                updated_at=now_iso,
            )
            db.add(new_att)


def reindex_course_sessions(
    db: Session,
    course_id: str,
    pending_sessions: Optional[List[ClassSession]] = None
) -> None:
    """Re-indexes session_index chronologically (1, 2, 3...) for all sessions belonging to the course
    based on asc(date), asc(start_time), and updates auto-generated titles if appropriate.
    """
    existing_sessions = db.query(ClassSession).filter(
        ClassSession.course_id == course_id
    ).all()

    sessions_map = {s.id: s for s in existing_sessions}
    if pending_sessions:
        for s in pending_sessions:
            if s.course_id == course_id:
                sessions_map[s.id] = s

    # Filter out any sessions marked for deletion in the current DB transaction
    deleted_ids = {getattr(d, 'id', None) for d in getattr(db, '_deleted', [])}
    for d_id in deleted_ids:
        sessions_map.pop(d_id, None)

    all_sessions = list(sessions_map.values())
    all_sessions.sort(key=lambda s: (s.date, s.start_time))

    for idx, s in enumerate(all_sessions, start=1):
        s.session_index = idx
        if s.title and re.search(r'第\s*\d+\s*堂', s.title):
            s.title = re.sub(r'第\s*\d+\s*堂', f'第 {idx} 堂', s.title)
