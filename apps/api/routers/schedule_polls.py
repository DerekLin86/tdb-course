"""FastAPI router endpoints for Schedule Polls, Student Voting, and Teacher Decision Summary."""
import uuid
from datetime import datetime
from typing import List
from fastapi import APIRouter, Depends, HTTPException, status
from database import Session, get_db
from models.schedule_poll import PollResponse, PollTimeSlot, SchedulePoll
from schemas.schedule_poll import (
    PollTimeSlotResponse,
    SchedulePollCloseRequest,
    SchedulePollCreate,
    SchedulePollResponse,
    SchedulePollSummaryResponse,
    SchedulePollVoteRequest,
)

router = APIRouter(prefix="/schedule-polls", tags=["Schedule Polls"])


def _build_poll_response(db: Session, poll: SchedulePoll) -> SchedulePollResponse:
    """Helper to query slots and responses for a poll, compute tallies, and build schema."""
    slots = (
        db.query(PollTimeSlot)
        .filter(PollTimeSlot.poll_id == poll.id)
        .all()
    )
    responses = (
        db.query(PollResponse)
        .filter(PollResponse.poll_id == poll.id)
        .all()
    )

    slot_responses_map: dict[str, list[PollResponse]] = {}
    for r in responses:
        slot_responses_map.setdefault(r.slot_id, []).append(r)

    enriched_slots: List[PollTimeSlotResponse] = []
    for s in slots:
        resps = slot_responses_map.get(s.id, [])
        voter_names = [r.student_name for r in resps]
        voter_student_ids = [r.student_id for r in resps if r.student_id]
        meets_threshold = len(resps) >= poll.min_threshold

        enriched_slots.append(
            PollTimeSlotResponse(
                id=s.id,
                poll_id=s.poll_id,
                date=s.date,
                day_of_week=s.day_of_week,
                start_time=s.start_time,
                end_time=s.end_time,
                venue_name=s.venue_name,
                vote_count=len(resps),
                voter_names=voter_names,
                voter_student_ids=voter_student_ids,
                meets_threshold=meets_threshold,
            )
        )

    distinct_voters = {r.student_id or r.student_name for r in responses}

    return SchedulePollResponse(
        id=poll.id,
        title=poll.title,
        description=poll.description or "",
        start_date=poll.start_date,
        end_date=poll.end_date,
        min_threshold=poll.min_threshold,
        status=poll.status,
        selected_slot_id=poll.selected_slot_id,
        created_at=str(poll.created_at) if poll.created_at else None,
        updated_at=str(poll.updated_at) if poll.updated_at else None,
        slots=enriched_slots,
        total_voters=len(distinct_voters),
    )


@router.get("", response_model=List[SchedulePollResponse])
def list_schedule_polls(db: Session = Depends(get_db)) -> List[SchedulePollResponse]:
    """Retrieve all schedule availability polls."""
    polls = db.query(SchedulePoll).all()
    return [_build_poll_response(db, poll) for poll in polls]


@router.post(
    "",
    response_model=SchedulePollResponse,
    status_code=status.HTTP_201_CREATED,
)
def create_schedule_poll(
    payload: SchedulePollCreate,
    db: Session = Depends(get_db),
) -> SchedulePollResponse:
    """Create a new schedule poll with candidate time slots."""
    if not payload.slots:
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail="開課意願調查必須提供至少一個可選時段",
        )

    poll_id = payload.id or f"poll-{uuid.uuid4().hex[:8]}"
    existing = db.query(SchedulePoll).filter(SchedulePoll.id == poll_id).first()
    if existing:
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail=f"調查 ID '{poll_id}' 已存在",
        )

    now_iso = datetime.now().isoformat()
    poll = SchedulePoll(
        id=poll_id,
        title=payload.title,
        description=payload.description or "",
        start_date=payload.start_date,
        end_date=payload.end_date,
        min_threshold=payload.min_threshold,
        status="open",
        selected_slot_id=None,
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
    return _build_poll_response(db, poll)


@router.get("/{poll_id}", response_model=SchedulePollResponse)
def get_schedule_poll(
    poll_id: str,
    db: Session = Depends(get_db),
) -> SchedulePollResponse:
    """Retrieve details for a single schedule poll."""
    poll = db.query(SchedulePoll).filter(SchedulePoll.id == poll_id).first()
    if not poll:
        raise HTTPException(
            status_code=status.HTTP_404_NOT_FOUND,
            detail=f"找不到開課時段意願調查: {poll_id}",
        )
    return _build_poll_response(db, poll)


@router.post("/{poll_id}/vote", response_model=SchedulePollResponse)
def vote_schedule_poll(
    poll_id: str,
    payload: SchedulePollVoteRequest,
    db: Session = Depends(get_db),
) -> SchedulePollResponse:
    """Submit student availability vote. Idempotently replaces previous votes from this student."""
    poll = db.query(SchedulePoll).filter(SchedulePoll.id == poll_id).first()
    if not poll:
        raise HTTPException(
            status_code=status.HTTP_404_NOT_FOUND,
            detail=f"找不到開課時段意願調查: {poll_id}",
        )

    if poll.status == "closed":
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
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
        should_delete = False
        if payload.student_id and resp.student_id == payload.student_id:
            should_delete = True
        elif resp.student_name == payload.student_name:
            should_delete = True

        if should_delete:
            db.delete(resp)

    now_iso = datetime.now().isoformat()
    unique_slot_ids = list(dict.fromkeys(payload.slot_ids))
    for slot_id in unique_slot_ids:
        new_resp = PollResponse(
            id=f"resp-{uuid.uuid4().hex[:8]}",
            poll_id=poll.id,
            slot_id=slot_id,
            student_id=payload.student_id,
            student_name=payload.student_name,
            comment=payload.comment or "",
            voted_at=now_iso,
        )
        db.add(new_resp)

    poll.updated_at = now_iso
    db.commit()
    return _build_poll_response(db, poll)


@router.get("/{poll_id}/summary", response_model=SchedulePollSummaryResponse)
def get_schedule_poll_summary(
    poll_id: str,
    db: Session = Depends(get_db),
) -> SchedulePollSummaryResponse:
    """Retrieve decision summary ranking time slots by vote count and recommending best slot."""
    poll = db.query(SchedulePoll).filter(SchedulePoll.id == poll_id).first()
    if not poll:
        raise HTTPException(
            status_code=status.HTTP_404_NOT_FOUND,
            detail=f"找不到開課時段意願調查: {poll_id}",
        )

    poll_resp = _build_poll_response(db, poll)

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
        min_threshold=poll.min_threshold,
        selected_slot_id=poll.selected_slot_id,
        total_voters=poll_resp.total_voters,
        recommended_slot_id=recommended_slot_id,
        ranked_slots=ranked_slots,
    )


@router.patch("/{poll_id}/close", response_model=SchedulePollResponse)
def close_schedule_poll(
    poll_id: str,
    payload: SchedulePollCloseRequest,
    db: Session = Depends(get_db),
) -> SchedulePollResponse:
    """Close the poll with optional finalized opening slot selection."""
    poll = db.query(SchedulePoll).filter(SchedulePoll.id == poll_id).first()
    if not poll:
        raise HTTPException(
            status_code=status.HTTP_404_NOT_FOUND,
            detail=f"找不到開課時段意願調查: {poll_id}",
        )

    if payload.selected_slot_id:
        poll_slots = (
            db.query(PollTimeSlot)
            .filter(PollTimeSlot.poll_id == poll_id)
            .all()
        )
        valid_slot_ids = {s.id for s in poll_slots}
        if payload.selected_slot_id not in valid_slot_ids:
            raise HTTPException(
                status_code=status.HTTP_400_BAD_REQUEST,
                detail=f"選定的時段 ID '{payload.selected_slot_id}' 不存在於此調查中",
            )

    poll.status = "closed"
    poll.selected_slot_id = payload.selected_slot_id
    poll.updated_at = datetime.now().isoformat()
    db.commit()
    return _build_poll_response(db, poll)
