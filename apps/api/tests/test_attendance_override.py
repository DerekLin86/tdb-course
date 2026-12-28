"""apps/api/tests/test_attendance_override.py
Tests for admin attendance override status transitions, ticket deduction/refund synchronization,
and idempotent ticket pack reconciliation.
"""
import sqlite3
from datetime import date, timedelta
from typing import Dict, Tuple
from unittest.mock import MagicMock
import pytest
from fastapi.testclient import TestClient
import database
import seed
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
    assert p_a.status == "active"
    assert p_b.status == "active"

    # Second pass: idempotent
    second_res = reconcile_student_ticket_packs(db_session.engine)
    assert second_res["reconciled_packs"] == 0
    db_session.refresh(p_a)
    db_session.refresh(p_b)
    assert p_a.remaining_count == 3
    assert p_b.remaining_count == 10


def _pack_rows(db_session: Session, student_id: str) -> Dict[str, Tuple[int, str]]:
    """Reads (remaining_count, status) per pack id straight from the table, bypassing the identity map."""
    cur = db_session.engine.get_connection().cursor()
    cur.execute(
        "SELECT id, remaining_count, status FROM ticket_packs WHERE student_id = ?;",
        (student_id,),
    )
    return {row["id"]: (row["remaining_count"], row["status"]) for row in cur.fetchall()}


def test_init_db_production_recovers_expired_packs_idempotently(
    db_session: Session, seed_student: Student, monkeypatch: pytest.MonkeyPatch
):
    """In production init_db turns an 'expired' pack with classes left back to active, keeps every
    remaining count and the empty pack depleted, never seeds, and changes nothing on a second run."""
    today = date.today()

    def _day(offset: int) -> str:
        return (today + timedelta(days=offset)).strftime("%Y-%m-%d")

    for index, att_status in enumerate(["attended", "leave_late", "absent"], start=1):
        session_id = f"session-recover-{index}"
        db_session.add(
            ClassSession(
                id=session_id,
                date=_day(-40 + index),
                day_of_week="週二",
                start_time="14:00",
                end_time="15:30",
                title=f"常規課堂{index}",
                venue_name="排練室 A",
                status="scheduled",
            )
        )
        db_session.add(
            AttendanceRecord(
                id=f"att-{session_id}-{seed_student.id}",
                session_id=session_id,
                student_id=seed_student.id,
                student_name=seed_student.name,
                status=att_status,
                deducted_count=1,
            )
        )
    packs = [
        ("pack-recover-d", "single", 1, 0, -90, -60, "depleted"),
        ("pack-recover-e", "5_class", 5, 3, -70, -10, "expired"),
        ("pack-recover-a", "10_class", 10, 10, -5, 60, "active"),
    ]
    for pack_id, pack_type, total, remaining, purchase_offset, expiry_offset, pack_status in packs:
        db_session.add(
            TicketPack(
                id=pack_id,
                student_id=seed_student.id,
                type=pack_type,
                total_count=total,
                remaining_count=remaining,
                purchase_date=_day(purchase_offset),
                expiry_date=_day(expiry_offset),
                status=pack_status,
            )
        )
    db_session.commit()
    before = _pack_rows(db_session, seed_student.id)
    assert before["pack-recover-e"] == (3, "expired")
    assert sum(remaining for remaining, _ in before.values()) == 13

    mock_seed = MagicMock()
    monkeypatch.setattr(seed, "seed_mock_data", mock_seed)
    monkeypatch.setattr(database, "engine", db_session.engine)
    monkeypatch.setenv("ENVIRONMENT", "production")

    assert database.is_production()
    database.init_db()

    mock_seed.assert_not_called()
    expected = {
        "pack-recover-d": (0, "depleted"),
        "pack-recover-e": (3, "active"),
        "pack-recover-a": (10, "active"),
    }
    recovered = _pack_rows(db_session, seed_student.id)
    assert recovered == expected
    assert sum(remaining for remaining, _ in recovered.values()) == 13

    database.init_db()

    mock_seed.assert_not_called()
    assert _pack_rows(db_session, seed_student.id) == expected
    assert reconcile_student_ticket_packs(db_session.engine)["reconciled_packs"] == 0
    assert _pack_rows(db_session, seed_student.id) == expected


def test_reconciliation_rolls_back_attendance_updates_when_pack_update_fails(
    db_session: Session, seed_student: Student
):
    """A reconciliation whose ticket pack update fails raises, leaves the attendance and pack rows
    as stored, and does not keep a transaction open on the shared connection."""
    session_id = "session-rollback-1"
    record_id = f"att-{session_id}-{seed_student.id}"
    pack_id = "pack-rollback-1"
    today = date.today()
    db_session.add(
        ClassSession(
            id=session_id,
            date=(today - timedelta(days=7)).strftime("%Y-%m-%d"),
            day_of_week="週二",
            start_time="14:00",
            end_time="15:30",
            title="常規課堂",
            venue_name="排練室 A",
            status="scheduled",
        )
    )
    db_session.add(
        AttendanceRecord(
            id=record_id,
            session_id=session_id,
            student_id=seed_student.id,
            student_name=seed_student.name,
            status="attended",
            deducted_count=0,
        )
    )
    db_session.add(
        TicketPack(
            id=pack_id,
            student_id=seed_student.id,
            type="5_class",
            total_count=5,
            remaining_count=5,
            purchase_date=(today - timedelta(days=30)).strftime("%Y-%m-%d"),
            expiry_date=(today + timedelta(days=30)).strftime("%Y-%m-%d"),
            status="expired",
        )
    )
    db_session.commit()

    conn = db_session.engine.get_connection()

    def _deducted_count() -> int:
        cur = conn.cursor()
        cur.execute("SELECT deducted_count FROM attendance_records WHERE id = ?;", (record_id,))
        return cur.fetchone()["deducted_count"]

    assert _deducted_count() == 0
    assert _pack_rows(db_session, seed_student.id) == {pack_id: (5, "expired")}
    assert conn.in_transaction is False

    conn.execute(
        "CREATE TRIGGER fail_ticket_pack_update BEFORE UPDATE ON ticket_packs "
        "BEGIN SELECT RAISE(ABORT, 'ticket pack update refused'); END;"
    )
    try:
        with pytest.raises(sqlite3.DatabaseError, match="ticket pack update refused"):
            reconcile_student_ticket_packs(db_session.engine)

        assert conn.in_transaction is False
        assert _deducted_count() == 0
        assert _pack_rows(db_session, seed_student.id) == {pack_id: (5, "expired")}
    finally:
        conn.rollback()
        conn.execute("DROP TRIGGER IF EXISTS fail_ticket_pack_update;")
