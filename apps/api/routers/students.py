"""apps/api/routers/students.py
REST router for students and ticket packs.
"""
from datetime import datetime
import logging
import sqlite3
from typing import List
import uuid
from fastapi import APIRouter, Depends, HTTPException, Response, status
from database import Session, get_db
from models.attendance import AttendanceRecord
from models.course_enrollment import CourseEnrollment
from models.student import Student, TicketPack
from models.user import User
from schemas.attendance import StudentAttendanceHistoryResponse
from schemas.student import (
    StudentCreate,
    StudentUpdate,
    StudentResponse,
    TicketPackCreate,
    TicketPackResponse,
    TicketPackExtendRequest,
    TicketPackAdjustRequest,
)
from services.attendance_service import AttendanceService
from services.auth_service import (
    require_admin,
    require_staff_or_own_student,
    require_teacher_or_admin,
)
from services.ticket_service import TicketService

router = APIRouter(tags=["Students & Ticket Packs"])
logger = logging.getLogger(__name__)


@router.get(
    "/students",
    response_model=List[StudentResponse],
    dependencies=[Depends(require_teacher_or_admin)],
)
def get_students(db: Session = Depends(get_db)):
    """Fetch all students enriched with active ticket pack and expiration status."""
    students = db.query(Student).all()
    result = []
    for stu in students:
        enriched = TicketService.enrich_student_data(db, stu)
        active_pack = enriched["active_pack"]
        pack_resp = TicketPackResponse.model_validate(active_pack) if active_pack else None
        ticket_packs_resp = [
            TicketPackResponse.model_validate(p) for p in enriched.get("ticket_packs", [])
        ]
        stu_dict = {
            "id": stu.id,
            "name": stu.name,
            "phone": stu.phone,
            "emergency_contact": stu.emergency_contact,
            "line_user_id": stu.line_user_id,
            "avatar_url": stu.avatar_url,
            "notes": stu.notes,
            "registered_at": stu.registered_at,
            "active_pack": pack_resp,
            "days_until_expiry": enriched["days_until_expiry"],
            "is_near_expiry": enriched["is_near_expiry"],
            "ticket_packs": ticket_packs_resp,
            "total_remaining_count": enriched.get("total_remaining_count", 0),
        }
        result.append(StudentResponse.model_validate(stu_dict))
    return result


@router.post(
    "/students",
    response_model=StudentResponse,
    status_code=status.HTTP_201_CREATED,
    dependencies=[Depends(require_teacher_or_admin)],
)
def create_student(payload: StudentCreate, db: Session = Depends(get_db)):
    """Register a new student.

    Rejects duplicate phone numbers with 409 Conflict, and reports 400 when the
    database still requires a phone number and none was given.
    """
    if payload.phone:
        existing_phone = db.query(Student).filter(Student.phone == payload.phone).first()
        if existing_phone:
            raise HTTPException(
                status_code=status.HTTP_409_CONFLICT,
                detail=f"電話號碼 {payload.phone} 已被註冊（學員：{existing_phone.name}）",
            )

    stu_id = payload.id or f"stu-{int(datetime.now().timestamp() * 1000)}-{uuid.uuid4().hex[:4]}"
    reg_date = payload.registered_at or datetime.now().strftime("%Y-%m-%d")

    student = Student(
        id=stu_id,
        name=payload.name,
        phone=payload.phone,
        emergency_contact=payload.emergency_contact,
        line_user_id=payload.line_user_id,
        avatar_url=payload.avatar_url,
        notes=payload.notes,
        registered_at=reg_date,
    )
    try:
        db.add(student)
        db.commit()
    except sqlite3.IntegrityError as err:
        db.rollback()
        message = str(err)
        if "UNIQUE constraint failed" in message:
            raise HTTPException(
                status_code=status.HTTP_409_CONFLICT,
                detail="電話號碼已存在",
            ) from err
        if "NOT NULL constraint failed: students.phone" in message:
            raise HTTPException(
                status_code=status.HTTP_400_BAD_REQUEST,
                detail="目前系統需填寫電話才能新增學員，請填寫電話後再試",
            ) from err
        logger.exception("create_student failed with an unmapped integrity error")
        raise HTTPException(
            status_code=status.HTTP_500_INTERNAL_SERVER_ERROR,
            detail="學員建立失敗，請稍後再試",
        ) from err
    except Exception:
        db.rollback()
        raise
    db.refresh(student)
    return StudentResponse(
        id=student.id,
        name=student.name,
        phone=student.phone,
        emergency_contact=student.emergency_contact,
        line_user_id=student.line_user_id,
        avatar_url=student.avatar_url,
        notes=student.notes,
        registered_at=student.registered_at,
        active_pack=None,
        days_until_expiry=None,
        is_near_expiry=False,
        ticket_packs=[],
        total_remaining_count=0,
    )


@router.get("/students/{student_id}", response_model=StudentResponse)
def get_student_by_id(
    student_id: str,
    db: Session = Depends(get_db),
    current_user: User = Depends(require_staff_or_own_student),
):
    """Get student profile by ID. Staff read any student; a linked student reads only their own
    record, in which the staff notes are null.
    """
    student = db.get(Student, student_id)
    if not student:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="查無該學員")

    enriched = TicketService.enrich_student_data(db, student)
    active_pack = enriched["active_pack"]
    pack_resp = TicketPackResponse.model_validate(active_pack) if active_pack else None
    ticket_packs_resp = [
        TicketPackResponse.model_validate(p) for p in enriched.get("ticket_packs", [])
    ]

    return StudentResponse(
        id=student.id,
        name=student.name,
        phone=student.phone,
        emergency_contact=student.emergency_contact,
        line_user_id=student.line_user_id,
        avatar_url=student.avatar_url,
        notes=None if current_user.role == "student" else student.notes,
        registered_at=student.registered_at,
        active_pack=pack_resp,
        days_until_expiry=enriched["days_until_expiry"],
        is_near_expiry=enriched["is_near_expiry"],
        ticket_packs=ticket_packs_resp,
        total_remaining_count=enriched.get("total_remaining_count", 0),
    )


@router.get(
    "/students/{student_id}/attendance",
    response_model=List[StudentAttendanceHistoryResponse],
    dependencies=[Depends(require_staff_or_own_student)],
)
def get_student_attendance_history(
    student_id: str, response: Response, db: Session = Depends(get_db)
):
    """A student's class history, newest class first. Staff read any student; a linked student
    reads only their own.
    """
    if not db.get(Student, student_id):
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="查無該學員")
    response.headers["Cache-Control"] = "no-store"
    history = AttendanceService.get_student_history(db, student_id)
    return [StudentAttendanceHistoryResponse.model_validate(item) for item in history]


@router.put(
    "/students/{student_id}",
    response_model=StudentResponse,
    dependencies=[Depends(require_teacher_or_admin)],
)
def update_student(student_id: str, payload: StudentUpdate, db: Session = Depends(get_db)):
    """Update student details (name, phone, notes). Validates phone uniqueness."""
    with db.write_lock():
        student = db.get_fresh(Student, student_id)
        if not student:
            raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="查無該學員")

        if "phone" in payload.model_fields_set:
            if payload.phone:
                if payload.phone != student.phone:
                    existing_phone = (
                        db.query(Student)
                        .filter(Student.phone == payload.phone, Student.id != student_id)
                        .first()
                    )
                    if existing_phone:
                        raise HTTPException(
                            status_code=status.HTTP_409_CONFLICT,
                            detail=f"電話號碼 {payload.phone} 已被註冊（學員：{existing_phone.name}）",
                        )
                student.phone = payload.phone
            else:
                student.phone = None

        if "emergency_contact" in payload.model_fields_set:
            student.emergency_contact = payload.emergency_contact

        if payload.name is not None:
            student.name = payload.name
        if "notes" in payload.model_fields_set:
            student.notes = payload.notes
        if payload.line_user_id is not None:
            student.line_user_id = payload.line_user_id
        if payload.avatar_url is not None:
            student.avatar_url = payload.avatar_url

        student.updated_at = datetime.now().isoformat()
        db.commit()
        db.refresh(student)

    enriched = TicketService.enrich_student_data(db, student)
    active_pack = enriched["active_pack"]
    pack_resp = TicketPackResponse.model_validate(active_pack) if active_pack else None
    ticket_packs_resp = [
        TicketPackResponse.model_validate(p) for p in enriched.get("ticket_packs", [])
    ]

    return StudentResponse(
        id=student.id,
        name=student.name,
        phone=student.phone,
        emergency_contact=student.emergency_contact,
        line_user_id=student.line_user_id,
        avatar_url=student.avatar_url,
        notes=student.notes,
        registered_at=student.registered_at,
        active_pack=pack_resp,
        days_until_expiry=enriched["days_until_expiry"],
        is_near_expiry=enriched["is_near_expiry"],
        ticket_packs=ticket_packs_resp,
        total_remaining_count=enriched.get("total_remaining_count", 0),
    )


@router.delete(
    "/students/{student_id}",
    status_code=status.HTTP_200_OK,
    dependencies=[Depends(require_teacher_or_admin)],
)
def delete_student(student_id: str, db: Session = Depends(get_db)):
    """Delete a student with all of their enrollments and 'registered' attendance records.
    Charged classes, advance leaves and ticket packs are kept, so past revenue does not change.
    """
    with db.write_lock():
        student = db.get_fresh(Student, student_id)
        if not student:
            raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="查無該學員")

        student_name = student.name
        enrollments = db.query(CourseEnrollment).filter(
            CourseEnrollment.student_id == student_id
        ).all()
        reservations = db.query(AttendanceRecord).filter(
            AttendanceRecord.student_id == student_id,
            AttendanceRecord.status == "registered",
        ).all()
        for row in [*enrollments, *reservations, student]:
            db.delete(row)
        db.commit()
    return {"message": f"學員 {student_name} 已成功刪除", "success": True}


@router.post("/ticket-packs", response_model=TicketPackResponse, status_code=status.HTTP_201_CREATED)
def purchase_ticket_pack(
    payload: TicketPackCreate,
    db: Session = Depends(get_db),
    _admin: User = Depends(require_admin),
):
    """Admin-only: purchase a 5-class or 10-class ticket pack for a student. Safe to retry with the
    same pack id; 409 when that id belongs to a different purchase.
    """
    with db.write_lock():
        student = db.get_fresh(Student, payload.student_id)
        if not student:
            raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="查無該學員")

        try:
            pack = TicketService.purchase_pack(
                db,
                student_id=payload.student_id,
                pack_type=payload.type,
                total_count=payload.total_count,
                validity_days=payload.validity_days,
                price_paid=payload.price_paid,
                pack_id=payload.id,
            )
            return TicketPackResponse.model_validate(pack)
        except HTTPException:
            raise
        except Exception as err:
            logger.exception("purchase_ticket_pack failed for student %s", payload.student_id)
            raise HTTPException(
                status_code=status.HTTP_500_INTERNAL_SERVER_ERROR,
                detail="票卡儲值失敗，請稍後再試",
            ) from err


@router.patch("/ticket-packs/{pack_id}/extend", response_model=TicketPackResponse)
@router.post("/ticket-packs/{pack_id}/extend", response_model=TicketPackResponse)
def extend_ticket_pack(
    pack_id: str,
    payload: TicketPackExtendRequest,
    db: Session = Depends(get_db),
    _admin: User = Depends(require_admin),
):
    """Admin-only: extend pack expiration date (default +30 days) and reactivate if expired."""
    try:
        pack = TicketService.extend_pack(db, pack_id=pack_id, extra_days=payload.extra_days)
        return TicketPackResponse.model_validate(pack)
    except HTTPException:
        raise
    except Exception as err:
        logger.exception("extend_ticket_pack failed for pack %s", pack_id)
        raise HTTPException(
            status_code=status.HTTP_500_INTERNAL_SERVER_ERROR,
            detail="票卡展延失敗，請稍後再試",
        ) from err


@router.patch("/ticket-packs/{pack_id}/adjust", response_model=TicketPackResponse)
def adjust_ticket_pack(
    pack_id: str,
    payload: TicketPackAdjustRequest,
    db: Session = Depends(get_db),
    _admin: User = Depends(require_admin),
):
    """Admin-only: adjust a single pack's remaining count by exactly +1 or -1.
    404 (unknown pack) and 400 (-1 at zero) from the service propagate unchanged.
    """
    pack = TicketService.adjust_pack(db, pack_id=pack_id, delta=payload.delta)
    return TicketPackResponse.model_validate(pack)
