"""Integration and unit tests for Schedule Polls endpoints (REQ-002)."""
import itertools
import sqlite3
from datetime import date, timedelta
from unittest.mock import MagicMock

import pytest
from fastapi.testclient import TestClient

import database
import routers.schedule_polls as schedule_polls_router
import seed
from database import Base, Session, backfill_poll_student_links, create_engine
from models.course import Course
from models.course_enrollment import CourseEnrollment
from models.schedule_poll import PollResponse, PollTimeSlot, SchedulePoll
from models.session import ClassSession
from models.student import Student, TicketPack
from models.user import User
from seed import seed_mock_data
from services.schedule_poll_service import SchedulePollService
from services.ticket_service import TicketService

POLLS_URL = "/api/v1/schedule-polls"
PUBLIC_URL = "/api/v1/public/schedule-polls"
COURSE_1 = "course-poll-1"
COURSE_2 = "course-poll-2"
COURSE_3 = "course-poll-3"

# Every slot built by _poll_payload gets its own day so helper-made polls never conflict.
_DAY = itertools.count()

STAFF_POLL_KEYS = {
    "id", "courseId", "courseTitle", "title", "description", "startDate", "endDate",
    "minThreshold", "status", "selectedSlotIds", "selectedSlotId", "createdAt", "updatedAt",
    "slots",
    "totalVoters", "importedAt",
}
STAFF_SLOT_KEYS = {
    "id", "pollId", "date", "dayOfWeek", "startTime", "endTime", "venueName",
    "voteCount", "voterNames", "voterStudentIds", "meetsThreshold",
}
STUDENT_POLL_KEYS = {
    "id", "courseId", "courseTitle", "title", "description", "startDate", "endDate",
    "minThreshold", "status", "selectedSlotIds", "selectedSlotId", "createdAt", "updatedAt",
    "slots",
    "totalVoters", "mySlotIds", "hasResponded", "myComment",
}
STUDENT_SLOT_KEYS = {
    "id", "pollId", "date", "dayOfWeek", "startTime", "endTime", "venueName",
    "voteCount", "meetsThreshold",
}
PUBLIC_POLL_KEYS = STUDENT_POLL_KEYS | {"studentName", "totalRemainingCount"}
LINKS_KEYS = {"pollId", "courseId", "totalStudents", "respondedCount", "items"}
LINK_ITEM_KEYS = {
    "studentId", "studentName", "phone", "token", "hasResponded", "selectedSlotIds",
    "comment", "votedAt",
}


def _login(client: TestClient, body: dict) -> dict:
    """Dev-login with the given body and return Bearer auth headers."""
    resp = client.post("/api/v1/auth/dev-login", json=body)
    assert resp.status_code == 200
    return {"Authorization": f"Bearer {resp.json()['accessToken']}"}


def _enroll(db_session: Session, student_id: str, course_id: str, status: str = "active") -> None:
    """Enroll a student in a course with the given enrollment status."""
    db_session.add(
        CourseEnrollment(
            id=f"enr-{course_id}-{student_id}",
            course_id=course_id,
            student_id=student_id,
            enrolled_at="2026-08-01",
            status=status,
        )
    )
    db_session.commit()


def _poll_payload(poll_id: str, course_id: str, slot_ids: list) -> dict:
    """Build a create-poll payload bound to a course; each slot is on a distinct day."""
    return {
        "id": poll_id,
        "courseId": course_id,
        "title": f"{poll_id} 開課意願調查",
        "startDate": "2027-01-01",
        "endDate": "2027-01-31",
        "minThreshold": 2,
        "slots": [
            {
                "id": slot_id,
                "date": (date(2027, 1, 1) + timedelta(days=next(_DAY))).isoformat(),
                "dayOfWeek": "週六",
                "startTime": "10:00",
                "endTime": "11:30",
            }
            for slot_id in slot_ids
        ],
    }


def _create_poll(
    client: TestClient,
    headers: dict,
    poll_id: str,
    course_id: str,
    slot_ids: list,
) -> dict:
    """Create a poll as staff and return its JSON body."""
    resp = client.post(POLLS_URL, headers=headers, json=_poll_payload(poll_id, course_id, slot_ids))
    assert resp.status_code == 201, resp.text
    return resp.json()


def _close_poll(client: TestClient, headers: dict, poll_id: str, selected_slot_id=None) -> dict:
    """Close a poll as staff and return its JSON body."""
    resp = client.patch(
        f"{POLLS_URL}/{poll_id}/close",
        headers=headers,
        json={"selectedSlotId": selected_slot_id},
    )
    assert resp.status_code == 200, resp.text
    return resp.json()


def _links(client: TestClient, headers: dict, poll_id: str) -> dict:
    """Load a poll's student links as staff and return the JSON body."""
    resp = client.get(f"{POLLS_URL}/{poll_id}/links", headers=headers)
    assert resp.status_code == 200, resp.text
    return resp.json()


def _link_token(client: TestClient, headers: dict, poll_id: str, student_id: str) -> str:
    """Return the personal link token of one student for a poll."""
    items = _links(client, headers, poll_id)["items"]
    return next(item["token"] for item in items if item["studentId"] == student_id)


def _public_vote(client: TestClient, token: str, slot_ids: list, **extra):
    """Vote through a personal link without any auth header and return the raw response."""
    return client.post(f"{PUBLIC_URL}/{token}/vote", json={"slotIds": slot_ids, **extra})


def _count(db_session: Session, table: str, where: str = "1 = 1") -> int:
    """Count rows straight from SQLite, bypassing the session identity map."""
    cur = db_session.engine.get_connection().cursor()
    cur.execute(f"SELECT COUNT(*) FROM {table} WHERE {where};")
    return cur.fetchone()[0]


def _add_pack(
    db_session: Session,
    student_id: str,
    pack_id: str,
    remaining: int,
    days_from_today: int,
    status: str = "active",
) -> TicketPack:
    """Add a 10-class ticket pack expiring the given number of days from today.
    The pack stays in the shared session identity map, so later commits write it back.
    """
    today = date.today()
    pack = TicketPack(
        id=pack_id,
        student_id=student_id,
        type="10_class",
        total_count=10,
        remaining_count=remaining,
        purchase_date=(today - timedelta(days=60)).isoformat(),
        expiry_date=(today + timedelta(days=days_from_today)).isoformat(),
        status=status,
        price_paid=6000,
    )
    db_session.add(pack)
    db_session.commit()
    return pack


def _pack_row(db_session: Session, pack_id: str) -> tuple:
    """Read a ticket pack's status, remaining count and update stamp straight from SQLite."""
    cur = db_session.engine.get_connection().cursor()
    cur.execute(
        "SELECT status, remaining_count, updated_at FROM ticket_packs WHERE id = ?;", (pack_id,)
    )
    return tuple(cur.fetchone())


@pytest.fixture
def teacher_headers(client: TestClient) -> dict:
    """Auth headers for a teacher (auto-created dev user)."""
    return _login(client, {"role": "teacher"})


@pytest.fixture
def poll_courses(db_session: Session) -> list:
    """Seeds three courses used to scope schedule polls."""
    courses = [
        Course(id=COURSE_1, title="成人芭蕾基礎班"),
        Course(id=COURSE_2, title="成人足尖進階班"),
        Course(id=COURSE_3, title="私人小班課程"),
    ]
    for course in courses:
        db_session.add(course)
    db_session.commit()
    return courses


@pytest.fixture
def poll_students(db_session: Session) -> list:
    """Seeds two student records used by poll voting tests."""
    students = [
        Student(id="stu-poll-1", name="林雅婷", registered_at="2026-01-10"),
        Student(id="stu-poll-2", name="王美玲", registered_at="2026-01-11"),
    ]
    for stu in students:
        db_session.add(stu)
    db_session.commit()
    return students


@pytest.fixture
def enrolled_student(db_session: Session, poll_courses: list, poll_students: list) -> Student:
    """Enrolls stu-poll-1 in course-poll-1 and course-poll-2 (not course-poll-3)."""
    _enroll(db_session, "stu-poll-1", COURSE_1)
    _enroll(db_session, "stu-poll-1", COURSE_2)
    return poll_students[0]


@pytest.fixture
def linked_student_headers(
    client: TestClient,
    db_session: Session,
    poll_students: list,
) -> dict:
    """Auth headers for a student user linked to stu-poll-1."""
    db_session.add(
        User(
            id="usr-poll-linked",
            line_user_id="U_poll_linked",
            display_name="Poll Linked Student",
            role="student",
            is_linked=1,
            student_id="stu-poll-1",
        )
    )
    db_session.commit()
    return _login(
        client,
        {
            "role": "student",
            "isLinked": True,
            "studentId": "stu-poll-1",
            "userId": "usr-poll-linked",
        },
    )


@pytest.fixture
def other_student_headers(
    client: TestClient,
    db_session: Session,
    poll_students: list,
) -> dict:
    """Auth headers for a student user linked to stu-poll-2, who has no course enrollments."""
    db_session.add(
        User(
            id="usr-poll-other",
            line_user_id="U_poll_other",
            display_name="Poll Other Student",
            role="student",
            is_linked=1,
            student_id="stu-poll-2",
        )
    )
    db_session.commit()
    return _login(
        client,
        {
            "role": "student",
            "isLinked": True,
            "studentId": "stu-poll-2",
            "userId": "usr-poll-other",
        },
    )


@pytest.fixture
def unlinked_student_headers(client: TestClient, db_session: Session) -> dict:
    """Auth headers for a pending (unlinked) student user."""
    db_session.add(
        User(
            id="usr-poll-pending",
            line_user_id="U_poll_pending",
            display_name="Poll Pending Student",
            role="student",
            is_linked=0,
            student_id=None,
        )
    )
    db_session.commit()
    return _login(
        client,
        {"role": "student", "isLinked": False, "userId": "usr-poll-pending"},
    )


def test_create_and_list_schedule_poll(
    client: TestClient,
    teacher_headers: dict,
    poll_courses: list,
):
    """Test creating a new schedule poll and listing polls."""
    payload = {
        "courseId": COURSE_1,
        "title": "2026 夏季芭蕾足尖基礎班意願調查",
        "description": "調查適合學員出席之常態開課時段",
        "startDate": "2026-07-01",
        "endDate": "2026-07-31",
        "minThreshold": 4,
        "slots": [
            {
                "id": "test-slot-1",
                "date": "2026-07-04",
                "dayOfWeek": "週六",
                "startTime": "10:00",
                "endTime": "11:30",
                "venueName": "敦南日光舞蹈排練室 A 廳",
            },
            {
                "id": "test-slot-2",
                "date": "2026-07-05",
                "dayOfWeek": "週日",
                "startTime": "14:00",
                "endTime": "15:30",
                "venueName": "敦南日光舞蹈排練室 B 廳",
            },
        ],
    }

    resp = client.post("/api/v1/schedule-polls", headers=teacher_headers, json=payload)
    assert resp.status_code == 201
    created = resp.json()
    poll_id = created["id"]
    assert created["title"] == payload["title"]
    assert len(created["slots"]) == 2
    assert created["minThreshold"] == 4
    assert created["status"] == "open"
    assert created["courseId"] == COURSE_1

    list_resp = client.get("/api/v1/schedule-polls", headers=teacher_headers)
    assert list_resp.status_code == 200
    polls = list_resp.json()
    assert any(p["id"] == poll_id for p in polls)

    invalid_payload = {
        "courseId": COURSE_1,
        "title": "無效調查",
        "startDate": "2026-07-01",
        "endDate": "2026-07-31",
        "slots": [],
    }
    err_resp = client.post("/api/v1/schedule-polls", headers=teacher_headers, json=invalid_payload)
    assert err_resp.status_code == 400


def test_vote_and_idempotent_revote(
    client: TestClient,
    teacher_headers: dict,
    poll_courses: list,
):
    """Test voting on time slots and verifying idempotent replacement on re-vote."""
    poll_payload = {
        "courseId": COURSE_1,
        "title": "投票測試調查",
        "startDate": "2026-08-01",
        "endDate": "2026-08-31",
        "minThreshold": 3,
        "slots": [
            {
                "id": "vote-test-slot-a",
                "date": "2026-08-01",
                "dayOfWeek": "週六",
                "startTime": "14:00",
                "endTime": "15:30",
            },
            {
                "id": "vote-test-slot-b",
                "date": "2026-08-02",
                "dayOfWeek": "週日",
                "startTime": "14:00",
                "endTime": "15:30",
            },
        ],
    }
    create_res = client.post("/api/v1/schedule-polls", headers=teacher_headers, json=poll_payload)
    poll_id = create_res.json()["id"]

    vote_payload_1 = {
        "studentName": "林小美",
        "slotIds": ["vote-test-slot-a", "vote-test-slot-b"],
        "comment": "兩個時段都可以",
    }
    v1_resp = client.post(f"/api/v1/schedule-polls/{poll_id}/vote", headers=teacher_headers, json=vote_payload_1)
    assert v1_resp.status_code == 200
    poll_after_v1 = v1_resp.json()
    assert poll_after_v1["totalVoters"] == 1
    slot_map = {s["id"]: s for s in poll_after_v1["slots"]}
    assert slot_map["vote-test-slot-a"]["voteCount"] == 1
    assert slot_map["vote-test-slot-b"]["voteCount"] == 1

    vote_payload_2 = {
        "studentName": "林小美",
        "slotIds": ["vote-test-slot-a"],
        "comment": "週日臨時有事，改選週六",
    }
    v2_resp = client.post(f"/api/v1/schedule-polls/{poll_id}/vote", headers=teacher_headers, json=vote_payload_2)
    assert v2_resp.status_code == 200
    poll_after_v2 = v2_resp.json()
    assert poll_after_v2["totalVoters"] == 1
    slot_map_v2 = {s["id"]: s for s in poll_after_v2["slots"]}
    assert slot_map_v2["vote-test-slot-a"]["voteCount"] == 1
    assert slot_map_v2["vote-test-slot-b"]["voteCount"] == 0

    bad_vote = {"studentName": "張三", "slotIds": []}
    assert client.post(f"/api/v1/schedule-polls/{poll_id}/vote", headers=teacher_headers, json=bad_vote).status_code == 400

    invalid_slot_vote = {"studentName": "張三", "slotIds": ["non-existent-slot"]}
    assert client.post(f"/api/v1/schedule-polls/{poll_id}/vote", headers=teacher_headers, json=invalid_slot_vote).status_code == 400


def test_poll_summary_and_ranking(
    client: TestClient,
    teacher_headers: dict,
    poll_courses: list,
):
    """Test decision summary ranking and threshold verification."""
    poll_payload = {
        "courseId": COURSE_1,
        "title": "開課門檻決策測試調查",
        "startDate": "2026-09-01",
        "endDate": "2026-09-30",
        "minThreshold": 3,
        "slots": [
            {
                "id": "sum-slot-1",
                "date": "2026-09-05",
                "dayOfWeek": "週六",
                "startTime": "10:00",
                "endTime": "11:30",
            },
            {
                "id": "sum-slot-2",
                "date": "2026-09-06",
                "dayOfWeek": "週日",
                "startTime": "10:00",
                "endTime": "11:30",
            },
        ],
    }
    create_res = client.post("/api/v1/schedule-polls", headers=teacher_headers, json=poll_payload)
    poll_id = create_res.json()["id"]

    for i in range(1, 4):
        client.post(
            f"/api/v1/schedule-polls/{poll_id}/vote",
            headers=teacher_headers,
            json={
                "studentName": f"學員{i}",
                "slotIds": ["sum-slot-1"],
            },
        )

    client.post(
        f"/api/v1/schedule-polls/{poll_id}/vote",
        headers=teacher_headers,
        json={
            "studentName": "學員4",
            "slotIds": ["sum-slot-2"],
        },
    )

    summary_resp = client.get(
        f"/api/v1/schedule-polls/{poll_id}/summary",
        headers=teacher_headers,
    )
    assert summary_resp.status_code == 200
    summary = summary_resp.json()

    assert summary["totalVoters"] == 4
    assert summary["recommendedSlotId"] == "sum-slot-1"
    assert len(summary["rankedSlots"]) == 2

    top_slot = summary["rankedSlots"][0]
    assert top_slot["id"] == "sum-slot-1"
    assert top_slot["voteCount"] == 3
    assert top_slot["meetsThreshold"] is True

    second_slot = summary["rankedSlots"][1]
    assert second_slot["id"] == "sum-slot-2"
    assert second_slot["voteCount"] == 1
    assert second_slot["meetsThreshold"] is False


def test_close_poll_and_reject_subsequent_votes(
    client: TestClient,
    teacher_headers: dict,
    poll_courses: list,
):
    """Test closing a poll with a selected slot and rejecting further votes."""
    poll_payload = {
        "courseId": COURSE_1,
        "title": "截止關閉測試調查",
        "startDate": "2026-10-01",
        "endDate": "2026-10-31",
        "minThreshold": 2,
        "slots": [
            {
                "id": "close-slot-1",
                "date": "2026-10-03",
                "dayOfWeek": "週六",
                "startTime": "14:00",
                "endTime": "15:30",
            }
        ],
    }
    create_res = client.post("/api/v1/schedule-polls", headers=teacher_headers, json=poll_payload)
    poll_id = create_res.json()["id"]

    close_resp = client.patch(
        f"/api/v1/schedule-polls/{poll_id}/close",
        headers=teacher_headers,
        json={"selectedSlotId": "close-slot-1"},
    )
    assert close_resp.status_code == 200
    closed_poll = close_resp.json()
    assert closed_poll["status"] == "closed"
    assert closed_poll["selectedSlotId"] == "close-slot-1"

    vote_after_close = {
        "studentName": "晚到的學員",
        "slotIds": ["close-slot-1"],
    }
    reject_resp = client.post(f"/api/v1/schedule-polls/{poll_id}/vote", headers=teacher_headers, json=vote_after_close)
    assert reject_resp.status_code == 409
    assert "已截止" in reject_resp.json()["detail"]


def test_create_poll_without_min_threshold(
    client: TestClient,
    teacher_headers: dict,
    poll_courses: list,
):
    """Test creating a schedule poll without providing min_threshold, defaulting to 0."""
    payload = {
        "courseId": COURSE_1,
        "title": "無門檻自由開課意願調查",
        "description": "測試不提供 minThreshold 或提供 null 時相容處理",
        "startDate": "2026-11-01",
        "endDate": "2026-11-30",
        "slots": [
            {
                "id": "default-thresh-slot-1",
                "date": "2026-11-07",
                "dayOfWeek": "週六",
                "startTime": "10:00",
                "endTime": "11:30",
            },
            {
                "id": "default-thresh-slot-2",
                "date": "2026-11-08",
                "dayOfWeek": "週日",
                "startTime": "14:00",
                "endTime": "15:30",
            },
        ],
    }

    resp = client.post("/api/v1/schedule-polls", headers=teacher_headers, json=payload)
    assert resp.status_code == 201
    created = resp.json()
    assert created["minThreshold"] == 0
    poll_id = created["id"]

    # Explicit null test
    payload_null = {
        "courseId": COURSE_1,
        "title": "明確為 null 的調查",
        "startDate": "2026-12-01",
        "endDate": "2026-12-31",
        "minThreshold": None,
        "slots": [
            {
                "id": "null-slot-1",
                "date": "2026-12-05",
                "dayOfWeek": "週六",
                "startTime": "10:00",
                "endTime": "11:30",
            }
        ],
    }
    resp_null = client.post("/api/v1/schedule-polls", headers=teacher_headers, json=payload_null)
    assert resp_null.status_code == 201
    assert resp_null.json()["minThreshold"] == 0

    # Voting and checking summary recommendation based on highest votes (vote_count > 0)
    vote_resp = client.post(
        f"/api/v1/schedule-polls/{poll_id}/vote",
        headers=teacher_headers,
        json={
            "studentName": "李美華",
            "slotIds": ["default-thresh-slot-2"],
        },
    )
    assert vote_resp.status_code == 200

    summary_resp = client.get(
        f"/api/v1/schedule-polls/{poll_id}/summary",
        headers=teacher_headers,
    )
    assert summary_resp.status_code == 200
    summary = summary_resp.json()
    assert summary["minThreshold"] == 0
    assert summary["recommendedSlotId"] == "default-thresh-slot-2"
    assert summary["rankedSlots"][0]["id"] == "default-thresh-slot-2"
    assert summary["rankedSlots"][0]["voteCount"] == 1
    assert summary["rankedSlots"][0]["meetsThreshold"] is True
    assert summary["rankedSlots"][1]["id"] == "default-thresh-slot-1"
    assert summary["rankedSlots"][1]["voteCount"] == 0
    assert summary["rankedSlots"][1]["meetsThreshold"] is False


def test_anonymous_access_rejected(client: TestClient):
    """Anonymous callers receive 401 on schedule poll endpoints."""
    assert client.get("/api/v1/schedule-polls").status_code == 401
    vote_resp = client.post(
        "/api/v1/schedule-polls/any-poll/vote",
        json={"studentName": "匿名", "slotIds": ["x"]},
    )
    assert vote_resp.status_code == 401


def test_unlinked_student_forbidden(client: TestClient, unlinked_student_headers: dict):
    """Pending (unlinked) student accounts receive 403."""
    resp = client.get("/api/v1/schedule-polls", headers=unlinked_student_headers)
    assert resp.status_code == 403
    assert "帳號審核中" in resp.json()["detail"]


def test_linked_student_vote_ignores_spoofed_identity(
    client: TestClient,
    teacher_headers: dict,
    linked_student_headers: dict,
    enrolled_student: Student,
):
    """A student JWT cannot vote (403); a link vote is recorded under the link's student."""
    create_res = client.post(
        "/api/v1/schedule-polls",
        json={
            "courseId": COURSE_1,
            "title": "身分偽造防護測試調查",
            "startDate": "2026-12-01",
            "endDate": "2026-12-31",
            "slots": [
                {
                    "id": "spoof-slot-1",
                    "date": "2026-12-12",
                    "dayOfWeek": "週六",
                    "startTime": "10:00",
                    "endTime": "11:30",
                }
            ],
        },
        headers=teacher_headers,
    )
    assert create_res.status_code == 201
    poll_id = create_res.json()["id"]

    list_resp = client.get("/api/v1/schedule-polls", headers=linked_student_headers)
    assert list_resp.status_code == 200

    spoof_body = {
        "studentId": "stu-poll-2",
        "studentName": "王美玲",
        "slotIds": ["spoof-slot-1"],
    }
    jwt_vote = client.post(
        f"/api/v1/schedule-polls/{poll_id}/vote",
        json=spoof_body,
        headers=linked_student_headers,
    )
    assert jwt_vote.status_code == 403

    token = _link_token(client, teacher_headers, poll_id, "stu-poll-1")
    vote_resp = client.post(f"{PUBLIC_URL}/{token}/vote", json=spoof_body)
    assert vote_resp.status_code == 200
    student_view = vote_resp.json()
    assert student_view["studentName"] == "林雅婷"
    assert student_view["mySlotIds"] == ["spoof-slot-1"]
    assert "voterStudentIds" not in student_view["slots"][0]

    staff_view = client.get(f"/api/v1/schedule-polls/{poll_id}", headers=teacher_headers).json()
    slot = staff_view["slots"][0]
    assert slot["voterStudentIds"] == ["stu-poll-1"]
    assert slot["voterNames"] == ["林雅婷"]


def test_create_requires_course_id_and_known_course(
    client: TestClient,
    teacher_headers: dict,
    poll_courses: list,
):
    """Create without courseId is 422; an unknown course is 400; a valid course is echoed back."""
    missing = _poll_payload("no-course-poll", COURSE_1, ["no-course-poll-s1"])
    missing.pop("courseId")
    assert client.post(POLLS_URL, headers=teacher_headers, json=missing).status_code == 422

    unknown = _poll_payload("unknown-course-poll", "course-does-not-exist", ["unknown-course-poll-s1"])
    unknown_resp = client.post(POLLS_URL, headers=teacher_headers, json=unknown)
    assert unknown_resp.status_code == 400
    assert "課程" in unknown_resp.json()["detail"]
    assert client.get(f"{POLLS_URL}/unknown-course-poll", headers=teacher_headers).status_code == 404

    created = _create_poll(client, teacher_headers, "course-bound-poll", COURSE_2, ["course-bound-poll-s1"])
    assert created["courseId"] == COURSE_2
    assert created["courseTitle"] == "成人足尖進階班"


def test_non_staff_cannot_create_close_or_summarize(
    client: TestClient,
    teacher_headers: dict,
    linked_student_headers: dict,
    enrolled_student: Student,
):
    """Students receive 403 on POST "", GET /{id}/summary and PATCH /{id}/close."""
    _create_poll(client, teacher_headers, "guard-poll", COURSE_1, ["guard-poll-s1"])

    student_create = client.post(
        POLLS_URL,
        headers=linked_student_headers,
        json=_poll_payload("student-made-poll", COURSE_1, ["student-made-poll-s1"]),
    )
    assert student_create.status_code == 403
    assert client.get(f"{POLLS_URL}/guard-poll/summary", headers=linked_student_headers).status_code == 403
    close_resp = client.patch(
        f"{POLLS_URL}/guard-poll/close",
        headers=linked_student_headers,
        json={"selectedSlotId": "guard-poll-s1"},
    )
    assert close_resp.status_code == 403

    assert client.get(f"{POLLS_URL}/guard-poll", headers=teacher_headers).json()["status"] == "open"
    assert client.get(f"{POLLS_URL}/student-made-poll", headers=teacher_headers).status_code == 404


def test_student_lists_only_enrolled_course_polls(
    client: TestClient,
    teacher_headers: dict,
    linked_student_headers: dict,
    enrolled_student: Student,
):
    """A student in course-1 and course-2 sees both courses' polls and none from course-3."""
    _create_poll(client, teacher_headers, "vis-poll-1", COURSE_1, ["vis-poll-1-s1"])
    _create_poll(client, teacher_headers, "vis-poll-2", COURSE_2, ["vis-poll-2-s1"])
    _create_poll(client, teacher_headers, "vis-poll-3", COURSE_3, ["vis-poll-3-s1"])

    student_polls = client.get(POLLS_URL, headers=linked_student_headers).json()
    assert {p["id"] for p in student_polls} == {"vis-poll-1", "vis-poll-2"}
    assert {p["courseId"] for p in student_polls} == {COURSE_1, COURSE_2}

    staff_polls = client.get(POLLS_URL, headers=teacher_headers).json()
    assert {"vis-poll-1", "vis-poll-2", "vis-poll-3"} <= {p["id"] for p in staff_polls}

    filtered = client.get(POLLS_URL, headers=linked_student_headers, params={"course_id": COURSE_2})
    assert [p["id"] for p in filtered.json()] == ["vis-poll-2"]
    other_course = client.get(POLLS_URL, headers=linked_student_headers, params={"course_id": COURSE_3})
    assert other_course.json() == []
    staff_filtered = client.get(POLLS_URL, headers=teacher_headers, params={"course_id": COURSE_3})
    assert [p["id"] for p in staff_filtered.json()] == ["vis-poll-3"]

    assert client.get(f"{POLLS_URL}/vis-poll-3", headers=linked_student_headers).status_code == 404


def test_legacy_and_dropped_course_polls_hidden_from_students(
    client: TestClient,
    db_session: Session,
    teacher_headers: dict,
    linked_student_headers: dict,
    enrolled_student: Student,
):
    """Polls with NULL course_id or from a dropped enrollment are invisible to students."""
    db_session.add(
        SchedulePoll(
            id="legacy-poll",
            title="舊版未綁課程調查",
            start_date="2026-01-01",
            end_date="2026-01-31",
            status="open",
        )
    )
    db_session.commit()
    _enroll(db_session, "stu-poll-1", COURSE_3, status="dropped")
    _create_poll(client, teacher_headers, "dropped-course-poll", COURSE_3, ["dropped-course-poll-s1"])

    student_ids = {p["id"] for p in client.get(POLLS_URL, headers=linked_student_headers).json()}
    assert "legacy-poll" not in student_ids
    assert "dropped-course-poll" not in student_ids
    assert client.get(f"{POLLS_URL}/legacy-poll", headers=linked_student_headers).status_code == 404

    staff_map = {p["id"]: p for p in client.get(POLLS_URL, headers=teacher_headers).json()}
    assert staff_map["legacy-poll"]["courseId"] is None


def test_my_latest_returns_newest_open_and_closed_per_course(
    client: TestClient,
    db_session: Session,
    teacher_headers: dict,
    linked_student_headers: dict,
    enrolled_student: Student,
):
    """/me/latest gives one entry per enrolled course with polls; courses without polls are omitted."""
    _enroll(db_session, "stu-poll-1", COURSE_3)  # enrolled but no polls -> omitted

    for poll_id in ("me-poll-a", "me-poll-b", "me-poll-c", "me-poll-d"):
        _create_poll(client, teacher_headers, poll_id, COURSE_1, [f"{poll_id}-s1"])
    _close_poll(client, teacher_headers, "me-poll-b", "me-poll-b-s1")
    _close_poll(client, teacher_headers, "me-poll-c", "me-poll-c-s1")

    _create_poll(client, teacher_headers, "me-poll-e", COURSE_2, ["me-poll-e-s1", "me-poll-e-s2"])
    token = _link_token(client, teacher_headers, "me-poll-e", "stu-poll-1")
    assert _public_vote(client, token, ["me-poll-e-s2"]).status_code == 200
    _close_poll(client, teacher_headers, "me-poll-e", "me-poll-e-s1")

    resp = client.get(f"{POLLS_URL}/me/latest", headers=linked_student_headers)
    assert resp.status_code == 200
    overviews = {o["courseId"]: o for o in resp.json()}
    assert set(overviews) == {COURSE_1, COURSE_2}

    course_1 = overviews[COURSE_1]
    assert course_1["courseTitle"] == "成人芭蕾基礎班"
    assert course_1["openPoll"]["id"] == "me-poll-d"
    assert course_1["latestClosedPoll"]["id"] == "me-poll-c"

    course_2 = overviews[COURSE_2]
    assert course_2["openPoll"] is None
    closed = course_2["latestClosedPoll"]
    assert closed["id"] == "me-poll-e"
    assert closed["status"] == "closed"
    assert closed["selectedSlotId"] == "me-poll-e-s1"
    assert closed["mySlotIds"] == ["me-poll-e-s2"]
    assert closed["hasResponded"] is True
    assert set(closed) == STUDENT_POLL_KEYS
    for slot in closed["slots"]:
        assert set(slot) == STUDENT_SLOT_KEYS


def test_my_latest_staff_forbidden_and_matched_before_poll_id(
    client: TestClient,
    teacher_headers: dict,
    linked_student_headers: dict,
    enrolled_student: Student,
):
    """Staff get 403 on /me/latest; the route is matched before /{poll_id} (no 'poll me' 404)."""
    staff_resp = client.get(f"{POLLS_URL}/me/latest", headers=teacher_headers)
    assert staff_resp.status_code == 403
    assert "找不到開課時段意願調查" not in staff_resp.json()["detail"]

    student_resp = client.get(f"{POLLS_URL}/me/latest", headers=linked_student_headers)
    assert student_resp.status_code == 200
    assert student_resp.json() == []


def test_student_poll_shape_hides_other_voters(
    client: TestClient,
    db_session: Session,
    teacher_headers: dict,
    linked_student_headers: dict,
    enrolled_student: Student,
):
    """Student list/detail and link responses expose no voterNames, voterStudentIds, others' comments or tokens."""
    _enroll(db_session, "stu-poll-2", COURSE_1)
    _create_poll(client, teacher_headers, "shape-poll", COURSE_1, ["shape-poll-s1", "shape-poll-s2"])
    proxy = client.post(
        f"{POLLS_URL}/shape-poll/vote",
        headers=teacher_headers,
        json={
            "studentId": "stu-poll-2",
            "studentName": "王美玲",
            "slotIds": ["shape-poll-s1"],
            "comment": "只有老師能看的備註",
        },
    )
    assert proxy.status_code == 200

    links = _links(client, teacher_headers, "shape-poll")["items"]
    tokens = {item["studentId"]: item["token"] for item in links}
    vote_resp = _public_vote(client, tokens["stu-poll-1"], ["shape-poll-s1"], comment="我的備註")
    assert vote_resp.status_code == 200
    public_resp = client.get(f"{PUBLIC_URL}/{tokens['stu-poll-1']}")
    list_resp = client.get(POLLS_URL, headers=linked_student_headers)
    detail_resp = client.get(f"{POLLS_URL}/shape-poll", headers=linked_student_headers)
    assert public_resp.status_code == 200
    assert list_resp.status_code == 200
    assert detail_resp.status_code == 200

    for public_body in (vote_resp.json(), public_resp.json()):
        assert set(public_body) == PUBLIC_POLL_KEYS
        assert "token" not in public_body
        assert "studentId" not in public_body
        assert public_body["studentName"] == "林雅婷"
    for body in (detail_resp.json(), list_resp.json()[0]):
        assert set(body) == STUDENT_POLL_KEYS
    for body in (vote_resp.json(), public_resp.json(), detail_resp.json(), list_resp.json()[0]):
        for slot in body["slots"]:
            assert set(slot) == STUDENT_SLOT_KEYS
            assert "voterNames" not in slot
            assert "voterStudentIds" not in slot

    for resp in (vote_resp, public_resp, list_resp, detail_resp):
        assert "王美玲" not in resp.text
        assert "stu-poll-2" not in resp.text
        assert "只有老師能看的備註" not in resp.text
        for token in tokens.values():
            assert token not in resp.text

    detail = detail_resp.json()
    assert detail["mySlotIds"] == ["shape-poll-s1"]
    assert detail["hasResponded"] is True
    assert detail["myComment"] == "我的備註"
    assert detail["totalVoters"] == 2
    slot_map = {s["id"]: s for s in detail["slots"]}
    assert slot_map["shape-poll-s1"]["voteCount"] == 2
    assert slot_map["shape-poll-s2"]["voteCount"] == 0


def test_staff_and_student_list_and_detail_key_sets(
    client: TestClient,
    teacher_headers: dict,
    linked_student_headers: dict,
    enrolled_student: Student,
):
    """Staff and student responses have distinct, exact key sets for list and detail."""
    _create_poll(client, teacher_headers, "keys-poll", COURSE_1, ["keys-poll-s1"])

    staff_list = client.get(POLLS_URL, headers=teacher_headers).json()
    staff_detail = client.get(f"{POLLS_URL}/keys-poll", headers=teacher_headers).json()
    for body in (staff_list[0], staff_detail):
        assert set(body) == STAFF_POLL_KEYS
        assert set(body["slots"][0]) == STAFF_SLOT_KEYS

    student_list = client.get(POLLS_URL, headers=linked_student_headers).json()
    student_detail = client.get(f"{POLLS_URL}/keys-poll", headers=linked_student_headers).json()
    for body in (student_list[0], student_detail):
        assert set(body) == STUDENT_POLL_KEYS
        assert set(body["slots"][0]) == STUDENT_SLOT_KEYS


def test_student_revote_replaces_and_closed_poll_is_locked(
    client: TestClient,
    teacher_headers: dict,
    linked_student_headers: dict,
    enrolled_student: Student,
):
    """A link revote while open replaces the answer; after close it is 409 and the answer is kept.

    The student JWT vote route is 403 throughout.
    """
    _create_poll(client, teacher_headers, "lock-poll", COURSE_1, ["lock-poll-s1", "lock-poll-s2"])
    vote_url = f"{POLLS_URL}/lock-poll/vote"
    token = _link_token(client, teacher_headers, "lock-poll", "stu-poll-1")

    jwt_vote = client.post(
        vote_url,
        headers=linked_student_headers,
        json={"studentName": "林雅婷", "slotIds": ["lock-poll-s1"]},
    )
    assert jwt_vote.status_code == 403

    first = _public_vote(client, token, ["lock-poll-s1", "lock-poll-s2"])
    assert first.status_code == 200
    assert first.json()["mySlotIds"] == ["lock-poll-s1", "lock-poll-s2"]

    second = _public_vote(client, token, ["lock-poll-s2"], comment="改選第二時段")
    assert second.status_code == 200
    body = second.json()
    assert body["mySlotIds"] == ["lock-poll-s2"]
    assert body["myComment"] == "改選第二時段"
    assert body["totalVoters"] == 1
    slot_map = {s["id"]: s for s in body["slots"]}
    assert slot_map["lock-poll-s1"]["voteCount"] == 0
    assert slot_map["lock-poll-s2"]["voteCount"] == 1

    _close_poll(client, teacher_headers, "lock-poll", "lock-poll-s2")

    late = _public_vote(client, token, ["lock-poll-s1"])
    assert late.status_code == 409
    assert "已截止" in late.json()["detail"]
    late_jwt = client.post(
        vote_url,
        headers=linked_student_headers,
        json={"studentName": "林雅婷", "slotIds": ["lock-poll-s1"]},
    )
    assert late_jwt.status_code == 403

    closed_view = client.get(f"{PUBLIC_URL}/{token}")
    assert closed_view.status_code == 200
    assert closed_view.json()["status"] == "closed"
    assert closed_view.json()["mySlotIds"] == ["lock-poll-s2"]
    assert closed_view.json()["myComment"] == "改選第二時段"

    detail = client.get(f"{POLLS_URL}/lock-poll", headers=linked_student_headers).json()
    assert detail["status"] == "closed"
    assert detail["selectedSlotId"] == "lock-poll-s2"
    assert detail["mySlotIds"] == ["lock-poll-s2"]


def test_non_enrolled_student_vote_forbidden_and_get_not_found(
    client: TestClient,
    teacher_headers: dict,
    other_student_headers: dict,
    poll_courses: list,
):
    """A student not enrolled in the poll's course gets 403 on vote and 404 on GET.

    The 403 now comes from the staff-only role check on the vote route, not from the roster.
    The roster rule for personal links is covered by
    test_links_follow_enrollment_changes_and_removed_student_link_is_404.
    """
    _create_poll(client, teacher_headers, "private-poll", COURSE_1, ["private-poll-s1"])

    vote_resp = client.post(
        f"{POLLS_URL}/private-poll/vote",
        headers=other_student_headers,
        json={"studentName": "王美玲", "slotIds": ["private-poll-s1"]},
    )
    assert vote_resp.status_code == 403
    assert client.get(f"{POLLS_URL}/private-poll", headers=other_student_headers).status_code == 404
    assert client.get(POLLS_URL, headers=other_student_headers).json() == []
    assert client.get(f"{POLLS_URL}/me/latest", headers=other_student_headers).json() == []

    summary = client.get(f"{POLLS_URL}/private-poll/summary", headers=teacher_headers).json()
    assert summary["totalVoters"] == 0


def test_same_name_students_do_not_overwrite_each_other(
    client: TestClient,
    db_session: Session,
    teacher_headers: dict,
    enrolled_student: Student,
):
    """A link vote from one student never deletes votes of another student sharing the same name."""
    db_session.add(Student(id="stu-poll-3", name="林雅婷", registered_at="2026-01-12"))
    db_session.commit()
    _enroll(db_session, "stu-poll-3", COURSE_1)
    _create_poll(client, teacher_headers, "twin-poll", COURSE_1, ["twin-poll-s1", "twin-poll-s2"])
    tokens = {
        item["studentId"]: item["token"]
        for item in _links(client, teacher_headers, "twin-poll")["items"]
    }
    assert tokens["stu-poll-1"] != tokens["stu-poll-3"]

    first = _public_vote(client, tokens["stu-poll-1"], ["twin-poll-s1"])
    assert first.status_code == 200
    second = _public_vote(client, tokens["stu-poll-3"], ["twin-poll-s2"])
    assert second.status_code == 200
    assert second.json()["mySlotIds"] == ["twin-poll-s2"]

    staff_view = client.get(f"{POLLS_URL}/twin-poll", headers=teacher_headers).json()
    assert staff_view["totalVoters"] == 2
    slot_map = {s["id"]: s for s in staff_view["slots"]}
    assert slot_map["twin-poll-s1"]["voterStudentIds"] == ["stu-poll-1"]
    assert slot_map["twin-poll-s2"]["voterStudentIds"] == ["stu-poll-3"]


def test_staff_proxy_vote_requires_enrolled_student(
    client: TestClient,
    db_session: Session,
    teacher_headers: dict,
    poll_courses: list,
    poll_students: list,
):
    """Staff proxy votes naming a studentId need an active enrollment in the poll's course."""
    _enroll(db_session, "stu-poll-1", COURSE_1)
    _create_poll(client, teacher_headers, "proxy-poll", COURSE_1, ["proxy-poll-s1"])
    vote_url = f"{POLLS_URL}/proxy-poll/vote"

    rejected = client.post(
        vote_url,
        headers=teacher_headers,
        json={"studentId": "stu-poll-2", "studentName": "王美玲", "slotIds": ["proxy-poll-s1"]},
    )
    assert rejected.status_code == 400
    assert "未報名" in rejected.json()["detail"]

    accepted = client.post(
        vote_url,
        headers=teacher_headers,
        json={"studentId": "stu-poll-1", "studentName": "林雅婷", "slotIds": ["proxy-poll-s1"]},
    )
    assert accepted.status_code == 200
    assert accepted.json()["slots"][0]["voterStudentIds"] == ["stu-poll-1"]

    name_only = client.post(
        vote_url,
        headers=teacher_headers,
        json={"studentName": "現場報名學員", "slotIds": ["proxy-poll-s1"]},
    )
    assert name_only.status_code == 200
    assert name_only.json()["slots"][0]["voteCount"] == 2


def test_create_all_adds_course_id_to_legacy_table(tmp_path):
    """Startup auto-migration adds schedule_polls.course_id to a legacy table; old rows stay NULL."""
    engine = create_engine(f"sqlite:///{tmp_path / 'legacy.db'}")
    conn = engine.get_connection()
    conn.execute(
        "CREATE TABLE schedule_polls (id TEXT PRIMARY KEY, title TEXT NOT NULL, "
        "start_date TEXT NOT NULL, end_date TEXT NOT NULL, status TEXT NOT NULL, "
        "created_at TEXT, updated_at TEXT);"
    )
    conn.execute(
        "INSERT INTO schedule_polls (id, title, start_date, end_date, status) "
        "VALUES ('legacy', '舊調查', '2026-01-01', '2026-01-31', 'open');"
    )
    conn.commit()

    Base.metadata.create_all(bind=engine)

    columns = {row["name"] for row in conn.execute("PRAGMA table_info(schedule_polls);")}
    assert "course_id" in columns
    row = conn.execute("SELECT course_id FROM schedule_polls WHERE id = 'legacy';").fetchone()
    assert row["course_id"] is None
    engine.close_all()


def _slot(slot_id: str, day: str, start: str, end: str, venue: str = "敦南日光舞蹈排練室 A 廳") -> dict:
    """Build one explicit candidate slot payload."""
    return {
        "id": slot_id,
        "date": day,
        "dayOfWeek": "週六",
        "startTime": start,
        "endTime": end,
        "venueName": venue,
    }


def _create_poll_with_slots(
    client: TestClient,
    headers: dict,
    poll_id: str,
    course_id: str,
    slots: list,
):
    """POST a poll with explicit slots and return the raw response."""
    payload = {
        "id": poll_id,
        "courseId": course_id,
        "title": f"{poll_id} 開課意願調查",
        "startDate": "2028-01-01",
        "endDate": "2028-12-31",
        "slots": slots,
    }
    return client.post(POLLS_URL, headers=headers, json=payload)


def _close_with_ids(client: TestClient, headers: dict, poll_id: str, slot_ids: list):
    """PATCH close with the multi-slot field and return the raw response."""
    return client.patch(
        f"{POLLS_URL}/{poll_id}/close",
        headers=headers,
        json={"selectedSlotIds": slot_ids},
    )


def _seed_poll(
    db_session: Session,
    poll_id: str,
    slots: list,
    status: str = "open",
    selected_slot_id=None,
    selected_slot_ids=None,
    course_id: str = COURSE_1,
) -> None:
    """Insert a poll and its slots directly, bypassing API validation (legacy / edge data)."""
    db_session.add(
        SchedulePoll(
            id=poll_id,
            course_id=course_id,
            title=f"{poll_id} 調查",
            start_date="2028-01-01",
            end_date="2028-12-31",
            status=status,
            selected_slot_id=selected_slot_id,
            selected_slot_ids=selected_slot_ids,
        )
    )
    for slot_id, day, start, end in slots:
        db_session.add(
            PollTimeSlot(
                id=slot_id,
                poll_id=poll_id,
                date=day,
                day_of_week="週六",
                start_time=start,
                end_time=end,
            )
        )
    db_session.commit()


def test_slots_overlap_rule():
    """Overlap = same date and intersecting minutes; touching edges and other dates are free."""
    overlap = SchedulePollService.slots_overlap
    assert SchedulePollService._to_minutes("9:00") == SchedulePollService._to_minutes("09:00")
    assert overlap("2028-03-04", "9:00", "10:30", "2028-03-04", "10:00", "11:00") is True
    assert overlap("2028-03-04", "10:00", "11:00", "2028-03-04", "11:00", "12:00") is False
    assert overlap("2028-03-04", "10:00", "11:00", "2028-03-05", "10:00", "11:00") is False
    assert overlap("2028-03-04", "9:30", "12:00", "2028-03-04", "10:00", "10:30") is True
    # "9:00" must not be compared as a string ("9:00" > "10:00" lexicographically).
    assert overlap("2028-03-04", "9:00", "9:30", "2028-03-04", "10:00", "11:00") is False


def test_close_with_multiple_slots_returned_in_every_view(
    client: TestClient,
    teacher_headers: dict,
    linked_student_headers: dict,
    enrolled_student: Student,
):
    """Closing with several non-overlapping slots persists all of them for staff, summary, student."""
    created = _create_poll_with_slots(
        client,
        teacher_headers,
        "multi-poll",
        COURSE_1,
        [
            _slot("multi-s1", "2028-03-04", "10:00", "11:00"),
            _slot("multi-s2", "2028-03-04", "11:00", "12:00"),
            _slot("multi-s3", "2028-03-05", "9:00", "10:00"),
        ],
    )
    assert created.status_code == 201, created.text
    assert created.json()["selectedSlotIds"] == []
    assert created.json()["selectedSlotId"] is None

    resp = _close_with_ids(client, teacher_headers, "multi-poll", ["multi-s2", "multi-s1", "multi-s2"])
    assert resp.status_code == 200, resp.text
    body = resp.json()
    assert body["status"] == "closed"
    assert body["selectedSlotIds"] == ["multi-s2", "multi-s1"]
    assert body["selectedSlotId"] == "multi-s2"

    staff = client.get(f"{POLLS_URL}/multi-poll", headers=teacher_headers).json()
    summary = client.get(f"{POLLS_URL}/multi-poll/summary", headers=teacher_headers).json()
    student = client.get(f"{POLLS_URL}/multi-poll", headers=linked_student_headers).json()
    latest = client.get(f"{POLLS_URL}/me/latest", headers=linked_student_headers).json()
    closed_overview = next(o for o in latest if o["courseId"] == COURSE_1)["latestClosedPoll"]
    for view in (staff, summary, student, closed_overview):
        assert view["selectedSlotIds"] == ["multi-s2", "multi-s1"]
        assert view["selectedSlotId"] == "multi-s2"


def test_close_with_zero_slots_and_legacy_single_field(
    client: TestClient,
    teacher_headers: dict,
    poll_courses: list,
):
    """An empty list closes with no confirmed slot; the legacy selectedSlotId is still accepted."""
    _create_poll(client, teacher_headers, "zero-poll", COURSE_1, ["zero-poll-s1"])
    resp = _close_with_ids(client, teacher_headers, "zero-poll", [])
    assert resp.status_code == 200, resp.text
    assert resp.json()["selectedSlotIds"] == []
    assert resp.json()["selectedSlotId"] is None

    _create_poll(client, teacher_headers, "single-poll", COURSE_1, ["single-poll-s1"])
    body = _close_poll(client, teacher_headers, "single-poll", "single-poll-s1")
    assert body["selectedSlotIds"] == ["single-poll-s1"]
    assert body["selectedSlotId"] == "single-poll-s1"


def test_close_rejects_slot_not_in_poll(
    client: TestClient,
    teacher_headers: dict,
    poll_courses: list,
):
    """Any selected id that does not belong to the poll gives 400 and leaves the poll open."""
    _create_poll(client, teacher_headers, "own-poll", COURSE_1, ["own-poll-s1"])
    _create_poll(client, teacher_headers, "foreign-poll", COURSE_1, ["foreign-poll-s1"])

    resp = _close_with_ids(client, teacher_headers, "own-poll", ["own-poll-s1", "foreign-poll-s1"])
    assert resp.status_code == 400
    assert "foreign-poll-s1" in resp.json()["detail"]
    assert client.get(f"{POLLS_URL}/own-poll", headers=teacher_headers).json()["status"] == "open"


def test_close_rejects_overlapping_selected_slots(
    client: TestClient,
    db_session: Session,
    teacher_headers: dict,
    poll_courses: list,
):
    """Two selected slots on the same date with overlapping times (unpadded "9:00") give 409."""
    _seed_poll(
        db_session,
        "clash-poll",
        [
            ("clash-s1", "2028-04-01", "9:00", "10:30"),
            ("clash-s2", "2028-04-01", "10:00", "11:00"),
            ("clash-s3", "2028-04-01", "10:30", "11:30"),
        ],
    )

    resp = _close_with_ids(client, teacher_headers, "clash-poll", ["clash-s1", "clash-s2"])
    assert resp.status_code == 409
    assert "選定的開課時段彼此衝突" in resp.json()["detail"]
    assert client.get(f"{POLLS_URL}/clash-poll", headers=teacher_headers).json()["status"] == "open"

    touching = _close_with_ids(client, teacher_headers, "clash-poll", ["clash-s1", "clash-s3"])
    assert touching.status_code == 200, touching.text
    assert touching.json()["selectedSlotIds"] == ["clash-s1", "clash-s3"]


def test_create_rejects_overlapping_candidates_regardless_of_venue(
    client: TestClient,
    teacher_headers: dict,
    poll_courses: list,
):
    """Overlapping candidates on the same date give 409 even in different venues; touching is 201."""
    resp = _create_poll_with_slots(
        client,
        teacher_headers,
        "overlap-create",
        COURSE_1,
        [
            _slot("oc-s1", "2028-05-06", "14:00", "15:30", "敦南日光舞蹈排練室 A 廳"),
            _slot("oc-s2", "2028-05-06", "15:00", "16:00", "敦南日光舞蹈排練室 B 廳"),
        ],
    )
    assert resp.status_code == 409
    assert "候選時段彼此衝突" in resp.json()["detail"]
    assert client.get(f"{POLLS_URL}/overlap-create", headers=teacher_headers).status_code == 404

    ok = _create_poll_with_slots(
        client,
        teacher_headers,
        "touch-create",
        COURSE_1,
        [
            _slot("tc-s1", "2028-05-06", "14:00", "15:00"),
            _slot("tc-s2", "2028-05-06", "15:00", "16:00"),
        ],
    )
    assert ok.status_code == 201, ok.text


def test_create_and_close_reject_clash_with_other_closed_poll(
    client: TestClient,
    teacher_headers: dict,
    poll_courses: list,
):
    """Clashing with another closed poll's confirmed slot (any course) is 409 naming course and poll."""
    assert _create_poll_with_slots(
        client, teacher_headers, "base-poll", COURSE_1,
        [_slot("base-s1", "2028-06-03", "10:00", "11:30")],
    ).status_code == 201
    assert _close_with_ids(client, teacher_headers, "base-poll", ["base-s1"]).status_code == 200

    clash_create = _create_poll_with_slots(
        client, teacher_headers, "clash-create", COURSE_2,
        [_slot("cc-s1", "2028-06-03", "11:00", "12:00")],
    )
    assert clash_create.status_code == 409
    detail = clash_create.json()["detail"]
    assert "成人芭蕾基礎班" in detail
    assert "base-poll 開課意願調查" in detail

    # Touching the confirmed slot is allowed; open polls' candidates never block.
    assert _create_poll_with_slots(
        client, teacher_headers, "edge-poll", COURSE_2,
        [_slot("edge-s1", "2028-06-03", "11:30", "12:30")],
    ).status_code == 201
    assert _create_poll_with_slots(
        client, teacher_headers, "twin-open", COURSE_2,
        [_slot("twin-open-s1", "2028-06-03", "11:30", "12:30")],
    ).status_code == 201

    # edge-poll closes first; twin-open then clashes with it at close.
    assert _close_with_ids(client, teacher_headers, "edge-poll", ["edge-s1"]).status_code == 200
    clash_close = _close_with_ids(client, teacher_headers, "twin-open", ["twin-open-s1"])
    assert clash_close.status_code == 409
    assert "edge-poll 開課意願調查" in clash_close.json()["detail"]
    assert "成人足尖進階班" in clash_close.json()["detail"]

    # Re-closing a poll with its own confirmed slot never conflicts with itself.
    assert _close_with_ids(client, teacher_headers, "edge-poll", ["edge-s1"]).status_code == 200


def test_legacy_selected_slot_fallback(
    client: TestClient,
    db_session: Session,
    teacher_headers: dict,
    poll_courses: list,
):
    """NULL / invalid selected_slot_ids fall back to selected_slot_id; "[]" means none confirmed."""
    cases = {
        "legacy-null": (None, ["legacy-null-s1"]),
        "legacy-bad-json": ("not-json", ["legacy-bad-json-s1"]),
        "legacy-not-list": ('"legacy-not-list-s1"', ["legacy-not-list-s1"]),
        "legacy-empty": ("[]", []),
    }
    for index, (poll_id, (raw_ids, _)) in enumerate(cases.items()):
        _seed_poll(
            db_session,
            poll_id,
            [(f"{poll_id}-s1", f"2028-07-0{index + 1}", "10:00", "11:00")],
            status="closed",
            selected_slot_id=f"{poll_id}-s1",
            selected_slot_ids=raw_ids,
        )

    for poll_id, (_, expected) in cases.items():
        body = client.get(f"{POLLS_URL}/{poll_id}", headers=teacher_headers).json()
        assert body["selectedSlotIds"] == expected, poll_id
        assert body["selectedSlotId"] == (expected[0] if expected else None), poll_id

    # A legacy single-slot confirmation still blocks a clashing new candidate.
    clash = _create_poll_with_slots(
        client, teacher_headers, "after-legacy", COURSE_2,
        [_slot("after-legacy-s1", "2028-07-01", "10:30", "11:30")],
    )
    assert clash.status_code == 409
    # The "[]" poll confirmed nothing, so its slot time is free.
    free = _create_poll_with_slots(
        client, teacher_headers, "after-empty", COURSE_2,
        [_slot("after-empty-s1", "2028-07-04", "10:30", "11:30")],
    )
    assert free.status_code == 201, free.text


def test_create_all_adds_selected_slot_ids_to_legacy_table(tmp_path):
    """Startup auto-migration adds schedule_polls.selected_slot_ids; legacy rows stay NULL."""
    engine = create_engine(f"sqlite:///{tmp_path / 'legacy_slots.db'}")
    conn = engine.get_connection()
    conn.execute(
        "CREATE TABLE schedule_polls (id TEXT PRIMARY KEY, title TEXT NOT NULL, "
        "start_date TEXT NOT NULL, end_date TEXT NOT NULL, status TEXT NOT NULL, "
        "selected_slot_id TEXT, created_at TEXT, updated_at TEXT);"
    )
    conn.execute(
        "INSERT INTO schedule_polls (id, title, start_date, end_date, status, selected_slot_id) "
        "VALUES ('legacy', '舊調查', '2026-01-01', '2026-01-31', 'closed', 'legacy-s1');"
    )
    conn.commit()

    Base.metadata.create_all(bind=engine)

    columns = {row["name"] for row in conn.execute("PRAGMA table_info(schedule_polls);")}
    assert "selected_slot_ids" in columns
    row = conn.execute(
        "SELECT selected_slot_id, selected_slot_ids FROM schedule_polls WHERE id = 'legacy';"
    ).fetchone()
    assert row["selected_slot_id"] == "legacy-s1"
    assert row["selected_slot_ids"] is None
    engine.close_all()


def test_teacher_deletes_open_poll_with_votes(
    client: TestClient,
    db_session: Session,
    teacher_headers: dict,
    enrolled_student: Student,
):
    """Deleting an open poll removes its slots, responses and links (the link then answers 404);
    other polls are untouched."""
    _create_poll(client, teacher_headers, "del-poll", COURSE_1, ["del-poll-s1", "del-poll-s2"])
    _create_poll(client, teacher_headers, "keep-poll", COURSE_1, ["keep-poll-s1"])
    del_token = _link_token(client, teacher_headers, "del-poll", "stu-poll-1")
    keep_token = _link_token(client, teacher_headers, "keep-poll", "stu-poll-1")
    vote = _public_vote(client, del_token, ["del-poll-s1", "del-poll-s2"])
    assert vote.status_code == 200
    keep_vote = _public_vote(client, keep_token, ["keep-poll-s1"])
    assert keep_vote.status_code == 200

    resp = client.delete(f"{POLLS_URL}/del-poll", headers=teacher_headers)
    assert resp.status_code == 204
    assert resp.content == b""

    assert client.get(f"{POLLS_URL}/del-poll", headers=teacher_headers).status_code == 404
    assert db_session.query(PollTimeSlot).filter(PollTimeSlot.poll_id == "del-poll").all() == []
    assert db_session.query(PollResponse).filter(PollResponse.poll_id == "del-poll").all() == []
    assert _count(db_session, "poll_student_links", "poll_id = 'del-poll'") == 0
    assert _count(db_session, "poll_student_links", "poll_id = 'keep-poll'") == 1
    assert client.get(f"{PUBLIC_URL}/{del_token}").status_code == 404
    assert _public_vote(client, del_token, ["del-poll-s1"]).status_code == 404
    assert client.get(f"{PUBLIC_URL}/{keep_token}").status_code == 200

    kept = client.get(f"{POLLS_URL}/keep-poll", headers=teacher_headers)
    assert kept.status_code == 200
    assert kept.json()["totalVoters"] == 1
    assert [s["id"] for s in kept.json()["slots"]] == ["keep-poll-s1"]


def test_admin_deleting_closed_poll_frees_its_confirmed_slots(
    client: TestClient,
    teacher_headers: dict,
    poll_courses: list,
):
    """A clash with a closed poll's confirmed slot (409) clears once an admin deletes that poll."""
    admin_headers = _login(client, {"role": "admin"})
    assert _create_poll_with_slots(
        client, teacher_headers, "rel-a", COURSE_1,
        [_slot("rel-a-s1", "2028-09-02", "10:00", "11:30")],
    ).status_code == 201
    assert _create_poll_with_slots(
        client, teacher_headers, "rel-b", COURSE_2,
        [_slot("rel-b-s1", "2028-09-02", "11:00", "12:00")],
    ).status_code == 201

    assert _close_with_ids(client, teacher_headers, "rel-a", ["rel-a-s1"]).status_code == 200
    assert _close_with_ids(client, teacher_headers, "rel-b", ["rel-b-s1"]).status_code == 409

    assert client.delete(f"{POLLS_URL}/rel-a", headers=admin_headers).status_code == 204

    reclose = _close_with_ids(client, teacher_headers, "rel-b", ["rel-b-s1"])
    assert reclose.status_code == 200, reclose.text
    assert reclose.json()["selectedSlotIds"] == ["rel-b-s1"]


def test_delete_missing_poll_returns_404(client: TestClient, teacher_headers: dict):
    """Deleting an unknown poll id returns 404."""
    resp = client.delete(f"{POLLS_URL}/no-such-poll", headers=teacher_headers)
    assert resp.status_code == 404


def test_delete_poll_rejected_for_student_and_anonymous(
    client: TestClient,
    teacher_headers: dict,
    linked_student_headers: dict,
    enrolled_student: Student,
):
    """A linked student gets 403 and an anonymous caller 401; the poll survives both."""
    _create_poll(client, teacher_headers, "guard-poll", COURSE_1, ["guard-poll-s1"])

    assert client.delete(f"{POLLS_URL}/guard-poll", headers=linked_student_headers).status_code == 403
    assert client.delete(f"{POLLS_URL}/guard-poll").status_code == 401

    assert client.get(f"{POLLS_URL}/guard-poll", headers=teacher_headers).status_code == 200


IMPORT_SLOTS = [
    ("imp-s1", "2029-03-03"),
    ("imp-s2", "2029-03-10"),
    ("imp-s3", "2029-03-17"),
    ("imp-s4", "2029-03-24"),
]
DEFAULT_VENUE = "敦南日光舞蹈排練室 A 廳"


@pytest.fixture
def import_poll(
    client: TestClient,
    teacher_headers: dict,
    enrolled_student: Student,
) -> str:
    """Closed poll on course-poll-1: imp-s1..imp-s3 confirmed, imp-s4 left unconfirmed."""
    created = _create_poll_with_slots(
        client,
        teacher_headers,
        "imp-poll",
        COURSE_1,
        [_slot(slot_id, day, "10:00", "11:30") for slot_id, day in IMPORT_SLOTS],
    )
    assert created.status_code == 201, created.text
    closed = _close_with_ids(client, teacher_headers, "imp-poll", ["imp-s1", "imp-s2", "imp-s3"])
    assert closed.status_code == 200, closed.text
    return "imp-poll"


def _draft(
    slot_id: str,
    day: str,
    start: str = "10:00",
    end: str = "11:30",
    venue: str = DEFAULT_VENUE,
) -> dict:
    """Build one import draft derived from a confirmed slot."""
    return {
        "sourceSlotId": slot_id,
        "date": day,
        "startTime": start,
        "endTime": end,
        "venueName": venue,
    }


def _import(client: TestClient, headers: dict, poll_id: str, drafts: list):
    """POST the import request as the given caller and return the raw response."""
    return client.post(
        f"{POLLS_URL}/{poll_id}/import-sessions",
        headers=headers,
        json={"sessions": drafts},
    )


def _add_course_session(
    db_session: Session,
    session_id: str,
    day: str,
    start: str,
    end: str,
    course_id: str = COURSE_1,
    status: str = "scheduled",
    title: str = "既有課堂",
    session_index=None,
) -> None:
    """Insert an existing class session of a course."""
    db_session.add(
        ClassSession(
            id=session_id,
            course_id=course_id,
            date=day,
            day_of_week="週六",
            start_time=start,
            end_time=end,
            title=title,
            venue_name=DEFAULT_VENUE,
            status=status,
            session_index=session_index,
        )
    )
    db_session.commit()


def _run_sql_after_poll_is_loaded(monkeypatch: pytest.MonkeyPatch, sql: str) -> None:
    """Commit raw SQL right after the router loads the poll, as a concurrent request would."""
    real_get = schedule_polls_router._get_poll_or_404

    def _get_then_write(db: Session, poll_id: str) -> SchedulePoll:
        poll = real_get(db, poll_id)
        conn = db.engine.get_connection()
        conn.execute(sql)
        conn.commit()
        return poll

    monkeypatch.setattr(schedule_polls_router, "_get_poll_or_404", _get_then_write)


def test_create_poll_issues_one_unique_link_per_active_student(
    client: TestClient,
    db_session: Session,
    teacher_headers: dict,
    enrolled_student: Student,
):
    """Creating a poll issues one unguessable link per active student; dropped students get none."""
    _enroll(db_session, "stu-poll-2", COURSE_1)
    db_session.add(Student(id="stu-poll-3", name="陳怡君", registered_at="2026-01-12"))
    db_session.commit()
    _enroll(db_session, "stu-poll-3", COURSE_1, status="dropped")

    _create_poll(client, teacher_headers, "link-poll", COURSE_1, ["link-poll-s1"])
    _create_poll(client, teacher_headers, "empty-poll", COURSE_3, ["empty-poll-s1"])
    assert _count(db_session, "poll_student_links", "poll_id = 'link-poll'") == 2

    body = _links(client, teacher_headers, "link-poll")
    assert set(body) == LINKS_KEYS
    assert (body["pollId"], body["courseId"]) == ("link-poll", COURSE_1)
    assert (body["totalStudents"], body["respondedCount"]) == (2, 0)
    assert {item["studentId"] for item in body["items"]} == {"stu-poll-1", "stu-poll-2"}
    for item in body["items"]:
        assert set(item) == LINK_ITEM_KEYS
        assert len(item["token"]) >= 43
        assert item["hasResponded"] is False
        assert item["selectedSlotIds"] == []
    assert len({item["token"] for item in body["items"]}) == 2
    assert _links(client, teacher_headers, "link-poll") == body

    cur = db_session.engine.get_connection().cursor()
    cur.execute("SELECT id FROM poll_student_links WHERE poll_id = 'link-poll';")
    for row in cur.fetchall():
        assert row["id"].startswith("plink-")
        assert len(row["id"]) == len("plink-") + 32

    empty = _links(client, teacher_headers, "empty-poll")
    assert (empty["totalStudents"], empty["items"]) == (0, [])


def test_links_endpoint_is_staff_only(
    client: TestClient,
    teacher_headers: dict,
    linked_student_headers: dict,
    enrolled_student: Student,
):
    """Students get 403 and anonymous callers 401 on the link list; admins and teachers get 200."""
    _create_poll(client, teacher_headers, "guard-links-poll", COURSE_1, ["guard-links-poll-s1"])
    url = f"{POLLS_URL}/guard-links-poll/links"

    assert client.get(url, headers=linked_student_headers).status_code == 403
    assert client.get(url).status_code == 401
    assert client.get(url, headers=_login(client, {"role": "admin"})).status_code == 200
    assert client.get(url, headers=teacher_headers).status_code == 200
    missing = client.get(f"{POLLS_URL}/no-such-poll/links", headers=teacher_headers)
    assert missing.status_code == 404


def test_links_follow_enrollment_changes_and_removed_student_link_is_404(
    client: TestClient,
    db_session: Session,
    teacher_headers: dict,
    enrolled_student: Student,
):
    """A student who joins later gets a link on the next load; a removed student's link is 404
    and leaves the list, while the vote already cast stays in the tally. Closed polls issue none."""
    _create_poll(client, teacher_headers, "roster-poll", COURSE_1, ["roster-poll-s1"])
    first = _links(client, teacher_headers, "roster-poll")
    assert [item["studentId"] for item in first["items"]] == ["stu-poll-1"]
    own_token = first["items"][0]["token"]

    _enroll(db_session, "stu-poll-2", COURSE_1)
    second = _links(client, teacher_headers, "roster-poll")
    tokens = {item["studentId"]: item["token"] for item in second["items"]}
    assert set(tokens) == {"stu-poll-1", "stu-poll-2"}
    assert tokens["stu-poll-1"] == own_token
    assert second["totalStudents"] == 2
    assert _public_vote(client, tokens["stu-poll-2"], ["roster-poll-s1"]).status_code == 200
    assert _links(client, teacher_headers, "roster-poll")["respondedCount"] == 1

    removed = client.delete(
        f"/api/v1/courses/{COURSE_1}/students/stu-poll-2", headers=teacher_headers
    )
    assert removed.status_code == 200, removed.text

    third = _links(client, teacher_headers, "roster-poll")
    assert [item["studentId"] for item in third["items"]] == ["stu-poll-1"]
    assert (third["totalStudents"], third["respondedCount"]) == (1, 0)
    assert client.get(f"{PUBLIC_URL}/{tokens['stu-poll-2']}").status_code == 404
    assert _public_vote(client, tokens["stu-poll-2"], ["roster-poll-s1"]).status_code == 404
    assert client.get(f"{PUBLIC_URL}/{own_token}").status_code == 200
    staff_view = client.get(f"{POLLS_URL}/roster-poll", headers=teacher_headers).json()
    assert staff_view["slots"][0]["voteCount"] == 1

    _close_poll(client, teacher_headers, "roster-poll")
    db_session.add(Student(id="stu-poll-3", name="陳怡君", registered_at="2026-01-12"))
    db_session.commit()
    _enroll(db_session, "stu-poll-3", COURSE_1)
    closed_links = _links(client, teacher_headers, "roster-poll")
    assert [item["studentId"] for item in closed_links["items"]] == ["stu-poll-1"]
    assert _count(db_session, "poll_student_links", "student_id = 'stu-poll-3'") == 0


def test_links_concurrent_issue_returns_existing_link(
    client: TestClient,
    db_session: Session,
    teacher_headers: dict,
    enrolled_student: Student,
    monkeypatch: pytest.MonkeyPatch,
):
    """Losing the (poll, student) unique race while issuing a link still answers 200 with the stored link."""
    _create_poll(client, teacher_headers, "race-poll", COURSE_1, ["race-poll-s1"])
    _enroll(db_session, "stu-poll-2", COURSE_1)
    real_commit = db_session.commit
    rival_inserts = []

    def _commit_after_rival_insert() -> None:
        if not rival_inserts:
            rival_inserts.append("plink-rival")
            conn = db_session.engine.get_connection()
            conn.execute(
                "INSERT INTO poll_student_links (id, poll_id, student_id, token, created_at) "
                "VALUES ('plink-rival', 'race-poll', 'stu-poll-2', 'rival-token', "
                "'2027-01-01T00:00:00');"
            )
            conn.commit()
        real_commit()

    monkeypatch.setattr(db_session, "commit", _commit_after_rival_insert)
    resp = client.get(f"{POLLS_URL}/race-poll/links", headers=teacher_headers)

    assert rival_inserts == ["plink-rival"]
    assert resp.status_code == 200, resp.text
    tokens = {item["studentId"]: item["token"] for item in resp.json()["items"]}
    assert set(tokens) == {"stu-poll-1", "stu-poll-2"}
    assert tokens["stu-poll-2"] == "rival-token"
    assert _count(db_session, "poll_student_links", "poll_id = 'race-poll'") == 2


def test_links_after_poll_deleted_concurrently_is_404_and_writes_nothing(
    client: TestClient,
    db_session: Session,
    teacher_headers: dict,
    enrolled_student: Student,
    monkeypatch: pytest.MonkeyPatch,
):
    """A poll deleted after the staff request loaded it is 404; its links are not re-issued."""
    _create_poll(client, teacher_headers, "vanish-poll", COURSE_1, ["vanish-poll-s1"])
    assert _count(db_session, "poll_student_links", "poll_id = 'vanish-poll'") == 1
    _run_sql_after_poll_is_loaded(
        monkeypatch, "DELETE FROM poll_student_links WHERE poll_id = 'vanish-poll';"
    )
    _run_sql_after_poll_is_loaded(
        monkeypatch, "DELETE FROM schedule_polls WHERE id = 'vanish-poll';"
    )

    resp = client.get(f"{POLLS_URL}/vanish-poll/links", headers=teacher_headers)

    assert resp.status_code == 404
    assert _count(db_session, "schedule_polls", "id = 'vanish-poll'") == 0
    assert _count(db_session, "poll_student_links", "poll_id = 'vanish-poll'") == 0


def test_links_after_poll_closed_concurrently_issue_no_new_link(
    client: TestClient,
    db_session: Session,
    teacher_headers: dict,
    enrolled_student: Student,
    monkeypatch: pytest.MonkeyPatch,
):
    """A poll closed after the staff request loaded it issues no new link and stays closed."""
    _create_poll(client, teacher_headers, "shut-poll", COURSE_1, ["shut-poll-s1"])
    _enroll(db_session, "stu-poll-2", COURSE_1)
    _run_sql_after_poll_is_loaded(
        monkeypatch, "UPDATE schedule_polls SET status = 'closed' WHERE id = 'shut-poll';"
    )

    resp = client.get(f"{POLLS_URL}/shut-poll/links", headers=teacher_headers)

    assert resp.status_code == 200, resp.text
    assert _count(
        db_session, "poll_student_links", "poll_id = 'shut-poll' AND student_id = 'stu-poll-2'"
    ) == 0
    assert _count(db_session, "schedule_polls", "id = 'shut-poll' AND status = 'closed'") == 1


def test_public_link_view_and_vote_without_login(
    client: TestClient,
    db_session: Session,
    teacher_headers: dict,
    enrolled_student: Student,
):
    """A personal link works without a JWT: view, vote, revote; the dashboard shows the same answer."""
    _enroll(db_session, "stu-poll-2", COURSE_1)
    _create_poll(client, teacher_headers, "pub-poll", COURSE_1, ["pub-poll-s1", "pub-poll-s2"])
    token = _link_token(client, teacher_headers, "pub-poll", "stu-poll-1")

    # A stale or foreign Authorization header must not matter on the public route.
    view = client.get(f"{PUBLIC_URL}/{token}", headers={"Authorization": "Bearer not-a-jwt"})
    assert view.status_code == 200, view.text
    assert view.headers["cache-control"] == "no-store"
    body = view.json()
    assert set(body) == PUBLIC_POLL_KEYS
    assert body["studentName"] == "林雅婷"
    assert (body["hasResponded"], body["mySlotIds"], body["status"]) == (False, [], "open")

    first = _public_vote(
        client, token, ["pub-poll-s1", "pub-poll-s2", "pub-poll-s1"], comment="  兩個時段都可以  "
    )
    assert first.status_code == 200, first.text
    assert first.json()["mySlotIds"] == ["pub-poll-s1", "pub-poll-s2"]
    assert first.json()["myComment"] == "兩個時段都可以"
    assert [s["voteCount"] for s in first.json()["slots"]] == [1, 1]
    assert _count(db_session, "poll_responses", "poll_id = 'pub-poll'") == 2

    second = _public_vote(client, token, ["pub-poll-s2"])
    assert second.status_code == 200
    assert (second.json()["mySlotIds"], second.json()["myComment"]) == (["pub-poll-s2"], "")
    assert second.json()["totalVoters"] == 1
    assert _count(db_session, "poll_responses", "poll_id = 'pub-poll'") == 1
    assert _count(db_session, "poll_responses", "student_id != 'stu-poll-1'") == 0

    links = _links(client, teacher_headers, "pub-poll")
    assert (links["totalStudents"], links["respondedCount"]) == (2, 1)
    by_student = {item["studentId"]: item for item in links["items"]}
    mine = by_student["stu-poll-1"]
    assert (mine["hasResponded"], mine["selectedSlotIds"], mine["comment"]) == (
        True, ["pub-poll-s2"], "",
    )
    assert mine["votedAt"] is not None
    other = by_student["stu-poll-2"]
    assert (other["hasResponded"], other["selectedSlotIds"], other["comment"], other["votedAt"]) == (
        False, [], "", None,
    )
    staff_view = client.get(f"{POLLS_URL}/pub-poll", headers=teacher_headers).json()
    assert staff_view["totalVoters"] == links["respondedCount"]
    assert {s["id"]: s["voterStudentIds"] for s in staff_view["slots"]} == {
        "pub-poll-s1": [],
        "pub-poll-s2": ["stu-poll-1"],
    }


def test_public_link_unknown_token_is_404(client: TestClient, db_session: Session):
    """An unknown token is 404 on both the view and the vote."""
    assert client.get(f"{PUBLIC_URL}/no-such-token").status_code == 404
    assert _public_vote(client, "no-such-token", ["any-slot"]).status_code == 404


def test_public_vote_rejects_enrolment_removed_after_link_resolved(
    client: TestClient,
    db_session: Session,
    teacher_headers: dict,
    enrolled_student: Student,
    monkeypatch: pytest.MonkeyPatch,
):
    """An enrolment removed between resolving the link and voting is 404; nothing is written."""
    _create_poll(client, teacher_headers, "unenrol-poll", COURSE_1, ["unenrol-poll-s1"])
    token = _link_token(client, teacher_headers, "unenrol-poll", "stu-poll-1")
    real_resolve = schedule_polls_router._resolve_public_link_or_404

    def _resolve_then_unenrol(db: Session, link_token: str):
        resolved = real_resolve(db, link_token)
        conn = db.engine.get_connection()
        conn.execute(
            "DELETE FROM course_enrollments "
            f"WHERE student_id = 'stu-poll-1' AND course_id = '{COURSE_1}';"
        )
        conn.commit()
        return resolved

    monkeypatch.setattr(schedule_polls_router, "_resolve_public_link_or_404", _resolve_then_unenrol)
    resp = _public_vote(client, token, ["unenrol-poll-s1"])

    assert resp.status_code == 404
    assert _count(db_session, "poll_responses", "poll_id = 'unenrol-poll'") == 0
    assert _count(
        db_session,
        "course_enrollments",
        f"student_id = 'stu-poll-1' AND course_id = '{COURSE_1}'",
    ) == 0


def test_public_vote_after_poll_deleted_concurrently_is_404(
    client: TestClient,
    db_session: Session,
    teacher_headers: dict,
    enrolled_student: Student,
    monkeypatch: pytest.MonkeyPatch,
):
    """A poll deleted after the link resolved is 404 on the vote and is not re-inserted."""
    _create_poll(client, teacher_headers, "gone-poll", COURSE_1, ["gone-poll-s1"])
    token = _link_token(client, teacher_headers, "gone-poll", "stu-poll-1")
    real_resolve = schedule_polls_router._resolve_public_link_or_404

    def _resolve_then_delete_poll(db: Session, link_token: str):
        resolved = real_resolve(db, link_token)
        conn = db.engine.get_connection()
        conn.execute("DELETE FROM schedule_polls WHERE id = 'gone-poll';")
        conn.commit()
        return resolved

    monkeypatch.setattr(schedule_polls_router, "_resolve_public_link_or_404", _resolve_then_delete_poll)
    resp = _public_vote(client, token, ["gone-poll-s1"])

    assert resp.status_code == 404
    assert _count(db_session, "schedule_polls", "id = 'gone-poll'") == 0
    assert _count(db_session, "poll_responses", "poll_id = 'gone-poll'") == 0


def test_public_vote_input_bounds_are_422(
    client: TestClient,
    db_session: Session,
    teacher_headers: dict,
    enrolled_student: Student,
):
    """null / over-long comment and blank, empty or over-long slot lists are 422 and write nothing."""
    _create_poll(client, teacher_headers, "bound-poll", COURSE_1, ["bound-poll-s1"])
    url = f"{PUBLIC_URL}/{_link_token(client, teacher_headers, 'bound-poll', 'stu-poll-1')}/vote"
    bad_bodies = [
        {"slotIds": ["bound-poll-s1"], "comment": None},
        {"slotIds": ["bound-poll-s1"], "comment": "長" * 501},
        {"slotIds": ["   "]},
        {"slotIds": []},
        {"slotIds": ["bound-poll-s1"] * 51},
        {"comment": "沒有時段"},
    ]
    for bad_body in bad_bodies:
        assert client.post(url, json=bad_body).status_code == 422, bad_body
    assert _count(db_session, "poll_responses", "poll_id = 'bound-poll'") == 0

    ok = client.post(url, json={"slotIds": ["bound-poll-s1"] * 50, "comment": "長" * 500})
    assert ok.status_code == 200, ok.text
    assert _count(db_session, "poll_responses", "poll_id = 'bound-poll'") == 1


def test_public_poll_total_remaining_sums_all_packs_with_remaining_classes(
    client: TestClient,
    db_session: Session,
    teacher_headers: dict,
    enrolled_student: Student,
):
    """The link shows the classes left on every pack of the owner that has classes left,
    whatever its expiry date, matching the student profile total; used-up and other
    students' packs are left out."""
    _add_pack(db_session, "stu-poll-1", "sum-pack-a", 4, 30)
    _add_pack(db_session, "stu-poll-1", "sum-pack-b", 8, 0)
    _add_pack(db_session, "stu-poll-1", "sum-pack-old", 2, -1)
    _add_pack(db_session, "stu-poll-1", "sum-pack-empty", 0, 30, status="depleted")
    _add_pack(db_session, "stu-poll-2", "sum-pack-other", 9, 30)
    _create_poll(client, teacher_headers, "sum-poll", COURSE_1, ["sum-poll-s1"])
    token = _link_token(client, teacher_headers, "sum-poll", "stu-poll-1")

    resp = client.get(f"{PUBLIC_URL}/{token}")

    assert resp.status_code == 200, resp.text
    assert resp.json()["totalRemainingCount"] == 14
    enriched = TicketService.enrich_student_data(db_session, enrolled_student)
    assert resp.json()["totalRemainingCount"] == enriched["total_remaining_count"]


@pytest.mark.parametrize(
    "packs",
    [
        [],
        [(0, 30, "depleted"), (0, 10, "depleted")],
    ],
    ids=["no-packs", "all-used-up"],
)
def test_public_poll_total_remaining_is_zero_without_valid_pack(
    client: TestClient,
    db_session: Session,
    teacher_headers: dict,
    enrolled_student: Student,
    packs: list,
):
    """Without a usable pack the total is still present and is 0."""
    for index, (remaining, days_from_today, status) in enumerate(packs):
        _add_pack(
            db_session, "stu-poll-1", f"zero-pack-{index}", remaining, days_from_today, status
        )
    _create_poll(client, teacher_headers, "zero-poll", COURSE_1, ["zero-poll-s1"])
    token = _link_token(client, teacher_headers, "zero-poll", "stu-poll-1")

    resp = client.get(f"{PUBLIC_URL}/{token}")

    assert resp.status_code == 200, resp.text
    body = resp.json()
    assert "totalRemainingCount" in body
    assert body["totalRemainingCount"] == 0


def test_public_poll_total_remaining_counts_packs_past_expiry_date(
    client: TestClient,
    db_session: Session,
    teacher_headers: dict,
    enrolled_student: Student,
):
    """Packs whose expiry dates have all passed still count the classes they have left."""
    _add_pack(db_session, "stu-poll-1", "past-pack-0", 2, -1, "active")
    _add_pack(db_session, "stu-poll-1", "past-pack-1", 5, -30, "expired")
    _create_poll(client, teacher_headers, "past-poll", COURSE_1, ["past-poll-s1"])
    token = _link_token(client, teacher_headers, "past-poll", "stu-poll-1")

    resp = client.get(f"{PUBLIC_URL}/{token}")

    assert resp.status_code == 200, resp.text
    assert resp.json()["totalRemainingCount"] == 7


def test_public_vote_response_carries_total_remaining(
    client: TestClient,
    db_session: Session,
    teacher_headers: dict,
    enrolled_student: Student,
):
    """The vote response has the same shape and the same total as the link view."""
    _add_pack(db_session, "stu-poll-1", "vote-pack", 6, 30)
    _create_poll(client, teacher_headers, "carry-poll", COURSE_1, ["carry-poll-s1"])
    token = _link_token(client, teacher_headers, "carry-poll", "stu-poll-1")
    view = client.get(f"{PUBLIC_URL}/{token}")
    assert view.status_code == 200, view.text

    resp = _public_vote(client, token, ["carry-poll-s1"])

    assert resp.status_code == 200, resp.text
    body = resp.json()
    assert set(body) == PUBLIC_POLL_KEYS
    assert body["totalRemainingCount"] == view.json()["totalRemainingCount"] == 6


def test_public_get_leaves_ticket_pack_rows_unmodified(
    client: TestClient,
    db_session: Session,
    teacher_headers: dict,
    enrolled_student: Student,
):
    """Viewing a link counts an unexpired pack whose stored status is stale without repairing it."""
    _add_pack(db_session, "stu-poll-1", "stale-pack", 3, 10, status="expired")
    _create_poll(client, teacher_headers, "ro-poll", COURSE_1, ["ro-poll-s1"])
    token = _link_token(client, teacher_headers, "ro-poll", "stu-poll-1")
    before = _pack_row(db_session, "stale-pack")
    assert before[:2] == ("expired", 3)

    resp = client.get(f"{PUBLIC_URL}/{token}")

    assert resp.status_code == 200, resp.text
    assert resp.json()["totalRemainingCount"] == 3
    assert _pack_row(db_session, "stale-pack") == before


def test_public_vote_does_not_write_back_ticket_pack_changed_between_requests(
    client: TestClient,
    db_session: Session,
    teacher_headers: dict,
    enrolled_student: Student,
):
    """A pack changed by another connection between the view and the vote keeps its new count:
    the vote reports it and does not write the earlier value back."""
    _create_poll(client, teacher_headers, "race-poll", COURSE_1, ["race-poll-s1"])
    token = _link_token(client, teacher_headers, "race-poll", "stu-poll-1")
    today = date.today()
    conn = db_session.engine.get_connection()
    # Inserted outside the ORM so the shared test session never holds this row.
    conn.execute(
        "INSERT INTO ticket_packs (id, student_id, type, total_count, remaining_count, "
        "purchase_date, expiry_date, status, created_at, updated_at) "
        "VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?);",
        (
            "race-pack",
            "stu-poll-1",
            "5_class",
            5,
            5,
            today.isoformat(),
            (today + timedelta(days=30)).isoformat(),
            "active",
            "2026-01-01T00:00:00",
            "2026-01-01T00:00:00",
        ),
    )
    conn.commit()

    view = client.get(f"{PUBLIC_URL}/{token}")
    assert view.status_code == 200, view.text
    assert view.json()["totalRemainingCount"] == 5

    conn.execute("UPDATE ticket_packs SET remaining_count = 2 WHERE id = 'race-pack';")
    conn.commit()
    resp = _public_vote(client, token, ["race-poll-s1"])

    assert resp.status_code == 200, resp.text
    assert resp.json()["totalRemainingCount"] == 2
    assert _count(db_session, "ticket_packs", "id = 'race-pack' AND remaining_count = 2") == 1
    assert _count(db_session, "ticket_packs", "id = 'race-pack'") == 1


def test_public_link_404_bodies_identical_and_carry_no_count(
    client: TestClient,
    db_session: Session,
    teacher_headers: dict,
    enrolled_student: Student,
):
    """An unknown token, a deleted poll's link and a removed student's link all answer the same
    404 on the view and the vote, with no class total, even though each student holds a pack."""
    _enroll(db_session, "stu-poll-2", COURSE_1)
    _add_pack(db_session, "stu-poll-1", "nf-pack-1", 7, 30)
    _add_pack(db_session, "stu-poll-2", "nf-pack-2", 4, 30)
    _create_poll(client, teacher_headers, "nf-del-poll", COURSE_1, ["nf-del-poll-s1"])
    _create_poll(client, teacher_headers, "nf-keep-poll", COURSE_1, ["nf-keep-poll-s1"])
    deleted_token = _link_token(client, teacher_headers, "nf-del-poll", "stu-poll-1")
    removed_token = _link_token(client, teacher_headers, "nf-keep-poll", "stu-poll-2")
    assert client.get(f"{PUBLIC_URL}/{deleted_token}").json()["totalRemainingCount"] == 7
    assert client.get(f"{PUBLIC_URL}/{removed_token}").json()["totalRemainingCount"] == 4

    deleted = client.delete(f"{POLLS_URL}/nf-del-poll", headers=teacher_headers)
    assert deleted.status_code == 204
    removed = client.delete(
        f"/api/v1/courses/{COURSE_1}/students/stu-poll-2", headers=teacher_headers
    )
    assert removed.status_code == 200, removed.text

    responses = []
    for token in ("no-such-token", deleted_token, removed_token):
        responses.append(client.get(f"{PUBLIC_URL}/{token}"))
        responses.append(_public_vote(client, token, ["nf-keep-poll-s1"]))

    assert [resp.status_code for resp in responses] == [404] * 6
    bodies = [resp.json() for resp in responses]
    assert all(body == bodies[0] for body in bodies)
    assert all("totalRemainingCount" not in body for body in bodies)
    assert all("totalRemainingCount" not in resp.text for resp in responses)


def test_student_jwt_vote_is_forbidden_and_staff_proxy_still_works(
    client: TestClient,
    db_session: Session,
    teacher_headers: dict,
    linked_student_headers: dict,
    unlinked_student_headers: dict,
    enrolled_student: Student,
):
    """Linked and pending students get 403 and anonymous callers 401 on the JWT vote route."""
    _create_poll(client, teacher_headers, "jwt-poll", COURSE_1, ["jwt-poll-s1"])
    url = f"{POLLS_URL}/jwt-poll/vote"
    body = {"studentName": "林雅婷", "slotIds": ["jwt-poll-s1"]}

    for student_headers in (linked_student_headers, unlinked_student_headers):
        assert client.post(url, headers=student_headers, json=body).status_code == 403
    assert client.post(url, json=body).status_code == 401
    assert _count(db_session, "poll_responses", "poll_id = 'jwt-poll'") == 0

    proxy = client.post(url, headers=teacher_headers, json={**body, "studentId": "stu-poll-1"})
    assert proxy.status_code == 200
    assert proxy.json()["slots"][0]["voterStudentIds"] == ["stu-poll-1"]


def test_vote_rechecks_stored_status_before_writing(
    client: TestClient,
    db_session: Session,
    teacher_headers: dict,
    poll_courses: list,
    monkeypatch: pytest.MonkeyPatch,
):
    """A poll closed by another request after it was loaded is still 409, and stays closed."""
    _create_poll(client, teacher_headers, "stale-poll", COURSE_1, ["stale-poll-s1"])
    _run_sql_after_poll_is_loaded(
        monkeypatch, "UPDATE schedule_polls SET status = 'closed' WHERE id = 'stale-poll';"
    )

    resp = client.post(
        f"{POLLS_URL}/stale-poll/vote",
        headers=teacher_headers,
        json={"studentName": "現場報名學員", "slotIds": ["stale-poll-s1"]},
    )

    assert resp.status_code == 409
    assert _count(db_session, "poll_responses", "poll_id = 'stale-poll'") == 0
    assert _count(db_session, "schedule_polls", "id = 'stale-poll' AND status = 'closed'") == 1


def test_backfill_poll_student_links_is_idempotent(
    db_session: Session,
    poll_courses: list,
    poll_students: list,
):
    """Backfill links active students of open course polls only; a second run changes nothing."""
    _enroll(db_session, "stu-poll-1", COURSE_1)
    _enroll(db_session, "stu-poll-2", COURSE_1, status="dropped")
    _enroll(db_session, "stu-poll-1", COURSE_2)
    _seed_poll(db_session, "bf-open", [("bf-open-s1", "2028-10-01", "10:00", "11:00")])
    _seed_poll(
        db_session,
        "bf-closed",
        [("bf-closed-s1", "2028-10-02", "10:00", "11:00")],
        status="closed",
        course_id=COURSE_2,
    )
    db_session.add(
        SchedulePoll(
            id="bf-legacy",
            title="舊版未綁課程調查",
            start_date="2026-01-01",
            end_date="2026-01-31",
            status="open",
        )
    )
    db_session.commit()

    def _rows() -> list:
        cur = db_session.engine.get_connection().cursor()
        cur.execute("SELECT id, poll_id, student_id, token FROM poll_student_links ORDER BY id;")
        return [dict(row) for row in cur.fetchall()]

    assert backfill_poll_student_links(db_session.engine) == 1
    rows = _rows()
    assert [(row["poll_id"], row["student_id"]) for row in rows] == [("bf-open", "stu-poll-1")]
    assert rows[0]["id"].startswith("plink-")
    assert len(rows[0]["id"]) == len("plink-") + 32
    assert len(rows[0]["token"]) >= 43

    assert backfill_poll_student_links(db_session.engine) == 0
    assert _rows() == rows


def test_seed_issues_demo_links_and_keeps_backfilled_tokens(db_session: Session):
    """Seed links the open demo poll's active students once and never replaces an existing token."""

    def _tokens() -> dict:
        cur = db_session.engine.get_connection().cursor()
        cur.execute("SELECT id, poll_id, student_id, token FROM poll_student_links;")
        rows = cur.fetchall()
        assert {row["poll_id"] for row in rows} == {"poll-winter-2026"}
        assert len(rows) == 9
        return {row["student_id"]: (row["id"], row["token"]) for row in rows}

    seed_mock_data(db_session)
    seeded = _tokens()
    assert set(seeded) == {f"stu-{n}" for n in range(1, 10)}
    assert {link_id for link_id, _ in seeded.values()} == {
        f"plink-poll-winter-2026-stu-{n}" for n in range(1, 10)
    }
    assert len({token for _, token in seeded.values()}) == 9
    seed_mock_data(db_session)
    assert _tokens() == seeded

    conn = db_session.engine.get_connection()
    conn.execute("DELETE FROM poll_student_links;")
    conn.commit()
    db_session.rollback()  # forget the session's cached link rows so the seed cannot re-upsert them
    assert backfill_poll_student_links(db_session.engine) == 9
    backfilled = _tokens()
    assert all(link_id != seeded[student_id][0] for student_id, (link_id, _) in backfilled.items())

    seed_mock_data(db_session)
    assert _tokens() == backfilled


def test_init_db_backfills_links_in_production_without_seeding(
    db_session: Session,
    poll_courses: list,
    poll_students: list,
    monkeypatch: pytest.MonkeyPatch,
):
    """In production init_db still issues missing links for open polls and never seeds."""
    _enroll(db_session, "stu-poll-1", COURSE_1)
    _seed_poll(db_session, "prod-open", [("prod-open-s1", "2028-11-01", "10:00", "11:00")])
    mock_seed = MagicMock()
    monkeypatch.setattr(seed, "seed_mock_data", mock_seed)
    monkeypatch.setattr(database, "engine", db_session.engine)
    monkeypatch.setenv("ENVIRONMENT", "production")

    database.init_db()

    mock_seed.assert_not_called()
    assert _count(db_session, "poll_student_links", "poll_id = 'prod-open'") == 1


def test_import_sessions_creates_course_sessions_with_roster_and_reindex(
    client: TestClient,
    db_session: Session,
    teacher_headers: dict,
    poll_courses: list,
    import_poll: str,
):
    """Edited drafts (one removed) become sessions of the poll's course with course defaults,
    the active roster and re-indexed titles; a second import is 409."""
    course = poll_courses[0]
    course.default_venue_cost = 1500
    course.default_teacher_fee = 3000
    course.default_fee_per_student = 700
    course.min_threshold = 5
    db_session.commit()
    _enroll(db_session, "stu-poll-2", COURSE_1, status="dropped")
    _add_course_session(
        db_session, "ses-existing", "2029-03-08", "10:00", "11:30",
        title="成人芭蕾基礎班 (第 1 堂)", session_index=1,
    )

    resp = _import(
        client,
        teacher_headers,
        import_poll,
        [
            _draft("imp-s3", "2029-03-17"),
            _draft("imp-s1", "2029-03-04", "14:00", "15:30", "  信義教室 B 廳  "),
        ],
    )

    assert resp.status_code == 201, resp.text
    body = resp.json()
    assert set(body) == {"poll", "createdSessions"}
    assert set(body["poll"]) == STAFF_POLL_KEYS
    assert body["poll"]["importedAt"] is not None
    created = body["createdSessions"]
    assert [
        (s["date"], s["dayOfWeek"], s["startTime"], s["endTime"], s["venueName"]) for s in created
    ] == [
        ("2029-03-04", "週日", "14:00", "15:30", "信義教室 B 廳"),
        ("2029-03-17", "週六", "10:00", "11:30", DEFAULT_VENUE),
    ]
    assert [(s["sessionIndex"], s["title"]) for s in created] == [
        (1, "成人芭蕾基礎班 (第 1 堂)"),
        (3, "成人芭蕾基礎班 (第 3 堂)"),
    ]
    for s in created:
        assert s["id"].startswith("session-")
        assert len(s["id"]) == len("session-") + 32
        assert (s["courseId"], s["status"], s["maxCapacity"], s["otherCost"]) == (
            COURSE_1, "scheduled", 10, 0,
        )
        assert (s["venueCost"], s["teacherFee"], s["feePerStudent"], s["minThreshold"]) == (
            1500, 3000, 700, 5,
        )
        assert _count(db_session, "attendance_records", f"session_id = '{s['id']}'") == 1
        assert _count(
            db_session,
            "attendance_records",
            f"session_id = '{s['id']}' AND student_id = 'stu-poll-1' "
            "AND status = 'registered' AND deducted_count = 0",
        ) == 1

    cur = db_session.engine.get_connection().cursor()
    cur.execute("SELECT session_index, title FROM class_sessions WHERE id = 'ses-existing';")
    assert tuple(cur.fetchone()) == (2, "成人芭蕾基礎班 (第 2 堂)")
    detail = client.get(f"{POLLS_URL}/{import_poll}", headers=teacher_headers).json()
    assert detail["importedAt"] == body["poll"]["importedAt"]

    again = _import(client, teacher_headers, import_poll, [_draft("imp-s2", "2029-03-10")])
    assert again.status_code == 409
    assert "已匯入" in again.json()["detail"]
    assert _count(db_session, "class_sessions", f"course_id = '{COURSE_1}'") == 3


def test_import_sessions_is_staff_only(
    client: TestClient,
    db_session: Session,
    teacher_headers: dict,
    linked_student_headers: dict,
    import_poll: str,
):
    """Students get 403, anonymous callers 401, an unknown poll 404; an admin may import."""
    drafts = [_draft("imp-s1", "2029-03-03")]

    assert _import(client, linked_student_headers, import_poll, drafts).status_code == 403
    anonymous = client.post(f"{POLLS_URL}/{import_poll}/import-sessions", json={"sessions": drafts})
    assert anonymous.status_code == 401
    assert _import(client, teacher_headers, "no-such-poll", drafts).status_code == 404
    assert _count(db_session, "class_sessions") == 0

    admin_headers = _login(client, {"role": "admin"})
    assert _import(client, admin_headers, import_poll, drafts).status_code == 201
    assert _count(db_session, "class_sessions") == 1


def test_import_sessions_rejects_open_unconfirmed_empty_and_foreign_drafts(
    client: TestClient,
    db_session: Session,
    teacher_headers: dict,
    import_poll: str,
):
    """An open poll, no confirmed slot, no drafts, an unconfirmed or repeated source slot: all 400."""
    opened = _create_poll_with_slots(
        client, teacher_headers, "imp-open", COURSE_1,
        [_slot("imp-open-s1", "2029-04-07", "10:00", "11:30")],
    )
    assert opened.status_code == 201, opened.text
    open_resp = _import(client, teacher_headers, "imp-open", [_draft("imp-open-s1", "2029-04-07")])
    assert open_resp.status_code == 400

    _create_poll(client, teacher_headers, "imp-none", COURSE_1, ["imp-none-s1"])
    assert _close_with_ids(client, teacher_headers, "imp-none", []).status_code == 200
    none_resp = _import(client, teacher_headers, "imp-none", [_draft("imp-none-s1", "2029-04-14")])
    assert none_resp.status_code == 400

    rejected_drafts = [
        [],
        [_draft("imp-s4", "2029-03-24")],
        [_draft("imp-open-s1", "2029-04-07")],
        [_draft("imp-s1", "2029-03-03"), _draft("imp-s1", "2029-03-05")],
    ]
    for drafts in rejected_drafts:
        assert _import(client, teacher_headers, import_poll, drafts).status_code == 400, drafts

    assert _count(db_session, "class_sessions") == 0
    assert _count(db_session, "attendance_records") == 0
    assert _count(db_session, "schedule_polls", "imported_at IS NOT NULL") == 0


def test_import_sessions_overlap_conflicts_write_nothing(
    client: TestClient,
    db_session: Session,
    teacher_headers: dict,
    import_poll: str,
):
    """Drafts overlapping each other or a non-cancelled session of the course are 409 with the
    conflict count and write nothing; cancelled sessions and other courses do not block."""
    overlapping = [
        _draft("imp-s1", "2029-03-03", "10:00", "11:30"),
        _draft("imp-s2", "2029-03-03", "11:00", "12:00"),
    ]
    mutual = _import(client, teacher_headers, import_poll, overlapping)
    assert mutual.status_code == 409
    assert "課堂草稿彼此衝突" in mutual.json()["detail"]

    _add_course_session(db_session, "ses-busy", "2029-03-03", "11:00", "12:00")
    _add_course_session(db_session, "ses-touching", "2029-03-10", "11:30", "12:30")
    _add_course_session(
        db_session, "ses-other-course", "2029-03-17", "10:00", "11:30", course_id=COURSE_2
    )
    drafts = [
        _draft("imp-s1", "2029-03-03"),
        _draft("imp-s2", "2029-03-10"),
        _draft("imp-s3", "2029-03-17"),
    ]
    clash = _import(client, teacher_headers, import_poll, drafts)
    assert clash.status_code == 409
    assert "有 1 筆" in clash.json()["detail"]
    assert _count(db_session, "class_sessions") == 3
    assert _count(db_session, "attendance_records") == 0
    assert _count(db_session, "schedule_polls", "imported_at IS NOT NULL") == 0

    db_session.get(ClassSession, "ses-busy").status = "cancelled"
    db_session.commit()
    accepted = _import(client, teacher_headers, import_poll, drafts)
    assert accepted.status_code == 201, accepted.text
    assert len(accepted.json()["createdSessions"]) == 3


def test_import_sessions_rejects_poll_imported_by_concurrent_request(
    client: TestClient,
    db_session: Session,
    teacher_headers: dict,
    import_poll: str,
    monkeypatch: pytest.MonkeyPatch,
):
    """An import that landed after this request loaded the poll is seen inside the lock: 409."""
    _run_sql_after_poll_is_loaded(
        monkeypatch,
        "UPDATE schedule_polls SET imported_at = '2029-01-01T00:00:00' WHERE id = 'imp-poll';",
    )

    resp = _import(client, teacher_headers, import_poll, [_draft("imp-s1", "2029-03-03")])

    assert resp.status_code == 409
    assert "已匯入" in resp.json()["detail"]
    assert _count(db_session, "class_sessions") == 0
    assert _count(
        db_session, "schedule_polls", "imported_at = '2029-01-01T00:00:00'"
    ) == 1


def test_import_sessions_after_poll_deleted_concurrently_is_404(
    client: TestClient,
    db_session: Session,
    teacher_headers: dict,
    import_poll: str,
    monkeypatch: pytest.MonkeyPatch,
):
    """A poll deleted after the import request loaded it is 404; no session is created."""
    _run_sql_after_poll_is_loaded(monkeypatch, "DELETE FROM schedule_polls WHERE id = 'imp-poll';")

    resp = _import(client, teacher_headers, import_poll, [_draft("imp-s1", "2029-03-03")])

    assert resp.status_code == 404
    assert _count(db_session, "class_sessions") == 0
    assert _count(db_session, "schedule_polls", "id = 'imp-poll'") == 0


def test_import_sessions_commit_failure_rolls_everything_back(
    client: TestClient,
    db_session: Session,
    teacher_headers: dict,
    import_poll: str,
):
    """A write failing mid-commit leaves no session, no roster row and the poll not imported."""
    drafts = [_draft("imp-s1", "2029-03-03"), _draft("imp-s2", "2029-03-10")]
    conn = db_session.engine.get_connection()
    conn.execute(
        "CREATE TRIGGER fail_roster_insert BEFORE INSERT ON attendance_records "
        "BEGIN SELECT RAISE(ABORT, 'roster write failed'); END;"
    )
    conn.commit()

    with pytest.raises(sqlite3.IntegrityError):
        _import(client, teacher_headers, import_poll, drafts)

    assert _count(db_session, "class_sessions") == 0
    assert _count(db_session, "attendance_records") == 0
    assert _count(db_session, "schedule_polls", "imported_at IS NOT NULL") == 0

    conn.execute("DROP TRIGGER fail_roster_insert;")
    conn.commit()
    retry = _import(client, teacher_headers, import_poll, drafts)
    assert retry.status_code == 201, retry.text
    assert _count(db_session, "class_sessions") == 2
    assert _count(db_session, "attendance_records") == 2


def test_import_draft_input_bounds_are_422(
    client: TestClient,
    db_session: Session,
    teacher_headers: dict,
    import_poll: str,
):
    """null / blank / over-long venue, impossible dates or times and over 50 drafts are 422."""
    url = f"{POLLS_URL}/{import_poll}/import-sessions"
    bad_fields = [
        {"venueName": None},
        {"venueName": "   "},
        {"venueName": "廳" * 121},
        {"date": "2029-02-30"},
        {"date": "2029/03/03"},
        {"startTime": "11:30"},
        {"startTime": "12:00"},
        {"endTime": "24:00"},
        {"sourceSlotId": "  "},
    ]
    for bad_field in bad_fields:
        body = {"sessions": [{**_draft("imp-s1", "2029-03-03"), **bad_field}]}
        assert client.post(url, headers=teacher_headers, json=body).status_code == 422, bad_field
    too_many = {"sessions": [_draft("imp-s1", "2029-03-03")] * 51}
    assert client.post(url, headers=teacher_headers, json=too_many).status_code == 422
    assert _count(db_session, "class_sessions") == 0

    longest = {"sessions": [_draft("imp-s1", "2029-03-03", venue="廳" * 120)]}
    assert client.post(url, headers=teacher_headers, json=longest).status_code == 201


def test_import_normalises_unpadded_times_and_orders_sessions_by_start(
    client: TestClient,
    db_session: Session,
    teacher_headers: dict,
    import_poll: str,
):
    """An unpadded draft time such as 9:00 is stored as 09:00, so it sorts before 10:30."""
    resp = _import(
        client,
        teacher_headers,
        import_poll,
        [
            _draft("imp-s2", "2029-03-03", "10:30", "11:30"),
            _draft("imp-s1", "2029-03-03", "9:00", "10:00"),
        ],
    )

    assert resp.status_code == 201, resp.text
    assert [s["startTime"] for s in resp.json()["createdSessions"]] == ["09:00", "10:30"]
    assert _count(
        db_session,
        "class_sessions",
        f"course_id = '{COURSE_1}' AND date = '2029-03-03' AND start_time = '09:00'",
    ) == 1


def test_import_rejects_fullwidth_digit_times_as_422(
    client: TestClient,
    db_session: Session,
    teacher_headers: dict,
    import_poll: str,
):
    """Full-width digits in a draft time are not clock digits: 422 and nothing is written."""
    resp = _import(
        client,
        teacher_headers,
        import_poll,
        [_draft("imp-s1", "2029-03-03", start="０９:００")],
    )

    assert resp.status_code == 422
    assert _count(db_session, "class_sessions") == 0
