"""apps/api/services/ticket_service.py
Ticket pack management: purchase, FIFO deduction, refund, expiry extension.
"""
from datetime import date, datetime, timedelta
from typing import Any, Dict, List, Optional
import uuid
from fastapi import HTTPException
from database import Session, select, desc, asc
from models.student import Student, TicketPack


class TicketService:
    """Encapsulates business operations for student ticket packs."""

    PACK_CONFIGS: Dict[str, Dict[str, Any]] = {
        "5_class": {"total_count": 5, "validity_days": 60, "price_paid": 3000},
        "10_class": {"total_count": 10, "validity_days": 100, "price_paid": 6000},
        "single": {"total_count": 1, "validity_days": 30, "price_paid": 600},
        "trial": {"total_count": 1, "validity_days": 14, "price_paid": 400},
    }

    @staticmethod
    def purchase_pack(
        db: Session,
        student_id: str,
        pack_type: str,
        total_count: Optional[int] = None,
        validity_days: Optional[int] = None,
        price_paid: Optional[int] = None,
        pack_id: Optional[str] = None,
    ) -> TicketPack:
        """Purchases and activates a new ticket pack for a student.
        Repeating a purchase with the same pack_id returns the stored pack as it is now, so a
        client that got no answer can safely retry; an id used for anything else is a 409.
        """
        config = TicketService.PACK_CONFIGS.get(
            pack_type, {"total_count": 5, "validity_days": 60, "price_paid": 3000}
        )
        count = total_count if total_count is not None else config["total_count"]
        days = validity_days if validity_days is not None else config["validity_days"]
        price = price_paid if price_paid is not None else config["price_paid"]

        with db.write_lock():
            # Before the trial limit, which a retried trial purchase would otherwise hit.
            existing = db.get_fresh(TicketPack, pack_id) if pack_id else None
            if existing:
                if (existing.student_id, existing.type, existing.total_count) == (
                    student_id, pack_type, count
                ):
                    return existing
                raise HTTPException(
                    status_code=409,
                    detail="此票卡編號已被使用，請重新整理後再試",
                )

            if pack_type == "trial":
                stmt = (
                    select(TicketPack).where(
                        TicketPack.student_id == student_id,
                        TicketPack.type == "trial"
                    )
                )
                existing_trial = db.scalars(stmt).first()
                if existing_trial:
                    raise HTTPException(
                        status_code=400,
                        detail="每位學員終身限購 1 次體驗課，無法重複購買！"
                    )

            today = date.today()
            expiry = today + timedelta(days=days)

            actual_pack_id = pack_id or f"pack-{uuid.uuid4().hex}"
            pack = TicketPack(
                id=actual_pack_id,
                student_id=student_id,
                type=pack_type,
                total_count=count,
                remaining_count=count,
                purchase_date=today.strftime("%Y-%m-%d"),
                expiry_date=expiry.strftime("%Y-%m-%d"),
                status="active",
                price_paid=price,
            )
            db.add(pack)
            db.commit()
            db.refresh(pack)
            return pack

    @staticmethod
    def get_active_pack(db: Session, student_id: str) -> Optional[TicketPack]:
        """Retrieves the pack with remaining tickets that has the earliest expiry date (FIFO).
        Any pack with remaining tickets is usable whatever its expiry date; its status is
        set to active when it is not already.
        """
        stmt = (
            select(TicketPack)
            .where(
                TicketPack.student_id == student_id,
                TicketPack.remaining_count > 0,
            )
            .order_by(asc(TicketPack.expiry_date))
        )
        with db.engine._lock:
            pack = db.scalars(stmt).first()
            if pack and pack.status != "active":
                # A single-row UPDATE, not Session.commit(): commit() writes back every loaded row,
                # which would undo concurrent changes and persist a caller's unfinished work.
                conn = db.engine.get_connection()
                try:
                    conn.execute(
                        "UPDATE ticket_packs SET status = 'active' WHERE id = ? AND remaining_count > 0",
                        (pack.id,),
                    )
                    conn.commit()
                except Exception:
                    conn.rollback()
                    raise
                pack.status = "active"
        return pack

    @staticmethod
    def deduct_ticket(
        db: Session, student_id: str, count: int = 1, commit: bool = True
    ) -> TicketPack:
        """Deducts tickets from the active pack using FIFO priority.
        Raises ValueError if insufficient balance.
        """
        with db.write_lock():
            pack = TicketService.get_active_pack(db, student_id)
            if not pack or pack.remaining_count < count:
                raise ValueError("票卡堂數已用罄，請先儲值！")

            pack.remaining_count -= count
            if pack.remaining_count <= 0:
                pack.status = "depleted"
            if commit:
                db.commit()
                db.refresh(pack)
            return pack

    @staticmethod
    def refund_ticket(
        db: Session, student_id: str, count: int = 1, commit: bool = True
    ) -> Optional[TicketPack]:
        """Refunds tickets back to student. Re-activates depleted packs if applicable.
        Bound check: remaining_count <= total_count.
        If active pack is full, refund into the most recently depleted pack with
        remaining_count < total_count. The target pack becomes active once it has
        remaining tickets.
        """
        with db.write_lock():
            target_pack: Optional[TicketPack] = None
            active_pack = TicketService.get_active_pack(db, student_id)

            if active_pack and (active_pack.remaining_count + count <= active_pack.total_count):
                target_pack = active_pack
            else:
                stmt = (
                    select(TicketPack)
                    .where(TicketPack.student_id == student_id)
                    .order_by(desc(TicketPack.expiry_date))
                )
                all_student_packs = db.scalars(stmt).all()
                packs_with_room = [p for p in all_student_packs if p.remaining_count < p.total_count]
                if packs_with_room:
                    target_pack = packs_with_room[0]
                elif active_pack:
                    target_pack = active_pack
                elif all_student_packs:
                    target_pack = all_student_packs[0]

            if target_pack:
                target_pack.remaining_count = min(
                    target_pack.total_count, target_pack.remaining_count + count
                )
                if target_pack.remaining_count > 0:
                    target_pack.status = "active"
                if commit:
                    db.commit()
                    db.refresh(target_pack)
            return target_pack

    @staticmethod
    def refund_tickets_bulk(db: Session, student_id: str, count: int) -> int:
        """Spreads a refund over a student's packs and returns the number of tickets refunded.
        Fills the usable pack with the earliest expiry first, then the others from the latest
        expiry; no pack exceeds total_count, so the result can be lower than count.
        Does not commit. Call it once per student and do not query that student's packs again
        before the commit: a query overwrites unsaved attributes with the stored values.
        """
        with db.write_lock():
            stmt = (
                select(TicketPack)
                .where(TicketPack.student_id == student_id)
                .order_by(asc(TicketPack.expiry_date))
            )
            packs = db.scalars(stmt).all()
            usable = next((p for p in packs if p.remaining_count > 0), None)
            by_latest_expiry = sorted(packs, key=lambda p: p.expiry_date, reverse=True)
            ordered = [usable] if usable else []
            ordered += [p for p in by_latest_expiry if p is not usable]

            left = count
            for pack in ordered:
                added = min(left, pack.total_count - pack.remaining_count)
                if added <= 0:
                    continue
                pack.remaining_count += added
                pack.status = "active"
                left -= added
            return count - left

    @staticmethod
    def extend_pack(db: Session, pack_id: str, extra_days: int = 30) -> TicketPack:
        """Extends pack expiration date. Sets the pack active whenever remaining > 0."""
        with db.write_lock():
            pack = db.get_fresh(TicketPack, pack_id)
            if not pack:
                raise HTTPException(status_code=404, detail=f"查無票卡 ID: {pack_id}")

            curr_expiry = datetime.strptime(pack.expiry_date, "%Y-%m-%d").date()
            try:
                new_expiry = curr_expiry + timedelta(days=extra_days)
            except OverflowError as err:
                raise HTTPException(
                    status_code=400, detail="展延後的到期日超出可設定範圍"
                ) from err
            pack.expiry_date = new_expiry.strftime("%Y-%m-%d")

            if pack.remaining_count > 0:
                pack.status = "active"
            db.commit()
            db.refresh(pack)
            return pack

    @staticmethod
    def adjust_pack(db: Session, pack_id: str, delta: int) -> TicketPack:
        """Adjusts a single pack's remaining count by +1 or -1 and recomputes its status.
        A +1 on a full pack raises total_count with it; a -1 on an empty pack is rejected.
        """
        with db.write_lock():
            pack = db.get_fresh(TicketPack, pack_id)
            if not pack:
                raise HTTPException(status_code=404, detail=f"查無票卡 ID: {pack_id}")

            if delta == 1:
                pack.remaining_count += 1
                if pack.remaining_count > pack.total_count:
                    pack.total_count = pack.remaining_count
            elif delta == -1:
                if pack.remaining_count <= 0:
                    raise HTTPException(status_code=400, detail="票卡剩餘堂數已為 0，無法再扣減")
                pack.remaining_count -= 1
            else:
                raise ValueError("delta must be 1 or -1")

            pack.status = "depleted" if pack.remaining_count <= 0 else "active"

            pack.updated_at = datetime.now().isoformat()
            db.commit()
            db.refresh(pack)
            return pack

    @staticmethod
    def enrich_student_data(db: Session, student: Student) -> Dict[str, Any]:
        """Enriches student profile with the active pack, all packs and the classes left
        across every pack with remaining tickets. days_until_expiry is always None and
        is_near_expiry is always False.
        """
        active_pack = TicketService.get_active_pack(db, student.id)
        days_until_expiry = None
        is_near_expiry = False

        stmt = (
            select(TicketPack)
            .where(TicketPack.student_id == student.id)
            .order_by(desc(TicketPack.purchase_date), desc(TicketPack.id))
        )
        all_packs = db.scalars(stmt).all()
        total_remaining_count = sum(
            p.remaining_count for p in all_packs if p.remaining_count > 0
        )

        return {
            "id": student.id,
            "name": student.name,
            "phone": student.phone,
            "emergency_contact": getattr(student, "emergency_contact", None),
            "line_user_id": student.line_user_id,
            "avatar_url": student.avatar_url,
            "notes": student.notes,
            "registered_at": student.registered_at,
            "active_pack": active_pack,
            "days_until_expiry": days_until_expiry,
            "is_near_expiry": is_near_expiry,
            "ticket_packs": all_packs,
            "total_remaining_count": total_remaining_count,
        }

    @staticmethod
    def get_total_remaining_count(db: Session, student_id: str) -> int:
        """Sums the remaining classes across all of a student's ticket packs.
        Read-only: one aggregate SELECT on the engine connection, so no pack row enters
        the session identity map and a later commit cannot write one back.
        """
        with db.engine._lock:
            cur = db.engine.get_connection().cursor()
            cur.execute(
                "SELECT COALESCE(SUM(remaining_count), 0) AS total FROM ticket_packs "
                "WHERE student_id = ? AND remaining_count > 0",
                (student_id,),
            )
            return int(cur.fetchone()["total"])
