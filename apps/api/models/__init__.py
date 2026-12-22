"""apps/api/models/__init__.py"""
from database import Base
from models.user import User
from models.student import Student, TicketPack
from models.session import ClassSession
from models.attendance import AttendanceRecord
from models.course import Course
from models.course_enrollment import CourseEnrollment
from models.schedule_poll import SchedulePoll, PollTimeSlot, PollResponse, PollStudentLink
from models.teacher_profile import TeacherProfileModel, build_default_teacher_profile

__all__ = [
    "Base",
    "User",
    "Student",
    "TicketPack",
    "ClassSession",
    "AttendanceRecord",
    "Course",
    "CourseEnrollment",
    "SchedulePoll",
    "PollTimeSlot",
    "PollResponse",
    "PollStudentLink",
    "TeacherProfileModel",
    "build_default_teacher_profile",
]
