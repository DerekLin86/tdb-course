"""apps/api/tests/test_access_control.py
Who may call the student, session, attendance, course and system routes. The cases come from the
app's own route table, so a route added to one of these routers without a check fails here.
"""
import hashlib
import hmac
import json
from typing import Dict, List, NamedTuple, Optional
import pytest
from fastapi import routing
from fastapi.testclient import TestClient
from database import Session
from main import app
from models.course import Course
from models.course_enrollment import CourseEnrollment
from models.schedule_poll import PollStudentLink, PollTimeSlot, SchedulePoll
from models.student import Student, TicketPack
from models.teacher_profile import TeacherProfileModel
from models.user import User
from routers import system
from services.auth_service import JWT_SECRET, AuthService, _base64url_encode
from services.ticket_service import TicketService

GUARDED_MODULES = {f"routers.{name}" for name in ("students", "sessions", "attendance", "courses", "system")}
MOUNTS = ("/api/v1", "/api")

# Every route of the guarded routers is for teachers and admins unless listed here.
OWN_RECORD_ROUTES = {("GET", "/students/{student_id}"), ("GET", "/students/{student_id}/attendance")}
ADMIN_ROUTES = {
    ("POST", "/ticket-packs"),
    ("PATCH", "/ticket-packs/{pack_id}/extend"),
    ("POST", "/ticket-packs/{pack_id}/extend"),
    ("PATCH", "/ticket-packs/{pack_id}/adjust"),
    ("POST", "/system/reconcile-tickets"),
}
STAFF_ROUTES = {
    ("GET", "/students"),
    ("POST", "/students"),
    ("PUT", "/students/{student_id}"),
    ("DELETE", "/students/{student_id}"),
    ("GET", "/sessions"),
    ("POST", "/sessions"),
    ("POST", "/sessions/batch"),
    ("GET", "/sessions/{session_id}"),
    ("DELETE", "/sessions/{session_id}"),
    ("GET", "/sessions/{session_id}/financials"),
    ("POST", "/sessions/{session_id}/cancel-threshold"),
    ("GET", "/sessions/{session_id}/attendance"),
    ("POST", "/sessions/{session_id}/check-in"),
    ("POST", "/sessions/{session_id}/leave"),
    ("POST", "/sessions/{session_id}/cancel-leave"),
    ("PUT", "/sessions/{session_id}/attendance/{student_id}"),
    ("DELETE", "/sessions/{session_id}/attendance/{student_id}"),
    ("GET", "/courses"),
    ("POST", "/courses"),
    ("GET", "/courses/{course_id}"),
    ("DELETE", "/courses/{course_id}"),
    ("GET", "/courses/{course_id}/attendance"),
    ("GET", "/courses/{course_id}/students"),
    ("POST", "/courses/{course_id}/students"),
    ("POST", "/courses/{course_id}/students/batch"),
    ("POST", "/courses/{course_id}/students/batch-import"),
    ("DELETE", "/courses/{course_id}/students/{student_id}"),
    ("POST", "/system/reset"),
}


class GuardedRoute(NamedTuple):
    """One method and path of a guarded router, as mounted in the app."""
    mount: str
    method: str
    path: str

    @property
    def url(self) -> str:
        """The mounted path with made-up ids filled in."""
        filled = self.path
        for name in ("student_id", "session_id", "course_id", "pack_id"):
            filled = filled.replace("{" + name + "}", f"no-such-{name}")
        assert "{" not in filled, f"no sample value for a parameter of {self.path}"
        return self.mount + filled


def _guarded_routes() -> List[GuardedRoute]:
    """Reads the guarded routes from the running app, on whichever mounts they appear."""
    # Recent FastAPI versions keep included routers nested; iter_route_contexts flattens them.
    flatten = getattr(routing, "iter_route_contexts", iter)
    found = []
    for route in flatten(app.routes):
        if getattr(getattr(route, "endpoint", None), "__module__", None) not in GUARDED_MODULES:
            continue
        mount = "/api/v1" if route.path.startswith("/api/v1/") else "/api"
        for method in sorted(route.methods):
            found.append(GuardedRoute(mount, method, route.path[len(mount):]))
    return found


ROUTES = _guarded_routes()


def _signed(payload: str) -> str:
    """A token with a valid signature over any payload text."""
    encoded = _base64url_encode(payload.encode("utf-8"))
    signature = hmac.new(JWT_SECRET.encode(), f"e30.{encoded}".encode(), hashlib.sha256).digest()
    return f"e30.{encoded}.{_base64url_encode(signature)}"


MALFORMED_TOKENS = {
    "non-ascii signature": "a.b.é",
    "non-ascii payload": "a.é.c",
    "non-ascii header": "é.b.c",
    "payload not json": _signed("not json"),
    "payload is a list": _signed("[]"),
    "payload is a string": _signed('"usr-t"'),
    "payload is null": _signed("null"),
    "exp is text": _signed('{"sub": "usr-t", "exp": "tomorrow"}'),
    "exp is a list": _signed('{"sub": "usr-t", "exp": []}'),
    "exp is NaN": _signed('{"sub": "usr-t", "exp": NaN}'),
    "exp is past": _signed('{"sub": "usr-t", "exp": 1}'),
    "sub is a list": _signed('{"sub": ["usr-t"]}'),
    "sub is a lone surrogate": _signed(r'{"sub": "\ud800"}'),
}


def _id(route: GuardedRoute) -> str:
    return f"{route.method} {route.mount}{route.path}"


def _auth(user: User) -> Dict[str, str]:
    return {"Authorization": f"Bearer {AuthService.create_access_token(user)}"}


@pytest.fixture
def users(db_session: Session) -> Dict[str, User]:
    """One account per role, two student records, and a student account without a record."""
    db_session.add_all([
        Student(id="stu-own", name="本人", notes="教師備註", registered_at="2026-01-01"),
        Student(id="stu-other", name="他人", notes="他人備註", registered_at="2026-01-01"),
    ])
    accounts = {
        "admin": User(id="usr-a", display_name="管理員", role="admin", is_linked=1),
        "teacher": User(id="usr-t", display_name="教師", role="teacher", is_linked=1),
        "student": User(
            id="usr-s", display_name="學員", role="student", is_linked=1, student_id="stu-own"
        ),
        "unlinked": User(id="usr-u", display_name="待審核", role="student", is_linked=0),
    }
    db_session.add_all(list(accounts.values()))
    db_session.commit()
    return accounts


@pytest.fixture(autouse=True)
def _keep_the_app_database(monkeypatch: pytest.MonkeyPatch) -> None:
    """Lets staff reach POST /system/reset without rebuilding the application database."""
    monkeypatch.setattr(system, "reset_db", lambda: None)


def test_route_lists_match_the_app_on_both_mounts() -> None:
    """Each mount exposes exactly the listed routes; a new route must be given an access rule."""
    listed = OWN_RECORD_ROUTES | ADMIN_ROUTES | STAFF_ROUTES
    for mount in MOUNTS:
        assert {(r.method, r.path) for r in ROUTES if r.mount == mount} == listed


@pytest.mark.parametrize("route", ROUTES, ids=_id)
@pytest.mark.parametrize("token", [None, "not-a-token"], ids=["no-token", "bad-token"])
def test_without_a_valid_token_every_route_is_401(
    client: TestClient, route: GuardedRoute, token: Optional[str]
) -> None:
    """Neither a missing nor an invalid token gets past the check."""
    headers = {"Authorization": f"Bearer {token}"} if token else {}
    assert client.request(route.method, route.url, headers=headers).status_code == 401


@pytest.mark.parametrize("token", MALFORMED_TOKENS.values(), ids=MALFORMED_TOKENS.keys())
@pytest.mark.parametrize("encoding", ["latin-1", "utf-8"])
def test_malformed_tokens_are_401(
    client: TestClient, users: Dict[str, User], token: str, encoding: str
) -> None:
    """Whatever the header holds, a guarded route answers 401 rather than failing."""
    headers = {"Authorization": f"Bearer {token}".encode(encoding)}
    assert client.get("/api/v1/students", headers=headers).status_code == 401


def test_signed_token_for_a_teacher_is_accepted(client: TestClient, users: Dict[str, User]) -> None:
    """The tokens above are refused for their content, not for how the test signs them."""
    headers = {"Authorization": f"Bearer {_signed(json.dumps({'sub': 'usr-t'}))}"}
    assert client.get("/api/v1/students", headers=headers).status_code == 200


@pytest.mark.parametrize("route", ROUTES, ids=_id)
@pytest.mark.parametrize("account", ["student", "unlinked"])
def test_student_accounts_get_403(
    client: TestClient, users: Dict[str, User], route: GuardedRoute, account: str
) -> None:
    """Students are refused on every route; the own-record routes refuse them for another id."""
    resp = client.request(route.method, route.url, headers=_auth(users[account]))
    assert resp.status_code == 403


@pytest.mark.parametrize("route", ROUTES, ids=_id)
@pytest.mark.parametrize("role", ["teacher", "admin"])
def test_staff_access(
    client: TestClient, users: Dict[str, User], route: GuardedRoute, role: str
) -> None:
    """Admins pass every check; teachers pass all but the admin-only routes. Past the check the
    made-up ids and empty bodies give 200, 404 or 422."""
    resp = client.request(route.method, route.url, headers=_auth(users[role]))
    if role == "teacher" and (route.method, route.path) in ADMIN_ROUTES:
        assert resp.status_code == 403
    else:
        assert resp.status_code in (200, 404, 422)


@pytest.mark.parametrize("mount", MOUNTS)
@pytest.mark.parametrize("suffix", ["", "/attendance"])
def test_student_reads_only_the_linked_record(
    client: TestClient, users: Dict[str, User], mount: str, suffix: str
) -> None:
    """Own id 200; another student's id and an unknown id give the same 403 body."""
    headers = _auth(users["student"])

    assert client.get(f"{mount}/students/stu-own{suffix}", headers=headers).status_code == 200
    other = client.get(f"{mount}/students/stu-other{suffix}", headers=headers)
    unknown = client.get(f"{mount}/students/no-such-student{suffix}", headers=headers)
    assert other.status_code == unknown.status_code == 403
    assert other.json() == unknown.json()


@pytest.mark.parametrize("suffix", ["", "/attendance"])
def test_unlinked_account_with_a_student_id_is_403(
    client: TestClient, db_session: Session, users: Dict[str, User], suffix: str
) -> None:
    """A student_id left on an account that is not linked gives no access."""
    pending = User(id="usr-p", display_name="解除綁定", role="student", is_linked=0, student_id="stu-other")
    db_session.add(pending)
    db_session.commit()

    resp = client.get(f"/api/v1/students/stu-other{suffix}", headers=_auth(pending))
    assert resp.status_code == 403


def test_role_changed_during_a_request_is_not_overwritten(
    client: TestClient, db_session: Session, users: Dict[str, User], monkeypatch: pytest.MonkeyPatch
) -> None:
    """The caller's account is not written back by the request's own commit."""
    db_session.add(TicketPack(
        id="pack-a", student_id="stu-own", type="5_class", total_count=5, remaining_count=3,
        purchase_date="2026-01-01", expiry_date="2099-01-01", status="active",
    ))
    db_session.commit()
    conn = db_session.engine.get_connection()
    real_adjust = TicketService.adjust_pack

    def _demote_then_adjust(db: Session, pack_id: str, delta: int) -> TicketPack:
        conn.execute("UPDATE users SET role = 'teacher' WHERE id = 'usr-a'")
        conn.commit()
        return real_adjust(db, pack_id, delta)

    monkeypatch.setattr(TicketService, "adjust_pack", staticmethod(_demote_then_adjust))
    resp = client.patch(
        "/api/v1/ticket-packs/pack-a/adjust", json={"delta": -1}, headers=_auth(users["admin"])
    )

    assert resp.status_code == 200
    assert resp.json()["remainingCount"] == 2
    assert conn.execute("SELECT role FROM users WHERE id = 'usr-a'").fetchone()[0] == "teacher"


@pytest.fixture
def poll_token(db_session: Session, users: Dict[str, User]) -> str:
    """The personal link token of stu-own for one open poll."""
    db_session.add_all([
        Course(id="course-poll", title="測試期班"),
        CourseEnrollment(
            id="enr-poll", course_id="course-poll", student_id="stu-own",
            enrolled_at="2026-01-01", status="active",
        ),
        SchedulePoll(
            id="poll-1", title="時段調查", course_id="course-poll", status="open",
            start_date="2099-05-01", end_date="2099-05-02",
        ),
        PollTimeSlot(
            id="slot-1", poll_id="poll-1", date="2099-05-01", day_of_week="週五",
            start_time="14:00", end_time="15:30",
        ),
        PollStudentLink(id="plink-1", poll_id="poll-1", student_id="stu-own", token="made-up-token"),
    ])
    db_session.commit()
    return "made-up-token"


@pytest.mark.parametrize("mount", MOUNTS)
@pytest.mark.parametrize("headers", [{}, {"Authorization": "Bearer not-a-token"}], ids=["no-token", "bad-token"])
def test_public_poll_link_needs_no_login(
    client: TestClient, poll_token: str, mount: str, headers: Dict[str, str]
) -> None:
    """A personal poll link opens and accepts a vote without a valid login."""
    url = f"{mount}/public/schedule-polls/{poll_token}"

    assert client.get(url, headers=headers).status_code == 200
    vote = client.post(f"{url}/vote", json={"slotIds": ["slot-1"]}, headers=headers)
    assert vote.status_code == 200, vote.text


@pytest.mark.parametrize("mount", MOUNTS)
@pytest.mark.parametrize("headers", [{}, {"Authorization": "Bearer not-a-token"}], ids=["no-token", "bad-token"])
def test_teacher_profiles_stay_public(
    client: TestClient, db_session: Session, mount: str, headers: Dict[str, str]
) -> None:
    """The teacher list and a single profile are readable without a valid login."""
    db_session.add(TeacherProfileModel(id="tp-1", user_id="usr-x", name="測試教師", avatar_initials="T"))
    db_session.commit()

    listed = client.get(f"{mount}/teacher-profiles", headers=headers)
    assert listed.status_code == 200
    assert [profile["id"] for profile in listed.json()] == ["tp-1"]
    assert client.get(f"{mount}/teacher-profiles/tp-1", headers=headers).status_code == 200
