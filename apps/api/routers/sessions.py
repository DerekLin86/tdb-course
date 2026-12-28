"""apps/api/routers/sessions.py
REST router for class sessions, break-even financials, and emergency cancellation.
"""
from typing import List, Optional
import uuid
from fastapi import APIRouter, Depends, HTTPException, status
from database import Session, get_db, desc, asc
from models.session import ClassSession
from schemas.session import (
    ClassSessionCreate,
    ClassSessionBatchCreate,
    ClassSessionResponse,
    SessionFinancialStatsResponse,
    CancelThresholdRequest,
    CancelThresholdResponse,
    SessionDeleteResponse,
)
from services.financial_service import FinancialService
from services.attendance_service import AttendanceService
from services.auth_service import require_teacher_or_admin
from services import session_service

router = APIRouter(
    prefix="/sessions",
    tags=["Class Sessions & Financials"],
    dependencies=[Depends(require_teacher_or_admin)],
)


def _generate_session_id(
    db: Session,
    date: str,
    start_time: str,
    course_id: Optional[str] = None,
    explicit_id: Optional[str] = None,
    used_ids: Optional[set] = None,
) -> str:
    """Generates a collision-resistant unique ID for a class session while respecting explicit IDs."""
    if explicit_id:
        if used_ids is not None:
            used_ids.add(explicit_id)
        return explicit_id

    base_id = f"session-{date}"
    candidate = base_id
    occupied = (used_ids is not None and candidate in used_ids) or db.get(ClassSession, candidate) is not None
    if occupied:
        candidate = f"{base_id}-{start_time.replace(':', '')}"
        occupied = (used_ids is not None and candidate in used_ids) or db.get(ClassSession, candidate) is not None
        if occupied:
            candidate = f"{candidate}-{uuid.uuid4().hex[:6]}"

    if used_ids is not None:
        used_ids.add(candidate)
    return candidate


def _populate_session_roster(db: Session, session: ClassSession) -> None:
    """Delegates to session_service.populate_session_roster."""
    session_service.populate_session_roster(db, session)


def _reindex_course_sessions(
    db: Session,
    course_id: str,
    pending_sessions: Optional[List[ClassSession]] = None
) -> None:
    """Delegates to session_service.reindex_course_sessions."""
    session_service.reindex_course_sessions(db, course_id, pending_sessions)


@router.get("", response_model=List[ClassSessionResponse])
def get_sessions(db: Session = Depends(get_db)):
    """Get all scheduled, completed, and cancelled class sessions ordered by asc(date), asc(start_time)."""
    sessions = db.query(ClassSession).order_by(asc(ClassSession.date), asc(ClassSession.start_time)).all()
    sessions.sort(key=lambda s: (s.date, s.start_time))
    return [ClassSessionResponse.model_validate(s) for s in sessions]


@router.post("", response_model=ClassSessionResponse, status_code=status.HTTP_201_CREATED)
def create_session(payload: ClassSessionCreate, db: Session = Depends(get_db)):
    """Create a new class session schedule."""
    with db.write_lock():
        sess_id = _generate_session_id(
            db=db,
            date=payload.date,
            start_time=payload.start_time,
            course_id=payload.course_id,
            explicit_id=payload.id,
        )
        session = ClassSession(
            id=sess_id,
            date=payload.date,
            day_of_week=payload.day_of_week,
            start_time=payload.start_time,
            end_time=payload.end_time,
            title=payload.title,
            venue_name=payload.venue_name,
            venue_cost=payload.venue_cost,
            fee_per_student=payload.fee_per_student,
            max_capacity=payload.max_capacity,
            min_threshold=payload.min_threshold,
            status=payload.status,
            cancellation_reason=payload.cancellation_reason,
            course_id=payload.course_id,
            session_index=payload.session_index,
            teacher_fee=payload.teacher_fee,
            other_cost=payload.other_cost,
        )
        db.add(session)

        if session.course_id:
            _populate_session_roster(db, session)
            _reindex_course_sessions(db, session.course_id, [session])

        db.commit()
        db.refresh(session)
    return ClassSessionResponse.model_validate(session)


@router.post("/batch", response_model=List[ClassSessionResponse], status_code=status.HTTP_201_CREATED)
def create_sessions_batch(payload: ClassSessionBatchCreate, db: Session = Depends(get_db)):
    """Atomically create multiple class sessions in batch.
    - Populates attendance records for enrolled students for each session.
    - Re-indexes session_index chronologically for affected courses.
    - Returns the list of created ClassSessionResponse ordered by asc(date), asc(start_time).
    """
    if not payload.sessions:
        return []

    with db.write_lock():
        created_sessions: List[ClassSession] = []
        used_ids: set = set()

        for item in payload.sessions:
            sess_id = _generate_session_id(
                db=db,
                date=item.date,
                start_time=item.start_time,
                course_id=item.course_id,
                explicit_id=item.id,
                used_ids=used_ids,
            )
            session = ClassSession(
                id=sess_id,
                date=item.date,
                day_of_week=item.day_of_week,
                start_time=item.start_time,
                end_time=item.end_time,
                title=item.title,
                venue_name=item.venue_name,
                venue_cost=item.venue_cost,
                fee_per_student=item.fee_per_student,
                max_capacity=item.max_capacity,
                min_threshold=item.min_threshold,
                status=item.status,
                cancellation_reason=item.cancellation_reason,
                course_id=item.course_id,
                session_index=item.session_index,
                teacher_fee=item.teacher_fee,
                other_cost=item.other_cost,
            )
            db.add(session)
            created_sessions.append(session)

        # 1. Populate attendance records for enrolled students for each session
        for session in created_sessions:
            if session.course_id:
                _populate_session_roster(db, session)

        # 2. Re-index session_index chronologically for affected courses
        affected_courses = {s.course_id for s in created_sessions if s.course_id}
        for course_id in affected_courses:
            _reindex_course_sessions(db, course_id, created_sessions)

        # 3. Commit all additions and reindexings atomically
        db.commit()

        # 4. Refresh all created sessions to reflect final persisted state
        for session in created_sessions:
            db.refresh(session)

    # 5. Order created sessions by asc(date), asc(start_time)
    created_sessions.sort(key=lambda s: (s.date, s.start_time))
    return [ClassSessionResponse.model_validate(s) for s in created_sessions]


@router.get("/{session_id}", response_model=ClassSessionResponse)
def get_session(session_id: str, db: Session = Depends(get_db)):
    """Get details of a specific class session."""
    session = db.get(ClassSession, session_id)
    if not session:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="查無該課堂")
    return ClassSessionResponse.model_validate(session)


@router.delete("/{session_id}", response_model=SessionDeleteResponse, status_code=status.HTTP_200_OK)
def delete_session(session_id: str, db: Session = Depends(get_db)):
    """Delete a class session, refund the tickets it used, cascade-remove its attendance
    records, and chronologically re-index remaining course sessions.
    """
    with db.write_lock():
        session = db.get_fresh(ClassSession, session_id)
        if not session:
            raise HTTPException(
                status_code=status.HTTP_404_NOT_FOUND,
                detail=f"查無此課堂 (Session ID: {session_id})",
            )
        course_id = session.course_id
        session_title = session.title or ""

        refunded_count = AttendanceService.delete_sessions_with_refund(db, [session])

        # Re-index remaining sessions in the course if course_id is present
        if course_id:
            _reindex_course_sessions(db, course_id)

        db.commit()

    return {
        "success": True,
        "message": f"課堂【{session_title}】及所屬出勤紀錄已安全刪除",
        "refunded_count": refunded_count,
    }


@router.get("/{session_id}/financials", response_model=SessionFinancialStatsResponse)
def get_session_financials(session_id: str, db: Session = Depends(get_db)):
    """Calculate real-time break-even financials and 4-person risk alert for a session."""
    try:
        stats = FinancialService.get_session_financials(db, session_id)
        return SessionFinancialStatsResponse.model_validate(stats)
    except ValueError as ve:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail=str(ve))


@router.post("/{session_id}/cancel-threshold", response_model=CancelThresholdResponse)
def cancel_session_due_to_threshold(
    session_id: str,
    payload: Optional[CancelThresholdRequest] = None,
    db: Session = Depends(get_db)
):
    """Emergency session cancellation due to break-even threshold failure.
    Atomically refunds all deducted tickets back to enrolled students.
    """
    reason = payload.reason if payload and payload.reason else "人數未達最低開班門檻（場租損益防護退租）"
    try:
        res = AttendanceService.cancel_session_due_to_threshold(db, session_id=session_id, reason=reason)
        return CancelThresholdResponse.model_validate(res)
    except ValueError as ve:
        err_msg = str(ve)
        if "查無" in err_msg:
            raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail=err_msg)
        elif "已處於取消" in err_msg:
            raise HTTPException(status_code=status.HTTP_409_CONFLICT, detail=err_msg)
        else:
            raise HTTPException(status_code=status.HTTP_400_BAD_REQUEST, detail=err_msg)
