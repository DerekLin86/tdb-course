"""apps/api/tests/test_save_results.py
Saves report what they did not do, and a repeated ticket purchase does not buy or reset anything.
"""
from datetime import date, timedelta
import re
from typing import Any, Callable, Dict, Tuple
import pytest
from fastapi import HTTPException
from fastapi.testclient import TestClient
from database import Session
from models.course import Course
from models.session import ClassSession
from models.student import Student, TicketPack
from models.user import User
from routers import system
from services.auth_service import AuthService
from services.ticket_service import TicketService

COURSE_URL = "/api/v1/courses/course-1/students"
IMPORT_BODY = {
    "students": [
        {"name": "新生甲", "phone": "0900-000-101", "initialPackType": "5_class"},
        {"name": "新生乙", "phone": "0900-000-102", "initialPackType": "none"},
    ]
}


@pytest.fixture
def admin_client(
    client: TestClient, db_session: Session, set_taipei_time: Callable[[str], None]
) -> TestClient:
    """`client` with an admin token, on a database with one course, one upcoming class and two
    students."""
    set_taipei_time("2026-04-30 12:00")
    admin = User(id="usr-admin-saves", display_name="測試管理員", role="admin", is_linked=1)
    db_session.add_all([
        admin,
        Course(id="course-1", title="測試期班"),
        ClassSession(
            id="session-1", date="2026-05-01", day_of_week="週五", start_time="14:00",
            end_time="15:30", title="第 1 堂", venue_name="測試教室", course_id="course-1",
        ),
        Student(id="stu-a", name="學員甲", registered_at="2026-01-01"),
        Student(id="stu-b", name="學員乙", registered_at="2026-01-01"),
    ])
    db_session.commit()
    client.headers["Authorization"] = f"Bearer {AuthService.create_access_token(admin)}"
    return client


def _count(db: Session, table: str) -> int:
    cur = db.engine.get_connection().cursor()
    return cur.execute(f"SELECT COUNT(*) FROM {table}").fetchone()[0]


def test_batch_enroll_lists_unknown_ids(admin_client: TestClient) -> None:
    """Known students are enrolled; each unknown id is reported once."""
    body = {"studentIds": ["no-such-1", "stu-a", "no-such-2", "no-such-1"]}
    data = admin_client.post(f"{COURSE_URL}/batch", json=body).json()

    assert data["enrolledCount"] == 1
    assert data["skippedStudentIds"] == ["no-such-1", "no-such-2"]


def test_results_are_empty_lists_when_nothing_failed(
    admin_client: TestClient, db_session: Session
) -> None:
    """The additive fields are always present."""
    enrolled = admin_client.post(f"{COURSE_URL}/batch", json={"studentIds": ["stu-a"]})
    assert enrolled.json()["skippedStudentIds"] == []
    imported = admin_client.post(f"{COURSE_URL}/batch-import", json=IMPORT_BODY)
    assert imported.json()["failedPacks"] == []
    assert _count(db_session, "ticket_packs") == 1


def test_import_reports_a_failed_pack_and_keeps_the_student(
    admin_client: TestClient, db_session: Session
) -> None:
    """A database error on the pack is reported in plain words; student, enrollment and roster row
    are saved, and so is the next student."""
    conn = db_session.engine.get_connection()
    conn.execute(
        "CREATE TRIGGER reject_packs BEFORE INSERT ON ticket_packs "
        "BEGIN SELECT RAISE(ABORT, 'internal database text'); END"
    )
    conn.commit()

    resp = admin_client.post(f"{COURSE_URL}/batch-import", json=IMPORT_BODY)

    assert resp.status_code == 201
    data = resp.json()
    assert data["createdStudentsCount"] == data["enrolledCount"] == 2
    student_id = data["enrollments"][0]["studentId"]
    assert data["failedPacks"] == [
        {
            "studentId": student_id,
            "studentName": "新生甲",
            "reason": "票卡建立失敗，請至學員管理補登票卡",
        }
    ]
    assert "internal database text" not in resp.text
    assert _count(db_session, "ticket_packs") == 0
    assert _count(db_session, "course_enrollments") == 2
    assert _count(db_session, "attendance_records") == 2
    assert _count(db_session, "students") == 4


def test_import_passes_on_a_business_rule_message(
    admin_client: TestClient, monkeypatch: pytest.MonkeyPatch
) -> None:
    """A rejection written for users is shown as it is."""
    def _reject(*_args: Any, **_kwargs: Any) -> TicketPack:
        raise HTTPException(status_code=400, detail="每位學員限購一次")

    monkeypatch.setattr(TicketService, "purchase_pack", staticmethod(_reject))
    data = admin_client.post(f"{COURSE_URL}/batch-import", json=IMPORT_BODY).json()

    assert [item["reason"] for item in data["failedPacks"]] == ["每位學員限購一次"]


def _purchase(**changes: Any) -> Dict[str, Any]:
    return {
        "id": "pack-client", "studentId": "stu-a", "type": "5_class", "totalCount": 5,
        "validityDays": 60, "pricePaid": 3000, **changes,
    }


def test_repeated_purchase_keeps_the_used_balance(admin_client: TestClient, db_session: Session) -> None:
    """Buy, use one ticket, send the same request again: still one pack with 4 left."""
    first = admin_client.post("/api/v1/ticket-packs", json=_purchase())
    assert first.status_code == 201
    assert first.json()["remainingCount"] == 5
    used = admin_client.patch("/api/v1/ticket-packs/pack-client/adjust", json={"delta": -1}).json()

    repeat = admin_client.post("/api/v1/ticket-packs", json=_purchase())

    assert repeat.status_code == 201
    assert repeat.json() == used
    assert repeat.json()["remainingCount"] == 4
    assert _count(db_session, "ticket_packs") == 1


def test_repeated_trial_purchase_is_not_refused(admin_client: TestClient, db_session: Session) -> None:
    """Retrying a trial purchase returns it; a second trial under a new id is still refused."""
    trial = _purchase(type="trial", totalCount=1)
    first = admin_client.post("/api/v1/ticket-packs", json=trial)
    repeat = admin_client.post("/api/v1/ticket-packs", json=trial)
    assert repeat.status_code == 201
    assert repeat.json() == first.json()

    another = admin_client.post("/api/v1/ticket-packs", json={**trial, "id": "pack-second"})
    assert another.status_code == 400
    assert _count(db_session, "ticket_packs") == 1


@pytest.mark.parametrize(
    "changes",
    [{"studentId": "stu-b"}, {"type": "10_class"}, {"totalCount": 6}],
    ids=["student", "type", "total"],
)
def test_pack_id_of_a_different_purchase_is_409(
    admin_client: TestClient, db_session: Session, changes: Dict[str, Any]
) -> None:
    """The stored pack is neither returned nor overwritten."""
    admin_client.post("/api/v1/ticket-packs", json=_purchase())

    resp = admin_client.post("/api/v1/ticket-packs", json=_purchase(**changes))

    assert resp.status_code == 409
    cur = db_session.engine.get_connection().execute(
        "SELECT student_id, type, total_count, remaining_count FROM ticket_packs"
    )
    assert [tuple(row) for row in cur.fetchall()] == [("stu-a", "5_class", 5, 5)]


@pytest.mark.parametrize(
    "method, path, body, target, detail",
    [
        (
            "POST", "ticket-packs", _purchase(), (TicketService, "purchase_pack"),
            "票卡儲值失敗，請稍後再試",
        ),
        (
            "PATCH", "ticket-packs/pack-client/extend", {"extraDays": 30},
            (TicketService, "extend_pack"), "票卡展延失敗，請稍後再試",
        ),
        (
            "POST", "system/reconcile-tickets", None,
            (system, "reconcile_student_ticket_packs"), "對賬作業執行失敗，請稍後再試",
        ),
    ],
    ids=["purchase", "extend", "reconcile"],
)
def test_unexpected_error_is_logged_and_not_shown(
    admin_client: TestClient,
    monkeypatch: pytest.MonkeyPatch,
    caplog: pytest.LogCaptureFixture,
    method: str,
    path: str,
    body: Any,
    target: Tuple[Any, str],
    detail: str,
) -> None:
    """Staff see a fixed message with a 500; the cause goes to the log only."""
    def _fail(*_args: Any, **_kwargs: Any) -> None:
        raise RuntimeError("internal database text")

    monkeypatch.setattr(*target, _fail)
    resp = admin_client.request(method, f"/api/v1/{path}", json=body)

    assert resp.status_code == 500
    assert resp.json() == {"detail": detail}
    assert "internal database text" in caplog.text


def test_extend_reports_a_missing_pack_as_404_and_unreadable_data_as_500(
    admin_client: TestClient, db_session: Session
) -> None:
    """A stored expiry date that cannot be parsed is not mistaken for a missing pack."""
    db_session.add(TicketPack(
        id="pack-bad-date", student_id="stu-a", type="5_class", total_count=5, remaining_count=5,
        purchase_date="2026-01-01", expiry_date="someday", status="active",
    ))
    db_session.commit()

    missing = admin_client.patch("/api/v1/ticket-packs/no-such-pack/extend", json={"extraDays": 30})
    assert (missing.status_code, missing.json()["detail"]) == (404, "查無票卡 ID: no-such-pack")
    broken = admin_client.patch("/api/v1/ticket-packs/pack-bad-date/extend", json={"extraDays": 30})
    assert (broken.status_code, broken.json()["detail"]) == (500, "票卡展延失敗，請稍後再試")


@pytest.mark.parametrize(
    "field, value",
    [
        (field, value)
        for field, values in {
            "totalCount": (-3, 0, 101, 10**20),
            "validityDays": (-1, 0, 3651, 4_000_000, 10**20),
            "pricePaid": (-1, 1_000_001, 10**20),
        }.items()
        for value in values
    ],
)
def test_purchase_out_of_range_is_422_and_stores_nothing(
    admin_client: TestClient, db_session: Session, field: str, value: int
) -> None:
    """Values below, above and far above the limits are refused before anything is saved."""
    resp = admin_client.post("/api/v1/ticket-packs", json=_purchase(**{field: value}))

    assert resp.status_code == 422
    assert _count(db_session, "ticket_packs") == 0


@pytest.mark.parametrize(
    "values",
    [
        {"totalCount": 1, "validityDays": 1, "pricePaid": 0},
        {"totalCount": 100, "validityDays": 3650, "pricePaid": 1_000_000},
        {"pricePaid": None},
    ],
    ids=["lowest", "highest", "default-price"],
)
def test_purchase_at_the_limits_is_accepted(admin_client: TestClient, values: Dict[str, Any]) -> None:
    """Both ends of every range are valid, a free pack included."""
    sent = _purchase(**values)
    resp = admin_client.post("/api/v1/ticket-packs", json=sent)

    assert resp.status_code == 201
    data = resp.json()
    assert data["totalCount"] == data["remainingCount"] == sent["totalCount"]
    assert data["pricePaid"] == (3000 if sent["pricePaid"] is None else sent["pricePaid"])
    bought = date.fromisoformat(data["purchaseDate"])
    assert date.fromisoformat(data["expiryDate"]) == bought + timedelta(days=sent["validityDays"])


@pytest.mark.parametrize("extra_days", [-1, 0, 3651, 10**20])
def test_extension_out_of_range_is_422(admin_client: TestClient, extra_days: int) -> None:
    """The extension limits match the purchase limits for days."""
    admin_client.post("/api/v1/ticket-packs", json=_purchase())
    resp = admin_client.patch("/api/v1/ticket-packs/pack-client/extend", json={"extraDays": extra_days})
    assert resp.status_code == 422


def test_longest_pack_can_be_extended_repeatedly(admin_client: TestClient) -> None:
    """The highest validity followed by the shortest and two longest extensions stays a valid date."""
    pack = admin_client.post("/api/v1/ticket-packs", json=_purchase(validityDays=3650)).json()
    for extra_days in (1, 3650, 3650):
        resp = admin_client.patch(
            "/api/v1/ticket-packs/pack-client/extend", json={"extraDays": extra_days}
        )
        assert resp.status_code == 200
    expected = date.fromisoformat(pack["expiryDate"]) + timedelta(days=1 + 3650 * 2)
    assert date.fromisoformat(resp.json()["expiryDate"]) == expected


def test_extension_past_the_last_possible_date_is_400(
    admin_client: TestClient, db_session: Session
) -> None:
    """Running out of calendar is explained, and the pack keeps its date."""
    db_session.add(TicketPack(
        id="pack-end", student_id="stu-a", type="5_class", total_count=5, remaining_count=5,
        purchase_date="2026-01-01", expiry_date="9999-12-01", status="active",
    ))
    db_session.commit()

    resp = admin_client.patch("/api/v1/ticket-packs/pack-end/extend", json={"extraDays": 31})

    assert (resp.status_code, resp.json()["detail"]) == (400, "展延後的到期日超出可設定範圍")
    row = db_session.engine.get_connection().execute("SELECT expiry_date FROM ticket_packs").fetchone()
    assert row[0] == "9999-12-01"


def test_generated_pack_ids_are_full_uuids(admin_client: TestClient) -> None:
    """Without a client id, two purchases get distinct 32-digit ids."""
    ids = {
        admin_client.post("/api/v1/ticket-packs", json=_purchase(id=None)).json()["id"]
        for _ in range(2)
    }
    assert len(ids) == 2
    assert all(re.fullmatch(r"pack-[0-9a-f]{32}", pack_id) for pack_id in ids)
