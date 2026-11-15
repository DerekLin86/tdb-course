"""apps/api/tests/test_teacher_profiles.py
Teacher profile API: public reads, /me lazy creation, auth matrix, name lock, validation,
list trimming, and the D7 backfill rule.
"""
import re
from typing import Dict

import pytest
from fastapi.testclient import TestClient

from database import Session, backfill_teacher_profiles
from models.teacher_profile import TeacherProfileModel, build_default_teacher_profile
from models.user import User
from seed import seed_mock_data
from services.auth_service import AuthService
from services.teacher_profile_service import TeacherProfileService, derive_avatar_initials

BASE = "/api/v1/teacher-profiles"
CONTRACT_KEYS = {
    "id", "userId", "name", "englishName", "title", "quote", "bio", "avatarInitials",
    "yearsOfExperience", "totalStudentsTaught", "credentials", "specialties",
    "philosophyPoints", "timeline", "showcaseClasses", "studioLocation", "contactNote",
}


def _auth(user: User) -> Dict[str, str]:
    return {"Authorization": f"Bearer {AuthService.create_access_token(user)}"}


@pytest.fixture
def users(db_session: Session) -> Dict[str, User]:
    accounts = {
        "admin": User(id="usr-admin", display_name="系統管理員", role="admin", is_linked=1),
        "teacher": User(id="usr-teacher", display_name="林映璇", role="teacher", is_linked=1),
        "teacher2": User(id="usr-teacher-2", display_name="陳雅筑", role="teacher", is_linked=1),
        "student": User(id="usr-student", display_name="陳秀琴", role="student", is_linked=1),
    }
    for user in accounts.values():
        db_session.add(user)
    db_session.add(build_default_teacher_profile())
    db_session.commit()
    return accounts


def _full_payload(**overrides) -> dict:
    payload = {
        "title": "資深芭蕾導師",
        "quote": "新的座右銘",
        "bio": "新的簡介",
        "avatarInitials": "YL",
        "yearsOfExperience": 16,
        "totalStudentsTaught": 400,
        "credentials": ["RAD 註冊教師"],
        "specialties": ["足尖技巧"],
        "philosophyPoints": [{"title": "安全第一", "description": "核心發力"}],
        "timeline": [{"year": "2026", "title": "總監", "organization": "TDB", "description": "教學"}],
        "showcaseClasses": [
            {"id": "showcase-1", "title": "基礎班", "level": "初階", "schedule": "週六", "focusPoints": ["Plié"]}
        ],
        "studioLocation": "新排練室",
        "contactNote": "LINE@ 聯絡",
    }
    payload.update(overrides)
    return payload


# ---------- Public reads ----------

def test_list_and_get_seeded_profile_are_public(client: TestClient, users):
    resp = client.get(BASE)
    assert resp.status_code == 200
    data = resp.json()
    assert len(data) == 1
    profile = data[0]
    assert set(profile) == CONTRACT_KEYS
    assert profile["id"] == "teacher-1"
    assert profile["userId"] == "usr-teacher"
    assert profile["name"] == "林映璇"
    assert profile["englishName"] == "Cynthia Lin"
    assert profile["avatarInitials"] == "CL"
    assert profile["yearsOfExperience"] == 15
    assert profile["totalStudentsTaught"] == 380
    assert len(profile["credentials"]) == 3
    assert len(profile["specialties"]) == 4
    assert len(profile["philosophyPoints"]) == 3
    assert len(profile["timeline"]) == 4
    assert [c["id"] for c in profile["showcaseClasses"]] == ["showcase-1", "showcase-2"]
    assert profile["showcaseClasses"][0]["focusPoints"][0] == "把桿基本動作 (Plié & Tendu)"
    assert profile["studioLocation"] == "敦南日光舞蹈排練室（台北市大安區敦化南路一段）"

    single = client.get(f"{BASE}/teacher-1")
    assert single.status_code == 200
    assert single.json() == profile
    assert client.get("/api/teacher-profiles").status_code == 200


def test_get_unknown_profile_returns_404(client: TestClient, users):
    assert client.get(f"{BASE}/does-not-exist").status_code == 404


# ---------- /me ----------

def test_me_auth_matrix(client: TestClient, users):
    assert client.get(f"{BASE}/me").status_code == 401
    assert client.get(f"{BASE}/me", headers=_auth(users["admin"])).status_code == 403
    assert client.get(f"{BASE}/me", headers=_auth(users["student"])).status_code == 403
    resp = client.get(f"{BASE}/me", headers=_auth(users["teacher"]))
    assert resp.status_code == 200
    assert resp.json()["id"] == "teacher-1"


def test_me_lazily_creates_profile_for_new_teacher(client: TestClient, users):
    headers = _auth(users["teacher2"])
    resp = client.get(f"{BASE}/me", headers=headers)
    assert resp.status_code == 200
    created = resp.json()
    assert created["id"] == "tp-usr-teacher-2"
    assert created["userId"] == "usr-teacher-2"
    assert created["name"] == "陳雅筑"
    assert created["avatarInitials"] == "陳雅"
    assert created["englishName"] == ""
    assert created["yearsOfExperience"] == 0
    assert created["credentials"] == [] and created["showcaseClasses"] == []

    again = client.get(f"{BASE}/me", headers=headers)
    assert again.json()["id"] == "tp-usr-teacher-2"
    ids = [p["id"] for p in client.get(BASE).json()]
    assert ids == ["teacher-1", "tp-usr-teacher-2"]


def test_me_for_usr_teacher_claims_default_id_when_missing(client: TestClient, db_session: Session):
    teacher = User(id="usr-teacher", display_name="Cynthia Lin", role="teacher", is_linked=1)
    db_session.add(teacher)
    db_session.commit()

    resp = client.get(f"{BASE}/me", headers=_auth(teacher))
    assert resp.status_code == 200
    created = resp.json()
    assert created["id"] == "teacher-1"
    assert created["userId"] == "usr-teacher"
    assert created["name"] == "Cynthia Lin"
    assert created["avatarInitials"] == "CL"
    assert created["englishName"] == "" and created["quote"] == "" and created["bio"] == ""
    assert created["yearsOfExperience"] == 0 and created["totalStudentsTaught"] == 0
    assert created["credentials"] == [] and created["timeline"] == [] and created["showcaseClasses"] == []


@pytest.mark.parametrize(
    "display_name, expected",
    [("Cynthia Lin", "CL"), ("dev teacher", "DT"), ("陳雅筑", "陳雅"), ("", ""), (None, "")],
)
def test_derive_avatar_initials(display_name, expected):
    assert derive_avatar_initials(display_name) == expected


# ---------- PUT auth matrix & name lock ----------

def test_teacher_updates_all_non_name_fields_of_own_profile(client: TestClient, users):
    payload = _full_payload(name="林映璇", englishName="Cynthia Lin")
    resp = client.put(f"{BASE}/teacher-1", json=payload, headers=_auth(users["teacher"]))
    assert resp.status_code == 200
    stored = client.get(f"{BASE}/teacher-1").json()
    for key, value in payload.items():
        assert stored[key] == value, key


@pytest.mark.parametrize("field, value", [("name", "改名"), ("englishName", "Another Name")])
def test_teacher_cannot_change_name_or_english_name(client: TestClient, users, field, value):
    payload = _full_payload(**{field: value})
    resp = client.put(f"{BASE}/teacher-1", json=payload, headers=_auth(users["teacher"]))
    assert resp.status_code == 403
    stored = client.get(f"{BASE}/teacher-1").json()
    assert stored["name"] == "林映璇"
    assert stored["englishName"] == "Cynthia Lin"
    assert stored["quote"] != payload["quote"]


def test_teacher_cannot_update_other_teacher_profile(client: TestClient, users):
    resp = client.put(f"{BASE}/teacher-1", json=_full_payload(), headers=_auth(users["teacher2"]))
    assert resp.status_code == 403
    assert client.get(f"{BASE}/teacher-1").json()["quote"] == (
        "芭蕾不是少數人的特權，而是每個人傾聽身體、重塑優雅的溫柔途徑。"
    )


def test_admin_can_update_any_profile_including_names(client: TestClient, users):
    admin = _auth(users["admin"])
    resp = client.put(
        f"{BASE}/teacher-1",
        json=_full_payload(name="林映璇 Updated", englishName="Cynthia L."),
        headers=admin,
    )
    assert resp.status_code == 200
    assert resp.json()["name"] == "林映璇 Updated"
    assert resp.json()["englishName"] == "Cynthia L."

    client.get(f"{BASE}/me", headers=_auth(users["teacher2"]))
    resp2 = client.put(
        f"{BASE}/tp-usr-teacher-2",
        json=_full_payload(name="陳雅筑", englishName="Ya-Chu Chen"),
        headers=admin,
    )
    assert resp2.status_code == 200
    assert client.get(f"{BASE}/tp-usr-teacher-2").json()["englishName"] == "Ya-Chu Chen"


def test_update_rejects_anonymous_and_student(client: TestClient, users):
    assert client.put(f"{BASE}/teacher-1", json=_full_payload()).status_code == 401
    resp = client.put(f"{BASE}/teacher-1", json=_full_payload(), headers=_auth(users["student"]))
    assert resp.status_code == 403


def test_update_unknown_profile_returns_404(client: TestClient, users):
    resp = client.put(f"{BASE}/missing", json=_full_payload(), headers=_auth(users["admin"]))
    assert resp.status_code == 404


# ---------- Validation (D9) ----------

def test_admin_blank_name_rejected(client: TestClient, users):
    resp = client.put(f"{BASE}/teacher-1", json=_full_payload(name="   "), headers=_auth(users["admin"]))
    assert resp.status_code == 400
    assert client.get(f"{BASE}/teacher-1").json()["name"] == "林映璇"


@pytest.mark.parametrize("field", ["yearsOfExperience", "totalStudentsTaught"])
def test_negative_counts_rejected(client: TestClient, users, field):
    resp = client.put(f"{BASE}/teacher-1", json=_full_payload(**{field: -1}), headers=_auth(users["admin"]))
    assert resp.status_code == 422


@pytest.mark.parametrize("field", ["yearsOfExperience", "totalStudentsTaught"])
def test_counts_above_cap_rejected(client: TestClient, users, field):
    resp = client.put(
        f"{BASE}/teacher-1", json=_full_payload(**{field: 1_000_001}), headers=_auth(users["admin"])
    )
    assert resp.status_code == 422
    assert client.get(f"{BASE}/teacher-1").json()[field] != 1_000_001


def test_partial_update_keeps_omitted_fields(client: TestClient, users):
    resp = client.put(f"{BASE}/teacher-1", json={"quote": "只改座右銘"}, headers=_auth(users["teacher"]))
    assert resp.status_code == 200
    stored = resp.json()
    assert stored["quote"] == "只改座右銘"
    assert stored["title"] == "Triple-D 芭蕾藝術總監 / 首席導師"
    assert len(stored["credentials"]) == 3


def test_list_items_trimmed_and_empty_dropped(client: TestClient, users):
    payload = _full_payload(
        quote="  有空白  ",
        credentials=["  RAD  ", "", "   "],
        specialties=["", " 足尖 "],
        philosophyPoints=[{"title": " 安全 ", "description": ""}, {"title": " ", "description": "  "}],
        timeline=[
            {"year": " 2026 ", "title": "", "organization": "", "description": ""},
            {"year": "", "title": "", "organization": "", "description": ""},
        ],
        showcaseClasses=[
            {"id": "", "title": " 基礎班 ", "level": "", "schedule": "", "focusPoints": [" Plié ", "", " "]},
            {"id": "", "title": "", "level": "", "schedule": "", "focusPoints": ["  "]},
        ],
    )
    resp = client.put(f"{BASE}/teacher-1", json=payload, headers=_auth(users["teacher"]))
    assert resp.status_code == 200
    stored = client.get(f"{BASE}/teacher-1").json()
    assert stored["quote"] == "有空白"
    assert stored["credentials"] == ["RAD"]
    assert stored["specialties"] == ["足尖"]
    assert stored["philosophyPoints"] == [{"title": "安全", "description": ""}]
    assert stored["timeline"] == [{"year": "2026", "title": "", "organization": "", "description": ""}]
    assert stored["showcaseClasses"] == [
        {"id": "showcase-1", "title": "基礎班", "level": "", "schedule": "", "focusPoints": ["Plié"]}
    ]


# ---------- Seed & D7 backfill ----------

def _add_users(db_session: Session, *specs) -> None:
    for user_id, role in specs:
        db_session.add(User(id=user_id, display_name=user_id, role=role, is_linked=1))
    db_session.commit()


def _profile_owners(db_session: Session) -> Dict[str, str]:
    return {p.user_id: p.id for p in db_session.query(TeacherProfileModel).all()}


def test_seed_mock_data_seeds_default_profile(db_session: Session):
    seed_mock_data(db_session)
    seed_mock_data(db_session)
    assert _profile_owners(db_session) == {"usr-teacher": "teacher-1"}


def test_seed_does_not_steal_backfilled_default_profile(db_session: Session):
    _add_users(db_session, ("usr-solo", "teacher"))
    assert backfill_teacher_profiles(db_session.engine) == 1
    profile = db_session.get(TeacherProfileModel, "teacher-1")
    assert profile.user_id == "usr-solo"
    profile.quote = "已編輯"
    db_session.commit()
    before = TeacherProfileService.to_response(profile).model_dump()

    _add_users(db_session, ("usr-teacher", "teacher"))
    seed_mock_data(db_session)

    stored = db_session.get(TeacherProfileModel, "teacher-1")
    db_session.refresh(stored)
    assert stored.user_id == "usr-solo"
    assert TeacherProfileService.to_response(stored).model_dump() == before
    assert "usr-teacher" not in _profile_owners(db_session)


def test_backfill_targets_usr_teacher_when_present(db_session: Session):
    _add_users(db_session, ("usr-teacher", "teacher"), ("usr-teacher-2", "teacher"), ("usr-admin", "admin"))
    assert backfill_teacher_profiles(db_session.engine) == 1
    assert _profile_owners(db_session) == {"usr-teacher": "teacher-1"}
    assert backfill_teacher_profiles(db_session.engine) == 0


def test_backfill_targets_sole_teacher_when_usr_teacher_missing(db_session: Session):
    _add_users(db_session, ("usr-solo", "teacher"), ("usr-admin", "admin"))
    assert backfill_teacher_profiles(db_session.engine) == 1
    assert _profile_owners(db_session) == {"usr-solo": "teacher-1"}
    assert db_session.get(TeacherProfileModel, "teacher-1").name == "林映璇"


@pytest.mark.parametrize(
    "specs",
    [
        [("usr-admin", "admin")],
        [("usr-a", "teacher"), ("usr-b", "teacher")],
    ],
    ids=["zero-teachers", "two-teachers-without-usr-teacher"],
)
def test_backfill_inserts_nothing_without_single_target(db_session: Session, specs):
    _add_users(db_session, *specs)
    assert backfill_teacher_profiles(db_session.engine) == 0
    assert _profile_owners(db_session) == {}


def test_backfill_is_idempotent_and_preserves_edits(db_session: Session):
    _add_users(db_session, ("usr-teacher", "teacher"))
    assert backfill_teacher_profiles(db_session.engine) == 1
    profile = db_session.get(TeacherProfileModel, "teacher-1")
    profile.quote = "已編輯"
    db_session.commit()

    assert backfill_teacher_profiles(db_session.engine) == 0
    db_session.refresh(profile)
    assert profile.quote == "已編輯"
    assert db_session.query(TeacherProfileModel).count() == 1


def test_backfill_skips_teacher_that_already_has_profile(db_session: Session):
    _add_users(db_session, ("usr-teacher", "teacher"))
    db_session.add(TeacherProfileModel(id="tp-usr-teacher", user_id="usr-teacher", name="X"))
    db_session.commit()
    assert backfill_teacher_profiles(db_session.engine) == 0
    assert _profile_owners(db_session) == {"usr-teacher": "tp-usr-teacher"}


# ---------- POST create (admin only) ----------

def test_admin_create_teacher_profile_success(client: TestClient, users, db_session: Session):
    resp = client.post(
        BASE, json={"name": "陳雅筑", "englishName": "Ya-Chu Chen"}, headers=_auth(users["admin"])
    )
    assert resp.status_code == 201
    body = resp.json()
    assert set(body) == CONTRACT_KEYS
    assert body["name"] == "陳雅筑"
    assert body["englishName"] == "Ya-Chu Chen"
    assert body["avatarInitials"] == "YC"
    assert re.fullmatch(r"tp-usr-[0-9a-f]{32}", body["id"])
    assert body["userId"] == body["id"][len("tp-"):]

    # Read through SQL (not the identity map) so the assertion proves the users row was persisted.
    user = db_session.query(User).filter(User.id == body["userId"]).first()
    assert user is not None
    assert user.role == "teacher"
    assert user.line_user_id is None
    assert user.display_name == "陳雅筑"
    assert db_session.get(TeacherProfileModel, body["id"]).user_id == body["userId"]

    ids = [p["id"] for p in client.get(BASE).json()]
    assert ids == ["teacher-1", body["id"]]


@pytest.mark.parametrize(
    "payload",
    [
        {"name": "   "},
        {"englishName": "Ya-Chu Chen"},
        {"name": "A" * 51},
        {"name": "陳雅筑", "englishName": None},
        {"name": "陳雅筑", "englishName": "A" * 101},
    ],
    ids=["blank-name", "missing-name", "name-too-long", "null-english-name", "english-name-too-long"],
)
def test_create_teacher_profile_validation(client: TestClient, users, payload):
    resp = client.post(BASE, json=payload, headers=_auth(users["admin"]))
    assert resp.status_code == 422
    assert [p["id"] for p in client.get(BASE).json()] == ["teacher-1"]


def test_create_teacher_profile_blank_english_name_stored_empty(client: TestClient, users):
    resp = client.post(
        BASE, json={"name": "  陳雅筑  ", "englishName": "   "}, headers=_auth(users["admin"])
    )
    assert resp.status_code == 201
    body = resp.json()
    assert body["name"] == "陳雅筑"
    assert body["englishName"] == ""
    assert body["avatarInitials"] == "陳雅"


def test_create_teacher_profile_rbac_rejections(client: TestClient, users):
    payload = {"name": "陳雅筑"}
    assert client.post(BASE, json=payload).status_code == 401
    assert client.post(BASE, json=payload, headers=_auth(users["student"])).status_code == 403
    assert client.post(BASE, json=payload, headers=_auth(users["teacher"])).status_code == 403
    assert [p["id"] for p in client.get(BASE).json()] == ["teacher-1"]
