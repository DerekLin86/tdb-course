"""Integration and unit tests for Schedule Polls endpoints (REQ-002)."""
import itertools
from datetime import date, timedelta

import pytest
from fastapi.testclient import TestClient

from database import Base, Session, create_engine
from models.course import Course
from models.course_enrollment import CourseEnrollment
from models.schedule_poll import PollResponse, PollTimeSlot, SchedulePoll
from models.student import Student
from models.user import User
from services.schedule_poll_service import SchedulePollService

POLLS_URL = "/api/v1/schedule-polls"
COURSE_1 = "course-poll-1"
COURSE_2 = "course-poll-2"
COURSE_3 = "course-poll-3"

# Every slot built by _poll_payload gets its own day so helper-made polls never conflict.
_DAY = itertools.count()

STAFF_POLL_KEYS = {
    "id", "courseId", "courseTitle", "title", "description", "startDate", "endDate",
    "minThreshold", "status", "selectedSlotIds", "selectedSlotId", "createdAt", "updatedAt",
    "slots",
    "totalVoters",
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
    """A linked student's vote is recorded under their own record, not payload values."""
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

    vote_resp = client.post(
        f"/api/v1/schedule-polls/{poll_id}/vote",
        json={
            "studentId": "stu-poll-2",
            "studentName": "王美玲",
            "slotIds": ["spoof-slot-1"],
        },
        headers=linked_student_headers,
    )
    assert vote_resp.status_code == 200
    student_view = vote_resp.json()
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
    vote_resp = client.post(
        f"{POLLS_URL}/me-poll-e/vote",
        headers=linked_student_headers,
        json={"studentName": "林雅婷", "slotIds": ["me-poll-e-s2"]},
    )
    assert vote_resp.status_code == 200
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
    """Student list/detail/vote responses expose no voterNames, voterStudentIds or others' comments."""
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

    vote_resp = client.post(
        f"{POLLS_URL}/shape-poll/vote",
        headers=linked_student_headers,
        json={"studentName": "林雅婷", "slotIds": ["shape-poll-s1"], "comment": "我的備註"},
    )
    assert vote_resp.status_code == 200
    list_resp = client.get(POLLS_URL, headers=linked_student_headers)
    detail_resp = client.get(f"{POLLS_URL}/shape-poll", headers=linked_student_headers)
    assert list_resp.status_code == 200
    assert detail_resp.status_code == 200

    for body in (vote_resp.json(), detail_resp.json(), list_resp.json()[0]):
        assert set(body) == STUDENT_POLL_KEYS
        for slot in body["slots"]:
            assert set(slot) == STUDENT_SLOT_KEYS
            assert "voterNames" not in slot
            assert "voterStudentIds" not in slot

    for resp in (vote_resp, list_resp, detail_resp):
        assert "王美玲" not in resp.text
        assert "stu-poll-2" not in resp.text
        assert "只有老師能看的備註" not in resp.text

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
    """Revote while open replaces the student's answer; after close a vote is 409 and answer kept."""
    _create_poll(client, teacher_headers, "lock-poll", COURSE_1, ["lock-poll-s1", "lock-poll-s2"])
    vote_url = f"{POLLS_URL}/lock-poll/vote"

    first = client.post(
        vote_url,
        headers=linked_student_headers,
        json={"studentName": "林雅婷", "slotIds": ["lock-poll-s1", "lock-poll-s2"]},
    )
    assert first.status_code == 200
    assert first.json()["mySlotIds"] == ["lock-poll-s1", "lock-poll-s2"]

    second = client.post(
        vote_url,
        headers=linked_student_headers,
        json={"studentName": "林雅婷", "slotIds": ["lock-poll-s2"], "comment": "改選第二時段"},
    )
    assert second.status_code == 200
    body = second.json()
    assert body["mySlotIds"] == ["lock-poll-s2"]
    assert body["myComment"] == "改選第二時段"
    assert body["totalVoters"] == 1
    slot_map = {s["id"]: s for s in body["slots"]}
    assert slot_map["lock-poll-s1"]["voteCount"] == 0
    assert slot_map["lock-poll-s2"]["voteCount"] == 1

    _close_poll(client, teacher_headers, "lock-poll", "lock-poll-s2")

    late = client.post(
        vote_url,
        headers=linked_student_headers,
        json={"studentName": "林雅婷", "slotIds": ["lock-poll-s1"]},
    )
    assert late.status_code == 409
    assert "已截止" in late.json()["detail"]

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
    """A student not enrolled in the poll's course gets 403 on vote and 404 on GET."""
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
    linked_student_headers: dict,
    enrolled_student: Student,
):
    """A vote from one student never deletes votes of another student sharing the same name."""
    db_session.add(Student(id="stu-poll-3", name="林雅婷", registered_at="2026-01-12"))
    db_session.add(
        User(
            id="usr-poll-twin",
            line_user_id="U_poll_twin",
            display_name="Poll Twin Student",
            role="student",
            is_linked=1,
            student_id="stu-poll-3",
        )
    )
    db_session.commit()
    _enroll(db_session, "stu-poll-3", COURSE_1)
    twin_headers = _login(
        client,
        {
            "role": "student",
            "isLinked": True,
            "studentId": "stu-poll-3",
            "userId": "usr-poll-twin",
        },
    )
    _create_poll(client, teacher_headers, "twin-poll", COURSE_1, ["twin-poll-s1", "twin-poll-s2"])
    vote_url = f"{POLLS_URL}/twin-poll/vote"

    first = client.post(
        vote_url,
        headers=linked_student_headers,
        json={"studentName": "林雅婷", "slotIds": ["twin-poll-s1"]},
    )
    assert first.status_code == 200
    second = client.post(
        vote_url,
        headers=twin_headers,
        json={"studentName": "林雅婷", "slotIds": ["twin-poll-s2"]},
    )
    assert second.status_code == 200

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
    linked_student_headers: dict,
    enrolled_student: Student,
):
    """Deleting an open poll with votes removes its slots and responses; other polls are untouched."""
    _create_poll(client, teacher_headers, "del-poll", COURSE_1, ["del-poll-s1", "del-poll-s2"])
    _create_poll(client, teacher_headers, "keep-poll", COURSE_1, ["keep-poll-s1"])
    vote = client.post(
        f"{POLLS_URL}/del-poll/vote",
        headers=linked_student_headers,
        json={"studentName": "林雅婷", "slotIds": ["del-poll-s1", "del-poll-s2"]},
    )
    assert vote.status_code == 200
    keep_vote = client.post(
        f"{POLLS_URL}/keep-poll/vote",
        headers=linked_student_headers,
        json={"studentName": "林雅婷", "slotIds": ["keep-poll-s1"]},
    )
    assert keep_vote.status_code == 200

    resp = client.delete(f"{POLLS_URL}/del-poll", headers=teacher_headers)
    assert resp.status_code == 204
    assert resp.content == b""

    assert client.get(f"{POLLS_URL}/del-poll", headers=teacher_headers).status_code == 404
    assert db_session.query(PollTimeSlot).filter(PollTimeSlot.poll_id == "del-poll").all() == []
    assert db_session.query(PollResponse).filter(PollResponse.poll_id == "del-poll").all() == []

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
