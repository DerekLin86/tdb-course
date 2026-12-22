"""FastAPI router endpoints for Schedule Polls: staff management and proxy voting, personal
student links with their login-free public endpoints, and import of confirmed slots."""
import json
import uuid
from datetime import datetime
from typing import Any, Dict, List, Optional, Tuple
from fastapi import APIRouter, Depends, HTTPException, Response, status
from database import Session, get_db
from models.course import Course
from models.schedule_poll import PollResponse, PollStudentLink, PollTimeSlot, SchedulePoll
from models.student import Student
from models.user import User
from schemas.schedule_poll import (
    PollImportSessionsRequest,
    PollImportSessionsResponse,
    PollStudentLinksResponse,
    PublicPollVoteRequest,
    PublicStudentPollResponse,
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

# Personal-link endpoints: no JWT dependency at all, the token in the path is the credential.
public_router = APIRouter(
    prefix="/public/schedule-polls",
    tags=["Public Schedule Polls"],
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


def _public_link_not_found() -> HTTPException:
    """Build the standard 404 for an unusable personal link."""
    return HTTPException(
        status_code=status.HTTP_404_NOT_FOUND,
        detail="找不到此意願調查連結，可能連結無效或調查已刪除",
    )


def _resolve_public_link_or_404(
    db: Session,
    token: str,
) -> Tuple[PollStudentLink, SchedulePoll, Student]:
    """Resolve a personal link token to its link, poll and student.

    Raises the same 404 for an unknown token, a deleted poll or student, and a student who is
    no longer actively enrolled in the poll's course.
    """
    link = db.query(PollStudentLink).filter(PollStudentLink.token == token).first()
    poll = (
        db.query(SchedulePoll).filter(SchedulePoll.id == link.poll_id).first() if link else None
    )
    student = (
        db.query(Student).filter(Student.id == link.student_id).first() if link else None
    )
    if (
        link is None
        or poll is None
        or student is None
        or not SchedulePollService.is_visible_to_student(db, poll, student.id)
    ):
        raise _public_link_not_found()
    return link, poll, student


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

    with db.engine._lock:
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

        SchedulePollService.ensure_student_links(db, poll, commit=False)

        try:
            db.commit()
        except Exception:
            db.rollback()
            raise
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
    current_user: User = Depends(require_teacher_or_admin),
) -> Dict[str, Any]:
    """Staff proxy vote for a named student; students answer through their personal link.

    Idempotently replaces previous votes from the same voter while the poll is open.
    """
    voter_student_id = payload.student_id or None
    not_enrolled_error = (
        HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail=f"學員 {voter_student_id} 未報名此調查所屬課程，無法代為投票",
        )
        if voter_student_id
        else None
    )
    with db.engine._lock:
        poll = _get_poll_or_404(db, poll_id)
        if not_enrolled_error is not None and not SchedulePollService.is_visible_to_student(
            db, poll, voter_student_id
        ):
            raise not_enrolled_error

        SchedulePollService.record_poll_vote(
            db,
            poll,
            student_id=voter_student_id,
            student_name=payload.student_name,
            slot_ids=payload.slot_ids,
            comment=payload.comment or "",
            not_enrolled_error=not_enrolled_error,
        )
    return _role_shaped_poll(db, poll, current_user)


@router.get(
    "/{poll_id}/links",
    response_model=PollStudentLinksResponse,
    dependencies=[Depends(require_teacher_or_admin)],
)
def get_schedule_poll_links(
    poll_id: str,
    db: Session = Depends(get_db),
) -> PollStudentLinksResponse:
    """List each active student's personal link and answer; open polls issue missing links."""
    poll = _get_poll_or_404(db, poll_id)
    return SchedulePollService.build_student_links_response(db, poll)


@router.post(
    "/{poll_id}/import-sessions",
    response_model=PollImportSessionsResponse,
    status_code=status.HTTP_201_CREATED,
    dependencies=[Depends(require_teacher_or_admin)],
)
def import_schedule_poll_sessions(
    poll_id: str,
    payload: PollImportSessionsRequest,
    db: Session = Depends(get_db),
) -> PollImportSessionsResponse:
    """Create the course's class sessions from a closed poll's confirmed slots, once per poll.

    400 for an open poll, no confirmed slot, empty drafts or a draft outside the confirmed
    slots; 409 for a repeated import or a time overlap. Nothing is written on any error.
    """
    poll = _get_poll_or_404(db, poll_id)
    return SchedulePollService.import_poll_sessions(db, poll, payload)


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
    with db.engine._lock:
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
    """Delete a poll in any status together with its candidate slots, votes and student links.

    Deleting a closed poll frees its confirmed slots for other polls to close on.
    """
    poll = _get_poll_or_404(db, poll_id)
    responses = db.query(PollResponse).filter(PollResponse.poll_id == poll_id).all()
    slots = db.query(PollTimeSlot).filter(PollTimeSlot.poll_id == poll_id).all()
    links = db.query(PollStudentLink).filter(PollStudentLink.poll_id == poll_id).all()
    for row in [*responses, *links, *slots, poll]:
        db.delete(row)
    try:
        db.commit()
    except Exception:
        db.rollback()
        raise
    return Response(status_code=status.HTTP_204_NO_CONTENT)


@public_router.get("/{token}", response_model=PublicStudentPollResponse)
def get_public_schedule_poll(
    token: str,
    response: Response,
    db: Session = Depends(get_db),
) -> PublicStudentPollResponse:
    """Login-free poll view of a personal link: aggregate tallies and the owner's own answer."""
    _, poll, student = _resolve_public_link_or_404(db, token)
    response.headers["Cache-Control"] = "no-store"
    return SchedulePollService.build_public_student_poll_response(db, poll, student)


@public_router.post("/{token}/vote", response_model=PublicStudentPollResponse)
def vote_public_schedule_poll(
    token: str,
    payload: PublicPollVoteRequest,
    db: Session = Depends(get_db),
) -> PublicStudentPollResponse:
    """Submit or replace the link owner's answer while the poll is open (409 once closed)."""
    with db.engine._lock:
        _, poll, student = _resolve_public_link_or_404(db, token)
        SchedulePollService.record_poll_vote(
            db,
            poll,
            student_id=student.id,
            student_name=student.name,
            slot_ids=payload.slot_ids,
            comment=payload.comment,
            not_enrolled_error=_public_link_not_found(),
        )
        return SchedulePollService.build_public_student_poll_response(db, poll, student)
