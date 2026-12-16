"""apps/api/tests/test_pricing_backfill.py
Tests for the one-shot pricing defaults backfill (venue 1000, fee 600, teacher income 2500).
"""
from typing import Any, Dict, Generator

import pytest

import database
from database import Base, Engine, backfill_pricing_defaults, create_engine, sessionmaker
from models.course import Course
from models.session import ClassSession
from models.student import Student


@pytest.fixture
def pricing_engine() -> Generator[Engine, None, None]:
    """Fresh in-memory engine per test so PRAGMA user_version always starts at 0."""
    eng = create_engine("sqlite:///:memory:", connect_args={"check_same_thread": False})
    Base.metadata.create_all(bind=eng)
    try:
        yield eng
    finally:
        eng.close_all()


def _add_session(
    eng: Engine,
    session_id: str,
    status: str = "scheduled",
    venue_cost: int = 2000,
    fee_per_student: int = 500,
    teacher_fee: int = 1200,
) -> None:
    db = sessionmaker(bind=eng)()
    db.add(
        ClassSession(
            id=session_id,
            date="2026-09-19",
            day_of_week="週六",
            start_time="14:00",
            end_time="15:30",
            title="成人優雅芭蕾美姿體雕班",
            venue_name="敦南日光舞蹈排練室 A 廳",
            venue_cost=venue_cost,
            fee_per_student=fee_per_student,
            teacher_fee=teacher_fee,
            max_capacity=10,
            min_threshold=4,
            status=status,
        )
    )
    db.commit()
    db.close()


def _add_course(
    eng: Engine,
    course_id: str,
    status: str = "active",
    title: str = "成人芭蕾期班",
    venue_cost: int = 2000,
    fee_per_student: int = 500,
    teacher_fee: int = 1200,
) -> None:
    db = sessionmaker(bind=eng)()
    db.add(
        Course(
            id=course_id,
            title=title,
            total_sessions=8,
            default_venue_cost=venue_cost,
            default_teacher_fee=teacher_fee,
            default_fee_per_student=fee_per_student,
            min_threshold=4,
            status=status,
        )
    )
    db.commit()
    db.close()


def _row(eng: Engine, table: str, row_id: str) -> Dict[str, Any]:
    cur = eng.get_connection().cursor()
    cur.execute(f"SELECT * FROM {table} WHERE id = ?", (row_id,))
    return dict(cur.fetchone())


def _user_version(eng: Engine) -> int:
    cur = eng.get_connection().cursor()
    cur.execute("PRAGMA user_version;")
    return cur.fetchone()[0]


def test_scheduled_session_and_active_course_move_to_new_defaults(pricing_engine: Engine):
    _add_session(pricing_engine, "ses-a")
    _add_course(pricing_engine, "course-a")

    assert backfill_pricing_defaults(pricing_engine) == 6

    ses = _row(pricing_engine, "class_sessions", "ses-a")
    assert (ses["venue_cost"], ses["fee_per_student"], ses["teacher_fee"]) == (1000, 600, 2500)
    course = _row(pricing_engine, "courses", "course-a")
    assert (
        course["default_venue_cost"],
        course["default_fee_per_student"],
        course["default_teacher_fee"],
    ) == (1000, 600, 2500)
    assert _user_version(pricing_engine) == 1


def test_legacy_fee_550_moves_to_600(pricing_engine: Engine):
    _add_session(pricing_engine, "ses-550", fee_per_student=550)
    _add_course(pricing_engine, "course-550", fee_per_student=550)

    backfill_pricing_defaults(pricing_engine)

    assert _row(pricing_engine, "class_sessions", "ses-550")["fee_per_student"] == 600
    assert _row(pricing_engine, "courses", "course-550")["default_fee_per_student"] == 600


@pytest.mark.parametrize("status", ["completed", "cancelled"])
def test_finished_sessions_are_untouched(pricing_engine: Engine, status: str):
    _add_session(pricing_engine, f"ses-{status}", status=status)

    assert backfill_pricing_defaults(pricing_engine) == 0

    ses = _row(pricing_engine, "class_sessions", f"ses-{status}")
    assert (ses["venue_cost"], ses["fee_per_student"], ses["teacher_fee"]) == (2000, 500, 1200)


def test_custom_values_are_untouched(pricing_engine: Engine):
    _add_session(pricing_engine, "ses-custom", venue_cost=1500, fee_per_student=700, teacher_fee=1800)
    _add_session(pricing_engine, "ses-mixed", venue_cost=1500, fee_per_student=500, teacher_fee=1800)

    assert backfill_pricing_defaults(pricing_engine) == 1

    custom = _row(pricing_engine, "class_sessions", "ses-custom")
    assert (custom["venue_cost"], custom["fee_per_student"], custom["teacher_fee"]) == (1500, 700, 1800)
    mixed = _row(pricing_engine, "class_sessions", "ses-mixed")
    assert (mixed["venue_cost"], mixed["fee_per_student"], mixed["teacher_fee"]) == (1500, 600, 1800)


@pytest.mark.parametrize("status", ["archived", "completed"])
def test_inactive_courses_are_untouched(pricing_engine: Engine, status: str):
    _add_course(pricing_engine, f"course-{status}", status=status)

    assert backfill_pricing_defaults(pricing_engine) == 0

    course = _row(pricing_engine, "courses", f"course-{status}")
    assert (
        course["default_venue_cost"],
        course["default_fee_per_student"],
        course["default_teacher_fee"],
    ) == (2000, 500, 1200)


def test_backfill_runs_only_once(pricing_engine: Engine):
    _add_session(pricing_engine, "ses-once")
    assert backfill_pricing_defaults(pricing_engine) == 3

    assert backfill_pricing_defaults(pricing_engine) == 0

    db = sessionmaker(bind=pricing_engine)()
    ses = db.get(ClassSession, "ses-once")
    ses.venue_cost = 2000
    db.commit()
    db.close()

    assert backfill_pricing_defaults(pricing_engine) == 0
    assert _row(pricing_engine, "class_sessions", "ses-once")["venue_cost"] == 2000


def test_init_db_backfills_and_seed_does_not_overwrite(
    pricing_engine: Engine, monkeypatch: pytest.MonkeyPatch
):
    monkeypatch.setenv("ENVIRONMENT", "development")
    monkeypatch.setattr(database, "engine", pricing_engine)
    monkeypatch.setattr(database, "SessionLocal", sessionmaker(bind=pricing_engine))
    _add_course(pricing_engine, "course-1", title="自訂期班")
    _add_session(pricing_engine, "session-upcoming")
    db = sessionmaker(bind=pricing_engine)()
    db.add(Student(id="stu-existing", name="既有學員", phone="0900-000-000", registered_at="2026-01-01"))
    db.commit()
    db.close()

    database.init_db(seed=True)

    course = _row(pricing_engine, "courses", "course-1")
    assert course["title"] == "自訂期班"
    assert (
        course["default_venue_cost"],
        course["default_fee_per_student"],
        course["default_teacher_fee"],
    ) == (1000, 600, 2500)
    assert _row(pricing_engine, "class_sessions", "session-upcoming")["venue_cost"] == 1000
    cur = pricing_engine.get_connection().cursor()
    cur.execute("SELECT COUNT(*) FROM students;")
    assert cur.fetchone()[0] == 1

    db = sessionmaker(bind=pricing_engine)()
    course_obj = db.get(Course, "course-1")
    course_obj.default_venue_cost = 2000
    db.commit()
    db.close()

    database.init_db(seed=True)

    assert _row(pricing_engine, "courses", "course-1")["default_venue_cost"] == 2000
