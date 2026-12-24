"""apps/api/services/schedule_poll_service.py
Schedule poll read models (staff tallies, student-scoped views, latest results per course),
confirmed-slot normalization, time-slot conflict validation, personal student links,
vote recording, and the one-time import of confirmed slots as class sessions.
"""
import json
import secrets
import sqlite3
import uuid
from datetime import datetime
from typing import Dict, Iterable, List, NoReturn, Optional, Protocol, Tuple

from fastapi import HTTPException, status

from database import Session
from models.course import Course
from models.course_enrollment import CourseEnrollment
from models.schedule_poll import PollResponse, PollStudentLink, PollTimeSlot, SchedulePoll
from models.session import ClassSession
from models.student import Student
from schemas.schedule_poll import (
    PollImportSessionDraft,
    PollImportSessionsRequest,
    PollImportSessionsResponse,
    PollStudentLinkItem,
    PollStudentLinksResponse,
    PollTimeSlotInput,
    PollTimeSlotResponse,
    PublicStudentPollResponse,
    SchedulePollCloseRequest,
    SchedulePollResponse,
    StudentCoursePollOverview,
    StudentPollSlotView,
    StudentSchedulePollResponse,
)
from schemas.session import ClassSessionResponse
from services.session_service import (
    compute_day_of_week_zh,
    populate_session_roster,
    reindex_course_sessions,
)
from services.ticket_service import TicketService

IMPORTED_SESSION_MAX_CAPACITY = 10


class _SlotLike(Protocol):
    """Structural type shared by PollTimeSlot rows and PollTimeSlotInput payloads."""

    date: str
    start_time: str
    end_time: str


class SchedulePollService:
    """Builds role-shaped schedule poll views; student views never expose voter identities."""

    @staticmethod
    def _unique_ids(ids: Iterable[object]) -> List[str]:
        """Keep non-empty string ids, de-duplicated in their original order."""
        return list(dict.fromkeys(x for x in ids if isinstance(x, str) and x))

    @staticmethod
    def get_selected_slot_ids(poll: SchedulePoll) -> List[str]:
        """Return the poll's confirmed slot ids, falling back to the legacy single column.

        A non-NULL ``selected_slot_ids`` is authoritative ("[]" means none confirmed). A NULL,
        unparsable or non-list value falls back to ``[selected_slot_id]`` (or ``[]``).
        """
        if poll.selected_slot_ids is not None:
            try:
                parsed = json.loads(poll.selected_slot_ids)
            except (json.JSONDecodeError, TypeError):
                parsed = None
            if isinstance(parsed, list):
                return SchedulePollService._unique_ids(parsed)
        return [poll.selected_slot_id] if poll.selected_slot_id else []

    @staticmethod
    def resolve_close_slot_ids(payload: SchedulePollCloseRequest) -> List[str]:
        """Resolve the slots to confirm from a close request (new list first, legacy id second)."""
        if payload.selected_slot_ids is not None:
            return SchedulePollService._unique_ids(payload.selected_slot_ids)
        if payload.selected_slot_id:
            return [payload.selected_slot_id]
        return []

    @staticmethod
    def _to_minutes(hhmm: str) -> int:
        """Convert "H:MM" / "HH:MM" to minutes after midnight; raise ValueError if malformed."""
        hours, minutes = hhmm.strip().split(":")
        return int(hours) * 60 + int(minutes)

    @staticmethod
    def slots_overlap(
        date_a: str,
        start_a: str,
        end_a: str,
        date_b: str,
        start_b: str,
        end_b: str,
    ) -> bool:
        """Same date and intersecting time ranges; venue is ignored and touching edges are allowed.

        Malformed times are treated as non-overlapping, matching the frontend ``slotsOverlap``.
        """
        if date_a != date_b:
            return False
        to_minutes = SchedulePollService._to_minutes
        try:
            return to_minutes(start_a) < to_minutes(end_b) and to_minutes(start_b) < to_minutes(end_a)
        except (AttributeError, ValueError):
            return False

    @staticmethod
    def _overlaps(slot_a: _SlotLike, slot_b: _SlotLike) -> bool:
        """``slots_overlap`` applied to two slot objects."""
        return SchedulePollService.slots_overlap(
            slot_a.date, slot_a.start_time, slot_a.end_time,
            slot_b.date, slot_b.start_time, slot_b.end_time,
        )

    @staticmethod
    def _find_overlapping_pair(
        slots: List[_SlotLike],
    ) -> Optional[Tuple[_SlotLike, _SlotLike]]:
        """Return the first pair of mutually overlapping slots, or None."""
        for i, slot_a in enumerate(slots):
            for slot_b in slots[i + 1:]:
                if SchedulePollService._overlaps(slot_a, slot_b):
                    return slot_a, slot_b
        return None

    @staticmethod
    def _raise_conflict(detail: str) -> NoReturn:
        """Raise the standard 409 used for every time-slot conflict."""
        raise HTTPException(status_code=status.HTTP_409_CONFLICT, detail=detail)

    @staticmethod
    def _confirmed_slots_of_closed_polls(
        db: Session,
        exclude_poll_id: Optional[str] = None,
    ) -> List[Tuple[SchedulePoll, PollTimeSlot]]:
        """List (poll, confirmed slot) pairs across every closed poll of any course."""
        closed_polls = [
            p
            for p in db.query(SchedulePoll).filter(SchedulePoll.status == "closed").all()
            if p.id != exclude_poll_id
        ]
        confirmed_ids = {
            p.id: SchedulePollService.get_selected_slot_ids(p) for p in closed_polls
        }
        all_ids = [sid for ids in confirmed_ids.values() for sid in ids]
        if not all_ids:
            return []
        slots_by_id = {
            s.id: s
            for s in db.query(PollTimeSlot).filter(PollTimeSlot.id.in_(all_ids)).all()
        }
        pairs: List[Tuple[SchedulePoll, PollTimeSlot]] = []
        for poll in closed_polls:
            for slot_id in confirmed_ids[poll.id]:
                slot = slots_by_id.get(slot_id)
                if slot is not None and slot.poll_id == poll.id:
                    pairs.append((poll, slot))
        return pairs

    @staticmethod
    def _check_closed_poll_clash(
        db: Session,
        slots: List[_SlotLike],
        exclude_poll_id: Optional[str] = None,
    ) -> None:
        """Conflict (c): raise 409 if any slot overlaps another closed poll's confirmed slot."""
        if not slots:
            return
        confirmed = SchedulePollService._confirmed_slots_of_closed_polls(db, exclude_poll_id)
        for slot in slots:
            for other_poll, other_slot in confirmed:
                if not SchedulePollService._overlaps(slot, other_slot):
                    continue
                course = db.get(Course, other_poll.course_id) if other_poll.course_id else None
                course_part = f"課程「{course.title}」" if course else ""
                SchedulePollService._raise_conflict(
                    f"時段衝突：{slot.date} {slot.start_time}-{slot.end_time} 與"
                    f"{course_part}已結案調查「{other_poll.title}」的正式開課時段"
                    f"（{other_slot.start_time}-{other_slot.end_time}）重疊"
                )

    @staticmethod
    def validate_create_slots(db: Session, slots: List[PollTimeSlotInput]) -> None:
        """Reject (409) overlapping candidates (b) or a clash with closed polls' slots (c)."""
        pair = SchedulePollService._find_overlapping_pair(slots)
        if pair:
            slot_i, slot_j = pair
            SchedulePollService._raise_conflict(
                f"候選時段彼此衝突：{slot_i.date} {slot_i.start_time}-{slot_i.end_time} 與 "
                f"{slot_j.start_time}-{slot_j.end_time} 時段重疊"
            )
        SchedulePollService._check_closed_poll_clash(db, slots)

    @staticmethod
    def validate_close_slots(
        db: Session,
        poll: SchedulePoll,
        selected_slots: List[PollTimeSlot],
    ) -> None:
        """Reject (409) overlapping selections (a) or a clash with other closed polls (c)."""
        pair = SchedulePollService._find_overlapping_pair(selected_slots)
        if pair:
            slot_a, slot_b = pair
            SchedulePollService._raise_conflict(
                f"選定的開課時段彼此衝突：{slot_a.date} {slot_a.start_time}-{slot_a.end_time} 與 "
                f"{slot_b.start_time}-{slot_b.end_time} 時段重疊"
            )
        SchedulePollService._check_closed_poll_clash(db, selected_slots, exclude_poll_id=poll.id)

    @staticmethod
    def build_poll_response(db: Session, poll: SchedulePoll) -> SchedulePollResponse:
        """Query slots and responses for a poll, compute tallies, and build the staff view."""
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

        slot_responses_map: Dict[str, List[PollResponse]] = {}
        for r in responses:
            slot_responses_map.setdefault(r.slot_id, []).append(r)

        enriched_slots: List[PollTimeSlotResponse] = []
        for s in slots:
            resps = slot_responses_map.get(s.id, [])
            voter_names = [r.student_name for r in resps]
            voter_student_ids = [r.student_id for r in resps if r.student_id]
            meets_threshold = len(resps) > 0 and len(resps) >= (poll.min_threshold or 0)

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
        course = db.get(Course, poll.course_id) if poll.course_id else None
        selected_slot_ids = SchedulePollService.get_selected_slot_ids(poll)

        return SchedulePollResponse(
            id=poll.id,
            course_id=poll.course_id,
            course_title=course.title if course else None,
            title=poll.title,
            description=poll.description or "",
            start_date=poll.start_date,
            end_date=poll.end_date,
            min_threshold=poll.min_threshold or 0,
            status=poll.status,
            selected_slot_ids=selected_slot_ids,
            selected_slot_id=selected_slot_ids[0] if selected_slot_ids else None,
            created_at=str(poll.created_at) if poll.created_at else None,
            updated_at=str(poll.updated_at) if poll.updated_at else None,
            slots=enriched_slots,
            total_voters=len(distinct_voters),
            imported_at=str(poll.imported_at) if poll.imported_at else None,
        )

    @staticmethod
    def build_student_poll_response(
        db: Session,
        poll: SchedulePoll,
        student_id: Optional[str],
    ) -> StudentSchedulePollResponse:
        """Build the student view: aggregate tallies plus only the caller's own answer."""
        staff_view = SchedulePollService.build_poll_response(db, poll)
        own_responses = (
            db.query(PollResponse)
            .filter(
                PollResponse.poll_id == poll.id,
                PollResponse.student_id == student_id,
            )
            .all()
            if student_id
            else []
        )
        own_slot_ids = {r.slot_id for r in own_responses}
        my_comment = next((r.comment for r in own_responses if r.comment), "")

        slot_views = [
            StudentPollSlotView(
                id=s.id,
                poll_id=s.poll_id,
                date=s.date,
                day_of_week=s.day_of_week,
                start_time=s.start_time,
                end_time=s.end_time,
                venue_name=s.venue_name,
                vote_count=s.vote_count,
                meets_threshold=s.meets_threshold,
            )
            for s in staff_view.slots
        ]

        return StudentSchedulePollResponse(
            id=staff_view.id,
            course_id=staff_view.course_id,
            course_title=staff_view.course_title,
            title=staff_view.title,
            description=staff_view.description,
            start_date=staff_view.start_date,
            end_date=staff_view.end_date,
            min_threshold=staff_view.min_threshold,
            status=staff_view.status,
            selected_slot_ids=staff_view.selected_slot_ids,
            selected_slot_id=staff_view.selected_slot_id,
            created_at=staff_view.created_at,
            updated_at=staff_view.updated_at,
            slots=slot_views,
            total_voters=staff_view.total_voters,
            my_slot_ids=[s.id for s in staff_view.slots if s.id in own_slot_ids],
            has_responded=bool(own_responses),
            my_comment=my_comment or "",
        )

    @staticmethod
    def active_course_ids(db: Session, student_id: Optional[str]) -> List[str]:
        """Return sorted ids of courses the student is actively enrolled in."""
        if not student_id:
            return []
        enrollments = (
            db.query(CourseEnrollment)
            .filter(
                CourseEnrollment.student_id == student_id,
                CourseEnrollment.status == "active",
            )
            .all()
        )
        return sorted({e.course_id for e in enrollments if e.course_id})

    @staticmethod
    def is_visible_to_student(
        db: Session,
        poll: SchedulePoll,
        student_id: Optional[str],
    ) -> bool:
        """A poll is visible to a student only if it belongs to one of their active courses."""
        if not poll.course_id:
            return False
        return poll.course_id in SchedulePollService.active_course_ids(db, student_id)

    @staticmethod
    def latest_per_course(
        db: Session,
        student_id: Optional[str],
    ) -> List[StudentCoursePollOverview]:
        """Per active course: newest open and newest closed poll; courses with neither omitted."""
        course_ids = SchedulePollService.active_course_ids(db, student_id)
        if not course_ids:
            return []

        polls = (
            db.query(SchedulePoll)
            .filter(SchedulePoll.course_id.in_(course_ids))
            .all()
        )
        polls_by_course: Dict[str, List[SchedulePoll]] = {}
        for poll in polls:
            polls_by_course.setdefault(poll.course_id, []).append(poll)

        overviews: List[StudentCoursePollOverview] = []
        for course_id in course_ids:
            newest_first = sorted(
                polls_by_course.get(course_id, []),
                key=SchedulePollService._recency_key,
                reverse=True,
            )
            open_poll = next((p for p in newest_first if p.status == "open"), None)
            closed_poll = next((p for p in newest_first if p.status == "closed"), None)
            if open_poll is None and closed_poll is None:
                continue

            course = db.get(Course, course_id)
            overviews.append(
                StudentCoursePollOverview(
                    course_id=course_id,
                    course_title=course.title if course else "",
                    open_poll=(
                        SchedulePollService.build_student_poll_response(db, open_poll, student_id)
                        if open_poll
                        else None
                    ),
                    latest_closed_poll=(
                        SchedulePollService.build_student_poll_response(db, closed_poll, student_id)
                        if closed_poll
                        else None
                    ),
                )
            )
        return overviews

    @staticmethod
    def _recency_key(poll: SchedulePoll) -> Tuple[str, str]:
        """Sort key: creation timestamp (ISO string), then id as a deterministic tie-break."""
        return (str(poll.created_at or ""), poll.id)

    @staticmethod
    def _links_of_poll(db: Session, poll_id: str) -> List[PollStudentLink]:
        """List every personal link issued for a poll."""
        return db.query(PollStudentLink).filter(PollStudentLink.poll_id == poll_id).all()

    @staticmethod
    def _reload_poll_or_404(db: Session, poll: SchedulePoll) -> SchedulePoll:
        """Re-read the poll row by id; 404 when it was deleted after the caller loaded it."""
        reloaded = db.query(SchedulePoll).filter(SchedulePoll.id == poll.id).first()
        if reloaded is None:
            raise HTTPException(
                status_code=status.HTTP_404_NOT_FOUND,
                detail=f"找不到開課時段意願調查: {poll.id}",
            )
        return reloaded

    @staticmethod
    def ensure_student_links(
        db: Session,
        poll: SchedulePoll,
        *,
        commit: bool = True,
    ) -> List[PollStudentLink]:
        """Issue a personal link to every active student of the poll's course that lacks one.

        Existing links keep their token. With ``commit=False`` the new links are only staged in
        the session. A concurrent issuer winning the (poll, student) unique constraint is not an
        error: the transaction is rolled back and the links already stored are returned.
        """
        if not poll.course_id:
            return SchedulePollService._links_of_poll(db, poll.id)

        with db.engine._lock:
            if commit:
                # commit() upserts every loaded row: re-read the poll first so a concurrent
                # delete, close or import is neither written back nor issued links.
                poll = SchedulePollService._reload_poll_or_404(db, poll)
            links = SchedulePollService._links_of_poll(db, poll.id)
            linked_student_ids = {link.student_id for link in links}
            enrollments = (
                db.query(CourseEnrollment)
                .filter(
                    CourseEnrollment.course_id == poll.course_id,
                    CourseEnrollment.status == "active",
                )
                .all()
            )
            created: List[PollStudentLink] = []
            for student_id in sorted({e.student_id for e in enrollments}):
                if student_id in linked_student_ids or db.get(Student, student_id) is None:
                    continue
                new_id = f"plink-{uuid.uuid4().hex}"
                assert db.get(PollStudentLink, new_id) is None, "poll student link id collision"
                link = PollStudentLink(
                    id=new_id,
                    poll_id=poll.id,
                    student_id=student_id,
                    token=secrets.token_urlsafe(32),
                )
                db.add(link)
                created.append(link)

            if created and commit:
                try:
                    db.commit()
                except sqlite3.IntegrityError:
                    db.rollback()
                    return SchedulePollService._links_of_poll(db, poll.id)
                except Exception:
                    db.rollback()
                    raise
            return links + created

    @staticmethod
    def record_poll_vote(
        db: Session,
        poll: SchedulePoll,
        *,
        student_id: Optional[str],
        student_name: str,
        slot_ids: List[str],
        comment: str = "",
        not_enrolled_error: Optional[HTTPException] = None,
    ) -> None:
        """Replace one voter's answer on an open poll with the given slots.

        The voter is ``student_id`` when given, otherwise the name-only voter ``student_name``
        (staff proxy vote). Raises 409 on a closed poll and 400 on an empty or foreign slot list.
        When ``not_enrolled_error`` is given, a ``student_id`` voter who is no longer actively
        enrolled in the poll's course is rejected with that error before anything is written.
        """
        with db.engine._lock:
            # Reload first: the checks and the commit below must see the stored poll.
            poll = SchedulePollService._reload_poll_or_404(db, poll)
            if (
                student_id
                and not_enrolled_error is not None
                and not SchedulePollService.is_visible_to_student(db, poll, student_id)
            ):
                raise not_enrolled_error
            if poll.status == "closed":
                raise HTTPException(
                    status_code=status.HTTP_409_CONFLICT,
                    detail="此調查已截止，無法再進行投票",
                )
            if not slot_ids:
                raise HTTPException(
                    status_code=status.HTTP_400_BAD_REQUEST,
                    detail="請至少勾選一個可出席時段",
                )

            poll_slots = db.query(PollTimeSlot).filter(PollTimeSlot.poll_id == poll.id).all()
            valid_slot_ids = {s.id for s in poll_slots}
            invalid_slot_ids = [sid for sid in slot_ids if sid not in valid_slot_ids]
            if invalid_slot_ids:
                raise HTTPException(
                    status_code=status.HTTP_400_BAD_REQUEST,
                    detail=f"無效的時段選擇: {', '.join(invalid_slot_ids)}",
                )

            if student_id:
                previous = (
                    db.query(PollResponse)
                    .filter(
                        PollResponse.poll_id == poll.id,
                        PollResponse.student_id == student_id,
                    )
                    .all()
                )
            else:
                previous = [
                    resp
                    for resp in db.query(PollResponse).filter(PollResponse.poll_id == poll.id).all()
                    if not resp.student_id and resp.student_name == student_name
                ]
            for resp in previous:
                db.delete(resp)

            now_iso = datetime.now().isoformat()
            for slot_id in list(dict.fromkeys(slot_ids)):
                resp_id = f"resp-{uuid.uuid4().hex}"
                assert db.get(PollResponse, resp_id) is None, "poll response id collision"
                db.add(
                    PollResponse(
                        id=resp_id,
                        poll_id=poll.id,
                        slot_id=slot_id,
                        student_id=student_id or None,
                        student_name=student_name,
                        comment=comment or "",
                        voted_at=now_iso,
                    )
                )

            poll.updated_at = now_iso
            try:
                db.commit()
            except Exception:
                db.rollback()
                raise

    @staticmethod
    def build_student_links_response(db: Session, poll: SchedulePoll) -> PollStudentLinksResponse:
        """Build the staff list of personal links with each student's answer.

        While the poll is open, active students without a link get one first. Only students
        that still exist and are actively enrolled in the poll's course are listed and counted.
        """
        with db.engine._lock:
            poll = SchedulePollService._reload_poll_or_404(db, poll)
            if poll.status == "open":
                links = SchedulePollService.ensure_student_links(db, poll, commit=True)
            else:
                links = SchedulePollService._links_of_poll(db, poll.id)

        slot_order = [
            s.id for s in db.query(PollTimeSlot).filter(PollTimeSlot.poll_id == poll.id).all()
        ]
        responses_by_student: Dict[str, List[PollResponse]] = {}
        for resp in db.query(PollResponse).filter(PollResponse.poll_id == poll.id).all():
            if resp.student_id:
                responses_by_student.setdefault(resp.student_id, []).append(resp)

        items: List[PollStudentLinkItem] = []
        for link in links:
            student = db.query(Student).filter(Student.id == link.student_id).first()
            if student is None or not SchedulePollService.is_visible_to_student(
                db, poll, link.student_id
            ):
                continue
            own = responses_by_student.get(link.student_id, [])
            own_slot_ids = {r.slot_id for r in own}
            items.append(
                PollStudentLinkItem(
                    student_id=student.id,
                    student_name=student.name,
                    phone=student.phone,
                    token=link.token,
                    has_responded=bool(own),
                    selected_slot_ids=[sid for sid in slot_order if sid in own_slot_ids],
                    comment=next((r.comment for r in own if r.comment), ""),
                    voted_at=max((str(r.voted_at) for r in own if r.voted_at), default=None),
                )
            )
        items.sort(key=lambda item: (item.student_name, item.student_id))

        return PollStudentLinksResponse(
            poll_id=poll.id,
            course_id=poll.course_id,
            total_students=len(items),
            responded_count=sum(1 for item in items if item.has_responded),
            items=items,
        )

    @staticmethod
    def build_public_student_poll_response(
        db: Session,
        poll: SchedulePoll,
        student: Student,
    ) -> PublicStudentPollResponse:
        """Build the personal-link view: the student view plus the link owner's own name
        and remaining class total."""
        student_view = SchedulePollService.build_student_poll_response(db, poll, student.id)
        return PublicStudentPollResponse(
            **student_view.model_dump(),
            student_name=student.name,
            total_remaining_count=TicketService.get_total_remaining_count(db, student.id),
        )

    @staticmethod
    def _validate_import_drafts(
        db: Session,
        poll: SchedulePoll,
        course: Course,
        drafts: List[PollImportSessionDraft],
    ) -> None:
        """Reject drafts that are empty or not one-per-confirmed-slot (400), or that overlap
        each other or a non-cancelled session of the course (409)."""
        poll_slot_ids = {
            s.id for s in db.query(PollTimeSlot).filter(PollTimeSlot.poll_id == poll.id).all()
        }
        confirmed_ids = {
            sid for sid in SchedulePollService.get_selected_slot_ids(poll) if sid in poll_slot_ids
        }
        if not confirmed_ids:
            raise HTTPException(
                status_code=status.HTTP_400_BAD_REQUEST,
                detail="此調查沒有已確認的開課時段，無法匯入課程",
            )
        if not drafts:
            raise HTTPException(
                status_code=status.HTTP_400_BAD_REQUEST,
                detail="請至少保留一筆課堂草稿",
            )

        seen_slot_ids = set()
        for draft in drafts:
            if draft.source_slot_id not in confirmed_ids:
                raise HTTPException(
                    status_code=status.HTTP_400_BAD_REQUEST,
                    detail=f"時段 '{draft.source_slot_id}' 不是此調查已確認的開課時段",
                )
            if draft.source_slot_id in seen_slot_ids:
                raise HTTPException(
                    status_code=status.HTTP_400_BAD_REQUEST,
                    detail=f"時段 '{draft.source_slot_id}' 重複出現在課堂草稿中",
                )
            seen_slot_ids.add(draft.source_slot_id)

        pair = SchedulePollService._find_overlapping_pair(drafts)
        if pair:
            draft_a, draft_b = pair
            SchedulePollService._raise_conflict(
                f"課堂草稿彼此衝突：{draft_a.date} {draft_a.start_time}-{draft_a.end_time} 與 "
                f"{draft_b.start_time}-{draft_b.end_time} 時段重疊"
            )

        existing_sessions = (
            db.query(ClassSession)
            .filter(ClassSession.course_id == course.id, ClassSession.status != "cancelled")
            .all()
        )
        conflict_count = sum(
            1
            for draft in drafts
            if any(SchedulePollService._overlaps(draft, existing) for existing in existing_sessions)
        )
        if conflict_count > 0:
            SchedulePollService._raise_conflict(
                f"有 {conflict_count} 筆課堂草稿與該課程既有課堂時間重疊，已取消本次匯入"
            )

    @staticmethod
    def import_poll_sessions(
        db: Session,
        poll: SchedulePoll,
        payload: PollImportSessionsRequest,
    ) -> PollImportSessionsResponse:
        """Create the poll's course sessions from the reviewed drafts, once per poll.

        Requires a closed, not yet imported poll (400 / 409). Sessions take the course defaults,
        get the active roster and re-index the course; everything commits in one transaction.
        """
        # Process-wide lock from the first check to the commit, so two imports cannot both pass.
        with db.engine._lock:
            poll = SchedulePollService._reload_poll_or_404(db, poll)
            if poll.status != "closed":
                raise HTTPException(
                    status_code=status.HTTP_400_BAD_REQUEST,
                    detail="調查尚未結案，無法匯入課程",
                )
            if poll.imported_at is not None:
                SchedulePollService._raise_conflict("此調查已匯入課程，不可重複匯入")
            if not poll.course_id:
                raise HTTPException(
                    status_code=status.HTTP_400_BAD_REQUEST,
                    detail="此調查未綁定課程，無法匯入課程",
                )
            course = db.query(Course).filter(Course.id == poll.course_id).first()
            if course is None:
                raise HTTPException(
                    status_code=status.HTTP_404_NOT_FOUND,
                    detail=f"找不到指定的課程: {poll.course_id}",
                )
            SchedulePollService._validate_import_drafts(db, poll, course, payload.sessions)

            created_sessions: List[ClassSession] = []
            for index, draft in enumerate(payload.sessions, start=1):
                session_id = f"session-{uuid.uuid4().hex}"
                assert db.get(ClassSession, session_id) is None, "class session id collision"
                session = ClassSession(
                    id=session_id,
                    course_id=course.id,
                    date=draft.date,
                    day_of_week=compute_day_of_week_zh(draft.date),
                    start_time=draft.start_time,
                    end_time=draft.end_time,
                    title=f"{course.title} (第 {index} 堂)",
                    venue_name=draft.venue_name,
                    venue_cost=course.default_venue_cost,
                    teacher_fee=course.default_teacher_fee,
                    fee_per_student=course.default_fee_per_student,
                    min_threshold=course.min_threshold,
                    max_capacity=IMPORTED_SESSION_MAX_CAPACITY,
                    other_cost=0,
                    status="scheduled",
                )
                db.add(session)
                created_sessions.append(session)

            for session in created_sessions:
                populate_session_roster(db, session)
            reindex_course_sessions(db, course.id, created_sessions)

            now_iso = datetime.now().isoformat()
            poll.imported_at = now_iso
            poll.updated_at = now_iso
            try:
                db.commit()
            except Exception:
                db.rollback()
                raise

        for session in created_sessions:
            db.refresh(session)
        created_sessions.sort(key=lambda s: (s.date, s.start_time))
        return PollImportSessionsResponse(
            poll=SchedulePollService.build_poll_response(db, poll),
            created_sessions=[ClassSessionResponse.model_validate(s) for s in created_sessions],
        )
