"""apps/api/tests/test_admin_bootstrap.py
backfill_admin_account: ADMIN_USERNAME / ADMIN_PASSWORD bootstrap, rotation, rename, seed safety.
Runs against the in-memory test engine (db_session.engine); env vars are set inside each test body,
after the client fixture has run the app lifespan. All credentials are throwaway test values.
"""
import sqlite3
from pathlib import Path
from typing import Any, Dict, Generator, List

import pytest
from fastapi.testclient import TestClient

import database
from database import Base, Engine, Session, backfill_admin_account, create_engine
from models.user import User
from seed import seed_mock_data
from services import password_service
from services.password_service import hash_password, verify_password

LOGIN_URL = "/api/v1/auth/login"
ADMIN_NAME = "boot-admin"
ADMIN_PASS = "boot-password-1"
ROTATED_PASS = "boot-password-2"


@pytest.fixture(autouse=True)
def _fast_pbkdf2(monkeypatch: pytest.MonkeyPatch) -> None:
    """Hashes created by tests use a small iteration count to keep the suite fast."""
    monkeypatch.setattr(password_service, "PBKDF2_ITERATIONS", 1_000)


def _set_env(
    monkeypatch: pytest.MonkeyPatch,
    username: str = ADMIN_NAME,
    password: str = ADMIN_PASS,
) -> None:
    monkeypatch.setenv("ADMIN_USERNAME", username)
    monkeypatch.setenv("ADMIN_PASSWORD", password)


def _rows(db_session: Session, where: str = "1 = 1") -> List[Dict[str, Any]]:
    """Reads users straight from SQLite so no User instance enters db_session's identity map."""
    cur = db_session.engine.get_connection().cursor()
    cur.execute(f"SELECT * FROM users WHERE {where} ORDER BY id;")
    return [dict(row) for row in cur.fetchall()]


def _login(client: TestClient, username: str, password: str):
    return client.post(LOGIN_URL, json={"username": username, "password": password})


@pytest.fixture
def file_engine(tmp_path: Path) -> Generator[Engine, None, None]:
    """Engine on a temp-file database, so a second sqlite3 connection sees only committed data."""
    engine = create_engine(
        f"sqlite:///{tmp_path / 'bootstrap.db'}",
        connect_args={"check_same_thread": False},
    )
    Base.metadata.create_all(bind=engine)
    try:
        yield engine
    finally:
        engine.close_all()


def _committed_rows(engine: Engine) -> List[Dict[str, Any]]:
    """Reads users through a second, independent connection (committed state only)."""
    conn = sqlite3.connect(engine.url.replace("sqlite:///", ""))
    conn.row_factory = sqlite3.Row
    try:
        return [dict(row) for row in conn.execute("SELECT * FROM users ORDER BY id;")]
    finally:
        conn.close()


def test_backfill_does_nothing_when_env_unset(db_session: Session):
    assert backfill_admin_account(db_session.engine) == 0
    assert _rows(db_session) == []


@pytest.mark.parametrize(
    "name, value",
    [("ADMIN_USERNAME", ADMIN_NAME), ("ADMIN_PASSWORD", ADMIN_PASS)],
    ids=["password-unset", "username-unset"],
)
def test_backfill_does_nothing_when_only_one_var_is_set(
    db_session: Session,
    monkeypatch: pytest.MonkeyPatch,
    name: str,
    value: str,
):
    monkeypatch.setenv(name, value)
    assert backfill_admin_account(db_session.engine) == 0
    assert _rows(db_session) == []


@pytest.mark.parametrize(
    "username, password",
    [("   ", ADMIN_PASS), (ADMIN_NAME, ""), (ADMIN_NAME, " " * 10)],
    ids=["blank-username", "empty-password", "whitespace-password"],
)
def test_backfill_does_nothing_when_a_var_is_blank(
    db_session: Session,
    monkeypatch: pytest.MonkeyPatch,
    username: str,
    password: str,
):
    _set_env(monkeypatch, username, password)
    assert backfill_admin_account(db_session.engine) == 0
    assert _rows(db_session) == []


def test_backfill_creates_one_admin(
    client: TestClient,
    db_session: Session,
    monkeypatch: pytest.MonkeyPatch,
):
    _set_env(monkeypatch, f"  {ADMIN_NAME}  ")

    assert backfill_admin_account(db_session.engine) == 1

    rows = _rows(db_session)
    assert len(rows) == 1
    row = rows[0]
    assert row["id"].startswith("usr-") and len(row["id"]) == len("usr-") + 32
    assert row["username"] == ADMIN_NAME
    assert row["display_name"] == f"管理員 ({ADMIN_NAME})"
    assert row["role"] == "admin"
    assert row["is_linked"] == 1
    assert row["line_user_id"] is None
    assert row["student_id"] is None
    assert ADMIN_PASS not in row["password_hash"]
    assert verify_password(ADMIN_PASS, row["password_hash"]) is True

    resp = _login(client, ADMIN_NAME, ADMIN_PASS)
    assert resp.status_code == 200
    assert resp.json()["user"]["id"] == row["id"]
    assert resp.json()["user"]["role"] == "admin"


def test_backfill_is_idempotent(db_session: Session, monkeypatch: pytest.MonkeyPatch):
    _set_env(monkeypatch)
    assert backfill_admin_account(db_session.engine) == 1
    before = _rows(db_session)

    assert backfill_admin_account(db_session.engine) == 0
    assert backfill_admin_account(db_session.engine) == 0

    assert _rows(db_session) == before
    assert len(before) == 1


def test_changed_password_rotates_hash_and_old_password_stops_working(
    client: TestClient,
    db_session: Session,
    monkeypatch: pytest.MonkeyPatch,
):
    _set_env(monkeypatch)
    assert backfill_admin_account(db_session.engine) == 1
    assert _login(client, ADMIN_NAME, ADMIN_PASS).status_code == 200
    before = _rows(db_session)[0]

    # The login above loaded the admin into db_session; drop it so no stale copy is upserted later.
    db_session.rollback()
    _set_env(monkeypatch, password=ROTATED_PASS)
    assert backfill_admin_account(db_session.engine) == 1

    rows = _rows(db_session)
    assert len(rows) == 1
    assert rows[0]["id"] == before["id"]
    assert rows[0]["password_hash"] != before["password_hash"]
    assert _login(client, ADMIN_NAME, ADMIN_PASS).status_code == 401
    assert _login(client, ADMIN_NAME, ROTATED_PASS).status_code == 200


def test_short_password_is_skipped_with_warning(
    db_session: Session,
    monkeypatch: pytest.MonkeyPatch,
    capsys: pytest.CaptureFixture,
):
    short_password = "short-7"
    _set_env(monkeypatch, password=short_password)

    assert backfill_admin_account(db_session.engine) == 0

    assert _rows(db_session) == []
    output = capsys.readouterr().out
    assert "ADMIN_PASSWORD must be at least 8 characters" in output
    assert short_password not in output


def test_short_password_leaves_existing_account_unchanged(
    client: TestClient,
    db_session: Session,
    monkeypatch: pytest.MonkeyPatch,
):
    _set_env(monkeypatch)
    assert backfill_admin_account(db_session.engine) == 1
    before = _rows(db_session)

    _set_env(monkeypatch, password="short-7")
    assert backfill_admin_account(db_session.engine) == 0

    assert _rows(db_session) == before
    assert _login(client, ADMIN_NAME, ADMIN_PASS).status_code == 200


def test_eight_character_password_is_accepted(db_session: Session, monkeypatch: pytest.MonkeyPatch):
    _set_env(monkeypatch, password="exactly8")
    assert backfill_admin_account(db_session.engine) == 1


@pytest.mark.parametrize(
    "username, password",
    [("u" * 65, ADMIN_PASS), (ADMIN_NAME, "p" * 129)],
    ids=["username-65-chars", "password-129-chars"],
)
def test_values_longer_than_login_limits_are_skipped(
    db_session: Session,
    monkeypatch: pytest.MonkeyPatch,
    capsys: pytest.CaptureFixture,
    username: str,
    password: str,
):
    _set_env(monkeypatch, username, password)

    assert backfill_admin_account(db_session.engine) == 0

    assert _rows(db_session) == []
    output = capsys.readouterr().out
    assert "exceed the login limits" in output
    assert password not in output


def test_existing_non_admin_row_with_username_is_promoted(
    db_session: Session,
    monkeypatch: pytest.MonkeyPatch,
):
    _set_env(monkeypatch)
    assert backfill_admin_account(db_session.engine) == 1
    created = _rows(db_session)[0]
    conn = db_session.engine.get_connection()
    conn.execute("UPDATE users SET role = 'student', is_linked = 0 WHERE id = ?;", (created["id"],))
    conn.commit()

    assert backfill_admin_account(db_session.engine) == 1

    rows = _rows(db_session)
    assert len(rows) == 1
    assert rows[0]["id"] == created["id"]
    assert rows[0]["role"] == "admin"
    assert rows[0]["is_linked"] == 1
    assert rows[0]["password_hash"] == created["password_hash"]
    assert backfill_admin_account(db_session.engine) == 0


def test_renamed_admin_username_retires_old_login(
    client: TestClient,
    db_session: Session,
    monkeypatch: pytest.MonkeyPatch,
):
    _set_env(monkeypatch)
    assert backfill_admin_account(db_session.engine) == 1
    assert _login(client, ADMIN_NAME, ADMIN_PASS).status_code == 200

    db_session.rollback()
    _set_env(monkeypatch, username="boot-admin-renamed")
    assert backfill_admin_account(db_session.engine) == 2

    old_rows = _rows(db_session, f"username = '{ADMIN_NAME}'")
    assert len(old_rows) == 1
    assert old_rows[0]["password_hash"] is None
    assert len(_rows(db_session, "password_hash IS NOT NULL")) == 1
    assert _login(client, ADMIN_NAME, ADMIN_PASS).status_code == 401
    assert _login(client, "boot-admin-renamed", ADMIN_PASS).status_code == 200

    db_session.rollback()
    assert backfill_admin_account(db_session.engine) == 0


def test_promotion_and_rotation_are_committed(
    file_engine: Engine,
    monkeypatch: pytest.MonkeyPatch,
):
    _set_env(monkeypatch)
    assert backfill_admin_account(file_engine) == 1
    created = _committed_rows(file_engine)
    assert len(created) == 1

    conn = file_engine.get_connection()
    conn.execute("UPDATE users SET role = 'student', is_linked = 0;")
    conn.commit()
    assert backfill_admin_account(file_engine) == 1
    promoted = _committed_rows(file_engine)
    assert [(row["role"], row["is_linked"]) for row in promoted] == [("admin", 1)]
    assert promoted[0]["password_hash"] == created[0]["password_hash"]

    _set_env(monkeypatch, password=ROTATED_PASS)
    assert backfill_admin_account(file_engine) == 1
    rotated = _committed_rows(file_engine)
    assert len(rotated) == 1
    assert verify_password(ROTATED_PASS, rotated[0]["password_hash"]) is True
    assert verify_password(ADMIN_PASS, rotated[0]["password_hash"]) is False


def test_failed_rename_is_rolled_back(file_engine: Engine, monkeypatch: pytest.MonkeyPatch):
    _set_env(monkeypatch)
    assert backfill_admin_account(file_engine) == 1
    before = _committed_rows(file_engine)

    def _boom(password: str) -> str:
        raise RuntimeError("hashing unavailable")

    _set_env(monkeypatch, username="boot-admin-renamed")
    monkeypatch.setattr(password_service, "hash_password", _boom)
    with pytest.raises(RuntimeError, match="hashing unavailable"):
        backfill_admin_account(file_engine)
    assert _committed_rows(file_engine) == before

    # A later commit on the same engine must not flush the abandoned rename UPDATE.
    session = Session(file_engine)
    session.add(User(id="usr-unrelated", display_name="其他使用者", role="student", is_linked=0))
    session.commit()

    after = _committed_rows(file_engine)
    assert [row for row in after if row["id"] != "usr-unrelated"] == before
    assert verify_password(ADMIN_PASS, after[0]["password_hash"]) is True
    assert [row["username"] for row in after] == [ADMIN_NAME, None]


def test_login_and_backfill_pick_the_same_row_for_a_shared_username(
    client: TestClient,
    db_session: Session,
    monkeypatch: pytest.MonkeyPatch,
):
    # Cannot happen through the backfill (the only writer of username); injected here on purpose.
    # The higher id is inserted first, so an unordered SELECT would return it.
    for user_id, password in (("usr-dup-b", "dup-password-b"), ("usr-dup-a", "dup-password-a")):
        db_session.add(User(
            id=user_id,
            display_name=user_id,
            role="admin",
            is_linked=1,
            username=ADMIN_NAME,
            password_hash=hash_password(password),
        ))
        db_session.commit()
    db_session.rollback()

    resp = _login(client, ADMIN_NAME, "dup-password-a")
    assert resp.status_code == 200
    assert resp.json()["user"]["id"] == "usr-dup-a"
    assert _login(client, ADMIN_NAME, "dup-password-b").status_code == 401

    db_session.rollback()
    _set_env(monkeypatch, password=ROTATED_PASS)
    assert backfill_admin_account(db_session.engine) == 1

    rows = {row["id"]: row for row in _rows(db_session)}
    assert verify_password(ROTATED_PASS, rows["usr-dup-a"]["password_hash"]) is True
    assert verify_password("dup-password-b", rows["usr-dup-b"]["password_hash"]) is True
    resp = _login(client, ADMIN_NAME, ROTATED_PASS)
    assert resp.status_code == 200
    assert resp.json()["user"]["id"] == "usr-dup-a"
    assert _login(client, ADMIN_NAME, "dup-password-a").status_code == 401


def test_unsetting_env_leaves_existing_account_working(
    client: TestClient,
    db_session: Session,
    monkeypatch: pytest.MonkeyPatch,
):
    _set_env(monkeypatch)
    assert backfill_admin_account(db_session.engine) == 1
    before = _rows(db_session)

    monkeypatch.delenv("ADMIN_USERNAME")
    monkeypatch.delenv("ADMIN_PASSWORD")
    assert backfill_admin_account(db_session.engine) == 0

    assert _rows(db_session) == before
    assert _login(client, ADMIN_NAME, ADMIN_PASS).status_code == 200


def test_seed_after_backfill_keeps_bootstrap_admin_login(
    client: TestClient,
    db_session: Session,
    monkeypatch: pytest.MonkeyPatch,
):
    _set_env(monkeypatch)
    assert backfill_admin_account(db_session.engine) == 1
    before = _rows(db_session, "username IS NOT NULL")

    # db_session has not loaded the bootstrap admin, so the seed commit cannot upsert a stale copy.
    seed_mock_data(db_session)
    seed_mock_data(db_session)

    assert _rows(db_session, "username IS NOT NULL") == before
    assert len(_rows(db_session, "id = 'usr-admin'")) == 1
    resp = _login(client, ADMIN_NAME, ADMIN_PASS)
    assert resp.status_code == 200
    assert resp.json()["user"]["id"] == before[0]["id"]
    assert backfill_admin_account(db_session.engine) == 0


def test_backfill_leaves_other_users_untouched(
    db_session: Session,
    monkeypatch: pytest.MonkeyPatch,
):
    seed_mock_data(db_session)
    db_session.rollback()
    before = _rows(db_session)
    assert len(before) == 4

    _set_env(monkeypatch)
    assert backfill_admin_account(db_session.engine) == 1

    assert _rows(db_session, "username IS NULL") == before
    assert len(_rows(db_session)) == 5


def test_init_db_runs_admin_backfill_in_production(
    db_session: Session,
    monkeypatch: pytest.MonkeyPatch,
):
    monkeypatch.setattr(database, "engine", db_session.engine)
    monkeypatch.setenv("ENVIRONMENT", "production")
    _set_env(monkeypatch)

    database.init_db()

    rows = _rows(db_session)
    assert [row["username"] for row in rows] == [ADMIN_NAME]
    assert rows[0]["role"] == "admin"


def test_backfill_works_on_legacy_users_table_after_auto_migration(monkeypatch: pytest.MonkeyPatch):
    legacy_engine = create_engine("sqlite:///:memory:", connect_args={"check_same_thread": False})
    try:
        conn = legacy_engine.get_connection()
        conn.execute(
            "CREATE TABLE users (id TEXT PRIMARY KEY, line_user_id TEXT UNIQUE, "
            "display_name TEXT NOT NULL, avatar_url TEXT, role TEXT NOT NULL DEFAULT 'student', "
            "is_linked INTEGER NOT NULL DEFAULT 0, student_id TEXT UNIQUE, "
            "created_at TEXT NOT NULL, updated_at TEXT NOT NULL);"
        )
        conn.execute(
            "INSERT INTO users "
            "(id, line_user_id, display_name, role, is_linked, created_at, updated_at) VALUES "
            "('usr-legacy', 'U_legacy', '舊帳號', 'teacher', 1, '2026-01-01', '2026-01-01');"
        )
        conn.commit()

        Base.metadata.create_all(bind=legacy_engine)
        _set_env(monkeypatch)
        assert backfill_admin_account(legacy_engine) == 1

        cur = conn.cursor()
        cur.execute("SELECT * FROM users ORDER BY username IS NULL, id;")
        admin, legacy = [dict(row) for row in cur.fetchall()]
        assert admin["username"] == ADMIN_NAME
        assert verify_password(ADMIN_PASS, admin["password_hash"]) is True
        assert legacy["id"] == "usr-legacy"
        assert legacy["role"] == "teacher"
        assert legacy["username"] is None
        assert legacy["password_hash"] is None
    finally:
        legacy_engine.close_all()
