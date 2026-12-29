"""apps/api/tests/test_students.py
Tests for student CRUD, ticket pack purchase, extension, and expiry calculation.
"""
import sqlite3
from datetime import date, datetime, timedelta
from typing import Dict, Optional
import pytest
from fastapi.testclient import TestClient
from database import Session
from models.student import Student, TicketPack
from models.user import User
from services.auth_service import AuthService
from services.ticket_service import TicketService

ROLE_DENIALS = [(None, 401), ("teacher", 403), ("student", 403)]


@pytest.fixture
def users(db_session: Session) -> Dict[str, User]:
    """Seeds one account per role for RBAC checks on ticket-pack endpoints."""
    accounts = {
        "admin": User(id="usr-admin", display_name="系統管理員", role="admin", is_linked=1),
        "teacher": User(id="usr-teacher", display_name="芭蕾授課老師", role="teacher", is_linked=1),
        "student": User(id="usr-student", display_name="學員帳號", role="student", is_linked=1),
    }
    for user in accounts.values():
        db_session.add(user)
    db_session.commit()
    return accounts


def _auth(user: User) -> Dict[str, str]:
    return {"Authorization": f"Bearer {AuthService.create_access_token(user)}"}


def _role_headers(users: Dict[str, User], role: Optional[str]) -> Dict[str, str]:
    return _auth(users[role]) if role else {}


def _add_pack(
    db_session: Session,
    student_id: str,
    pack_id: str,
    total_count: int,
    remaining_count: int,
    expiry_offset_days: int,
    status: str,
) -> TicketPack:
    today = date.today()
    pack = TicketPack(
        id=pack_id,
        student_id=student_id,
        type="5_class",
        total_count=total_count,
        remaining_count=remaining_count,
        purchase_date=(today - timedelta(days=30)).strftime("%Y-%m-%d"),
        expiry_date=(today + timedelta(days=expiry_offset_days)).strftime("%Y-%m-%d"),
        status=status,
        price_paid=2500,
    )
    db_session.add(pack)
    db_session.commit()
    return pack


def test_create_student(staff_client: TestClient):
    payload = {
        "name": "王美玲",
        "phone": "0923-456-789",
        "notes": "膝蓋舊傷，動作適度",
    }
    resp = staff_client.post("/api/v1/students", json=payload)
    assert resp.status_code in [200, 201]
    data = resp.json()
    assert data["name"] == "王美玲"
    assert data["phone"] == "0923-456-789"
    assert "id" in data


def test_list_students_with_pack_enrichment(staff_client: TestClient, seed_student: Student, seed_pack: TicketPack):
    resp = staff_client.get("/api/v1/students")
    assert resp.status_code == 200
    students = resp.json()
    assert len(students) >= 1

    target = next((s for s in students if s["id"] == seed_student.id), None)
    assert target is not None
    assert target["activePack"] is not None
    assert target["activePack"]["id"] == seed_pack.id
    assert target["activePack"]["remainingCount"] == 7
    assert target["activePack"]["expiryDate"] == seed_pack.expiry_date
    assert target["daysUntilExpiry"] is None
    assert target["isNearExpiry"] is False


def test_get_student_by_id(staff_client: TestClient, seed_student: Student, seed_pack: TicketPack):
    resp = staff_client.get(f"/api/v1/students/{seed_student.id}")
    assert resp.status_code == 200
    data = resp.json()
    assert data["id"] == seed_student.id
    assert data["name"] == seed_student.name
    assert data["activePack"]["id"] == seed_pack.id


def test_purchase_ticket_pack_5_class(client: TestClient, seed_student: Student, users: Dict[str, User]):
    payload = {
        "studentId": seed_student.id,
        "type": "5_class",
        "totalCount": 5,
        "validityDays": 60,
        "pricePaid": 2500,
    }
    resp = client.post("/api/v1/ticket-packs", json=payload, headers=_auth(users["admin"]))
    assert resp.status_code in [200, 201]
    data = resp.json()
    assert data["type"] == "5_class"
    assert data["totalCount"] == 5
    assert data["remainingCount"] == 5
    assert data["status"] == "active"


def test_purchase_ticket_pack_10_class(client: TestClient, seed_student: Student, users: Dict[str, User]):
    payload = {
        "studentId": seed_student.id,
        "type": "10_class",
        "totalCount": 10,
        "validityDays": 100,
        "pricePaid": 5000,
    }
    resp = client.post("/api/v1/ticket-packs", json=payload, headers=_auth(users["admin"]))
    assert resp.status_code in [200, 201]
    data = resp.json()
    assert data["type"] == "10_class"
    assert data["totalCount"] == 10
    assert data["remainingCount"] == 10
    assert data["status"] == "active"


def test_extend_pack_expiry_reactivates_expired_pack(
    client: TestClient, db_session: Session, seed_student: Student, users: Dict[str, User]
):
    """E-11: Expired pack with remaining balance reactivates when extended."""
    expired_date = (date.today() - timedelta(days=5)).strftime("%Y-%m-%d")
    pack = TicketPack(
        id="pack-expired-1",
        student_id=seed_student.id,
        type="10_class",
        total_count=10,
        remaining_count=3,
        purchase_date="2026-05-01",
        expiry_date=expired_date,
        status="expired",
        price_paid=5000,
    )
    db_session.add(pack)
    db_session.commit()

    resp = client.patch(
        f"/api/v1/ticket-packs/{pack.id}/extend", json={"extraDays": 30}, headers=_auth(users["admin"])
    )
    assert resp.status_code == 200
    data = resp.json()
    assert data["status"] == "active"
    assert data["expiryDate"] > expired_date


def test_near_expiry_flag_boundary(staff_client: TestClient, db_session: Session, seed_student: Student):
    # A pack expiring in 10 days is not flagged: isNearExpiry stays False, daysUntilExpiry None
    near_date = (date.today() + timedelta(days=10)).strftime("%Y-%m-%d")
    pack = TicketPack(
        id="pack-near-1",
        student_id=seed_student.id,
        type="5_class",
        total_count=5,
        remaining_count=2,
        purchase_date="2026-08-01",
        expiry_date=near_date,
        status="active",
        price_paid=2500,
    )
    db_session.add(pack)
    db_session.commit()

    resp = staff_client.get("/api/v1/students")
    assert resp.status_code == 200
    target = next((s for s in resp.json() if s["id"] == seed_student.id), None)
    assert target is not None
    assert target["isNearExpiry"] is False
    assert target["daysUntilExpiry"] is None


def test_update_student(staff_client: TestClient, seed_student: Student):
    payload = {
        "name": "陳秀琴 (進階班)",
        "notes": "具備芭蕾足尖基礎",
    }
    resp = staff_client.put(f"/api/v1/students/{seed_student.id}", json=payload)
    assert resp.status_code == 200
    data = resp.json()
    assert data["name"] == "陳秀琴 (進階班)"
    assert data["notes"] == "具備芭蕾足尖基礎"
    assert data["phone"] == seed_student.phone


@pytest.mark.parametrize("notes", [None, "", " \t\n "], ids=["null", "empty", "whitespace"])
def test_update_student_with_blank_notes_clears_them(
    staff_client: TestClient, db_session: Session, seed_student: Student, notes: Optional[str]
):
    """Null, empty and whitespace-only notes are all stored as null."""
    resp = staff_client.put(f"/api/v1/students/{seed_student.id}", json={"notes": notes})
    assert resp.status_code == 200
    assert resp.json()["notes"] is None

    stored = db_session.engine.get_connection().execute(
        "SELECT notes FROM students WHERE id = ?", (seed_student.id,)
    )
    assert stored.fetchone()[0] is None


def test_update_student_trims_notes_and_keeps_inner_line_breaks(staff_client: TestClient, seed_student: Student):
    """Only leading and trailing whitespace is removed from notes."""
    resp = staff_client.put(f"/api/v1/students/{seed_student.id}", json={"notes": "  第一行\n第二行  "})
    assert resp.status_code == 200
    assert resp.json()["notes"] == "第一行\n第二行"


def test_update_student_without_notes_keeps_them(staff_client: TestClient, seed_student: Student):
    """An update that leaves notes out does not change them."""
    original_notes = seed_student.notes
    assert original_notes
    resp = staff_client.put(f"/api/v1/students/{seed_student.id}", json={"name": "測試學員甲"})
    assert resp.status_code == 200
    assert resp.json()["name"] == "測試學員甲"
    assert resp.json()["notes"] == original_notes


def test_delete_student(staff_client: TestClient, db_session: Session):
    # 先建立一位獨立學員
    new_student = Student(
        id="stu-to-delete",
        name="即將刪除學員",
        phone="0999-000-111",
        registered_at="2026-09-01",
    )
    db_session.add(new_student)
    db_session.commit()

    resp = staff_client.delete(f"/api/v1/students/{new_student.id}")
    assert resp.status_code == 200
    assert resp.json()["success"] is True

    # 再次查詢確認已不存在
    get_resp = staff_client.get(f"/api/v1/students/{new_student.id}")
    assert get_resp.status_code == 404


def test_purchase_trial_pack_and_limit(client: TestClient, seed_student: Student, users: Dict[str, User]):
    admin_headers = _auth(users["admin"])
    payload = {
        "studentId": seed_student.id,
        "type": "trial",
        "totalCount": 1,
        "validityDays": 14,
        "pricePaid": 400,
    }
    # First purchase should succeed
    resp = client.post("/api/v1/ticket-packs", json=payload, headers=admin_headers)
    assert resp.status_code in [200, 201]
    data = resp.json()
    assert data["type"] == "trial"
    assert data["totalCount"] == 1
    assert data["remainingCount"] == 1

    # Second purchase should be rejected with 400
    resp_repeat = client.post("/api/v1/ticket-packs", json=payload, headers=admin_headers)
    assert resp_repeat.status_code == 400
    assert "每位學員終身限購 1 次體驗課，無法重複購買！" in resp_repeat.json()["detail"]


def test_purchase_ticket_pack_with_explicit_id(client: TestClient, seed_student: Student, users: Dict[str, User]):
    payload = {
        "id": "pack-custom-id-999",
        "studentId": seed_student.id,
        "type": "5_class",
        "totalCount": 5,
        "validityDays": 60,
        "pricePaid": 2500,
    }
    resp = client.post("/api/v1/ticket-packs", json=payload, headers=_auth(users["admin"]))
    assert resp.status_code in [200, 201]
    data = resp.json()
    assert data["id"] == "pack-custom-id-999"
    assert data["type"] == "5_class"
    assert data["remainingCount"] == 5
    assert data["status"] == "active"


def test_student_response_multi_pack_enrichment(staff_client: TestClient, db_session: Session, seed_student: Student):
    today = date.today()
    future_date_1 = (today + timedelta(days=20)).strftime("%Y-%m-%d")
    future_date_2 = (today + timedelta(days=50)).strftime("%Y-%m-%d")
    expired_date = (today - timedelta(days=10)).strftime("%Y-%m-%d")

    pack1 = TicketPack(
        id="pack-multi-1",
        student_id=seed_student.id,
        type="5_class",
        total_count=5,
        remaining_count=4,
        purchase_date="2026-08-01",
        expiry_date=future_date_1,
        status="active",
        price_paid=2500,
    )
    pack2 = TicketPack(
        id="pack-multi-2",
        student_id=seed_student.id,
        type="10_class",
        total_count=10,
        remaining_count=8,
        purchase_date="2026-08-15",
        expiry_date=future_date_2,
        status="active",
        price_paid=5000,
    )
    pack3 = TicketPack(
        id="pack-multi-3",
        student_id=seed_student.id,
        type="5_class",
        total_count=5,
        remaining_count=2,
        purchase_date="2026-07-01",
        expiry_date=expired_date,
        status="expired",
        price_paid=2500,
    )
    pack4 = TicketPack(
        id="pack-multi-4",
        student_id=seed_student.id,
        type="5_class",
        total_count=5,
        remaining_count=0,
        purchase_date="2026-06-01",
        expiry_date=future_date_1,
        status="depleted",
        price_paid=2500,
    )
    db_session.add(pack1)
    db_session.add(pack2)
    db_session.add(pack3)
    db_session.add(pack4)
    db_session.commit()

    resp = staff_client.get(f"/api/v1/students/{seed_student.id}")
    assert resp.status_code == 200
    data = resp.json()
    assert data["totalRemainingCount"] == 14
    assert "ticketPacks" in data
    assert len(data["ticketPacks"]) == 4
    pack_ids = [p["id"] for p in data["ticketPacks"]]
    assert "pack-multi-1" in pack_ids
    assert "pack-multi-2" in pack_ids
    assert "pack-multi-3" in pack_ids
    assert "pack-multi-4" in pack_ids

    list_resp = staff_client.get("/api/v1/students")
    assert list_resp.status_code == 200
    target = next((s for s in list_resp.json() if s["id"] == seed_student.id), None)
    assert target is not None
    assert target["totalRemainingCount"] == 14
    assert len(target["ticketPacks"]) == 4


def test_create_student_without_phone(staff_client: TestClient):
    """Student can be registered without phone (phone=None, returns 201)."""
    payload = {
        "name": "無電話學員A",
        "notes": "未提供電話",
    }
    resp = staff_client.post("/api/v1/students", json=payload)
    assert resp.status_code in [200, 201]
    data = resp.json()
    assert data["name"] == "無電話學員A"
    assert data["phone"] is None
    assert "id" in data


def test_multiple_students_without_phone_do_not_collide(staff_client: TestClient):
    """Multiple students registered with phone=None or empty string do not collide."""
    payload1 = {
        "name": "無電話學員1",
        "phone": "",
    }
    resp1 = staff_client.post("/api/v1/students", json=payload1)
    assert resp1.status_code in [200, 201]
    data1 = resp1.json()
    assert data1["phone"] is None

    payload2 = {
        "name": "無電話學員2",
        "phone": None,
    }
    resp2 = staff_client.post("/api/v1/students", json=payload2)
    assert resp2.status_code in [200, 201]
    data2 = resp2.json()
    assert data2["phone"] is None
    assert data1["id"] != data2["id"]


def test_student_emergency_contact_lifecycle(staff_client: TestClient):
    """Emergency contact can be set on creation, updated, and cleared."""
    payload = {
        "name": "緊急聯絡人測試學員",
        "phone": "0933-999-888",
        "emergencyContact": "0911-222-333 (女兒)",
    }
    resp = staff_client.post("/api/v1/students", json=payload)
    assert resp.status_code in [200, 201]
    student_id = resp.json()["id"]
    assert resp.json()["emergencyContact"] == "0911-222-333 (女兒)"

    # Query by ID
    get_resp = staff_client.get(f"/api/v1/students/{student_id}")
    assert get_resp.status_code == 200
    assert get_resp.json()["emergencyContact"] == "0911-222-333 (女兒)"

    # Update emergency contact
    update_resp = staff_client.put(
        f"/api/v1/students/{student_id}",
        json={"emergencyContact": "0944-555-666 (配偶)"},
    )
    assert update_resp.status_code == 200
    assert update_resp.json()["emergencyContact"] == "0944-555-666 (配偶)"

    # Clear emergency contact
    clear_resp = staff_client.put(
        f"/api/v1/students/{student_id}",
        json={"emergencyContact": ""},
    )
    assert clear_resp.status_code == 200
    assert clear_resp.json()["emergencyContact"] is None


# ============================================================================
# Admin-only per-pack +1 / -1 adjustment (PATCH /ticket-packs/{id}/adjust)
# ============================================================================

def _adjust(client: TestClient, pack_id: str, delta, headers: Dict[str, str]):
    return client.patch(f"/api/v1/ticket-packs/{pack_id}/adjust", json={"delta": delta}, headers=headers)


def test_adjust_pack_plus_one_below_total(
    staff_client: TestClient, db_session: Session, seed_student: Student, users: Dict[str, User]
):
    pack = _add_pack(db_session, seed_student.id, "pack-adj-1", 5, 3, 30, "active")

    resp = _adjust(staff_client, pack.id, 1, _auth(users["admin"]))
    assert resp.status_code == 200
    data = resp.json()
    assert data["remainingCount"] == 4
    assert data["totalCount"] == 5
    assert data["status"] == "active"

    student_resp = staff_client.get(f"/api/v1/students/{seed_student.id}")
    assert student_resp.json()["totalRemainingCount"] == 4


def test_adjust_pack_plus_one_on_full_pack_raises_total(
    client: TestClient, db_session: Session, seed_student: Student, users: Dict[str, User]
):
    pack = _add_pack(db_session, seed_student.id, "pack-adj-full", 5, 5, 30, "active")

    resp = _adjust(client, pack.id, 1, _auth(users["admin"]))
    assert resp.status_code == 200
    data = resp.json()
    assert data["remainingCount"] == 6
    assert data["totalCount"] == 6
    assert data["status"] == "active"


def test_adjust_pack_plus_one_reactivates_unexpired_depleted_pack(
    client: TestClient, db_session: Session, seed_student: Student, users: Dict[str, User]
):
    pack = _add_pack(db_session, seed_student.id, "pack-adj-dep", 5, 0, 30, "depleted")

    resp = _adjust(client, pack.id, 1, _auth(users["admin"]))
    assert resp.status_code == 200
    data = resp.json()
    assert data["remainingCount"] == 1
    assert data["status"] == "active"


def test_adjust_pack_plus_one_on_expired_depleted_pack_becomes_active(
    client: TestClient, db_session: Session, seed_student: Student, users: Dict[str, User]
):
    pack = _add_pack(db_session, seed_student.id, "pack-adj-dep-exp", 5, 0, -5, "depleted")

    resp = _adjust(client, pack.id, 1, _auth(users["admin"]))
    assert resp.status_code == 200
    data = resp.json()
    assert data["remainingCount"] == 1
    assert data["status"] == "active"


def test_adjust_pack_minus_one_down_to_depleted(
    client: TestClient, db_session: Session, seed_student: Student, users: Dict[str, User]
):
    pack = _add_pack(db_session, seed_student.id, "pack-adj-minus", 5, 2, 30, "active")
    admin_headers = _auth(users["admin"])

    first = _adjust(client, pack.id, -1, admin_headers)
    assert first.status_code == 200
    assert first.json()["remainingCount"] == 1
    assert first.json()["totalCount"] == 5
    assert first.json()["status"] == "active"

    second = _adjust(client, pack.id, -1, admin_headers)
    assert second.status_code == 200
    assert second.json()["remainingCount"] == 0
    assert second.json()["status"] == "depleted"


def test_adjust_pack_minus_one_at_zero_returns_400(
    staff_client: TestClient, db_session: Session, seed_student: Student, users: Dict[str, User]
):
    pack = _add_pack(db_session, seed_student.id, "pack-adj-zero", 5, 0, 30, "depleted")

    resp = _adjust(staff_client, pack.id, -1, _auth(users["admin"]))
    assert resp.status_code == 400

    student_resp = staff_client.get(f"/api/v1/students/{seed_student.id}")
    target = next(p for p in student_resp.json()["ticketPacks"] if p["id"] == pack.id)
    assert target["remainingCount"] == 0
    assert target["status"] == "depleted"


@pytest.mark.parametrize("delta", [0, 2, -2, 10**20])
def test_adjust_pack_rejects_invalid_delta_with_422(
    client: TestClient, db_session: Session, seed_student: Student, users: Dict[str, User], delta: int
):
    pack = _add_pack(db_session, seed_student.id, "pack-adj-422", 5, 3, 30, "active")

    resp = _adjust(client, pack.id, delta, _auth(users["admin"]))
    assert resp.status_code == 422


def test_adjust_unknown_pack_returns_404(client: TestClient, users: Dict[str, User]):
    resp = _adjust(client, "pack-does-not-exist", 1, _auth(users["admin"]))
    assert resp.status_code == 404


@pytest.mark.parametrize("role, expected_status", ROLE_DENIALS)
def test_adjust_pack_requires_admin(
    client: TestClient,
    staff_client: TestClient,
    db_session: Session,
    seed_student: Student,
    users: Dict[str, User],
    role: Optional[str],
    expected_status: int,
):
    pack = _add_pack(db_session, seed_student.id, "pack-adj-rbac", 5, 3, 30, "active")

    resp = _adjust(client, pack.id, 1, _role_headers(users, role))
    assert resp.status_code == expected_status

    student_resp = staff_client.get(f"/api/v1/students/{seed_student.id}")
    target = next(p for p in student_resp.json()["ticketPacks"] if p["id"] == pack.id)
    assert target["remainingCount"] == 3


@pytest.mark.parametrize("role, expected_status", ROLE_DENIALS)
def test_purchase_ticket_pack_requires_admin(
    client: TestClient,
    staff_client: TestClient,
    seed_student: Student,
    users: Dict[str, User],
    role: Optional[str],
    expected_status: int,
):
    payload = {
        "studentId": seed_student.id,
        "type": "5_class",
        "totalCount": 5,
        "validityDays": 60,
        "pricePaid": 2500,
    }
    resp = client.post("/api/v1/ticket-packs", json=payload, headers=_role_headers(users, role))
    assert resp.status_code == expected_status

    student_resp = staff_client.get(f"/api/v1/students/{seed_student.id}")
    assert student_resp.json()["ticketPacks"] == []


@pytest.mark.parametrize("role, expected_status", ROLE_DENIALS)
def test_extend_ticket_pack_requires_admin(
    client: TestClient,
    staff_client: TestClient,
    db_session: Session,
    seed_student: Student,
    users: Dict[str, User],
    role: Optional[str],
    expected_status: int,
):
    pack = _add_pack(db_session, seed_student.id, "pack-ext-rbac", 5, 3, 10, "active")
    original_expiry = pack.expiry_date

    resp = client.patch(
        f"/api/v1/ticket-packs/{pack.id}/extend", json={"extraDays": 30}, headers=_role_headers(users, role)
    )
    assert resp.status_code == expected_status

    student_resp = staff_client.get(f"/api/v1/students/{seed_student.id}")
    target = next(p for p in student_resp.json()["ticketPacks"] if p["id"] == pack.id)
    assert target["expiryDate"] == original_expiry


@pytest.mark.parametrize("extra_days", [3651, 10**20])
def test_extend_ticket_pack_rejects_out_of_range_extra_days_with_422(
    client: TestClient, db_session: Session, seed_student: Student, users: Dict[str, User], extra_days: int
):
    pack = _add_pack(db_session, seed_student.id, "pack-ext-422", 5, 3, 10, "active")

    resp = client.patch(
        f"/api/v1/ticket-packs/{pack.id}/extend", json={"extraDays": extra_days}, headers=_auth(users["admin"])
    )
    assert resp.status_code == 422


def test_adjust_pack_service_rejects_invalid_delta_without_recompute(
    db_session: Session, seed_student: Student
):
    """A direct service call with delta=0 raises ValueError and leaves the pack untouched."""
    # Stale 'depleted' status on a pack with balance: any status recompute would flip it to 'active'.
    pack = _add_pack(db_session, seed_student.id, "pack-adj-svc-0", 5, 3, 30, "depleted")
    db_session.refresh(pack)
    original_updated_at = pack.updated_at

    with pytest.raises(ValueError):
        TicketService.adjust_pack(db_session, pack.id, 0)

    db_session.refresh(pack)
    assert pack.remaining_count == 3
    assert pack.total_count == 5
    assert pack.status == "depleted"
    assert pack.updated_at == original_updated_at


def _rebuild_students_table(
    db_session: Session,
    phone_def: str = "TEXT UNIQUE",
    emergency_contact_def: str = "TEXT",
) -> None:
    """Recreates the students table with overridden column constraints."""
    with db_session.engine._lock:
        conn = db_session.engine.get_connection()
        conn.execute("DROP TABLE students")
        conn.execute(
            "CREATE TABLE students ("
            "id TEXT PRIMARY KEY, "
            "name TEXT NOT NULL, "
            f"phone {phone_def}, "
            f"emergency_contact {emergency_contact_def}, "
            "line_user_id TEXT, "
            "avatar_url TEXT, "
            "notes TEXT, "
            "registered_at TEXT NOT NULL, "
            "created_at TEXT NOT NULL, "
            "updated_at TEXT NOT NULL)"
        )
        conn.commit()


def _student_named(db_session: Session, name: str) -> Optional[Student]:
    return db_session.query(Student).filter(Student.name == name).first()


def test_create_student_without_phone_on_phone_required_schema_returns_400(
    staff_client: TestClient, db_session: Session
):
    """A database whose students.phone is still NOT NULL reports a fixable 400."""
    _rebuild_students_table(db_session, phone_def="TEXT NOT NULL UNIQUE")

    resp = staff_client.post("/api/v1/students", json={"name": "舊結構無電話學員"})

    assert resp.status_code == 400
    assert resp.json()["detail"] == "目前系統需填寫電話才能新增學員，請填寫電話後再試"
    assert _student_named(db_session, "舊結構無電話學員") is None

    retry = staff_client.post(
        "/api/v1/students", json={"name": "舊結構無電話學員", "phone": "0955-111-222"}
    )
    assert retry.status_code == 201
    assert _student_named(db_session, "舊結構無電話學員") is not None


def test_create_student_unique_violation_at_commit_returns_409(
    staff_client: TestClient, db_session: Session, monkeypatch: pytest.MonkeyPatch
):
    """A phone inserted concurrently after the pre-check surfaces as 409 without SQLite text."""
    def _raise_unique() -> None:
        raise sqlite3.IntegrityError("UNIQUE constraint failed: students.phone")

    with monkeypatch.context() as patch:
        patch.setattr(db_session, "commit", _raise_unique)
        resp = staff_client.post(
            "/api/v1/students", json={"name": "並行重複電話學員", "phone": "0955-333-444"}
        )

    assert resp.status_code == 409
    assert resp.json()["detail"] == "電話號碼已存在"

    follow_up = staff_client.post(
        "/api/v1/students", json={"name": "並行後續學員", "phone": "0955-333-555"}
    )
    assert follow_up.status_code == 201
    assert _student_named(db_session, "並行重複電話學員") is None


def test_create_student_other_integrity_error_returns_500(
    staff_client: TestClient, db_session: Session
):
    """Integrity errors unrelated to phone or uniqueness are not reported as conflicts."""
    _rebuild_students_table(db_session, emergency_contact_def="TEXT NOT NULL")

    resp = staff_client.post(
        "/api/v1/students", json={"name": "其他限制學員", "phone": "0955-555-666"}
    )

    assert resp.status_code == 500
    detail = resp.json()["detail"]
    assert detail == "學員建立失敗，請稍後再試"
    assert "已存在" not in detail
    assert "constraint" not in detail
    assert "students." not in detail
    assert _student_named(db_session, "其他限制學員") is None


def test_create_student_non_integrity_error_is_not_reported_as_conflict(
    staff_client: TestClient, db_session: Session, monkeypatch: pytest.MonkeyPatch
):
    """Unexpected commit failures propagate instead of being converted to 409."""
    def _raise_runtime() -> None:
        raise RuntimeError("commit failed")

    with monkeypatch.context() as patch:
        patch.setattr(db_session, "commit", _raise_runtime)
        with pytest.raises(RuntimeError):
            staff_client.post(
                "/api/v1/students", json={"name": "非完整性錯誤學員", "phone": "0955-777-888"}
            )

    follow_up = staff_client.post(
        "/api/v1/students", json={"name": "錯誤後續學員", "phone": "0955-777-999"}
    )
    assert follow_up.status_code == 201
    assert _student_named(db_session, "非完整性錯誤學員") is None


def test_past_expiry_pack_can_be_used_deducted_and_refunded(
    db_session: Session, seed_student: Student
):
    """A pack past its expiry date with classes left is the active pack and takes deductions and refunds."""
    pack = _add_pack(db_session, seed_student.id, "pack-past-use", 5, 2, -5, "expired")

    active = TicketService.get_active_pack(db_session, seed_student.id)
    assert active is not None
    assert active.id == pack.id
    assert active.status == "active"

    deducted = TicketService.deduct_ticket(db_session, seed_student.id)
    assert deducted.id == pack.id
    assert deducted.remaining_count == 1
    assert deducted.status == "active"

    emptied = TicketService.deduct_ticket(db_session, seed_student.id)
    assert emptied.id == pack.id
    assert emptied.remaining_count == 0
    assert emptied.status == "depleted"

    refunded = TicketService.refund_ticket(db_session, seed_student.id)
    assert refunded is not None
    assert refunded.id == pack.id
    assert refunded.remaining_count == 1
    assert refunded.status == "active"


def test_dual_pack_deduction_consumes_past_expiry_pack_first(
    db_session: Session, seed_student: Student
):
    """With a past-expiry pack and an unexpired one, the deduction lands on the earlier expiry date."""
    past = _add_pack(db_session, seed_student.id, "pack-dual-past", 5, 2, -5, "expired")
    future = _add_pack(db_session, seed_student.id, "pack-dual-future", 5, 5, 30, "active")
    before = TicketService.enrich_student_data(db_session, seed_student)
    assert before["total_remaining_count"] == 7

    deducted = TicketService.deduct_ticket(db_session, seed_student.id)

    assert deducted.id == past.id
    db_session.refresh(past)
    db_session.refresh(future)
    assert past.remaining_count == 1
    assert past.status == "active"
    assert future.remaining_count == 5
    assert future.status == "active"
    after = TicketService.enrich_student_data(db_session, seed_student)
    assert after["total_remaining_count"] == 6
    assert TicketService.get_total_remaining_count(db_session, seed_student.id) == 6


def test_purchase_pack_writes_valid_expiry_date_not_blocking_use(
    staff_client: TestClient, db_session: Session, seed_student: Student, users: Dict[str, User]
):
    """A purchased pack stores a YYYY-MM-DD expiry date, is active and can be deducted from."""
    payload = {
        "studentId": seed_student.id,
        "type": "5_class",
        "totalCount": 5,
        "validityDays": 60,
        "pricePaid": 3000,
    }
    resp = staff_client.post("/api/v1/ticket-packs", json=payload, headers=_auth(users["admin"]))
    assert resp.status_code in [200, 201]
    data = resp.json()
    assert datetime.strptime(data["expiryDate"], "%Y-%m-%d").strftime("%Y-%m-%d") == data["expiryDate"]
    assert data["status"] == "active"
    assert data["remainingCount"] == 5

    profile = staff_client.get(f"/api/v1/students/{seed_student.id}")
    assert profile.status_code == 200
    assert profile.json()["activePack"]["id"] == data["id"]
    assert profile.json()["totalRemainingCount"] == 5

    deducted = TicketService.deduct_ticket(db_session, seed_student.id)
    assert deducted.id == data["id"]
    assert deducted.remaining_count == 4


def test_extend_pack_with_past_new_expiry_still_sets_active(
    client: TestClient, db_session: Session, seed_student: Student, users: Dict[str, User]
):
    """Extending a pack with classes left sets it active even when the new expiry date is still past."""
    pack = _add_pack(db_session, seed_student.id, "pack-ext-past", 5, 3, -100, "expired")
    old_expiry = pack.expiry_date
    today_str = date.today().strftime("%Y-%m-%d")

    resp = client.patch(
        f"/api/v1/ticket-packs/{pack.id}/extend", json={"extraDays": 30}, headers=_auth(users["admin"])
    )

    assert resp.status_code == 200
    data = resp.json()
    assert old_expiry < data["expiryDate"] < today_str
    assert data["status"] == "active"
    assert data["remainingCount"] == 3
