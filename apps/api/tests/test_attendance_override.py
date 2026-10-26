"""apps/api/tests/test_attendance_override.py
Tests for admin attendance override status transitions, ticket deduction/refund synchronization,
and idempotent ticket pack reconciliation.
"""
from fastapi.testclient import TestClient
from database import Session, reconcile_student_ticket_packs
from models.student import Student, TicketPack
from models.session import ClassSession
from models.attendance import AttendanceRecord


def test_override_registered_to_attended_deducts_ticket(
    client: TestClient, db_session: Session, seed_student: Student, seed_pack: TicketPack, seed_session: ClassSession
):
    """Override registered -> attended deducts 1 ticket and records signed_at timestamp."""
    initial_remaining = seed_pack.remaining_count  # 7

    # Create initial registered attendance record
    record = AttendanceRecord(
        id=f"att-{seed_session.id}-{seed_student.id}",
        session_id=seed_session.id,
        student_id=seed_student.id,
        student_name=seed_student.name,
        status="registered",
        deducted_count=0,
    )
    db_session.add(record)
    db_session.commit()

    # Override to attended
    resp = client.put(
        f"/api/v1/sessions/{seed_session.id}/attendance/{seed_student.id}",
        json={"status": "attended", "remark": "老師後台手動簽到"},
    )
    assert resp.status_code == 200
    data = resp.json()
    assert data["status"] == "attended"
    assert data["deductedCount"] == 1
    assert data["signedAt"] is not None
    assert data["remark"] == "老師後台手動簽到"

    # Verify ticket pack deducted
    db_session.refresh(seed_pack)
    assert seed_pack.remaining_count == initial_remaining - 1


def test_override_attended_to_leave_advance_refunds_ticket(
    client: TestClient, db_session: Session, seed_student: Student, seed_pack: TicketPack, seed_session: ClassSession
):
    """Override attended -> leave_advance refunds 1 ticket and resets deducted_count to 0."""
    initial_remaining = seed_pack.remaining_count  # 7

    record = AttendanceRecord(
        id=f"att-{seed_session.id}-{seed_student.id}",
        session_id=seed_session.id,
        student_id=seed_student.id,
        student_name=seed_student.name,
        status="attended",
        signed_at="13:50:00",
        deducted_count=1,
    )
    db_session.add(record)
    db_session.commit()

    # Override to leave_advance
    resp = client.put(
        f"/api/v1/sessions/{seed_session.id}/attendance/{seed_student.id}",
        json={"status": "leave_advance", "remark": "學員提前電話請假"},
    )
    assert resp.status_code == 200
    data = resp.json()
    assert data["status"] == "leave_advance"
    assert data["deductedCount"] == 0

    # Verify ticket pack refunded
    db_session.refresh(seed_pack)
    assert seed_pack.remaining_count == initial_remaining + 1


def test_override_attended_to_absent_is_noop_for_ticket_count(
    client: TestClient, db_session: Session, seed_student: Student, seed_pack: TicketPack, seed_session: ClassSession
):
    """Override attended -> absent maintains deducted_count=1 with zero ticket balance change."""
    initial_remaining = seed_pack.remaining_count  # 7

    record = AttendanceRecord(
        id=f"att-{seed_session.id}-{seed_student.id}",
        session_id=seed_session.id,
        student_id=seed_student.id,
        student_name=seed_student.name,
        status="attended",
        signed_at="13:50:00",
        deducted_count=1,
    )
    db_session.add(record)
    db_session.commit()

    # Override to absent
    resp = client.put(
        f"/api/v1/sessions/{seed_session.id}/attendance/{seed_student.id}",
        json={"status": "absent", "remark": "學員未到且未請假"},
    )
    assert resp.status_code == 200
    data = resp.json()
    assert data["status"] == "absent"
    assert data["deductedCount"] == 1

    # Verify ticket pack is unchanged
    db_session.refresh(seed_pack)
    assert seed_pack.remaining_count == initial_remaining


def test_override_insufficient_tickets_raises_400(
    client: TestClient, db_session: Session, seed_student: Student, seed_pack: TicketPack, seed_session: ClassSession
):
    """When student has 0 remaining tickets, overriding to attended raises 400 Bad Request."""
    seed_pack.remaining_count = 0
    seed_pack.status = "depleted"
    db_session.commit()

    record = AttendanceRecord(
        id=f"att-{seed_session.id}-{seed_student.id}",
        session_id=seed_session.id,
        student_id=seed_student.id,
        student_name=seed_student.name,
        status="registered",
        deducted_count=0,
    )
    db_session.add(record)
    db_session.commit()

    resp = client.put(
        f"/api/v1/sessions/{seed_session.id}/attendance/{seed_student.id}",
        json={"status": "attended"},
    )
    assert resp.status_code == 400
    assert "用罄" in resp.json()["detail"]

    # Verify atomic rollback: record remains registered with 0 deducted, pack remains 0
    db_session.refresh(record)
    assert record.status == "registered"
    assert record.deducted_count == 0
    db_session.refresh(seed_pack)
    assert seed_pack.remaining_count == 0


def test_idempotent_reconciliation_routine(
    client: TestClient, db_session: Session, seed_student: Student
):
    """Reconciliation routine aligns attendance deducted_count and recalculates FIFO ticket packs idempotently."""
    s1 = ClassSession(
        id="session-rec-1",
        date="2026-09-01",
        day_of_week="週二",
        start_time="14:00",
        end_time="15:30",
        title="常規課堂1",
        venue_name="排練室 A",
        status="scheduled",
    )
    s2 = ClassSession(
        id="session-rec-2",
        date="2026-09-08",
        day_of_week="週二",
        start_time="14:00",
        end_time="15:30",
        title="常規課堂2",
        venue_name="排練室 A",
        status="cancelled",
        cancellation_reason="颱風停課",
    )
    s3 = ClassSession(
        id="session-rec-3",
        date="2026-09-15",
        day_of_week="週二",
        start_time="14:00",
        end_time="15:30",
        title="常規課堂3",
        venue_name="排練室 A",
        status="scheduled",
    )
    db_session.add_all([s1, s2, s3])

    p_a = TicketPack(
        id="pack-rec-a",
        student_id=seed_student.id,
        type="5_class",
        total_count=5,
        remaining_count=5,
        purchase_date="2026-07-01",
        expiry_date="2026-09-30",
        status="active",
    )
    p_b = TicketPack(
        id="pack-rec-b",
        student_id=seed_student.id,
        type="10_class",
        total_count=10,
        remaining_count=10,
        purchase_date="2026-08-01",
        expiry_date="2026-12-31",
        status="active",
    )
    db_session.add_all([p_a, p_b])

    att1 = AttendanceRecord(
        id=f"att-{s1.id}-{seed_student.id}",
        session_id=s1.id,
        student_id=seed_student.id,
        student_name=seed_student.name,
        status="attended",
        deducted_count=0,
    )
    att2 = AttendanceRecord(
        id=f"att-{s2.id}-{seed_student.id}",
        session_id=s2.id,
        student_id=seed_student.id,
        student_name=seed_student.name,
        status="attended",
        deducted_count=1,
    )
    att3 = AttendanceRecord(
        id=f"att-{s3.id}-{seed_student.id}",
        session_id=s3.id,
        student_id=seed_student.id,
        student_name=seed_student.name,
        status="absent",
        deducted_count=0,
    )
    db_session.add_all([att1, att2, att3])
    db_session.commit()

    resp = client.post("/api/v1/system/reconcile-tickets")
    assert resp.status_code == 200
    res_data = resp.json()
    assert res_data["success"] is True

    db_session.refresh(att1)
    db_session.refresh(att2)
    db_session.refresh(att3)
    assert att1.deducted_count == 1
    assert att2.deducted_count == 0
    assert att3.deducted_count == 1

    db_session.refresh(p_a)
    db_session.refresh(p_b)
    assert p_a.remaining_count == 3
    assert p_b.remaining_count == 10

    # Second pass: idempotent
    second_res = reconcile_student_ticket_packs(db_session.engine)
    assert second_res["reconciled_packs"] == 0
    db_session.refresh(p_a)
    db_session.refresh(p_b)
    assert p_a.remaining_count == 3
    assert p_b.remaining_count == 10
