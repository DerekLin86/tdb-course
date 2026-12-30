import { TicketPack } from './student.type';

export type AttendanceStatus =
  | 'registered'      // 預約應到
  | 'attended'        // 已簽名出席 (扣 1 堂)
  | 'leave_advance'   // 24h前提前請假 (不扣堂)
  | 'leave_late'      // 24h內逾期請假 (扣 1 堂防虧損)
  | 'absent';         // 缺席未到 (扣 1 堂)

export interface Course {
  id: string;
  title: string;              // e.g. 成人優雅芭蕾美姿體雕班 (秋季初階期班)
  description: string;
  totalSessions: number;      // 全期總堂數，例如 8 堂
  defaultVenueCost: number;   // 預設每堂場租成本，例如 1000
  defaultTeacherFee: number;  // 預設每堂目標師資收入 (不列入成本)，例如 2500
  defaultFeePerStudent: number; // 預設每堂學費折合，例如 600
  minThreshold: number;       // 最低開班門檻人數，例如 4
  status: 'active' | 'completed' | 'archived';
  startDate?: string;
  endDate?: string;
}

export interface CreateCourseParams {
  /** 期班編號；重試時沿用同一編號，伺服器不會重複建立 */
  id?: string;
  title: string;
  description?: string;
  totalSessions: number;
  defaultVenueCost?: number;
  defaultTeacherFee?: number;
  defaultFeePerStudent?: number;
  minThreshold?: number;
  startDate?: string;
  endDate?: string;
}

export interface ClassSession {
  id: string;
  courseId?: string;     // 所屬期班課程 ID
  sessionIndex?: number; // 課堂堂數序號 (例如第 1 堂、第 2 堂)
  date: string;          // YYYY-MM-DD
  dayOfWeek: string;     // e.g. 週六
  startTime: string;     // 14:00
  endTime: string;       // 15:30
  title?: string;        // e.g. 成人芭蕾基礎體雕班 (第 2 堂)
  venueName: string;     // e.g. 台北敦南教室 A 廳
  venueCost: number;     // 場租成本，例如 1000
  teacherFee?: number;   // 目標師資收入 (不列入成本)，例如 2500
  otherCost?: number;    // 其他行政雜支，例如 0
  feePerStudent: number; // 每堂學費折合，例如 600
  maxCapacity: number;   // 10
  minThreshold: number;  // 損益防護開班門檻，預設 4
  status: 'scheduled' | 'completed' | 'cancelled';
  cancellationReason?: string;
}

export interface CreateClassSessionParams {
  id?: string;
  courseId?: string;     // 所屬期班課程 ID
  sessionIndex?: number; // 堂數序號
  title?: string;
  date: string;          // YYYY-MM-DD
  dayOfWeek?: string;    // e.g. 週六 (未指定則自動根據日期計算)
  startTime: string;     // 14:00
  endTime: string;       // 15:30
  venueName: string;     // e.g. 台北敦南教室 A 廳
  venueCost?: number;    // 場租成本，預設 1000
  teacherFee?: number;   // 目標師資收入 (不列入成本)，預設 2500
  otherCost?: number;    // 其他雜支成本，預設 0
  feePerStudent?: number;// 每堂學費折合，預設 600
  maxCapacity?: number;  // 滿班人數，預設 10
  minThreshold?: number; // 損益防護門檻，預設 4
  status?: 'scheduled' | 'completed' | 'cancelled';
  cancellationReason?: string;
}

export interface BatchCreateClassSessionsParams {
  sessions: CreateClassSessionParams[];
}

export interface AttendanceRecord {
  id: string;
  sessionId: string;
  studentId: string;
  studentName: string;
  status: AttendanceStatus;
  signatureDataUrl?: string; // 手寫簽名 Base64 圖檔
  signedAt?: string;          // 簽到時間 HH:mm:ss
  deductedCount: number;      // 0 或 1
  ticketPackId?: string | null; // 扣抵之票卡 ID；未扣堂或未記錄時為 null
  unitPrice?: number | null;  // 扣抵票卡之每堂單價，0 為免費票卡；未扣堂時為 null
  leaveRequestedAt?: string;  // 請假提出時間
  leaveReason?: string;
  remark?: string;
  activePack?: TicketPack;
}

export interface StudentAttendanceHistoryItem {
  record: AttendanceRecord;
  session?: ClassSession;
}

/** 學員本人出勤歷程項目（GET /students/{id}/attendance），依課堂日期由新到舊 */
export interface StudentOwnAttendanceItem {
  id: string;
  sessionId: string;
  status: AttendanceStatus;
  signedAt: string | null;
  deductedCount: number;
  leaveRequestedAt: string | null;
  sessionDate: string;       // YYYY-MM-DD
  sessionStartTime: string;  // HH:mm
  sessionTitle: string | null;
  courseId: string | null;
}

/** 單堂計費所需之票卡、目前時間（epoch 毫秒）與課堂未設定學費時採用之期班學費 */
export interface SessionBillingContext {
  packs: readonly TicketPack[];
  now: number;
  courseFee?: number;
}

// 單堂課財務與損益防護指標；已取消課堂之營收與淨結餘為 0，成本欄位仍為原定金額
export interface SessionFinancialStats {
  totalCapacity: number;
  expectedAttendees: number;   // registered + attended
  actualAttendedCount: number;
  advanceLeaveCount: number;
  lateLeaveCount: number;
  absentCount: number;
  minThreshold: number;
  isAtRisk: boolean;           // 人數小於最低門檻或損益平衡點
  effectiveRevenue: number;    // 依票卡單價計費之合計；registered 僅於課堂結束前計入預估
  venueCost: number;           // 場租成本
  teacherFee: number;          // 目標師資收入 (不列入成本)
  otherCost: number;           // 其他雜支成本
  totalCost: number;           // venueCost + otherCost
  estimatedNetProfit: number;  // effectiveRevenue - totalCost (即師資收入)；已取消課堂為 0
  breakEvenAttendees: number;  // 場租打平人數 Math.ceil(totalCost / feePerStudent)
  targetAttendees: number;     // 達標人數 Math.ceil((totalCost + teacherFee) / feePerStudent)
}

// 全期課程總體財務與營運統計
export interface CourseFinancialStats {
  courseId: string;
  courseTitle: string;
  totalSessions: number;
  completedSessions: number;
  scheduledSessions: number;
  totalVenueCost: number;
  totalTeacherFee: number;       // 全期目標師資收入 (不列入成本)
  totalOtherCost: number;
  totalCost: number;             // totalVenueCost + totalOtherCost
  totalRevenue: number;          // 各堂 effectiveRevenue 之和
  accumulatedNetProfit: number;  // totalRevenue - totalCost
  averageAttendanceRate: number; // 全期平均出席率 (百分比 0 ~ 100)
}

// 學員在該課程各堂課出勤與進度明細
export interface StudentCourseSessionDetail {
  sessionId: string;
  sessionIndex: number;
  date: string;
  status: AttendanceStatus | 'unregistered';
  signedAt?: string;
}

// 學員在該課程的累積進度與出勤率
export interface StudentCourseProgress {
  studentId: string;
  studentName: string;
  attendedCount: number;
  leaveCount: number;
  absentCount: number;
  registeredCount: number;
  totalCourseSessions: number;
  attendanceRate: number; // 出席率百分比 (0 ~ 100)
  sessionDetails: StudentCourseSessionDetail[];
}

export interface CourseEnrollment {
  id: string;
  courseId: string;
  studentId: string;
  enrolledAt: string;
  status: 'active' | 'dropped' | 'completed';
  createdAt?: string;
  student?: any;
}

export interface EnrollStudentInCourseRequest {
  studentId: string;
  enrolledAt?: string;
}

export interface DeleteCourseEnrollmentResponse {
  success: boolean;
  message: string;
  removedScheduledCount: number;
  preservedAttendedCount: number;
}

/** 自單一課堂名冊移出學員之回應（DELETE /sessions/{id}/attendance/{studentId}） */
export interface RemoveSessionStudentResponse {
  success: boolean;
  message: string;
}

export interface CourseEnrollmentBatchRequest {
  studentIds: string[];
  enrolledAt?: string;
}

export interface CourseEnrollmentBatchResponse {
  courseId: string;
  enrolledCount: number;
  existingCount: number;
  enrollments: CourseEnrollment[];
  /** 查無資料而未加入之學員 id */
  skippedStudentIds?: string[];
}

export interface StudentBatchImportItem {
  name: string;
  phone: string;
  initialPackType?: 'none' | '5_class' | '10_class' | 'trial';
  notes?: string;
}

export interface CourseEnrollmentBatchImportRequest {
  students: StudentBatchImportItem[];
  enrolledAt?: string;
}

export interface BatchImportFailedPack {
  studentId: string;
  studentName: string;
  reason: string;
}

export interface CourseEnrollmentBatchImportResponse {
  courseId: string;
  totalProcessed: number;
  createdStudentsCount: number;
  existingStudentsCount: number;
  enrolledCount: number;
  enrollments: CourseEnrollment[];
  /** 已建立並加入期班，但初始票卡建立失敗之學員 */
  failedPacks?: BatchImportFailedPack[];
}

