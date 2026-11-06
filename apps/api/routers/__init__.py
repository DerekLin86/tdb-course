"""apps/api/routers/__init__.py"""
from .students import router as students_router
from .sessions import router as sessions_router
from .attendance import router as attendance_router
from .system import router as system_router
from .courses import router as courses_router
from .schedule_polls import router as schedule_polls_router

__all__ = [
    "students_router",
    "sessions_router",
    "attendance_router",
    "system_router",
    "courses_router",
    "schedule_polls_router",
]
