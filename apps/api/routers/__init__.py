"""apps/api/routers/__init__.py"""
from .auth import router as auth_router
from .users import router as users_router
from .students import router as students_router
from .sessions import router as sessions_router
from .attendance import router as attendance_router
from .system import router as system_router
from .courses import router as courses_router
from .schedule_polls import router as schedule_polls_router
from .schedule_polls import public_router as public_schedule_polls_router
from .teacher_profiles import router as teacher_profiles_router

__all__ = [
    "auth_router",
    "users_router",
    "students_router",
    "sessions_router",
    "attendance_router",
    "system_router",
    "courses_router",
    "schedule_polls_router",
    "public_schedule_polls_router",
    "teacher_profiles_router",
]
