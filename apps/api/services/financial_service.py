"""apps/api/services/financial_service.py
Class session break-even financials, ticket unit prices, and 4-person risk alert.
"""
from collections import Counter
import math
import sqlite3
from typing import Any, Dict, Iterable, Iterator, List, Optional
from database import Session, select
from models.attendance import CHARGED_STATUSES, AttendanceRecord
from models.course_enrollment import CourseEnrollment
from models.session import ClassSession
from services import session_service

# A sum of divided prices can land just below a half that it equals exactly; this lifts it back.
_ROUNDING_TOLERANCE = 1e-6


def _pack_unit_price(pack: Optional[sqlite3.Row]) -> Optional[float]:
    """What one class of the pack cost, 0 for a free pack. None without a pack, a price or a total."""
    if pack is None or pack["price_paid"] is None or pack["total_count"] <= 0:
        return None
    return pack["price_paid"] / pack["total_count"]


def _packs_by_student(db: Session, student_ids: Iterable[str]) -> Dict[str, List[sqlite3.Row]]:
    """Every pack of the students, each list by expiry date, purchase date and id. One query."""
    ids = list(set(student_ids))
    packs: Dict[str, List[sqlite3.Row]] = {student_id: [] for student_id in ids}
    if not ids:
        return packs
    placeholders = ", ".join("?" for _ in ids)
    with db.engine._lock:
        rows = db.engine.get_connection().execute(
            "SELECT id, student_id, total_count, remaining_count, price_paid FROM ticket_packs "
            f"WHERE student_id IN ({placeholders}) "
            "ORDER BY expiry_date ASC, purchase_date ASC, id ASC",
            ids,
        ).fetchall()
    for row in rows:
        packs[row["student_id"]].append(row)
    return packs


def _unrecorded_uses(packs: List[sqlite3.Row], recorded: Counter) -> Iterator[sqlite3.Row]:
    """Yields a pack once for each of its used tickets that no attendance record names."""
    for pack in packs:
        used = pack["total_count"] - pack["remaining_count"]
        for _ in range(used - recorded[pack["id"]]):
            yield pack


class FinancialService:
    """Calculates class session financials, effective revenue, and break-even status."""

    @staticmethod
    def resolve_unit_prices(
        db: Session, records: List[AttendanceRecord]
    ) -> Dict[str, Optional[float]]:
        """What the ticket behind each record cost, by record id; None when nothing was deducted.

        A deducted record is priced by the pack it names. One that names none is matched, in order
        of class date, start time and record id, to the student's used tickets that no record names,
        earliest expiring pack first. Without a usable pack price the class fee applies.
        The records only select the prices returned: the matching covers every pack and every
        deducted record of their students, in all courses, so a record has the same price wherever
        it is read. Two SELECTs whatever the number of records; loads no row into the session and
        writes nothing.
        """
        student_ids = list({record.student_id for record in records})
        if not student_ids:
            return {}
        placeholders = ", ".join("?" for _ in student_ids)
        with db.engine._lock:
            packs = _packs_by_student(db, student_ids)
            deducted = db.engine.get_connection().execute(
                "SELECT a.id, a.student_id, a.ticket_pack_id, s.fee_per_student "
                "FROM attendance_records a LEFT JOIN class_sessions s ON s.id = a.session_id "
                f"WHERE a.student_id IN ({placeholders}) AND a.deducted_count > 0 "
                "ORDER BY s.id IS NULL, s.date, s.start_time, a.id",
                student_ids,
            ).fetchall()

        pack_by_id = {pack["id"]: pack for owned in packs.values() for pack in owned}
        recorded = Counter(row["ticket_pack_id"] for row in deducted if row["ticket_pack_id"])
        unrecorded = {
            student_id: _unrecorded_uses(owned, recorded) for student_id, owned in packs.items()
        }
        prices: Dict[str, Optional[float]] = {}
        for row in deducted:
            if row["ticket_pack_id"]:
                pack = pack_by_id.get(row["ticket_pack_id"])
            else:
                pack = next(unrecorded[row["student_id"]], None)
            price = _pack_unit_price(pack)
            prices[row["id"]] = row["fee_per_student"] if price is None else price
        return {record.id: prices.get(record.id) for record in records}

    @staticmethod
    def estimate_unit_prices(
        db: Session, student_ids: Iterable[str]
    ) -> Dict[str, Optional[float]]:
        """What a class not yet charged would cost each student: the unit price of the earliest
        expiring pack with tickets left. None without such a pack or without a price on it.
        """
        return {
            student_id: _pack_unit_price(
                next((pack for pack in owned if pack["remaining_count"] > 0), None)
            )
            for student_id, owned in _packs_by_student(db, student_ids).items()
        }

    @staticmethod
    def get_session_financials(db: Session, session_id: str) -> Dict[str, Any]:
        """Computes real-time financial stats and risk indicators for a class session.

        The roster is the class's attendance records plus, until the class has ended, the active
        enrollments of its course that have no record yet, counted as 'registered'. Attended, late
        leave and absent are always billed; 'registered' only until the class has ended. Revenue is
        rounded half up once per class. The teacher fee is not part of the cost, and a cancelled
        class has no revenue and no net profit.
        """
        with db.engine._lock:
            session = db.get_fresh(ClassSession, session_id)
            if not session:
                raise ValueError("查無該課堂")

            stmt = select(AttendanceRecord).where(AttendanceRecord.session_id == session_id)
            records = session_service.roster_records(db, db.scalars(stmt).all())
            has_ended = session_service.has_session_ended(session, session_service.taipei_now())
            registered_ids = [r.student_id for r in records if r.status == "registered"]
            if session.course_id and not has_ended:
                enrollments = db.query(CourseEnrollment).filter(
                    CourseEnrollment.course_id == session.course_id,
                    CourseEnrollment.status == "active",
                ).all()
                enrolled = session_service.existing_student_ids(
                    db, (enrollment.student_id for enrollment in enrollments)
                )
                registered_ids += sorted(enrolled - {r.student_id for r in records})

            charged = [r for r in records if r.status in CHARGED_STATUSES]
            unit_prices = FinancialService.resolve_unit_prices(db, charged)
            billed = [unit_prices[r.id] for r in charged]
            if not has_ended:
                estimates = FinancialService.estimate_unit_prices(db, registered_ids)
                billed += [estimates[student_id] for student_id in registered_ids]

        is_cancelled = session.status == "cancelled"
        amount = 0.0
        for price in billed:
            amount += session.fee_per_student if price is None else price
        effective_revenue = 0 if is_cancelled else math.floor(amount + 0.5 + _ROUNDING_TOLERANCE)
        total_cost = session.venue_cost + session.other_cost

        counts = Counter(r.status for r in records)
        expected_attendees = len(registered_ids) + counts["attended"]
        return {
            "total_capacity": session.max_capacity,
            "expected_attendees": expected_attendees,
            "actual_attended_count": counts["attended"],
            "advance_leave_count": counts["leave_advance"],
            "late_leave_count": counts["leave_late"],
            "absent_count": counts["absent"],
            "min_threshold": session.min_threshold,
            "is_at_risk": expected_attendees < session.min_threshold,
            "effective_revenue": effective_revenue,
            "venue_cost": session.venue_cost,
            "other_cost": session.other_cost,
            "total_cost": total_cost,
            "estimated_net_profit": 0 if is_cancelled else effective_revenue - total_cost,
        }
