"""apps/api/tests/test_check_in_packs.py
Attendance responses carry all of the student's packs, so a client can replace what it shows.
"""
from typing import Dict, Tuple
import pytest
from fastapi.testclient import TestClient
from database import Session
from models.attendance import AttendanceRecord
from models.session import ClassSession
from models.student import Student, TicketPack


@pytest.fixture
def last_ticket(db_session: Session, seed_student: Student) -> str:
    """seed_student has one ticket left on one pack and an older used-up pack; returns the first id."""
    for pack_id, remaining, status in (("pack-last", 1, "active"), ("pack-old", 0, "depleted")):
        db_session.add(TicketPack(
            id=pack_id, student_id=seed_student.id, type="5_class", total_count=5,
            remaining_count=remaining, purchase_date="2026-01-01", expiry_date="2099-01-01",
            status=status,
        ))
    db_session.commit()
    return "pack-last"


def _packs(record: dict) -> Dict[str, Tuple[int, str]]:
    """The packs of an attendance response as {id: (remaining, status)}."""
    packs = record["student"]["ticketPacks"]
    return {pack["id"]: (pack["remainingCount"], pack["status"]) for pack in packs}


USED_UP = {"pack-last": (0, "depleted"), "pack-old": (0, "depleted")}


def test_check_in_on_the_last_ticket_returns_the_empty_pack(
    staff_client: TestClient, seed_session: ClassSession, seed_student: Student, last_ticket: str,
    sample_signature: str,
) -> None:
    """The pack that reaches 0 is in the response, and a repeat check-in returns the same packs."""
    body = {"studentId": seed_student.id, "signatureDataUrl": sample_signature}
    url = f"/api/v1/sessions/{seed_session.id}/check-in"

    first = staff_client.post(url, json=body)
    assert first.status_code == 200
    assert _packs(first.json()["record"]) == USED_UP
    assert first.json()["record"]["activePack"] is None

    repeat = staff_client.post(url, json=body)
    assert repeat.status_code == 200
    assert _packs(repeat.json()["record"]) == USED_UP


def test_override_returns_the_packs_after_charge_and_refund(
    staff_client: TestClient, seed_session: ClassSession, seed_student: Student, last_ticket: str
) -> None:
    """Marking absent empties the pack; setting the student back to registered restores it."""
    url = f"/api/v1/sessions/{seed_session.id}/attendance/{seed_student.id}"

    assert _packs(staff_client.put(url, json={"status": "absent"}).json()) == USED_UP
    restored = staff_client.put(url, json={"status": "registered"}).json()
    assert _packs(restored) == {**USED_UP, "pack-last": (1, "active")}


@pytest.mark.parametrize("hours, expected", [(2, (0, "depleted")), (48, (1, "active"))])
def test_leave_returns_the_packs(
    staff_client: TestClient, seed_session: ClassSession, seed_student: Student, last_ticket: str,
    hours: int, expected: Tuple[int, str],
) -> None:
    """A late leave shows the pack it emptied; an advance leave shows it untouched."""
    resp = staff_client.post(
        f"/api/v1/sessions/{seed_session.id}/leave",
        json={"studentId": seed_student.id, "simulationHours": hours},
    )
    assert _packs(resp.json()["record"]) == {**USED_UP, "pack-last": expected}


def test_roster_carries_each_students_own_packs(
    staff_client: TestClient, db_session: Session, seed_session: ClassSession, seed_student: Student,
    last_ticket: str,
) -> None:
    """GET attendance lists every student's own packs, including none at all."""
    db_session.add(Student(id="stu-no-pack", name="無票卡學員", registered_at="2026-01-01"))
    for student_id in (seed_student.id, "stu-no-pack"):
        db_session.add(AttendanceRecord(
            id=f"att-{student_id}", session_id=seed_session.id, student_id=student_id,
            student_name="測試", status="registered",
        ))
    db_session.commit()

    roster = staff_client.get(f"/api/v1/sessions/{seed_session.id}/attendance").json()

    assert {record["studentId"]: _packs(record) for record in roster} == {
        seed_student.id: {"pack-last": (1, "active"), "pack-old": (0, "depleted")},
        "stu-no-pack": {},
    }
