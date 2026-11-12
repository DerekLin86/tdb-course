"""apps/api/tests/test_auth.py
Integration tests for Authentication API endpoints: LINE URL, OAuth callback, Dev-login, and /me.
"""
import pytest
from fastapi import HTTPException
from fastapi.testclient import TestClient

from database import Session
from models.user import User
from seed import seed_mock_data
from services.auth_service import AuthService


def test_line_auth_url(client: TestClient):
    """Verify LINE OAuth URL generation."""
    response = client.get("/api/v1/auth/line-url?redirect_uri=http://localhost:4200/callback")
    assert response.status_code == 200
    data = response.json()
    assert "authUrl" in data
    assert "state" in data
    assert "access.line.me/oauth2/v2.1/authorize" in data["authUrl"]
    assert "client_id=" in data["authUrl"]


def test_line_callback_simulated(client: TestClient, db_session: Session):
    """Verify LINE callback exchange and user creation in development/mock mode."""
    payload = {
        "code": "mock-callback-test-code",
        "state": "test-state",
        "redirectUri": "http://localhost:4200/callback",
    }
    response = client.post("/api/v1/auth/callback", json=payload)
    assert response.status_code == 200
    data = response.json()
    assert "accessToken" in data
    assert data["tokenType"] == "bearer"
    user_data = data["user"]
    assert user_data["lineUserId"] == "U_mock-callback-test-code"
    assert user_data["role"] == "student"


def test_dev_login_admin_and_teacher(client: TestClient, db_session: Session):
    """Verify dev role switcher for admin and teacher."""
    seed_mock_data(db_session)

    # Admin dev login
    resp_admin = client.post("/api/v1/auth/dev-login", json={"role": "admin"})
    assert resp_admin.status_code == 200
    data_admin = resp_admin.json()
    assert data_admin["user"]["role"] == "admin"
    assert data_admin["user"]["isLinked"] is True

    # Teacher dev login
    resp_teacher = client.post("/api/v1/auth/dev-login", json={"role": "teacher"})
    assert resp_teacher.status_code == 200
    data_teacher = resp_teacher.json()
    assert data_teacher["user"]["role"] == "teacher"
    assert data_teacher["user"]["isLinked"] is True


def test_dev_login_student_linked_and_unlinked(client: TestClient, db_session: Session):
    """Verify dev role switcher for linked and unlinked students."""
    seed_mock_data(db_session)

    # Student linked
    resp_linked = client.post("/api/v1/auth/dev-login", json={"role": "student", "isLinked": True})
    assert resp_linked.status_code == 200
    data_linked = resp_linked.json()
    assert data_linked["user"]["role"] == "student"
    assert data_linked["user"]["isLinked"] is True
    assert data_linked["user"]["studentId"] == "stu-1"

    # Student pending approval (unlinked)
    resp_unlinked = client.post("/api/v1/auth/dev-login", json={"role": "student", "isLinked": False})
    assert resp_unlinked.status_code == 200
    data_unlinked = resp_unlinked.json()
    assert data_unlinked["user"]["role"] == "student"
    assert data_unlinked["user"]["isLinked"] is False
    assert data_unlinked["user"]["studentId"] is None


def test_get_me_endpoint(client: TestClient, db_session: Session):
    """Verify /me endpoint with valid token."""
    seed_mock_data(db_session)

    resp_login = client.post("/api/v1/auth/dev-login", json={"role": "admin"})
    token = resp_login.json()["accessToken"]

    # Valid token
    resp_me = client.get("/api/v1/auth/me", headers={"Authorization": f"Bearer {token}"})
    assert resp_me.status_code == 200
    data = resp_me.json()
    assert data["role"] == "admin"
    assert data["displayName"] == "系統管理員"


def test_get_me_unauthorized(client: TestClient):
    """Verify /me endpoint rejects unauthenticated or invalid tokens."""
    # No header
    resp_none = client.get("/api/v1/auth/me")
    assert resp_none.status_code == 401

    # Malformed token
    resp_invalid = client.get("/api/v1/auth/me", headers={"Authorization": "Bearer bad.token.value"})
    assert resp_invalid.status_code == 401


def test_dev_login_blocked_in_production(client: TestClient, monkeypatch: pytest.MonkeyPatch):
    """Verify that /dev-login returns 403 Forbidden in production environment."""
    monkeypatch.setenv("ENVIRONMENT", "production")
    response = client.post("/api/v1/auth/dev-login", json={"role": "admin"})
    assert response.status_code == 403
    assert "正式環境" in response.json()["detail"] or "production" in response.json()["detail"].lower()


def test_exchange_line_code_blocks_mock_in_production(monkeypatch: pytest.MonkeyPatch):
    """Verify that exchange_line_code raises 400 when mock code is passed in production."""
    monkeypatch.setenv("ENVIRONMENT", "production")
    with pytest.raises(HTTPException) as exc_info:
        AuthService.exchange_line_code("mock-test-code", "http://localhost:4200/callback")
    assert exc_info.value.status_code == 400

