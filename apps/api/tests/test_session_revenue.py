"""apps/api/tests/test_session_revenue.py
What a class earns: who is billed before and after it ends, at which ticket price, and that every
endpoint gives the same price for the same record.
"""
from datetime import timedelta
from itertools import permutations
import time
from typing import Any, Callable, Dict, List, Optional
import pytest
from fastapi.testclient import TestClient
from database import Session
from models.course import Course
from models.session import ClassSession
from services import session_service
from services.financial_service import FinancialService
from tests.builders import add_attendance, add_pack, add_session, add_students, enroll

DAY = "2026-09-19"


def _financials(client: TestClient, session_id: str = "ses") -> Dict[str, Any]:
    resp = client.get(f"/api/v1/sessions/{session_id}/financials")
    assert resp.status_code == 200
    return resp.json()


def _unit_prices(client: TestClient, course_id: str) -> Dict[str, Optional[float]]:
    """Unit price by session id, from the course attendance endpoint."""
    resp = client.get(f"/api/v1/courses/{course_id}/attendance")
    assert resp.status_code == 200
    return {item["sessionId"]: item["unitPrice"] for item in resp.json()}


@pytest.mark.parametrize("host_zone", ["UTC", "Asia/Taipei", "America/New_York"])
def test_class_end_does_not_depend_on_the_host_time_zone(
    monkeypatch: pytest.MonkeyPatch, host_zone: str
) -> None:
    """A class that ended a minute ago in Taipei has ended; one ending in five minutes has not."""
    monkeypatch.setenv("TZ", host_zone)
    time.tzset()
    try:
        now = session_service.taipei_now()
        assert now.utcoffset() == timedelta(hours=8)
        assert abs(now.timestamp() - time.time()) < 5
        for offset, expected in ((-1, True), (5, False)):
            end = now + timedelta(minutes=offset)
            session = ClassSession(
                date=end.strftime("%Y-%m-%d"), end_time=end.strftime("%H:%M"), status="scheduled"
            )
            assert session_service.has_session_ended(session, now) is expected
    finally:
        monkeypatch.undo()
        time.tzset()


@pytest.mark.parametrize(
    "changes, expected",
    [
        ({"status": "completed", "date": "2099-01-01"}, True),
        ({"end_time": "24:00"}, False),
        ({"end_time": None}, False),
        ({"date": "未定"}, False),
        ({"end_time": "15:30:00"}, False),
        ({"end_time": "9:05"}, False),
        ({"end_time": "09:5"}, False),
        ({"end_time": "15:30 "}, False),
        ({"end_time": "１５:３０"}, False),
        ({"date": "2020-1-01"}, False),
        ({"date": "2020-01-1"}, False),
        ({"date": "2020-02-30"}, False),
        ({"date": "2020-02-29", "end_time": "09:05"}, True),
    ],
    ids=[
        "completed", "hour-24", "no-time", "no-date", "seconds", "short-hour", "short-minute",
        "trailing-space", "full-width-digits", "short-month", "short-day", "impossible-date",
        "leap-day",
    ],
)
def test_class_end_from_status_or_unreadable_time(changes: Dict[str, Any], expected: bool) -> None:
    """A completed class has ended whatever its date; an unreadable time counts as not ended."""
    session = ClassSession(**{"date": "2020-01-01", "end_time": "15:30", "status": "scheduled", **changes})
    assert session_service.has_session_ended(session, session_service.taipei_now()) is expected


@pytest.mark.parametrize("moment, billed", [("15:29", 3), ("15:30", 1)])
def test_reservations_are_billed_only_until_the_class_ends(
    staff_client: TestClient, db_session: Session, set_taipei_time: Callable[[str], None],
    moment: str, billed: int,
) -> None:
    """One attended and two reserved records. The reservations stay on the roster after the end but
    are no longer billed; enrollments without a record are never on it."""
    db_session.add_all([Course(id="course-1", title="甲"), Course(id="course-2", title="乙")])
    add_session(db_session, "ses", DAY, course_id="course-1")
    add_students(db_session, "stu-a", "stu-b", "stu-c", "stu-d", "stu-e", "stu-f", "stu-g")
    add_attendance(db_session, "ses", "stu-a", "attended")
    add_attendance(db_session, "ses", "stu-b", "registered")
    add_attendance(db_session, "ses", "stu-c", "registered")
    add_attendance(db_session, "ses", "stu-f", "leave_advance")
    enroll(db_session, "course-1", ["stu-a", "stu-b", "stu-c", "stu-f", "stu-g"])
    enroll(db_session, "course-1", ["stu-d"], status="dropped")
    enroll(db_session, "course-2", ["stu-e"])
    db_session.commit()

    set_taipei_time(f"{DAY} {moment}")
    data = _financials(staff_client)

    assert data["effectiveRevenue"] == billed * 600
    assert data["expectedAttendees"] == 3
    assert (data["actualAttendedCount"], data["advanceLeaveCount"]) == (1, 1)


@pytest.mark.parametrize("status", ["attended", "leave_late", "absent", "registered"])
@pytest.mark.parametrize(
    "pack, price",
    [
        ({"price_paid": 5000, "total_count": 10}, 500),
        ({"price_paid": 0, "total_count": 10}, 0),
        ({"price_paid": None, "total_count": 10}, 600),
        ({"price_paid": 5000, "total_count": 0}, 600),
    ],
    ids=["paid", "free", "unknown-price", "no-total"],
)
def test_price_comes_from_the_pack_and_falls_back_to_the_class_fee(
    staff_client: TestClient, db_session: Session, set_taipei_time: Callable[[str], None],
    status: str, pack: Dict[str, Optional[int]], price: int,
) -> None:
    """A free pack is worth 0; a pack without a usable price is treated as no pack."""
    set_taipei_time(f"{DAY} 12:00")
    add_students(db_session, "stu-a")
    add_session(db_session, "ses", DAY)
    add_pack(db_session, "pack-a", "stu-a", remaining_count=9, **pack)
    charged = status != "registered"
    add_attendance(db_session, "ses", "stu-a", status, ticket_pack_id="pack-a" if charged else None)
    db_session.commit()

    assert _financials(staff_client)["effectiveRevenue"] == price
    item = staff_client.get("/api/v1/sessions/ses/attendance").json()[0]
    assert item["ticketPackId"] == ("pack-a" if charged else None)
    assert item["unitPrice"] == (price if charged else None)


def test_reservation_is_estimated_from_the_earliest_expiring_usable_pack(
    staff_client: TestClient, db_session: Session, set_taipei_time: Callable[[str], None]
) -> None:
    """Empty packs are skipped; equal expiry dates are ordered by purchase date."""
    set_taipei_time(f"{DAY} 12:00")
    add_students(db_session, "stu-a")
    add_session(db_session, "ses", DAY)
    add_attendance(db_session, "ses", "stu-a", "registered")
    dates = {"expiry_date": "2027-01-01"}
    add_pack(db_session, "pack-1", "stu-a", expiry_date="2026-10-01", remaining_count=0, price_paid=1000)
    add_pack(db_session, "pack-2", "stu-a", purchase_date="2026-03-01", price_paid=2000, **dates)
    add_pack(db_session, "pack-3", "stu-a", purchase_date="2026-02-01", price_paid=3000, **dates)
    db_session.commit()

    assert _financials(staff_client)["effectiveRevenue"] == 300


@pytest.mark.parametrize(
    "price_paid, total_count, students, expected",
    [(1000, 3, 1, 333), (1000, 3, 2, 667), (1001, 2, 1, 501), (1001, 2, 2, 1001), (101, 12, 6, 51)],
    ids=["down", "sum-then-up", "half-up", "exact-sum", "half-of-divided-prices"],
)
def test_revenue_is_rounded_once_per_class(
    staff_client: TestClient, db_session: Session,
    price_paid: int, total_count: int, students: int, expected: int,
) -> None:
    """The sum is rounded half up, not each price."""
    add_session(db_session, "ses", DAY)
    for index in range(students):
        add_students(db_session, f"stu-{index}")
        add_pack(
            db_session, f"pack-{index}", f"stu-{index}", price_paid=price_paid,
            total_count=total_count, remaining_count=total_count - 1,
        )
        add_attendance(db_session, "ses", f"stu-{index}", "attended", ticket_pack_id=f"pack-{index}")
    db_session.commit()

    assert _financials(staff_client)["effectiveRevenue"] == expected


def test_charged_status_without_a_deduction_is_billed_at_the_class_fee(
    staff_client: TestClient, db_session: Session
) -> None:
    """The pack named by a record that took no ticket is ignored."""
    add_students(db_session, "stu-a")
    add_session(db_session, "ses", DAY)
    add_pack(db_session, "pack-a", "stu-a")
    add_attendance(db_session, "ses", "stu-a", "absent", deducted_count=0, ticket_pack_id="pack-a")
    db_session.commit()

    assert _financials(staff_client)["effectiveRevenue"] == 600
    assert staff_client.get("/api/v1/sessions/ses/attendance").json()[0]["unitPrice"] is None


def test_costs_include_other_cost_but_not_the_teacher_fee(
    staff_client: TestClient, db_session: Session
) -> None:
    """Net profit is revenue minus venue and other cost."""
    add_students(db_session, "stu-a")
    add_session(db_session, "ses", DAY, other_cost=250, teacher_fee=2500)
    add_attendance(db_session, "ses", "stu-a", "attended")
    db_session.commit()

    data = _financials(staff_client)
    assert (data["venueCost"], data["otherCost"], data["totalCost"]) == (1000, 250, 1250)
    assert (data["effectiveRevenue"], data["estimatedNetProfit"]) == (600, -650)


def test_cancelled_class_has_no_revenue_and_no_net_profit(
    staff_client: TestClient, db_session: Session, set_taipei_time: Callable[[str], None]
) -> None:
    """The planned costs stay visible."""
    set_taipei_time(f"{DAY} 12:00")
    add_students(db_session, "stu-a", "stu-b")
    add_session(db_session, "ses", DAY, status="cancelled", other_cost=250)
    add_attendance(db_session, "ses", "stu-a", "attended", deducted_count=0)
    add_attendance(db_session, "ses", "stu-b", "registered")
    db_session.commit()

    data = _financials(staff_client)
    assert (data["effectiveRevenue"], data["estimatedNetProfit"]) == (0, 0)
    assert (data["venueCost"], data["otherCost"], data["totalCost"]) == (1000, 250, 1250)


def _add_course_with_classes(db: Session, course_id: str, days: List[str]) -> None:
    db.add(Course(id=course_id, title=f"期班 {course_id}"))
    for day in days:
        add_session(db, f"{course_id}-{day}", day, course_id=course_id)


def test_records_without_a_pack_are_matched_by_class_time(
    staff_client: TestClient, db_session: Session
) -> None:
    """Three used tickets on two packs, five deducted records: the earliest class takes the pack
    expiring first, and what no ticket is left for costs the class fee."""
    add_students(db_session, "stu-a")
    days = ["2026-03-05", "2026-03-04", "2026-03-03", "2026-03-02", "2026-03-01"]
    _add_course_with_classes(db_session, "course-1", days)
    for day in days:
        add_attendance(db_session, f"course-1-{day}", "stu-a", "attended")
    add_pack(
        db_session, "pack-1", "stu-a", expiry_date="2026-06-01", total_count=1, remaining_count=0,
        price_paid=400, status="depleted",
    )
    add_pack(db_session, "pack-2", "stu-a", expiry_date="2026-09-01", remaining_count=8)
    db_session.commit()

    assert _unit_prices(staff_client, "course-1") == {
        "course-1-2026-03-01": 400, "course-1-2026-03-02": 500, "course-1-2026-03-03": 500,
        "course-1-2026-03-04": 600, "course-1-2026-03-05": 600,
    }


def test_a_named_pack_is_not_matched_to_another_record(
    staff_client: TestClient, db_session: Session
) -> None:
    """The latest class names the pack with one used ticket, so the earlier ones cannot use it."""
    add_students(db_session, "stu-a")
    days = ["2026-03-01", "2026-03-02", "2026-03-03"]
    _add_course_with_classes(db_session, "course-1", days)
    add_attendance(db_session, "course-1-2026-03-01", "stu-a", "attended")
    add_attendance(db_session, "course-1-2026-03-02", "stu-a", "attended")
    add_attendance(db_session, "course-1-2026-03-03", "stu-a", "attended", ticket_pack_id="pack-1")
    add_pack(
        db_session, "pack-1", "stu-a", expiry_date="2026-06-01", total_count=1, remaining_count=0,
        price_paid=400, status="depleted",
    )
    add_pack(db_session, "pack-2", "stu-a", expiry_date="2026-09-01", remaining_count=9)
    db_session.commit()

    assert _unit_prices(staff_client, "course-1") == {
        "course-1-2026-03-01": 500, "course-1-2026-03-02": 600, "course-1-2026-03-03": 400,
    }


def test_record_of_a_missing_class_is_matched_last(
    staff_client: TestClient, db_session: Session
) -> None:
    """The only used ticket goes to the class that still exists."""
    add_students(db_session, "stu-a")
    add_attendance(db_session, "gone", "stu-a", "attended")
    add_session(db_session, "ses", DAY)
    add_attendance(db_session, "ses", "stu-a", "attended")
    add_pack(db_session, "pack-a", "stu-a", remaining_count=9)
    db_session.commit()

    assert _financials(staff_client)["effectiveRevenue"] == 500


def _add_two_course_student(db: Session) -> None:
    """stu-a alternates between two courses; the first two of four classes used the cheaper pack."""
    add_students(db, "stu-a")
    _add_course_with_classes(db, "course-1", ["2026-03-01", "2026-03-03"])
    _add_course_with_classes(db, "course-2", ["2026-03-02", "2026-03-04"])
    for session_id in (
        "course-1-2026-03-01", "course-2-2026-03-02", "course-1-2026-03-03", "course-2-2026-03-04"
    ):
        add_attendance(db, session_id, "stu-a", "attended")
    add_pack(
        db, "pack-1", "stu-a", expiry_date="2026-06-01", total_count=2, remaining_count=0,
        price_paid=800, status="depleted",
    )
    add_pack(db, "pack-2", "stu-a", expiry_date="2026-09-01", remaining_count=8)
    db.commit()


def test_a_record_has_the_same_price_on_every_endpoint(
    staff_client: TestClient, db_session: Session
) -> None:
    """Course list, class list, single-record response and class revenue agree in both courses."""
    _add_two_course_student(db_session)
    expected = {
        "course-1-2026-03-01": 400, "course-2-2026-03-02": 400,
        "course-1-2026-03-03": 500, "course-2-2026-03-04": 500,
    }

    assert {**_unit_prices(staff_client, "course-1"), **_unit_prices(staff_client, "course-2")} == expected
    for session_id, price in expected.items():
        url = f"/api/v1/sessions/{session_id}/attendance"
        assert [item["unitPrice"] for item in staff_client.get(url).json()] == [price]
        saved = staff_client.put(f"{url}/stu-a", json={"status": "attended"}).json()
        assert (saved["unitPrice"], saved["ticketPackId"]) == (price, None)
        assert _financials(staff_client, session_id)["effectiveRevenue"] == price


def test_reading_prices_changes_nothing(staff_client: TestClient, db_session: Session) -> None:
    """The stored data is the same after every read, and after a later commit of the session."""
    _add_two_course_student(db_session)
    conn = db_session.engine.get_connection()
    before = list(conn.iterdump())

    _unit_prices(staff_client, "course-1")
    staff_client.get("/api/v1/sessions/course-1-2026-03-01/attendance")
    _financials(staff_client, "course-1-2026-03-01")
    assert conn.in_transaction is False
    assert list(conn.iterdump()) == before
    db_session.commit()
    assert list(conn.iterdump()) == before


def test_pricing_does_not_load_packs_that_a_commit_would_write_back(db_session: Session) -> None:
    """A balance changed elsewhere after the prices were read survives the session's next commit."""
    _add_two_course_student(db_session)
    with Session(db_session.engine) as reader:
        records = [add_attendance(reader, "course-1-2026-03-01", "stu-a", "attended")]
        reader.rollback()
        FinancialService.resolve_unit_prices(reader, records)
        FinancialService.estimate_unit_prices(reader, ["stu-a"])
        conn = db_session.engine.get_connection()
        conn.execute("UPDATE ticket_packs SET remaining_count = 3 WHERE id = 'pack-2'")
        conn.commit()
        reader.commit()

    row = conn.execute("SELECT remaining_count FROM ticket_packs WHERE id = 'pack-2'").fetchone()
    assert row[0] == 3


def test_course_attendance_runs_a_fixed_number_of_statements(
    staff_client: TestClient, db_session: Session
) -> None:
    """Every SQL statement is counted: 1 class with 1 student costs as many as 6 with 8 each."""
    for course_id, class_count, student_count in (("small", 1, 1), ("large", 6, 8)):
        student_ids = [f"stu-{course_id}-{index}" for index in range(student_count)]
        add_students(db_session, *student_ids)
        days = [f"2026-03-{index + 1:02d}" for index in range(class_count)]
        _add_course_with_classes(db_session, course_id, days)
        for student_id in student_ids:
            add_pack(db_session, f"pack-{student_id}", student_id, remaining_count=4)
            for index, day in enumerate(days):
                status = "registered" if index == 0 else "attended"
                add_attendance(db_session, f"{course_id}-{day}", student_id, status)
    db_session.commit()

    conn = db_session.engine.get_connection()
    counts = []
    for course_id in ("small", "large"):
        statements: List[str] = []
        conn.set_trace_callback(statements.append)
        try:
            _unit_prices(staff_client, course_id)
        finally:
            conn.set_trace_callback(None)
        assert all(statement.startswith("SELECT") for statement in statements)
        counts.append(len(statements))

    assert counts[0] == counts[1]


def test_rows_of_a_missing_student_are_left_out_unless_charged(
    staff_client: TestClient, db_session: Session, set_taipei_time: Callable[[str], None]
) -> None:
    """Enrollments and reservations without a student do not appear or count; their charged and
    advance-leave records do."""
    set_taipei_time(f"{DAY} 12:00")
    db_session.add(Course(id="course-1", title="甲"))
    add_session(db_session, "ses", DAY, course_id="course-1")
    add_students(db_session, "stu-a")
    enroll(db_session, "course-1", ["stu-a", "gone-1", "gone-2", "gone-3"])
    add_attendance(db_session, "ses", "stu-a", "registered")
    add_attendance(db_session, "ses", "gone-1", "registered")
    add_attendance(db_session, "ses", "gone-2", "attended", ticket_pack_id="pack-gone")
    add_attendance(db_session, "ses", "gone-4", "leave_advance")
    add_pack(db_session, "pack-gone", "gone-2", remaining_count=9)
    db_session.commit()

    kept = {"stu-a", "gone-2", "gone-4"}
    course_rows = staff_client.get("/api/v1/courses/course-1/attendance").json()
    session_rows = staff_client.get("/api/v1/sessions/ses/attendance").json()
    enrolled = staff_client.get("/api/v1/courses/course-1/students").json()
    assert {item["studentId"] for item in course_rows} == kept
    assert {item["studentId"] for item in session_rows} == kept
    assert [item["studentId"] for item in enrolled] == ["stu-a"]
    data = _financials(staff_client)
    assert data["effectiveRevenue"] == 600 + 500
    assert (data["expectedAttendees"], data["advanceLeaveCount"]) == (2, 1)


def _paid(price_paid: Optional[int], total_count: int) -> Dict[str, Optional[int]]:
    return {"price_paid": price_paid, "total_count": total_count, "remaining_count": total_count - 1}


def _add_charged(db: Session, student_id: str, status: str, pack: Dict[str, Optional[int]]) -> None:
    """A record in the class that names the pack it was charged to. Adds no student."""
    add_pack(db, f"pack-{student_id}", student_id, **pack)
    add_attendance(db, "ses", student_id, status, ticket_pack_id=f"pack-{student_id}")


def _mixed_roster(db: Session) -> None:
    """Every status, a second reservation, and two students who no longer exist."""
    present = ("attended", "late", "absent", "advance", "registered", "enrolled")
    add_students(db, *present)
    enroll(db, "course-1", [*present, "gone-registered", "gone-attended"])
    _add_charged(db, "attended", "attended", _paid(5000, 10))
    _add_charged(db, "late", "leave_late", _paid(3000, 5))
    _add_charged(db, "absent", "absent", _paid(None, 10))
    add_attendance(db, "ses", "advance", "leave_advance")
    add_attendance(db, "ses", "registered", "registered")
    add_pack(db, "pack-registered", "registered", price_paid=4000)
    add_attendance(db, "ses", "enrolled", "registered")
    add_pack(db, "pack-enrolled-1", "enrolled", price_paid=None, expiry_date="2098-01-01")
    add_pack(db, "pack-enrolled-2", "enrolled")
    add_attendance(db, "ses", "gone-registered", "registered")
    add_pack(db, "pack-gone-registered", "gone-registered")
    _add_charged(db, "gone-attended", "attended", _paid(2500, 5))


def _attended(*packs: Dict[str, Optional[int]]) -> Callable[[Session], None]:
    """One attended student per pack, stored in the given order."""
    def _setup(db: Session) -> None:
        for index, pack in enumerate(packs):
            add_students(db, f"stu-{index}")
            _add_charged(db, f"stu-{index}", "attended", pack)

    return _setup


def _attended_beside_an_enrollment(db: Session) -> None:
    _attended(_paid(5000, 10))(db)
    add_students(db, "elsewhere")
    enroll(db, "course-1", ["elsewhere"])


def _one_reservation(db: Session) -> None:
    add_students(db, "stu-a")
    add_attendance(db, "ses", "stu-a", "registered")
    add_pack(db, "pack-a", "stu-a", price_paid=4000)


BEFORE_END, AFTER_END, NEXT_DAY = "2026-10-03 15:29", "2026-10-03 15:30", "2026-10-04 12:00"
UNEVEN_PACKS = (_paid(4999, 6), _paid(5000, 10), _paid(2990, 6))
SCENARIOS = [
    # name, changes to the class, rows, current time, revenue, net profit
    ("mixed roster, before end", {}, _mixed_roster, BEFORE_END, 3200, 2000),
    ("mixed roster, after end", {}, _mixed_roster, AFTER_END, 2200, 1000),
    *(
        (f"uneven prices, every order {number}", {}, _attended(*packs), AFTER_END, 1832, 632)
        for number, packs in enumerate(permutations(UNEVEN_PACKS), start=1)
    ),
    ("free pack", {}, _attended(_paid(0, 10)), AFTER_END, 0, -1200),
    ("cancelled class", {"status": "cancelled"}, _attended(_paid(5000, 10)), AFTER_END, 0, 0),
    (
        "class without a course", {"course_id": None}, _attended_beside_an_enrollment, BEFORE_END,
        500, -700,
    ),
    ("end time with seconds", {"end_time": "15:30:00"}, _one_reservation, NEXT_DAY, 400, -800),
    ("impossible date", {"date": "2026-02-30"}, _one_reservation, NEXT_DAY, 400, -800),
]


@pytest.mark.parametrize(
    "changes, add_rows, moment, revenue, net_profit",
    [scenario[1:] for scenario in SCENARIOS],
    ids=[scenario[0] for scenario in SCENARIOS],
)
def test_billing_scenarios(
    staff_client: TestClient, db_session: Session, set_taipei_time: Callable[[str], None],
    changes: Dict[str, Any], add_rows: Callable[[Session], None], moment: str,
    revenue: int, net_profit: int,
) -> None:
    """Revenue and net profit of a class with a fee of 600 and costs of 1000 + 200."""
    set_taipei_time(moment)
    db_session.add(Course(id="course-1", title="甲"))
    values = {"course_id": "course-1", "other_cost": 200, "teacher_fee": 2500, **changes}
    add_session(db_session, "ses", values.pop("date", "2026-10-03"), **values)
    add_rows(db_session)
    db_session.commit()

    data = _financials(staff_client)
    assert (data["effectiveRevenue"], data["estimatedNetProfit"]) == (revenue, net_profit)
