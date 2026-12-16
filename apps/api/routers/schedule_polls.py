"""FastAPI router endpoints for Schedule Polls, Student Voting, and Teacher Decision Summary."""
import json
import uuid
from datetime import datetime
from typing import Any, Dict, List, Optional
from fastapi import APIRouter, Depends, HTTPException, Response, status
from database import Session, get_db
from models.course import Course
from models.schedule_poll import PollResponse, PollTimeSlot, SchedulePoll
from models.student import Student
from models.user import User
from schemas.schedule_poll import (
    SchedulePollCloseRequest,
    SchedulePollCreate,
    SchedulePollResponse,
    SchedulePollSummaryResponse,
    SchedulePollVoteRequest,
    StudentCoursePollOverview,
)
from services.auth_service import require_linked_user, require_teacher_or_admin
from services.schedule_poll_service import SchedulePollService

router = APIRouter(
    prefix="/schedule-polls",
    tags=["Schedule Polls"],
    dependencies=[Depends(require_linked_user)],
)


def _is_student(user: User) -> bool:
    """Return True when the caller must receive the student-scoped poll shape."""
    return user.role == "student"


def _poll_not_found(poll_id: str) -> HTTPException:
    """Build the standard 404 error for a missing (or hidden) poll."""
    return HTTPException(
        status_code=status.HTTP_404_NOT_FOUND,
        detail=f"找不到開課時段意願調查: {poll_id}",
    )


def _get_poll_or_404(db: Session, poll_id: str) -> SchedulePoll:
    """Load a poll by id or raise 404."""
    poll = db.query(SchedulePoll).filter(SchedulePoll.id == poll_id).first()
    if not poll:
        raise _poll_not_found(poll_id)
    return poll


def _role_shaped_poll(db: Session, poll: SchedulePoll, current_user: User) -> Dict[str, Any]:
    """Serialize a poll in the caller's role shape; students never receive voter identities."""
    if _is_student(current_user):
        student_view = SchedulePollService.build_student_poll_response(
            db, poll, current_user.student_id
        )
        return student_view.model_dump(by_alias=True)
    staff_view = SchedulePollService.build_poll_response(db, poll)
    return staff_view.model_dump(by_alias=True)


@router.get("", response_model=None)
def list_schedule_polls(
    course_id: Optional[str] = None,
    db: Session = Depends(get_db),
    current_user: User = Depends(require_linked_user),
) -> List[Dict[str, Any]]:
    """List polls: staff see every poll, students only polls of their active-enrolled courses."""
    query = db.query(SchedulePoll)
    if _is_student(current_user):
        visible_course_ids = SchedulePollService.active_course_ids(db, current_user.student_id)
        if course_id is not None:
            visible_course_ids = [cid for cid in visible_course_ids if cid == course_id]
        query = query.filter(SchedulePoll.course_id.in_(visible_course_ids))
    elif course_id is not None:
        query = query.filter(SchedulePoll.course_id == course_id)
    return [_role_shaped_poll(db, poll, current_user) for poll in query.all()]


@router.get("/me/latest", response_model=List[StudentCoursePollOverview])
def list_my_latest_course_polls(
    db: Session = Depends(get_db),
    current_user: User = Depends(require_linked_user),
) -> List[StudentCoursePollOverview]:
    """Per active-enrolled course, return the newest open and newest closed poll (students only).

    Declared before /{poll_id} routes so '/me/latest' is never treated as a poll id.
    """
    if not _is_student(current_user):
        raise HTTPException(
            status_code=status.HTTP_403_FORBIDDEN,
            detail="權限不足：此端點僅供學員帳號查詢自己的課程調查",
        )
    return SchedulePollService.latest_per_course(db, current_user.student_id)


@router.post(
    "",
    response_model=SchedulePollResponse,
    status_code=status.HTTP_201_CREATED,
    dependencies=[Depends(require_teacher_or_admin)],
)
def create_schedule_poll(
    payload: SchedulePollCreate,
    db: Session = Depends(get_db),
) -> SchedulePollResponse:
    """Create a new course-scoped schedule poll with candidate time slots."""
    if not payload.slots:
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail="開課意願調查必須提供至少一個可選時段",
        )

    if db.get(Course, payload.course_id) is None:
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail=f"找不到指定的課程: {payload.course_id}",
        )

    poll_id = payload.id or f"poll-{uuid.uuid4().hex[:8]}"
    existing = db.query(SchedulePoll).filter(SchedulePoll.id == poll_id).first()
    if existing:
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail=f"調查 ID '{poll_id}' 已存在",
        )

    SchedulePollService.validate_create_slots(db, payload.slots)

    now_iso = datetime.now().isoformat()
    poll = SchedulePoll(
        id=poll_id,
        course_id=payload.course_id,
        title=payload.title,
        description=payload.description or "",
        start_date=payload.start_date,
        end_date=payload.end_date,
        min_threshold=payload.min_threshold or 0,
        status="open",
        selected_slot_id=None,
        selected_slot_ids=None,
        created_at=now_iso,
        updated_at=now_iso,
    )
    db.add(poll)

    for slot_input in payload.slots:
        slot_id = slot_input.id or f"slot-{uuid.uuid4().hex[:8]}"
        slot = PollTimeSlot(
            id=slot_id,
            poll_id=poll_id,
            date=slot_input.date,
            day_of_week=slot_input.day_of_week,
            start_time=slot_input.start_time,
            end_time=slot_input.end_time,
            venue_name=slot_input.venue_name or "敦南日光舞蹈排練室 A 廳",
        )
        db.add(slot)

    db.commit()
    return SchedulePollService.build_poll_response(db, poll)


@router.get("/{poll_id}", response_model=None)
def get_schedule_poll(
    poll_id: str,
    db: Session = Depends(get_db),
    current_user: User = Depends(require_linked_user),
) -> Dict[str, Any]:
    """Retrieve one poll in the caller's role shape; hidden from non-enrolled students (404)."""
    poll = _get_poll_or_404(db, poll_id)
    if _is_student(current_user) and not SchedulePollService.is_visible_to_student(
        db, poll, current_user.student_id
    ):
        raise _poll_not_found(poll_id)
    return _role_shaped_poll(db, poll, current_user)


@router.post("/{poll_id}/vote", response_model=None)
def vote_schedule_poll(
    poll_id: str,
    payload: SchedulePollVoteRequest,
    db: Session = Depends(get_db),
    current_user: User = Depends(require_linked_user),
) -> Dict[str, Any]:
    """Submit availability vote; students vote as their linked record, staff may proxy-vote.

    Idempotently replaces previous votes from the same voter while the poll is open.
    """
    poll = _get_poll_or_404(db, poll_id)

    voter_student_id = payload.student_id
    voter_name = payload.student_name
    if _is_student(current_user):
        student = (
            db.query(Student)
            .filter(Student.id == current_user.student_id)
            .first()
        )
        if not student:
            raise HTTPException(
                status_code=status.HTTP_403_FORBIDDEN,
                detail="帳號審核中：您綁定的學員檔案不存在，請聯絡教室管理員確認權限",
            )
        if not SchedulePollService.is_visible_to_student(db, poll, student.id):
            raise HTTPException(
                status_code=status.HTTP_403_FORBIDDEN,
                detail="您未報名此調查所屬課程，無法參與投票",
            )
        voter_student_id = student.id
        voter_name = student.name
    elif voter_student_id and not SchedulePollService.is_visible_to_student(
        db, poll, voter_student_id
    ):
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail=f"學員 {voter_student_id} 未報名此調查所屬課程，無法代為投票",
        )

    if poll.status == "closed":
        raise HTTPException(
            status_code=status.HTTP_409_CONFLICT,
            detail="此調查已截止，無法再進行投票",
        )

    if not payload.slot_ids:
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail="請至少勾選一個可出席時段",
        )

    poll_slots = (
        db.query(PollTimeSlot)
        .filter(PollTimeSlot.poll_id == poll_id)
        .all()
    )
    valid_slot_ids = {s.id for s in poll_slots}
    invalid_slot_ids = [sid for sid in payload.slot_ids if sid not in valid_slot_ids]
    if invalid_slot_ids:
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail=f"無效的時段選擇: {', '.join(invalid_slot_ids)}",
        )

    existing_responses = (
        db.query(PollResponse)
        .filter(PollResponse.poll_id == poll_id)
        .all()
    )
    for resp in existing_responses:
        if voter_student_id:
            should_delete = resp.student_id == voter_student_id
        else:
            should_delete = not resp.student_id and resp.student_name == voter_name
        if should_delete:
            db.delete(resp)

    now_iso = datetime.now().isoformat()
    unique_slot_ids = list(dict.fromkeys(payload.slot_ids))
    for slot_id in unique_slot_ids:
        new_resp = PollResponse(
            id=f"resp-{uuid.uuid4().hex[:8]}",
            poll_id=poll.id,
            slot_id=slot_id,
            student_id=voter_student_id,
            student_name=voter_name,
            comment=payload.comment or "",
            voted_at=now_iso,
        )
        db.add(new_resp)

    poll.updated_at = now_iso
    db.commit()
    return _role_shaped_poll(db, poll, current_user)


@router.get(
    "/{poll_id}/summary",
    response_model=SchedulePollSummaryResponse,
    dependencies=[Depends(require_teacher_or_admin)],
)
def get_schedule_poll_summary(
    poll_id: str,
    db: Session = Depends(get_db),
) -> SchedulePollSummaryResponse:
    """Retrieve decision summary ranking time slots by vote count and recommending best slot."""
    poll = _get_poll_or_404(db, poll_id)
    poll_resp = SchedulePollService.build_poll_response(db, poll)

    ranked_slots = sorted(
        poll_resp.slots,
        key=lambda s: (-s.vote_count, s.date, s.start_time),
    )

    recommended_slot_id = (
        ranked_slots[0].id if ranked_slots and ranked_slots[0].vote_count > 0 else None
    )

    return SchedulePollSummaryResponse(
        poll_id=poll.id,
        title=poll.title,
        status=poll.status,
        min_threshold=poll.min_threshold or 0,
        selected_slot_ids=poll_resp.selected_slot_ids,
        selected_slot_id=poll_resp.selected_slot_id,
        total_voters=poll_resp.total_voters,
        recommended_slot_id=recommended_slot_id,
        ranked_slots=ranked_slots,
    )


@router.patch(
    "/{poll_id}/close",
    response_model=SchedulePollResponse,
    dependencies=[Depends(require_teacher_or_admin)],
)
def close_schedule_poll(
    poll_id: str,
    payload: SchedulePollCloseRequest,
    db: Session = Depends(get_db),
) -> SchedulePollResponse:
    """Close the poll, confirming zero or more of its slots as official class times.

    Every id must belong to this poll (400). Overlapping selections, or a clash with another
    closed poll's confirmed slots, are rejected with 409.
    """
    poll = _get_poll_or_404(db, poll_id)
    resolved_ids = SchedulePollService.resolve_close_slot_ids(payload)

    selected_slots: List[PollTimeSlot] = []
    if resolved_ids:
        poll_slots = (
            db.query(PollTimeSlot)
            .filter(PollTimeSlot.poll_id == poll_id)
            .all()
        )
        slots_by_id = {s.id: s for s in poll_slots}
        for slot_id in resolved_ids:
            if slot_id not in slots_by_id:
                raise HTTPException(
                    status_code=status.HTTP_400_BAD_REQUEST,
                    detail=f"選定的時段 ID '{slot_id}' 不存在於此調查中",
                )
            selected_slots.append(slots_by_id[slot_id])

    SchedulePollService.validate_close_slots(db, poll, selected_slots)

    poll.status = "closed"
    poll.selected_slot_ids = json.dumps(resolved_ids, ensure_ascii=False)
    poll.selected_slot_id = resolved_ids[0] if resolved_ids else None
    poll.updated_at = datetime.now().isoformat()
    db.commit()
    return SchedulePollService.build_poll_response(db, poll)


@router.delete(
    "/{poll_id}",
    status_code=status.HTTP_204_NO_CONTENT,
    dependencies=[Depends(require_teacher_or_admin)],
)
def delete_schedule_poll(poll_id: str, db: Session = Depends(get_db)) -> Response:
    """Delete a poll in any status together with its candidate slots and votes.

    Deleting a closed poll frees its confirmed slots for other polls to close on.
    """
    poll = _get_poll_or_404(db, poll_id)
    responses = db.query(PollResponse).filter(PollResponse.poll_id == poll_id).all()
    slots = db.query(PollTimeSlot).filter(PollTimeSlot.poll_id == poll_id).all()
    for row in [*responses, *slots, poll]:
        db.delete(row)
    try:
        db.commit()
    except Exception:
        db.rollback()
        raise
    return Response(status_code=status.HTTP_204_NO_CONTENT)
