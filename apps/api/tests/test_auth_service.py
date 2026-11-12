"""apps/api/tests/test_auth_service.py
Unit tests for User model, Pydantic schemas, and AuthService.
"""
from datetime import timedelta
import time
import pytest
from fastapi import HTTPException

from database import Session
from models.user import User
from models.student import Student
from schemas.user import (
    UserBase,
    UserResponse,
    UserUpdateRole,
    UserBindStudent,
    AuthTokenResponse,
    DevLoginRequest,
)
from services.auth_service import (
    AuthService,
    require_admin,
    require_teacher_or_admin,
    require_linked_user,
)


def test_user_orm_and_seed_association(db_session: Session):
    """Verify User ORM creation and relationship with Student."""
    student = Student(
        id="stu-test-auth",
        name="Auth Test Student",
        phone="0900-111-222",
        registered_at="2026-01-01",
    )
    db_session.add(student)
    db_session.commit()

    user = User(
        id="usr-test-1",
        line_user_id="U_test_line_id",
        display_name="Test User",
        avatar_url="https://example.com/avatar.png",
        role="student",
        is_linked=1,
        student_id="stu-test-auth",
    )
    db_session.add(user)
    db_session.commit()

    fetched_user = db_session.query(User).filter(User.id == "usr-test-1").first()
    assert fetched_user is not None
    assert fetched_user.line_user_id == "U_test_line_id"
    assert fetched_user.role == "student"
    assert fetched_user.is_linked == 1
    assert fetched_user.student_id == "stu-test-auth"


def test_auth_service_create_and_decode_token():
    """Verify pure stdlib HS256 JWT creation and validation."""
    user = User(
        id="usr-test-jwt",
        line_user_id="U_jwt_test",
        display_name="JWT Tester",
        role="teacher",
        is_linked=1,
        student_id=None,
    )

    token = AuthService.create_access_token(user, expires_delta=timedelta(minutes=30))
    assert isinstance(token, str)
    assert len(token.split(".")) == 3

    payload = AuthService.decode_access_token(token)
    assert payload["sub"] == "usr-test-jwt"
    assert payload["role"] == "teacher"
    assert payload["is_linked"] is True
    assert payload["display_name"] == "JWT Tester"
    assert payload["exp"] > time.time()


def test_auth_service_expired_token():
    """Verify expired token rejection with 401 HTTPException."""
    user = User(
        id="usr-test-exp",
        line_user_id="U_exp_test",
        display_name="Exp Tester",
        role="student",
        is_linked=0,
    )

    token = AuthService.create_access_token(user, expires_delta=timedelta(seconds=-10))
    with pytest.raises(HTTPException) as exc_info:
        AuthService.decode_access_token(token)
    assert exc_info.value.status_code == 401
    assert "憑證已過期" in exc_info.value.detail


def test_auth_service_tampered_token():
    """Verify tampered token rejection."""
    user = User(
        id="usr-test-tamper",
        line_user_id="U_tamper",
        display_name="Tamper Tester",
        role="student",
        is_linked=0,
    )

    token = AuthService.create_access_token(user)
    parts = token.split(".")
    tampered_token = f"{parts[0]}.{parts[1]}wrong.{parts[2]}"

    with pytest.raises(HTTPException) as exc_info:
        AuthService.decode_access_token(tampered_token)
    assert exc_info.value.status_code == 401


def test_rbac_dependencies():
    """Verify role dependency checks."""
    admin_user = User(id="u1", display_name="Admin", role="admin", is_linked=1)
    teacher_user = User(id="u2", display_name="Teacher", role="teacher", is_linked=1)
    linked_student = User(id="u3", display_name="Student", role="student", is_linked=1, student_id="stu-1")
    unlinked_student = User(id="u4", display_name="Pending", role="student", is_linked=0, student_id=None)

    # Admin requirement
    assert require_admin(admin_user) == admin_user
    with pytest.raises(HTTPException) as exc_info:
        require_admin(teacher_user)
    assert exc_info.value.status_code == 403

    # Teacher or Admin requirement
    assert require_teacher_or_admin(admin_user) == admin_user
    assert require_teacher_or_admin(teacher_user) == teacher_user
    with pytest.raises(HTTPException) as exc_info:
        require_teacher_or_admin(linked_student)
    assert exc_info.value.status_code == 403

    # Linked user requirement
    assert require_linked_user(admin_user) == admin_user
    assert require_linked_user(teacher_user) == teacher_user
    assert require_linked_user(linked_student) == linked_student
    with pytest.raises(HTTPException) as exc_info:
        require_linked_user(unlinked_student)
    assert exc_info.value.status_code == 403


def test_user_schemas():
    """Verify Pydantic schema validation and alias behavior."""
    schema = UserResponse(
        id="usr-1",
        line_user_id="U12345",
        display_name="王小美",
        role="student",
        is_linked=1,  # Coerced to bool
        student_id="stu-1",
        student_name="王小美",
    )
    dumped = schema.model_dump(by_alias=True)
    assert dumped["id"] == "usr-1"
    assert dumped["isLinked"] is True
    assert dumped["lineUserId"] == "U12345"
    assert dumped["studentName"] == "王小美"

    dev_req = DevLoginRequest(role="teacher")
    assert dev_req.role == "teacher"
    assert dev_req.is_linked is None

    bind_req = UserBindStudent(student_id="stu-1")
    assert bind_req.student_id == "stu-1"

    role_req = UserUpdateRole(role="admin")
    assert role_req.role == "admin"
