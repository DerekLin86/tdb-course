"""apps/api/services/__init__.py"""
from services.ticket_service import TicketService
from services.attendance_service import AttendanceService
from services.financial_service import FinancialService
from services.schedule_poll_service import SchedulePollService
from services.teacher_profile_service import TeacherProfileService
from services.auth_service import (
    AuthService,
    get_current_user_optional,
    get_current_user,
    require_roles,
    require_admin,
    require_teacher_or_admin,
    require_staff_or_own_student,
    require_linked_user,
)

__all__ = [
    "TicketService",
    "AttendanceService",
    "FinancialService",
    "SchedulePollService",
    "TeacherProfileService",
    "AuthService",
    "get_current_user_optional",
    "get_current_user",
    "require_roles",
    "require_admin",
    "require_teacher_or_admin",
    "require_staff_or_own_student",
    "require_linked_user",
]
