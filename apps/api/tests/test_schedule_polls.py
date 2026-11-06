"""Integration and unit tests for Schedule Polls endpoints (REQ-002)."""
from fastapi.testclient import TestClient


def test_create_and_list_schedule_poll(client: TestClient):
    """Test creating a new schedule poll and listing polls."""
    payload = {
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

    resp = client.post("/api/v1/schedule-polls", json=payload)
    assert resp.status_code == 201
    created = resp.json()
    poll_id = created["id"]
    assert created["title"] == payload["title"]
    assert len(created["slots"]) == 2
    assert created["minThreshold"] == 4
    assert created["status"] == "open"

    list_resp = client.get("/api/v1/schedule-polls")
    assert list_resp.status_code == 200
    polls = list_resp.json()
    assert any(p["id"] == poll_id for p in polls)

    invalid_payload = {
        "title": "無效調查",
        "startDate": "2026-07-01",
        "endDate": "2026-07-31",
        "slots": [],
    }
    err_resp = client.post("/api/v1/schedule-polls", json=invalid_payload)
    assert err_resp.status_code == 400


def test_vote_and_idempotent_revote(client: TestClient):
    """Test voting on time slots and verifying idempotent replacement on re-vote."""
    poll_payload = {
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
    create_res = client.post("/api/v1/schedule-polls", json=poll_payload)
    poll_id = create_res.json()["id"]

    vote_payload_1 = {
        "studentId": "std-test-1",
        "studentName": "林小美",
        "slotIds": ["vote-test-slot-a", "vote-test-slot-b"],
        "comment": "兩個時段都可以",
    }
    v1_resp = client.post(f"/api/v1/schedule-polls/{poll_id}/vote", json=vote_payload_1)
    assert v1_resp.status_code == 200
    poll_after_v1 = v1_resp.json()
    assert poll_after_v1["totalVoters"] == 1
    slot_map = {s["id"]: s for s in poll_after_v1["slots"]}
    assert slot_map["vote-test-slot-a"]["voteCount"] == 1
    assert slot_map["vote-test-slot-b"]["voteCount"] == 1

    vote_payload_2 = {
        "studentId": "std-test-1",
        "studentName": "林小美",
        "slotIds": ["vote-test-slot-a"],
        "comment": "週日臨時有事，改選週六",
    }
    v2_resp = client.post(f"/api/v1/schedule-polls/{poll_id}/vote", json=vote_payload_2)
    assert v2_resp.status_code == 200
    poll_after_v2 = v2_resp.json()
    assert poll_after_v2["totalVoters"] == 1
    slot_map_v2 = {s["id"]: s for s in poll_after_v2["slots"]}
    assert slot_map_v2["vote-test-slot-a"]["voteCount"] == 1
    assert slot_map_v2["vote-test-slot-b"]["voteCount"] == 0

    bad_vote = {"studentName": "張三", "slotIds": []}
    assert client.post(f"/api/v1/schedule-polls/{poll_id}/vote", json=bad_vote).status_code == 400

    invalid_slot_vote = {"studentName": "張三", "slotIds": ["non-existent-slot"]}
    assert client.post(f"/api/v1/schedule-polls/{poll_id}/vote", json=invalid_slot_vote).status_code == 400


def test_poll_summary_and_ranking(client: TestClient):
    """Test decision summary ranking and threshold verification."""
    poll_payload = {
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
    create_res = client.post("/api/v1/schedule-polls", json=poll_payload)
    poll_id = create_res.json()["id"]

    for i in range(1, 4):
        client.post(
            f"/api/v1/schedule-polls/{poll_id}/vote",
            json={
                "studentId": f"std-sum-{i}",
                "studentName": f"學員{i}",
                "slotIds": ["sum-slot-1"],
            },
        )

    client.post(
        f"/api/v1/schedule-polls/{poll_id}/vote",
        json={
            "studentId": "std-sum-4",
            "studentName": "學員4",
            "slotIds": ["sum-slot-2"],
        },
    )

    summary_resp = client.get(f"/api/v1/schedule-polls/{poll_id}/summary")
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


def test_close_poll_and_reject_subsequent_votes(client: TestClient):
    """Test closing a poll with a selected slot and rejecting further votes."""
    poll_payload = {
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
    create_res = client.post("/api/v1/schedule-polls", json=poll_payload)
    poll_id = create_res.json()["id"]

    close_resp = client.patch(
        f"/api/v1/schedule-polls/{poll_id}/close",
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
    reject_resp = client.post(f"/api/v1/schedule-polls/{poll_id}/vote", json=vote_after_close)
    assert reject_resp.status_code == 400
    assert "已截止" in reject_resp.json()["detail"]
