"""apps/api/tests/test_m1_patch_fixes.py
Comprehensive verification test suite for Milestone 1 patch worker:
1a. Duplicate leave calls idempotency (no double ticket deduction).
1b. Advance leave protected from late overwrite & leave on cancelled session rejected.
1c. Multi-pack refund bounds (remaining <= total, reactivation of depleted pack).
1d. Atomic transactions with commit=False and rollback on failure.
1e. Attendance roster relation enrichment (student and active_pack populated).
1f. Session cancellation status code 409 Conflict for already-cancelled sessions.
1g. Unique constraint handling on student phone registration (HTTP 409 Conflict).
1h. Base64 signature validation (rejects empty canvas URLs).
1i. Database connection thread safety under concurrent requests.
"""
from concurrent.futures import ThreadPoolExecutor
from datetime import date, timedelta
from unittest.mock import patch
import pytest
from fastapi.testclient import TestClient

from database import Session, SessionLocal, select, reset_db
from models.course import Course
from models.course_enrollment import CourseEnrollment
from models.session import ClassSession
from models.student import Student, TicketPack
from models.attendance import AttendanceRecord
from models.user import User
from services.ticket_service import TicketService
from services.attendance_service import AttendanceService
from services.auth_service import AuthService
from main import app


# ============================================================================
# Task 1a: Duplicate Leave Idempotency
# ============================================================================

def test_duplicate_leave_idempotency_no_double_deduction(
    staff_client: TestClient,
    seed_session: ClassSession,
    seed_student: Student,
    seed_pack: TicketPack,
    db_session: Session,
):
    """Calling leave when already on late leave must NOT deduct a second ticket."""
    initial_remaining = seed_pack.remaining_count  # 7
    payload = {
        "studentId": seed_student.id,
        "leaveReason": "第一回請假：喉嚨痛",
        "simulationHours": 10.0,
    }

    # 1. First late leave request -> deducts 1 ticket
    resp1 = staff_client.post(f"/api/v1/sessions/{seed_session.id}/leave", json=payload)
    assert resp1.status_code == 200
    db_session.refresh(seed_pack)
    assert seed_pack.remaining_count == initial_remaining - 1  # 6

    # 2. Duplicate late leave request (e.g. updating note or double-click)
    payload["leaveReason"] = "第二回請假：改為腸胃炎"
    payload["simulationHours"] = 8.0
    resp2 = staff_client.post(f"/api/v1/sessions/{seed_session.id}/leave", json=payload)
    assert resp2.status_code == 200
    assert "不重複扣堂" in resp2.json()["message"]

    # Ticket count MUST remain 6 (NOT decremented to 5!)
    db_session.refresh(seed_pack)
    assert seed_pack.remaining_count == 6

    # 3. Cancel leave must refund exactly 1 ticket back to 7
    resp_cancel = staff_client.post(
        f"/api/v1/sessions/{seed_session.id}/cancel-leave",
        json={"studentId": seed_student.id},
    )
    assert resp_cancel.status_code == 200
    assert resp_cancel.json()["refunded"] is True
    db_session.refresh(seed_pack)
    assert seed_pack.remaining_count == initial_remaining


# ============================================================================
# Task 1b: Advance Leave Protection & Cancelled Session Leave Guard
# ============================================================================

def test_advance_leave_protected_from_late_overwrite(
    staff_client: TestClient,
    seed_session: ClassSession,
    seed_student: Student,
    seed_pack: TicketPack,
    db_session: Session,
):
    """Advance leave filed at 30h must NOT be converted to late leave when updated at 6h."""
    initial_remaining = seed_pack.remaining_count  # 7

    # 1. Advance leave at 30h
    resp1 = staff_client.post(
        f"/api/v1/sessions/{seed_session.id}/leave",
        json={"studentId": seed_student.id, "simulationHours": 30.0, "leaveReason": "事前出差"},
    )
    assert resp1.status_code == 200
    assert resp1.json()["isAdvance"] is True
    assert resp1.json()["deductedCount"] == 0
    db_session.refresh(seed_pack)
    assert seed_pack.remaining_count == initial_remaining

    # 2. Resubmitted at 6h -> Must remain advance leave with 0 deduction
    resp2 = staff_client.post(
        f"/api/v1/sessions/{seed_session.id}/leave",
        json={"studentId": seed_student.id, "simulationHours": 6.0, "leaveReason": "出差地點變更補充"},
    )
    assert resp2.status_code == 200
    assert resp2.json()["record"]["status"] == "leave_advance"
    db_session.refresh(seed_pack)
    assert seed_pack.remaining_count == initial_remaining


def test_leave_on_cancelled_session_rejected(
    staff_client: TestClient,
    seed_session: ClassSession,
    seed_student: Student,
    seed_pack: TicketPack,
    db_session: Session,
):
    """Leave on a cancelled session must be rejected with HTTP 400."""
    initial_remaining = seed_pack.remaining_count

    # Cancel session
    seed_session.status = "cancelled"
    db_session.commit()

    # Attempt leave
    resp = staff_client.post(
        f"/api/v1/sessions/{seed_session.id}/leave",
        json={"studentId": seed_student.id, "simulationHours": 12.0},
    )
    assert resp.status_code == 400
    assert "已取消順延" in resp.json()["detail"]
    db_session.refresh(seed_pack)
    assert seed_pack.remaining_count == initial_remaining


# ============================================================================
# Task 1c: Multi-pack Refund Bounds & Depleted Reactivation
# ============================================================================

def test_multi_pack_refund_bounds_and_depleted_reactivation(
    db_session: Session, seed_student: Student
):
    """When active pack is full, refund restores tickets to most recently depleted pack."""
    today = date.today()
    # Pack A: depleted (0 remaining, total 5)
    pack_a = TicketPack(
        id="pack-bnd-a",
        student_id=seed_student.id,
        type="5_class",
        total_count=5,
        remaining_count=0,
        purchase_date=today.strftime("%Y-%m-%d"),
        expiry_date=(today + timedelta(days=20)).strftime("%Y-%m-%d"),
        status="depleted",
        price_paid=2500,
    )
    # Pack B: full active (5 remaining, total 5)
    pack_b = TicketPack(
        id="pack-bnd-b",
        student_id=seed_student.id,
        type="5_class",
        total_count=5,
        remaining_count=5,
        purchase_date=today.strftime("%Y-%m-%d"),
        expiry_date=(today + timedelta(days=60)).strftime("%Y-%m-%d"),
        status="active",
        price_paid=2500,
    )
    db_session.add_all([pack_a, pack_b])
    db_session.commit()

    # Refund 1 ticket: should go into depleted Pack A, NOT into full Pack B!
    refunded_pack = TicketService.refund_ticket(db_session, seed_student.id, count=1)

    assert refunded_pack is not None
    assert refunded_pack.id == "pack-bnd-a"
    assert refunded_pack.remaining_count == 1
    assert refunded_pack.status == "active"
    assert refunded_pack.remaining_count <= refunded_pack.total_count

    # Pack B must stay at 5/5
    db_session.refresh(pack_b)
    assert pack_b.remaining_count == 5


# ============================================================================
# Task 1d: Atomic Transactions & Rollback on Failure
# ============================================================================

def test_atomic_transaction_checkin_rollback_on_failure(
    db_session: Session, seed_session: ClassSession, seed_student: Student, seed_pack: TicketPack
):
    """If an exception occurs during check-in, the deducted ticket is rolled back."""
    initial_remaining = seed_pack.remaining_count
    valid_sig = "data:image/png;base64," + ("A" * 100)

    # Patch db.commit to raise an error
    with patch.object(Session, "commit", side_effect=RuntimeError("Simulated DB Write Failure")):
        with pytest.raises(RuntimeError):
            AttendanceService.check_in(
                db_session, seed_session.id, seed_student.id, valid_sig
            )

    db_session.rollback()
    db_session.refresh(seed_pack)
    assert seed_pack.remaining_count == initial_remaining


def test_atomic_transaction_emergency_cancellation_rollback_on_failure(
    db_session: Session, seed_session: ClassSession
):
    """If refund loop fails halfway through, all refunds are rolled back atomically."""
    s1 = Student(id="stu-rb-1", name="學員1", phone="0911-111-111", registered_at="2026-01-01")
    p1 = TicketPack(
        id="pack-rb-1", student_id="stu-rb-1", type="5_class", total_count=5, remaining_count=2,
        purchase_date="2026-08-01", expiry_date="2026-11-01", status="active", price_paid=2500,
    )
    a1 = AttendanceRecord(
        id=f"att-{seed_session.id}-stu-rb-1", session_id=seed_session.id, student_id="stu-rb-1",
        student_name="學員1", status="attended", deducted_count=1,
    )

    s2 = Student(id="stu-rb-2", name="學員2", phone="0911-222-222", registered_at="2026-01-01")
    p2 = TicketPack(
        id="pack-rb-2", student_id="stu-rb-2", type="5_class", total_count=5, remaining_count=2,
        purchase_date="2026-08-01", expiry_date="2026-11-01", status="active", price_paid=2500,
    )
    a2 = AttendanceRecord(
        id=f"att-{seed_session.id}-stu-rb-2", session_id=seed_session.id, student_id="stu-rb-2",
        student_name="學員2", status="attended", deducted_count=1,
    )

    db_session.add_all([s1, p1, a1, s2, p2, a2])
    db_session.commit()

    call_count = 0
    orig_refund = TicketService.refund_ticket

    def fail_on_second(db, student_id, count=1, commit=True):
        nonlocal call_count
        call_count += 1
        if call_count == 2:
            raise RuntimeError("Simulated failure on student 2")
        return orig_refund(db, student_id, count=count, commit=commit)

    with patch.object(TicketService, "refund_ticket", side_effect=fail_on_second):
        with pytest.raises(RuntimeError):
            AttendanceService.cancel_session_due_to_threshold(db_session, seed_session.id)

    db_session.rollback()
    fresh_s = db_session.get(ClassSession, seed_session.id)
    fresh_p1 = db_session.get(TicketPack, p1.id)
    fresh_p2 = db_session.get(TicketPack, p2.id)

    assert fresh_p1.remaining_count == 2, "Student 1 refund was rolled back!"
    assert fresh_p2.remaining_count == 2, "Student 2 was untouched!"
    assert fresh_s.status == "scheduled", "Session status remained scheduled!"


# ============================================================================
# Task 1e: Attendance Roster Relation Enrichment
# ============================================================================

def test_attendance_roster_relation_enrichment(
    staff_client: TestClient,
    seed_session: ClassSession,
    seed_student: Student,
    seed_pack: TicketPack,
    sample_signature: str,
):
    """GET /sessions/{id}/attendance must populate student and activePack relations."""
    # Check in student
    resp_checkin = staff_client.post(
        f"/api/v1/sessions/{seed_session.id}/check-in",
        json={"studentId": seed_student.id, "signatureDataUrl": sample_signature},
    )
    assert resp_checkin.status_code == 200

    # Query attendance roster
    resp = staff_client.get(f"/api/v1/sessions/{seed_session.id}/attendance")
    assert resp.status_code == 200
    records = resp.json()
    assert len(records) >= 1

    rec = next((r for r in records if r["studentId"] == seed_student.id), None)
    assert rec is not None
    assert rec["student"] is not None
    assert rec["student"]["name"] == seed_student.name
    assert rec["student"]["phone"] == seed_student.phone
    assert rec["activePack"] is not None
    assert rec["activePack"]["remainingCount"] == 6  # 7 - 1 = 6


def test_attendance_and_enrollment_total_remaining_count_includes_past_expiry(
    staff_client: TestClient,
    db_session: Session,
    seed_session: ClassSession,
    seed_student: Student,
):
    """Student list, student profile, attendance roster and course roster all report the classes
    left across every pack with remaining classes, with no expiry countdown or near-expiry flag."""
    today = date.today()
    db_session.add(
        TicketPack(
            id="pack-total-past",
            student_id=seed_student.id,
            type="5_class",
            total_count=5,
            remaining_count=2,
            purchase_date=(today - timedelta(days=90)).strftime("%Y-%m-%d"),
            expiry_date=(today - timedelta(days=10)).strftime("%Y-%m-%d"),
            status="expired",
            price_paid=3000,
        )
    )
    db_session.add(
        TicketPack(
            id="pack-total-future",
            student_id=seed_student.id,
            type="10_class",
            total_count=10,
            remaining_count=5,
            purchase_date=(today - timedelta(days=20)).strftime("%Y-%m-%d"),
            expiry_date=(today + timedelta(days=10)).strftime("%Y-%m-%d"),
            status="active",
            price_paid=6000,
        )
    )
    db_session.add(Course(id="course-total-1", title="成人芭蕾基礎班"))
    db_session.add(
        CourseEnrollment(
            id=f"enr-course-total-1-{seed_student.id}",
            course_id="course-total-1",
            student_id=seed_student.id,
            enrolled_at="2026-08-01",
            status="active",
        )
    )
    db_session.add(
        AttendanceRecord(
            id=f"att-{seed_session.id}-{seed_student.id}",
            session_id=seed_session.id,
            student_id=seed_student.id,
            student_name=seed_student.name,
            status="registered",
            deducted_count=0,
        )
    )
    db_session.commit()

    list_resp = staff_client.get("/api/v1/students")
    assert list_resp.status_code == 200
    listed = next(s for s in list_resp.json() if s["id"] == seed_student.id)

    profile_resp = staff_client.get(f"/api/v1/students/{seed_student.id}")
    assert profile_resp.status_code == 200

    attendance_resp = staff_client.get(f"/api/v1/sessions/{seed_session.id}/attendance")
    assert attendance_resp.status_code == 200
    record = next(r for r in attendance_resp.json() if r["studentId"] == seed_student.id)

    roster_resp = staff_client.get("/api/v1/courses/course-total-1/students")
    assert roster_resp.status_code == 200
    item = next(i for i in roster_resp.json() if i["studentId"] == seed_student.id)

    views = {
        "student list": listed,
        "student profile": profile_resp.json(),
        "attendance roster": record["student"],
        "course roster": item["student"],
    }
    for name, student in views.items():
        assert student["totalRemainingCount"] == 7, name
        assert student["daysUntilExpiry"] is None, name
        assert student["isNearExpiry"] is False, name


# ============================================================================
# Task 1f: Already Cancelled Session Status Code (409 Conflict)
# ============================================================================

def test_already_cancelled_session_returns_409_conflict(
    staff_client: TestClient, seed_session: ClassSession, db_session: Session
):
    """Cancelling an already cancelled session must return HTTP 409 Conflict, not 404."""
    seed_session.status = "cancelled"
    db_session.commit()

    resp = staff_client.post(f"/api/v1/sessions/{seed_session.id}/cancel-threshold")
    assert resp.status_code == 409
    assert resp.json()["detail"] == "該課堂已處於取消狀態"


# ============================================================================
# Task 1g: Unique Constraint Handling on Student Phone (409 Conflict)
# ============================================================================

def test_duplicate_phone_registration_returns_409_conflict(staff_client: TestClient):
    """Registering a student with an already-used phone number returns HTTP 409 Conflict."""
    payload = {"name": "測試學員1", "phone": "0988-123-456"}
    resp1 = staff_client.post("/api/v1/students", json=payload)
    assert resp1.status_code == 201

    # Duplicate phone number
    resp2 = staff_client.post("/api/v1/students", json={"name": "測試學員2", "phone": "0988-123-456"})
    assert resp2.status_code == 409
    assert "已被註冊" in resp2.json()["detail"] or "衝突" in resp2.json()["detail"]


# ============================================================================
# Task 1h: Base64 Signature Validation
# ============================================================================

def test_empty_canvas_signature_rejected(
    staff_client: TestClient, seed_session: ClassSession, seed_student: Student
):
    """Signatures with empty or insufficient Base64 payload must be rejected with HTTP 400."""
    # 1. Empty base64 payload
    resp1 = staff_client.post(
        f"/api/v1/sessions/{seed_session.id}/check-in",
        json={"studentId": seed_student.id, "signatureDataUrl": "data:image/png;base64,"},
    )
    assert resp1.status_code == 400
    assert "筆跡" in resp1.json()["detail"] or "無效" in resp1.json()["detail"]

    # 2. Too short base64 payload
    resp2 = staff_client.post(
        f"/api/v1/sessions/{seed_session.id}/check-in",
        json={"studentId": seed_student.id, "signatureDataUrl": "data:image/png;base64,AAAA"},
    )
    assert resp2.status_code == 400
    assert "筆跡" in resp2.json()["detail"] or "無效" in resp2.json()["detail"]


# ============================================================================
# Task 1i: Database Thread Safety Under Concurrent Requests
# ============================================================================

def test_database_thread_safety_concurrency():
    """Concurrent requests through ThreadPoolExecutor must execute without sqlite3.InterfaceError."""
    reset_db()
    # POST /ticket-packs is admin-only: sign a token for the seeded usr-admin account.
    with SessionLocal() as db:
        admin = db.get(User, "usr-admin")
        assert admin is not None
        admin_headers = {"Authorization": f"Bearer {AuthService.create_access_token(admin)}"}
    c = TestClient(app)

    def req(idx: int):
        return c.post(
            "/api/v1/ticket-packs",
            json={
                "studentId": "stu-1",
                "type": "5_class",
                "totalCount": 5,
                "validityDays": 60,
                "pricePaid": 2500,
            },
            headers=admin_headers,
        )

    with ThreadPoolExecutor(max_workers=5) as executor:
        futures = [executor.submit(req, i) for i in range(10)]
        responses = [f.result() for f in futures]

    assert all(r.status_code == 201 for r in responses), f"Unexpected status codes: {[r.status_code for r in responses]}"


def test_optional_phone_and_emergency_contact_invariance(staff_client: TestClient):
    """Multiple students with phone=None coexist without unique constraint collision,
    while non-empty duplicate phone still triggers 409 Conflict, and emergencyContact works.
    """
    # 1. First student with None phone
    resp_none1 = staff_client.post(
        "/api/v1/students",
        json={"name": "選填電話學員A", "phone": None, "emergencyContact": "0900-111-222 (大女兒)"},
    )
    assert resp_none1.status_code == 201
    data_none1 = resp_none1.json()
    assert data_none1["phone"] is None
    assert data_none1["emergencyContact"] == "0900-111-222 (大女兒)"

    # 2. Second student with whitespace string phone -> normalized to None, must NOT collide
    resp_none2 = staff_client.post(
        "/api/v1/students",
        json={"name": "選填電話學員B", "phone": "   ", "emergencyContact": "0900-333-444 (小兒子)"},
    )
    assert resp_none2.status_code == 201
    data_none2 = resp_none2.json()
    assert data_none2["phone"] is None
    assert data_none2["emergencyContact"] == "0900-333-444 (小兒子)"

    # 3. Third student with actual phone number
    resp_phone = staff_client.post(
        "/api/v1/students",
        json={"name": "具電話學員", "phone": "0977-888-999"},
    )
    assert resp_phone.status_code == 201

    # 4. Attempt duplicate registration with same phone -> must 409 Conflict
    resp_dup = staff_client.post(
        "/api/v1/students",
        json={"name": "具電話學員冒名者", "phone": "0977-888-999"},
    )
    assert resp_dup.status_code == 409
    assert "已被註冊" in resp_dup.json()["detail"] or "衝突" in resp_dup.json()["detail"]

