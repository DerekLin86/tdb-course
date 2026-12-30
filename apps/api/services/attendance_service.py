"""apps/api/services/attendance_service.py
Attendance, Mode A Base64 check-in, 24-hour leave policy, and threshold cancellation refunds.
"""
from datetime import datetime
from typing import Any, Dict, List, Optional, Tuple
from database import Session, select
from models.session import ClassSession
from models.student import Student, TicketPack
from models.attendance import CHARGED_STATUSES, AttendanceRecord
from services.session_service import roster_records
from services.ticket_service import TicketService


class AttendanceService:
    """Encapsulates check-in, leave rules, and attendance operations."""

    @staticmethod
    def _settle_deduction(
        db: Session, student_id: str, record: Optional[AttendanceRecord], new_deducted: int
    ) -> Tuple[Optional[TicketPack], Optional[str]]:
        """Charges or refunds only the difference between new_deducted and what the class already
        cost the student. Does not commit or update the record. Returns the pack that changed and
        the ticket_pack_id the record should hold: the charged pack after a charge, None after a
        refund, and the current value when nothing changes.
        """
        delta = new_deducted - (record.deducted_count if record else 0)
        if delta > 0:
            pack = TicketService.deduct_ticket(db, student_id, count=delta, commit=False)
            return pack, pack.id
        if delta < 0:
            return TicketService.refund_ticket(db, student_id, count=-delta, commit=False), None
        return None, record.ticket_pack_id if record else None

    @staticmethod
    def check_in(
        db: Session, session_id: str, student_id: str, signature_data_url: str
    ) -> Dict[str, Any]:
        """Mode A iPad Kiosk check-in with Base64 signature and 1-ticket deduction."""
        with db.write_lock():
            session = db.get_fresh(ClassSession, session_id)
            if not session:
                raise ValueError("查無當前課程")
            if session.status == "cancelled":
                raise ValueError("該課堂已取消順延，無法簽到")

            student = db.get_fresh(Student, student_id)
            if not student:
                raise ValueError("查無該學員")

            if not signature_data_url or not signature_data_url.startswith("data:image/"):
                raise ValueError("手寫簽名資料無效或為空")

            if ";base64," not in signature_data_url:
                raise ValueError("手寫簽名資料格式錯誤，缺少 Base64 編碼")

            b64_part = signature_data_url.split(";base64,", 1)[1].strip()
            if len(b64_part) < 50:
                raise ValueError("手寫簽名資料無效或簽名筆跡過短")

            # 1. Idempotency check: if already attended, do not deduct again
            stmt = select(AttendanceRecord).where(
                AttendanceRecord.session_id == session_id,
                AttendanceRecord.student_id == student_id,
            )
            record = db.scalars(stmt).first()
            if record and record.status == "attended":
                return {
                    "success": True,
                    "message": f"{student.name} 先前已完成簽到！",
                    "record": record,
                }

            # 2. Ticket deduction (throws ValueError if a ticket is due and none is left)
            pack, ticket_pack_id = AttendanceService._settle_deduction(db, student_id, record, 1)

            # 3. Create or update attendance record
            now_time = datetime.now().strftime("%H:%M:%S")
            if record:
                record.status = "attended"
                record.signature_data_url = signature_data_url
                record.signed_at = now_time
                record.deducted_count = 1
                record.ticket_pack_id = ticket_pack_id
                record.remark = "教室 iPad 現場手寫簽到"
            else:
                record_id = f"att-{session_id}-{student_id}"
                record = AttendanceRecord(
                    id=record_id,
                    session_id=session_id,
                    student_id=student_id,
                    student_name=student.name,
                    status="attended",
                    signature_data_url=signature_data_url,
                    signed_at=now_time,
                    deducted_count=1,
                    ticket_pack_id=ticket_pack_id,
                    remark="教室 iPad 現場手寫簽到",
                )
                db.add(record)

            db.commit()
            db.refresh(record)
            pack = pack or TicketService.get_active_pack(db, student_id)
            remaining = pack.remaining_count if pack else 0
            return {
                "success": True,
                "message": f"✅ {student.name} 簽到成功！剩餘 {remaining} 堂。",
                "record": record,
            }

    @staticmethod
    def get_student_history(db: Session, student_id: str) -> List[Dict[str, Any]]:
        """A student's attendance joined with its classes, newest class first.
        Records whose class no longer exists are omitted.
        """
        stmt = select(AttendanceRecord).where(AttendanceRecord.student_id == student_id)
        records = db.scalars(stmt).all()
        session_ids = [record.session_id for record in records]
        sessions = {
            session.id: session
            for session in db.query(ClassSession).filter(ClassSession.id.in_(session_ids)).all()
        }
        history = [
            {
                "id": record.id,
                "session_id": record.session_id,
                "status": record.status,
                "signed_at": record.signed_at,
                "deducted_count": record.deducted_count,
                "leave_requested_at": record.leave_requested_at,
                "session_date": sessions[record.session_id].date,
                "session_start_time": sessions[record.session_id].start_time,
                "session_title": sessions[record.session_id].title,
                "course_id": sessions[record.session_id].course_id,
            }
            for record in records
            if record.session_id in sessions
        ]
        history.sort(
            key=lambda item: (item["session_date"], item["session_start_time"], item["id"]),
            reverse=True,
        )
        return history

    @staticmethod
    def get_course_attendance(db: Session, course_id: str) -> List[AttendanceRecord]:
        """Every attendance record of a course's sessions, cancelled ones included, ordered by
        session date, start time and student id. A 'registered' record whose student no longer
        exists is left out. The number of queries does not depend on the number of sessions.
        """
        sessions = {
            session.id: session
            for session in db.query(ClassSession).filter(ClassSession.course_id == course_id).all()
        }
        stmt = select(AttendanceRecord).where(AttendanceRecord.session_id.in_(list(sessions)))
        return sorted(
            roster_records(db, db.scalars(stmt).all()),
            key=lambda record: (
                sessions[record.session_id].date,
                sessions[record.session_id].start_time,
                record.student_id,
                record.id,
            ),
        )

    @staticmethod
    def get_session_attendance(db: Session, session_id: str) -> List[AttendanceRecord]:
        """A class's attendance records, without 'registered' ones whose student no longer exists."""
        stmt = select(AttendanceRecord).where(AttendanceRecord.session_id == session_id)
        return roster_records(db, db.scalars(stmt).all())

    @staticmethod
    def request_leave(
        db: Session,
        session_id: str,
        student_id: str,
        reason: Optional[str] = None,
        simulation_hours: Optional[float] = None,
    ) -> Dict[str, Any]:
        """Submits leave request applying the 24-hour break-even policy."""
        with db.write_lock():
            session = db.get_fresh(ClassSession, session_id)
            if not session:
                raise ValueError("查無當前課程")
            if session.status == "cancelled":
                raise ValueError("該課堂已取消順延，無法提出請假")

            student = db.get_fresh(Student, student_id)
            if not student:
                raise ValueError("查無該學員")

            # Check existing record
            stmt = select(AttendanceRecord).where(
                AttendanceRecord.session_id == session_id,
                AttendanceRecord.student_id == student_id,
            )
            record = db.scalars(stmt).first()
            if record:
                if record.status == "attended":
                    raise ValueError("學員已完成現場簽到，無法提出請假！")
                if record.status in ["leave_advance", "leave_late"]:
                    # Idempotent: return existing record without deducting additional tickets
                    if reason and record.leave_reason != reason:
                        record.leave_reason = reason
                        db.commit()
                        db.refresh(record)
                    return {
                        "success": True,
                        "is_advance": record.status == "leave_advance",
                        "deducted_count": record.deducted_count,
                        "message": f"{student.name} 先前已完成請假（{record.status}），不重複扣堂。",
                        "record": record,
                    }

            # Determine hours until class
            if simulation_hours is not None:
                hours_left = float(simulation_hours)
            else:
                try:
                    class_dt_str = f"{session.date} {session.start_time}"
                    class_dt = datetime.strptime(class_dt_str, "%Y-%m-%d %H:%M")
                    hours_left = (class_dt - datetime.now()).total_seconds() / 3600.0
                except ValueError:
                    hours_left = 30.0

            is_advance = hours_left >= 24.0
            now_iso = datetime.now().isoformat()

            if is_advance:
                deducted_count = 0
                status = "leave_advance"
                leave_reason = reason or "提前請假 (保有堂數)"
                remark = f"開課前 {round(hours_left, 1)} 小時線上請假，完整保留堂數"
                msg = f"您已成功請假！距開課還有 {round(hours_left, 1)} 小時，堂數完整保留不扣除。"
            else:
                deducted_count = 1
                status = "leave_late"
                leave_reason = reason or "逾時請假 (分攤場租扣堂)"
                remark = f"開課前 {round(hours_left, 1)} 小時請假（未達24小時前），依規則扣抵 1 堂場租"
                msg = f"距開課僅剩 {round(hours_left, 1)} 小時（不足24小時），已為您完成請假，並依規定扣抵 1 堂場租。"

            _, ticket_pack_id = AttendanceService._settle_deduction(
                db, student_id, record, deducted_count
            )

            if record:
                record.status = status
                record.deducted_count = deducted_count
                record.ticket_pack_id = ticket_pack_id
                record.leave_requested_at = now_iso
                record.leave_reason = leave_reason
                record.remark = remark
            else:
                record_id = f"att-{session_id}-{student_id}"
                record = AttendanceRecord(
                    id=record_id,
                    session_id=session_id,
                    student_id=student_id,
                    student_name=student.name,
                    status=status,
                    deducted_count=deducted_count,
                    ticket_pack_id=ticket_pack_id,
                    leave_requested_at=now_iso,
                    leave_reason=leave_reason,
                    remark=remark,
                )
                db.add(record)

            db.commit()
            db.refresh(record)
            return {
                "success": True,
                "is_advance": is_advance,
                "deducted_count": deducted_count,
                "message": msg,
                "record": record,
            }

    @staticmethod
    def cancel_leave(db: Session, session_id: str, student_id: str) -> Dict[str, Any]:
        """Cancels leave request. Refunds 1 ticket if previously deducted for late leave."""
        with db.write_lock():
            stmt = select(AttendanceRecord).where(
                AttendanceRecord.session_id == session_id,
                AttendanceRecord.student_id == student_id,
            )
            record = db.scalars(stmt).first()
            if not record or record.status not in ["leave_advance", "leave_late"]:
                raise ValueError("查無該學員之請假紀錄")

            was_refunded = False
            if record.status == "leave_late" and record.deducted_count > 0:
                TicketService.refund_ticket(db, student_id, count=record.deducted_count, commit=False)
                was_refunded = True

            record.status = "registered"
            record.deducted_count = 0
            record.ticket_pack_id = None
            record.leave_requested_at = None
            record.leave_reason = None
            record.remark = "取消請假，恢復預約出席"
            db.commit()
            db.refresh(record)

            return {
                "success": True,
                "refunded": was_refunded,
                "message": "已取消請假，恢復預約出席" + ("，並已退還扣除之 1 堂票卡！" if was_refunded else "。"),
            }

    @staticmethod
    def cancel_session_due_to_threshold(
        db: Session, session_id: str, reason: Optional[str] = None
    ) -> Dict[str, Any]:
        """Cancels session due to under-threshold risk, atomically refunding all deducted tickets."""
        with db.write_lock():
            session = db.get_fresh(ClassSession, session_id)
            if not session:
                raise ValueError("查無該課堂")
            if session.status == "cancelled":
                raise ValueError("該課堂已處於取消狀態")

            session.status = "cancelled"
            session.cancellation_reason = reason or "人數未達最低開班門檻（場租損益防護退租）"

            stmt = select(AttendanceRecord).where(
                AttendanceRecord.session_id == session_id,
                AttendanceRecord.deducted_count > 0,
            )
            deducted_records = db.scalars(stmt).all()
            total_refunded = 0

            for r in deducted_records:
                TicketService.refund_ticket(db, r.student_id, count=r.deducted_count, commit=False)
                total_refunded += r.deducted_count
                r.deducted_count = 0
                r.ticket_pack_id = None
                r.remark = (r.remark or "") + " [課堂取消，已全數退還堂數]"

            db.commit()
            return {
                "message": "課堂已取消順延，所有已扣堂數已全數退還學員！",
                "refunded_count": total_refunded,
            }

    @staticmethod
    def delete_sessions_with_refund(db: Session, sessions: List[ClassSession]) -> int:
        """Marks sessions and their attendance for deletion and refunds the tickets they used.
        deducted_count alone decides the refund. Cancelling a session refunds its tickets and sets
        the count to 0, so those are not refunded again. The caller holds db.write_lock() and
        commits. Returns the number of tickets refunded.
        """
        records: List[AttendanceRecord] = []
        deducted_by_student: Dict[str, int] = {}
        for session in sessions:
            stmt = select(AttendanceRecord).where(AttendanceRecord.session_id == session.id)
            for record in db.scalars(stmt).all():
                records.append(record)
                if record.deducted_count > 0:
                    deducted_by_student[record.student_id] = (
                        deducted_by_student.get(record.student_id, 0) + record.deducted_count
                    )

        refunded_count = sum(
            TicketService.refund_tickets_bulk(db, student_id, count)
            for student_id, count in deducted_by_student.items()
        )
        for record in records:
            db.delete(record)
        for session in sessions:
            db.delete(session)
        return refunded_count

    @staticmethod
    def remove_from_session(db: Session, session_id: str, student_id: str) -> Dict[str, Any]:
        """Permanently deletes the student's record of one class. The course enrollment, the other
        classes and the ticket packs stay as they are. Only a 'registered' or 'leave_advance' record
        that took no ticket can be removed. The student need not exist, so a record left behind by a
        deleted student can be removed too.
        """
        with db.write_lock():
            session = db.get_fresh(ClassSession, session_id)
            if not session:
                raise ValueError("查無該課堂")

            record = db.query(AttendanceRecord).filter(
                AttendanceRecord.session_id == session_id,
                AttendanceRecord.student_id == student_id,
            ).first()
            if not record:
                raise ValueError("查無該學員於本堂之名冊紀錄")

            if record.status not in ("registered", "leave_advance") or record.deducted_count != 0:
                # override_status refuses a cancelled class, so the advice to set the record back
                # first does not apply there.
                if session.status == "cancelled":
                    raise ValueError("本堂已停課，出勤紀錄予以保留，無法移出")
                raise ValueError("該學員本堂已有出勤或扣堂紀錄，請先改回「待簽到」再移出")

            db.delete(record)
            db.commit()
            return {"success": True, "message": f"已將 {record.student_name} 移出本堂名冊"}

    @staticmethod
    def override_status(
        db: Session, session_id: str, student_id: str, status: str, remark: Optional[str] = None
    ) -> AttendanceRecord:
        """Manual admin override of attendance status with atomic ticket deduction/refund."""
        with db.write_lock():
            session = db.get_fresh(ClassSession, session_id)
            if not session:
                raise ValueError("查無該課堂")
            if session.status == "cancelled":
                raise ValueError("該課堂已取消順延，無法手動變更出勤狀態")

            student = db.get_fresh(Student, student_id)
            if not student:
                raise ValueError("查無該學員")

            stmt = select(AttendanceRecord).where(
                AttendanceRecord.session_id == session_id,
                AttendanceRecord.student_id == student_id,
            )
            record = db.scalars(stmt).first()

            new_deducted = 1 if status in CHARGED_STATUSES else 0
            _, ticket_pack_id = AttendanceService._settle_deduction(
                db, student_id, record, new_deducted
            )

            now_time = datetime.now().strftime("%H:%M:%S")
            if record:
                record.status = status
                record.deducted_count = new_deducted
                record.ticket_pack_id = ticket_pack_id
                record.remark = remark or "老師後台手動變更"
                if status == "attended" and not record.signed_at:
                    record.signed_at = now_time
            else:
                record_id = f"att-{session_id}-{student_id}"
                record = AttendanceRecord(
                    id=record_id,
                    session_id=session_id,
                    student_id=student_id,
                    student_name=student.name,
                    status=status,
                    deducted_count=new_deducted,
                    ticket_pack_id=ticket_pack_id,
                    remark=remark or "老師後台手動變更",
                    signed_at=now_time if status == "attended" else None,
                )
                db.add(record)

            db.commit()
            db.refresh(record)
            return record
