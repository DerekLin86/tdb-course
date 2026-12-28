import { Student, StudentWithActivePack, TicketPack, TicketPackType } from './student.type';
import { AttendanceRecord, AttendanceStatus } from './attendance.type';

export interface CheckInRequest {
  studentId: string;
  signatureDataUrl: string;
}

export interface CheckInResponse {
  success: boolean;
  message: string;
  record: AttendanceRecord & {
    student?: StudentWithActivePack;
    activePack?: TicketPack;
  };
}

export interface LeaveRequest {
  studentId: string;
  leaveReason?: string;
  simulationHours?: number;
}

export interface LeaveResponse {
  success: boolean;
  message: string;
  isAdvance: boolean;
  deductedCount: number;
  record: AttendanceRecord & {
    student?: Student;
    activePack?: TicketPack;
  };
}

export interface CancelLeaveRequest {
  studentId: string;
}

export interface CancelLeaveResponse {
  success: boolean;
  message: string;
  refunded: boolean;
}

export interface AttendanceUpdateRequest {
  status: AttendanceStatus;
  remark?: string;
}

export interface CancelThresholdRequest {
  reason?: string;
}

export interface CancelThresholdResponse {
  message: string;
  refundedCount: number;
}

export interface TicketPackCreateRequest {
  studentId: string;
  type: TicketPackType;
  totalCount: number;
  validityDays: number;
  pricePaid?: number;
}

export interface TicketPackExtendRequest {
  extraDays: number;
}

/** 管理員單張票卡逐堂微調量：僅允許 +1 或 -1 */
export type TicketPackAdjustDelta = 1 | -1;

export interface AdjustTicketPackPayload {
  delta: TicketPackAdjustDelta;
}

export interface SystemResetResponse {
  message: string;
  studentsCount: number;
  ticketPacksCount: number;
  sessionsCount: number;
  attendanceCount: number;
}

/** 刪除期班或課堂之回應；refundedCount 為退還之票卡堂數 */
export interface DeleteCourseResponse {
  success: boolean;
  message: string;
  refundedCount?: number;
}

/** 需經伺服器確認之儲存結果；success 為 false 時 message 說明未完成之項目 */
export interface SaveResult {
  success: boolean;
  message: string;
  /** 無法連線至伺服器，儲存可能已完成 */
  unconfirmed?: boolean;
}
