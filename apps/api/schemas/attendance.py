"""apps/api/schemas/attendance.py
Pydantic schemas for Attendance, Check-in, and Leave operations.
"""
from typing import Literal, Optional
from .base import CamelModel
from .student import StudentResponse, TicketPackResponse

AttendanceStatus = Literal['registered', 'attended', 'leave_advance', 'leave_late', 'absent']


class AttendanceRecordBase(CamelModel):
    session_id: str
    student_id: str
    student_name: str
    status: AttendanceStatus = 'registered'
    signature_data_url: Optional[str] = None
    signed_at: Optional[str] = None
    deducted_count: int = 0
    leave_requested_at: Optional[str] = None
    leave_reason: Optional[str] = None
    remark: Optional[str] = None


class AttendanceRecordResponse(AttendanceRecordBase):
    """unit_price is what the deducted ticket cost; null when nothing was deducted."""
    id: str
    ticket_pack_id: Optional[str] = None
    unit_price: Optional[float] = None
    student: Optional[StudentResponse] = None
    active_pack: Optional[TicketPackResponse] = None


class CourseAttendanceRecordResponse(AttendanceRecordBase):
    """An attendance record on its own, without the nested student and pack.
    unit_price is what the deducted ticket cost; null when nothing was deducted.
    """
    id: str
    ticket_pack_id: Optional[str] = None
    unit_price: Optional[float] = None


class CheckInRequest(CamelModel):
    student_id: str
    signature_data_url: str


class CheckInResponse(CamelModel):
    success: bool
    message: str
    record: AttendanceRecordResponse


class LeaveRequest(CamelModel):
    student_id: str
    leave_reason: Optional[str] = None
    simulation_hours: Optional[float] = None


class LeaveResponse(CamelModel):
    success: bool
    message: str
    is_advance: bool
    deducted_count: int
    record: AttendanceRecordResponse


class CancelLeaveRequest(CamelModel):
    student_id: str


class CancelLeaveResponse(CamelModel):
    success: bool
    message: str
    refunded: bool


class AttendanceUpdateRequest(CamelModel):
    status: AttendanceStatus
    remark: Optional[str] = None


class AttendanceRemoveResponse(CamelModel):
    success: bool
    message: str


class StudentAttendanceHistoryResponse(CamelModel):
    """One class in a student's own history: no signature, remark, cost or other student."""
    id: str
    session_id: str
    status: AttendanceStatus
    signed_at: Optional[str] = None
    deducted_count: int
    leave_requested_at: Optional[str] = None
    session_date: str
    session_start_time: str
    session_title: Optional[str] = None
    course_id: Optional[str] = None
