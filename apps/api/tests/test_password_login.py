"""apps/api/tests/test_password_login.py
Password login: PBKDF2 password service, POST /auth/login, and the production JWT secret check.
All credentials and secrets below are throwaway test values.
"""
import base64
from typing import Any, Optional

import pytest
from fastapi.testclient import TestClient

from database import Session, is_production
from main import app
from models.user import User
from services import auth_service, password_service
from services.auth_service import AuthService, assert_production_config
from services.password_service import DUMMY_PASSWORD_HASH, hash_password, verify_password

LOGIN_URL = "/api/v1/auth/login"
GENERIC_DETAIL = "帳號或密碼錯誤"
TEST_USERNAME = "test-admin"
TEST_PASSWORD = "test-password-123"
SHIPPED_ITERATIONS = password_service.PBKDF2_ITERATIONS
FAST_ITERATIONS = 1_000


@pytest.fixture(autouse=True)
def _fast_pbkdf2(monkeypatch: pytest.MonkeyPatch) -> None:
    """Hashes created by tests use a small iteration count to keep the suite fast."""
    monkeypatch.setattr(password_service, "PBKDF2_ITERATIONS", FAST_ITERATIONS)


def _add_user(
    db_session: Session,
    username: Optional[str] = TEST_USERNAME,
    password: Optional[str] = TEST_PASSWORD,
    role: str = "admin",
    user_id: str = "usr-password-test",
) -> User:
    user = User(
        id=user_id,
        display_name="測試管理員",
        role=role,
        is_linked=1,
        username=username,
        password_hash=hash_password(password) if password is not None else None,
    )
    db_session.add(user)
    db_session.commit()
    return user


def _login(client: TestClient, username: Any = TEST_USERNAME, password: Any = TEST_PASSWORD):
    return client.post(LOGIN_URL, json={"username": username, "password": password})


def _all_keys(value: Any) -> set:
    if isinstance(value, dict):
        keys = set(value.keys())
        for nested in value.values():
            keys |= _all_keys(nested)
        return keys
    if isinstance(value, list):
        keys = set()
        for nested in value:
            keys |= _all_keys(nested)
        return keys
    return set()


# ---------- password_service ----------

def test_hash_and_verify_round_trip():
    encoded = hash_password(TEST_PASSWORD)
    algorithm, iterations, salt_b64, hash_b64 = encoded.split("$")
    assert algorithm == "pbkdf2_sha256"
    assert iterations == str(FAST_ITERATIONS)
    assert salt_b64 and hash_b64
    assert TEST_PASSWORD not in encoded
    assert verify_password(TEST_PASSWORD, encoded) is True


def test_verify_rejects_wrong_password():
    encoded = hash_password(TEST_PASSWORD)
    assert verify_password("wrong-password-123", encoded) is False
    assert verify_password(TEST_PASSWORD + " ", encoded) is False
    assert verify_password("", encoded) is False


@pytest.mark.parametrize(
    "encoded",
    [
        None,
        "",
        "not-a-hash",
        TEST_PASSWORD,
        "pbkdf2_sha256$1000$only-three-fields",
        "md5$1000$c2FsdHNhbHQ=$aGFzaGhhc2g=",
        "pbkdf2_sha256$abc$c2FsdHNhbHQ=$aGFzaGhhc2g=",
        "pbkdf2_sha256$0$c2FsdHNhbHQ=$aGFzaGhhc2g=",
        "pbkdf2_sha256$-5$c2FsdHNhbHQ=$aGFzaGhhc2g=",
        "pbkdf2_sha256$99999999999$c2FsdHNhbHQ=$aGFzaGhhc2g=",
        "pbkdf2_sha256$1000$!!not-base64!!$aGFzaGhhc2g=",
        "pbkdf2_sha256$1000$c2FsdHNhbHQ=$!!not-base64!!",
        "pbkdf2_sha256$1000$c2FsdHNhbHQ=$aGFzaGhhc2g=",
        "pbkdf2_sha256$1000$$",
        "pbkdf2_sha256$1000$c2FsdHNhbHQ=$aGFzaGhhc2g=$extra",
    ],
)
def test_verify_returns_false_for_none_or_malformed_hash(encoded):
    assert verify_password(TEST_PASSWORD, encoded) is False


def test_verify_returns_false_for_non_string_password():
    encoded = hash_password(TEST_PASSWORD)
    assert verify_password(None, encoded) is False  # type: ignore[arg-type]
    assert verify_password(12345678, encoded) is False  # type: ignore[arg-type]


def test_two_hashes_of_same_password_differ():
    first = hash_password(TEST_PASSWORD)
    second = hash_password(TEST_PASSWORD)
    assert first != second
    assert first.split("$")[2] != second.split("$")[2]
    assert verify_password(TEST_PASSWORD, first) is True
    assert verify_password(TEST_PASSWORD, second) is True


def test_verify_reads_iteration_count_from_encoded_hash(monkeypatch: pytest.MonkeyPatch):
    encoded = hash_password(TEST_PASSWORD)
    monkeypatch.setattr(password_service, "PBKDF2_ITERATIONS", FAST_ITERATIONS * 2)
    assert verify_password(TEST_PASSWORD, encoded) is True
    assert hash_password(TEST_PASSWORD).split("$")[1] == str(FAST_ITERATIONS * 2)


def test_shipped_iteration_count_and_dummy_hash():
    assert SHIPPED_ITERATIONS == 600_000
    algorithm, iterations, salt_b64, digest_b64 = DUMMY_PASSWORD_HASH.split("$")
    assert algorithm == "pbkdf2_sha256"
    assert iterations == str(SHIPPED_ITERATIONS)
    assert len(base64.b64decode(salt_b64, validate=True)) == password_service.SALT_BYTES == 16
    assert len(base64.b64decode(digest_b64, validate=True)) == password_service.HASH_BYTES == 32
    assert verify_password(TEST_PASSWORD, DUMMY_PASSWORD_HASH) is False


# ---------- POST /auth/login ----------

def test_login_success_returns_token_and_admin_user(client: TestClient, db_session: Session):
    user = _add_user(db_session)

    resp = _login(client)

    assert resp.status_code == 200
    data = resp.json()
    assert data["tokenType"] == "bearer"
    assert data["user"]["id"] == user.id
    assert data["user"]["role"] == "admin"
    assert data["user"]["isLinked"] is True
    assert AuthService.decode_access_token(data["accessToken"])["sub"] == user.id

    resp_me = client.get(
        "/api/v1/auth/me",
        headers={"Authorization": f"Bearer {data['accessToken']}"},
    )
    assert resp_me.status_code == 200
    assert resp_me.json()["id"] == user.id


def test_login_returns_the_account_whose_username_was_submitted(
    client: TestClient,
    db_session: Session,
):
    db_session.add(User(
        id="usr-a-line-only",
        line_user_id="U_line_only_admin",
        display_name="LINE 管理員",
        role="admin",
        is_linked=1,
    ))
    db_session.commit()
    accounts = {
        "usr-b-password": ("second-admin", "second-password-1"),
        "usr-c-password": ("third-admin", "third-password-1"),
    }
    for user_id, (username, password) in accounts.items():
        _add_user(db_session, username=username, password=password, user_id=user_id)

    for user_id, (username, password) in accounts.items():
        resp = _login(client, username=username, password=password)
        assert resp.status_code == 200
        data = resp.json()
        assert data["user"]["id"] == user_id
        assert AuthService.decode_access_token(data["accessToken"])["sub"] == user_id

    assert _login(client, username="second-admin", password="third-password-1").status_code == 401
    resp = _login(client, username="U_line_only_admin", password="second-password-1")
    assert resp.status_code == 401


def test_login_is_also_mounted_under_api_prefix(client: TestClient, db_session: Session):
    _add_user(db_session)
    resp = client.post(
        "/api/auth/login",
        json={"username": TEST_USERNAME, "password": TEST_PASSWORD},
    )
    assert resp.status_code == 200


def test_login_strips_username_but_not_password(client: TestClient, db_session: Session):
    _add_user(db_session)
    assert _login(client, username=f"  {TEST_USERNAME}  ").status_code == 200
    assert _login(client, password=f"{TEST_PASSWORD} ").status_code == 401


def test_login_wrong_password_returns_generic_401(client: TestClient, db_session: Session):
    _add_user(db_session)
    resp = _login(client, password="wrong-password-123")
    assert resp.status_code == 401
    assert resp.json() == {"detail": GENERIC_DETAIL}


def test_login_unknown_username_returns_generic_401(client: TestClient, db_session: Session):
    _add_user(db_session)
    resp = _login(client, username="no-such-user")
    assert resp.status_code == 401
    assert resp.json() == {"detail": GENERIC_DETAIL}


def test_login_user_without_password_hash_returns_generic_401(
    client: TestClient,
    db_session: Session,
):
    _add_user(db_session, password=None)
    resp = _login(client)
    assert resp.status_code == 401
    assert resp.json() == {"detail": GENERIC_DETAIL}


def test_login_does_not_match_users_without_username(client: TestClient, db_session: Session):
    _add_user(db_session, username=None)
    resp = _login(client, username="None")
    assert resp.status_code == 401
    assert resp.json() == {"detail": GENERIC_DETAIL}


def test_login_works_in_production(
    client: TestClient,
    db_session: Session,
    monkeypatch: pytest.MonkeyPatch,
):
    _add_user(db_session)
    monkeypatch.setenv("ENVIRONMENT", "production")
    resp = _login(client)
    assert resp.status_code == 200
    assert resp.json()["user"]["role"] == "admin"


def test_login_response_never_exposes_credentials(client: TestClient, db_session: Session):
    user = _add_user(db_session)

    resp = _login(client)

    assert resp.status_code == 200
    forbidden = {"passwordHash", "password_hash", "username", "password"}
    assert _all_keys(resp.json()).isdisjoint(forbidden)
    assert user.password_hash not in resp.text

    token = resp.json()["accessToken"]
    assert set(AuthService.decode_access_token(token)).isdisjoint(forbidden)
    headers = {"Authorization": f"Bearer {token}"}
    resp_me = client.get("/api/v1/auth/me", headers=headers)
    assert _all_keys(resp_me.json()).isdisjoint(forbidden)
    resp_users = client.get("/api/v1/users", headers=headers)
    assert resp_users.status_code == 200
    assert _all_keys(resp_users.json()).isdisjoint(forbidden)
    assert user.password_hash not in resp_users.text


@pytest.mark.parametrize(
    "body",
    [
        {"username": None, "password": TEST_PASSWORD},
        {"username": "   ", "password": TEST_PASSWORD},
        {"username": "", "password": TEST_PASSWORD},
        {"username": "u" * 65, "password": TEST_PASSWORD},
        {"password": TEST_PASSWORD},
        {"username": TEST_USERNAME, "password": None},
        {"username": TEST_USERNAME, "password": ""},
        {"username": TEST_USERNAME, "password": "p" * 129},
        {"username": TEST_USERNAME},
    ],
    ids=[
        "username-null",
        "username-whitespace",
        "username-empty",
        "username-65-chars",
        "username-missing",
        "password-null",
        "password-empty",
        "password-129-chars",
        "password-missing",
    ],
)
def test_login_validation_returns_422(client: TestClient, db_session: Session, body):
    _add_user(db_session)
    resp = client.post(LOGIN_URL, json=body)
    assert resp.status_code == 422


def test_login_accepts_maximum_lengths(client: TestClient, db_session: Session):
    resp = _login(client, username="u" * 64, password="p" * 128)
    assert resp.status_code == 401
    assert resp.json() == {"detail": GENERIC_DETAIL}


# ---------- production JWT secret check ----------

def test_production_config_rejects_default_secret(monkeypatch: pytest.MonkeyPatch):
    monkeypatch.setenv("ENVIRONMENT", "production")
    monkeypatch.setattr(auth_service, "JWT_SECRET", auth_service.DEFAULT_JWT_SECRET)
    with pytest.raises(RuntimeError) as exc_info:
        assert_production_config()
    assert auth_service.DEFAULT_JWT_SECRET not in str(exc_info.value)


def test_production_config_rejects_31_char_secret(monkeypatch: pytest.MonkeyPatch):
    short_secret = "s" * 31
    monkeypatch.setenv("ENVIRONMENT", "production")
    monkeypatch.setattr(auth_service, "JWT_SECRET", short_secret)
    with pytest.raises(RuntimeError) as exc_info:
        assert_production_config()
    assert short_secret not in str(exc_info.value)


def test_production_config_rejects_empty_secret(monkeypatch: pytest.MonkeyPatch):
    monkeypatch.setenv("ENVIRONMENT", "production")
    monkeypatch.setattr(auth_service, "JWT_SECRET", "")
    with pytest.raises(RuntimeError):
        assert_production_config()


@pytest.mark.parametrize(
    "secret",
    ["s" * 31 + " ", " " * 16 + "s" * 16, auth_service.DEFAULT_JWT_SECRET + "  ", " " * 40],
    ids=["31-plus-space", "padded-16", "default-plus-spaces", "only-spaces"],
)
def test_production_config_ignores_surrounding_whitespace(
    monkeypatch: pytest.MonkeyPatch,
    secret: str,
):
    monkeypatch.setenv("ENVIRONMENT", "production")
    monkeypatch.setattr(auth_service, "JWT_SECRET", secret)
    with pytest.raises(RuntimeError):
        assert_production_config()


def test_production_config_accepts_padded_32_char_secret(monkeypatch: pytest.MonkeyPatch):
    monkeypatch.setenv("ENVIRONMENT", "production")
    monkeypatch.setattr(auth_service, "JWT_SECRET", " " + "s" * 32 + " ")
    assert_production_config()


@pytest.mark.parametrize("value", ["production ", " Production\n", "\tPRODUCTION"])
def test_environment_with_surrounding_whitespace_is_production(
    monkeypatch: pytest.MonkeyPatch,
    value: str,
):
    monkeypatch.setenv("ENVIRONMENT", value)
    monkeypatch.setattr(auth_service, "JWT_SECRET", auth_service.DEFAULT_JWT_SECRET)
    assert is_production() is True
    with pytest.raises(RuntimeError):
        assert_production_config()


def test_production_config_accepts_32_char_secret(monkeypatch: pytest.MonkeyPatch):
    monkeypatch.setenv("ENVIRONMENT", "production")
    monkeypatch.setattr(auth_service, "JWT_SECRET", "s" * 32)
    assert_production_config()


def test_development_config_accepts_default_secret(monkeypatch: pytest.MonkeyPatch):
    monkeypatch.setenv("ENVIRONMENT", "development")
    monkeypatch.setattr(auth_service, "JWT_SECRET", auth_service.DEFAULT_JWT_SECRET)
    assert_production_config()


def test_app_refuses_to_start_in_production_with_default_secret(monkeypatch: pytest.MonkeyPatch):
    monkeypatch.setenv("ENVIRONMENT", "production")
    monkeypatch.setattr(auth_service, "JWT_SECRET", auth_service.DEFAULT_JWT_SECRET)
    with pytest.raises(RuntimeError):
        with TestClient(app):
            pass
