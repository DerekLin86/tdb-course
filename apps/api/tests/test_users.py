"""apps/api/tests/test_users.py
Integration tests for User Management API endpoints: List, Pending Filter, Role Updates, and Account Binding.
"""
import pytest
from fastapi.testclient import TestClient

from database import Session
from models.user import User
from seed import seed_mock_data
from services.auth_service import AuthService


@pytest.fixture
def admin_headers(client: TestClient, db_session: Session):
    seed_mock_data(db_session)
    resp = client.post("/api/v1/auth/dev-login", json={"role": "admin"})
    token = resp.json()["accessToken"]
    return {"Authorization": f"Bearer {token}"}


@pytest.fixture
def teacher_headers(client: TestClient, db_session: Session):
    seed_mock_data(db_session)
    resp = client.post("/api/v1/auth/dev-login", json={"role": "teacher"})
    token = resp.json()["accessToken"]
    return {"Authorization": f"Bearer {token}"}


@pytest.fixture
def student_headers(client: TestClient, db_session: Session):
    seed_mock_data(db_session)
    resp = client.post("/api/v1/auth/dev-login", json={"role": "student", "isLinked": True})
    token = resp.json()["accessToken"]
    return {"Authorization": f"Bearer {token}"}


def test_get_users_admin_access(client: TestClient, admin_headers: dict):
    """Verify admin can list users and data is properly serialized."""
    response = client.get("/api/v1/users", headers=admin_headers)
    assert response.status_code == 200
    users = response.json()
    assert len(users) >= 4
    roles = {u["role"] for u in users}
    assert "admin" in roles
    assert "teacher" in roles
    assert "student" in roles


def test_get_users_pending_filter(client: TestClient, admin_headers: dict):
    """Verify is_linked filter for pending unlinked user accounts."""
    response = client.get("/api/v1/users?is_linked=false", headers=admin_headers)
    assert response.status_code == 200
    users = response.json()
    assert len(users) >= 1
    for u in users:
        assert u["isLinked"] is False
        assert u["studentId"] is None


def test_get_users_forbidden_for_non_admin(
    client: TestClient,
    teacher_headers: dict,
    student_headers: dict,
):
    """Verify non-admin users receive 403 Forbidden."""
    # Teacher access
    resp_teacher = client.get("/api/v1/users", headers=teacher_headers)
    assert resp_teacher.status_code == 403

    # Student access
    resp_student = client.get("/api/v1/users", headers=student_headers)
    assert resp_student.status_code == 403

    # Anonymous access
    resp_anon = client.get("/api/v1/users")
    assert resp_anon.status_code == 401


def test_update_user_role(client: TestClient, admin_headers: dict):
    """Verify admin can update a user's role."""
    # Elevate pending student to teacher
    response = client.put(
        "/api/v1/users/usr-student-pending/role",
        json={"role": "teacher"},
        headers=admin_headers,
    )
    assert response.status_code == 200
    assert response.json()["role"] == "teacher"


def test_prevent_admin_self_demotion(client: TestClient, admin_headers: dict):
    """Verify admin cannot accidentally demote their own account."""
    response = client.put(
        "/api/v1/users/usr-admin/role",
        json={"role": "student"},
        headers=admin_headers,
    )
    assert response.status_code == 400
    assert "無法變更自己的管理員權限" in response.json()["detail"]


def test_bind_and_unbind_student(client: TestClient, admin_headers: dict):
    """Verify admin can bind a pending user to a student profile and unbind."""
    # Bind to stu-2 (王美玲)
    resp_bind = client.post(
        "/api/v1/users/usr-student-pending/bind-student",
        json={"studentId": "stu-2"},
        headers=admin_headers,
    )
    assert resp_bind.status_code == 200
    data_bind = resp_bind.json()
    assert data_bind["isLinked"] is True
    assert data_bind["studentId"] == "stu-2"
    assert data_bind["studentName"] == "王美玲"

    # Unbind
    resp_unbind = client.post(
        "/api/v1/users/usr-student-pending/unbind-student",
        headers=admin_headers,
    )
    assert resp_unbind.status_code == 200
    data_unbind = resp_unbind.json()
    assert data_unbind["isLinked"] is False
    assert data_unbind["studentId"] is None


def test_bind_student_not_found(client: TestClient, admin_headers: dict):
    """Verify 404 when binding to a non-existent student."""
    response = client.post(
        "/api/v1/users/usr-student-pending/bind-student",
        json={"studentId": "stu-nonexistent"},
        headers=admin_headers,
    )
    assert response.status_code == 404


def test_bind_student_already_bound(client: TestClient, admin_headers: dict):
    """Verify 400 when attempting to bind a student already linked to another account."""
    # stu-1 is already linked to usr-student-linked
    response = client.post(
        "/api/v1/users/usr-student-pending/bind-student",
        json={"studentId": "stu-1"},
        headers=admin_headers,
    )
    assert response.status_code == 400
    assert "已綁定至使用者" in response.json()["detail"]
