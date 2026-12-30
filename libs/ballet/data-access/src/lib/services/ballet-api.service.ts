import { Injectable, Optional, InjectionToken, Inject } from '@angular/core';
import { HttpClient, HttpParams } from '@angular/common/http';
import { Observable, of, throwError } from 'rxjs';

export const BALLET_API_BASE_URL = new InjectionToken<string>('BALLET_API_BASE_URL', {
  providedIn: 'root',
  factory: () => 'http://localhost:8010/api/v1'
});
import {
  Student,
  StudentWithActivePack,
  CreateStudentParams,
  UpdateStudentParams,
  TicketPack,
  PurchaseTicketPackParams,
  ExtendTicketPackParams,
  TicketPackAdjustDelta,
  AdjustTicketPackPayload,
  ClassSession,
  CreateClassSessionParams,
  BatchCreateClassSessionsParams,
  AttendanceRecord,
  AttendanceStatus,
  StudentOwnAttendanceItem,
  SessionFinancialStats,
  Course,
  CreateCourseParams,
  CourseFinancialStats,
  CourseEnrollment,
  EnrollStudentInCourseRequest,
  CourseEnrollmentBatchRequest,
  CourseEnrollmentBatchResponse,
  CourseEnrollmentBatchImportRequest,
  CourseEnrollmentBatchImportResponse,
  DeleteCourseEnrollmentResponse,
  RemoveSessionStudentResponse,
  DeleteCourseResponse,
  CancelThresholdResponse,
  CheckInResponse,
  LeaveResponse,
  CancelLeaveResponse,
  SystemResetResponse,
  SchedulePoll,
  CreateSchedulePollParams,
  CloseSchedulePollParams,
  SchedulePollSummary,
  StudentCoursePollOverview,
  PollStudentLinksResponse,
  PublicStudentPoll,
  PublicPollVoteParams,
  PollImportSessionsParams,
  PollImportSessionsResponse,
  TeacherProfile,
  UpdateTeacherProfilePayload,
  CreateTeacherProfilePayload
} from '../types';

@Injectable({
  providedIn: 'root'
})
export class BalletApiService {
  readonly baseUrl: string;

  constructor(
    @Optional() private readonly http?: HttpClient,
    @Optional() @Inject(BALLET_API_BASE_URL) baseUrl?: string
  ) {
    this.baseUrl = baseUrl || 'http://localhost:8010/api/v1';
  }

  get isAvailable(): boolean {
    return !!this.http;
  }

  // 1. Students & Ticket Packs
  getStudents(): Observable<StudentWithActivePack[]> {
    if (!this.http) return of([]);
    return this.http.get<StudentWithActivePack[]>(`${this.baseUrl}/students`);
  }

  getStudentById(studentId: string): Observable<StudentWithActivePack> {
    if (!this.http) return throwError(() => new Error('HttpClient not available'));
    return this.http.get<StudentWithActivePack>(`${this.baseUrl}/students/${studentId}`);
  }

  /** 學員出勤歷程（學員僅能讀取本人），依課堂日期由新到舊 */
  getStudentAttendance(studentId: string): Observable<StudentOwnAttendanceItem[]> {
    if (!this.http) return throwError(() => new Error('HttpClient not available'));
    return this.http.get<StudentOwnAttendanceItem[]>(`${this.baseUrl}/students/${studentId}/attendance`);
  }

  createStudent(payload: CreateStudentParams): Observable<Student> {
    if (!this.http) return throwError(() => new Error('HttpClient not available'));
    return this.http.post<Student>(`${this.baseUrl}/students`, payload);
  }

  updateStudent(studentId: string, payload: UpdateStudentParams): Observable<Student> {
    if (!this.http) return throwError(() => new Error('HttpClient not available'));
    return this.http.put<Student>(`${this.baseUrl}/students/${studentId}`, payload);
  }

  deleteStudent(studentId: string): Observable<{ success: boolean; message: string }> {
    if (!this.http) return throwError(() => new Error('HttpClient not available'));
    return this.http.delete<{ success: boolean; message: string }>(`${this.baseUrl}/students/${studentId}`);
  }

  purchaseTicketPack(payload: PurchaseTicketPackParams): Observable<TicketPack> {
    if (!this.http) return throwError(() => new Error('HttpClient not available'));
    return this.http.post<TicketPack>(`${this.baseUrl}/ticket-packs`, payload);
  }

  extendTicketPack(packId: string, payload: ExtendTicketPackParams | number = 30): Observable<TicketPack> {
    if (!this.http) return throwError(() => new Error('HttpClient not available'));
    const body = typeof payload === 'number' ? { extraDays: payload } : payload;
    return this.http.patch<TicketPack>(`${this.baseUrl}/ticket-packs/${packId}/extend`, body);
  }

  adjustTicketPack(packId: string, delta: TicketPackAdjustDelta): Observable<TicketPack> {
    if (!this.http) return throwError(() => new Error('HttpClient not available'));
    const body: AdjustTicketPackPayload = { delta };
    return this.http.patch<TicketPack>(`${this.baseUrl}/ticket-packs/${packId}/adjust`, body);
  }

  // 2. Class Sessions & Financials
  getSessions(): Observable<ClassSession[]> {
    if (!this.http) return of([]);
    return this.http.get<ClassSession[]>(`${this.baseUrl}/sessions`);
  }

  createSession(payload: CreateClassSessionParams): Observable<ClassSession> {
    if (!this.http) return throwError(() => new Error('HttpClient not available'));
    return this.http.post<ClassSession>(`${this.baseUrl}/sessions`, payload);
  }

  createSessionsBatch(payload: CreateClassSessionParams[] | BatchCreateClassSessionsParams): Observable<ClassSession[]> {
    if (!this.http) return throwError(() => new Error('HttpClient not available'));
    const body = Array.isArray(payload) ? { sessions: payload } : payload;
    return this.http.post<ClassSession[]>(`${this.baseUrl}/sessions/batch`, body);
  }

  getSessionById(sessionId: string): Observable<ClassSession> {
    if (!this.http) return throwError(() => new Error('HttpClient not available'));
    return this.http.get<ClassSession>(`${this.baseUrl}/sessions/${sessionId}`);
  }

  getSession(sessionId: string): Observable<ClassSession> {
    return this.getSessionById(sessionId);
  }

  getSessionFinancials(sessionId: string): Observable<SessionFinancialStats> {
    if (!this.http) return throwError(() => new Error('HttpClient not available'));
    return this.http.get<SessionFinancialStats>(`${this.baseUrl}/sessions/${sessionId}/financials`);
  }

  cancelSessionDueToThreshold(sessionId: string, reason?: string): Observable<CancelThresholdResponse> {
    if (!this.http) return throwError(() => new Error('HttpClient not available'));
    return this.http.post<CancelThresholdResponse>(`${this.baseUrl}/sessions/${sessionId}/cancel-threshold`, {
      reason
    });
  }

  deleteSession(sessionId: string): Observable<DeleteCourseResponse> {
    if (!this.http) return throwError(() => new Error('HttpClient not available'));
    return this.http.delete<DeleteCourseResponse>(`${this.baseUrl}/sessions/${sessionId}`);
  }

  // 3. Attendance & Kiosk Check-In
  getSessionAttendance(sessionId: string): Observable<AttendanceRecord[]> {
    if (!this.http) return of([]);
    return this.http.get<AttendanceRecord[]>(`${this.baseUrl}/sessions/${sessionId}/attendance`);
  }

  /** 期班所有課堂之出勤紀錄（不含巢狀之學員與票卡） */
  getCourseAttendance(courseId: string): Observable<AttendanceRecord[]> {
    if (!this.http) return of([]);
    return this.http.get<AttendanceRecord[]>(`${this.baseUrl}/courses/${courseId}/attendance`);
  }

  checkIn(sessionId: string, studentId: string, signatureDataUrl: string): Observable<CheckInResponse> {
    if (!this.http) return throwError(() => new Error('HttpClient not available'));
    return this.http.post<CheckInResponse>(`${this.baseUrl}/sessions/${sessionId}/check-in`, {
      studentId,
      signatureDataUrl
    });
  }

  requestLeave(
    sessionId: string,
    studentId: string,
    leaveReason: string,
    simulationHours?: number
  ): Observable<LeaveResponse> {
    if (!this.http) return throwError(() => new Error('HttpClient not available'));
    return this.http.post<LeaveResponse>(`${this.baseUrl}/sessions/${sessionId}/leave`, {
      studentId,
      leaveReason,
      simulationHours
    });
  }

  cancelLeave(sessionId: string, studentId: string): Observable<CancelLeaveResponse> {
    if (!this.http) return throwError(() => new Error('HttpClient not available'));
    return this.http.post<CancelLeaveResponse>(`${this.baseUrl}/sessions/${sessionId}/cancel-leave`, {
      studentId
    });
  }

  updateAttendanceStatus(
    sessionId: string,
    studentId: string,
    status: AttendanceStatus,
    remark?: string
  ): Observable<AttendanceRecord> {
    if (!this.http) return throwError(() => new Error('HttpClient not available'));
    return this.http.put<AttendanceRecord>(`${this.baseUrl}/sessions/${sessionId}/attendance/${studentId}`, {
      status,
      remark
    });
  }

  removeStudentFromSession(sessionId: string, studentId: string): Observable<RemoveSessionStudentResponse> {
    if (!this.http) return throwError(() => new Error('HttpClient not available'));
    return this.http.delete<RemoveSessionStudentResponse>(`${this.baseUrl}/sessions/${sessionId}/attendance/${studentId}`);
  }

  // Courses API
  getCourses(): Observable<Course[]> {
    if (!this.http) return of([]);
    return this.http.get<Course[]>(`${this.baseUrl}/courses`);
  }

  createCourse(payload: CreateCourseParams): Observable<Course> {
    if (!this.http) return throwError(() => new Error('HttpClient not available'));
    return this.http.post<Course>(`${this.baseUrl}/courses`, payload);
  }

  getCourseById(courseId: string): Observable<Course> {
    if (!this.http) return throwError(() => new Error('HttpClient not available'));
    return this.http.get<Course>(`${this.baseUrl}/courses/${courseId}`);
  }

  deleteCourse(courseId: string): Observable<DeleteCourseResponse> {
    if (!this.http) return throwError(() => new Error('HttpClient not available'));
    return this.http.delete<DeleteCourseResponse>(`${this.baseUrl}/courses/${courseId}`);
  }

  getCourseStudents(courseId: string): Observable<CourseEnrollment[]> {
    if (!this.http) return of([]);
    return this.http.get<CourseEnrollment[]>(`${this.baseUrl}/courses/${courseId}/students`);
  }

  enrollStudentInCourse(courseId: string, payload: EnrollStudentInCourseRequest): Observable<CourseEnrollment> {
    if (!this.http) return throwError(() => new Error('HttpClient not available'));
    return this.http.post<CourseEnrollment>(`${this.baseUrl}/courses/${courseId}/students`, payload);
  }

  enrollStudentsBatchInCourse(courseId: string, payload: CourseEnrollmentBatchRequest): Observable<CourseEnrollmentBatchResponse> {
    if (!this.http) return throwError(() => new Error('HttpClient not available'));
    return this.http.post<CourseEnrollmentBatchResponse>(`${this.baseUrl}/courses/${courseId}/students/batch`, payload);
  }

  batchImportStudentsToCourse(courseId: string, payload: CourseEnrollmentBatchImportRequest): Observable<CourseEnrollmentBatchImportResponse> {
    if (!this.http) return throwError(() => new Error('HttpClient not available'));
    return this.http.post<CourseEnrollmentBatchImportResponse>(`${this.baseUrl}/courses/${courseId}/students/batch-import`, payload);
  }

  removeStudentFromCourse(courseId: string, studentId: string): Observable<DeleteCourseEnrollmentResponse> {
    if (!this.http) return throwError(() => new Error('HttpClient not available'));
    return this.http.delete<DeleteCourseEnrollmentResponse>(`${this.baseUrl}/courses/${courseId}/students/${studentId}`);
  }

  // 4. Schedule Polls API
  // GET /schedule-polls 依呼叫者角色回傳不同結構；此處僅提供教務結構之型別化方法

  /** 教務（admin / teacher）視角：含登記名冊 */
  getSchedulePolls(courseId?: string): Observable<SchedulePoll[]> {
    if (!this.http) return of([]);
    return this.http.get<SchedulePoll[]>(`${this.baseUrl}/schedule-polls`, { params: this.pollListParams(courseId) });
  }

  /** 學員專區：每門已報名課程之最新進行中與最新已截止調查（僅學員） */
  getMyLatestPolls(): Observable<StudentCoursePollOverview[]> {
    if (!this.http) return of([]);
    return this.http.get<StudentCoursePollOverview[]>(`${this.baseUrl}/schedule-polls/me/latest`);
  }

  getSchedulePollById(pollId: string): Observable<SchedulePoll> {
    if (!this.http) return throwError(() => new Error('HttpClient not available'));
    return this.http.get<SchedulePoll>(`${this.baseUrl}/schedule-polls/${pollId}`);
  }

  createSchedulePoll(payload: CreateSchedulePollParams): Observable<SchedulePoll> {
    if (!this.http) return throwError(() => new Error('HttpClient not available'));
    return this.http.post<SchedulePoll>(`${this.baseUrl}/schedule-polls`, payload);
  }

  /** 教務：調查所屬課程在籍學員之專屬連結與作答內容 */
  getSchedulePollLinks(pollId: string): Observable<PollStudentLinksResponse> {
    if (!this.http) return throwError(() => new Error('HttpClient not available'));
    return this.http.get<PollStudentLinksResponse>(`${this.baseUrl}/schedule-polls/${pollId}/links`);
  }

  /** 專屬連結（免登入）：以 token 讀取連結所屬學員之調查視圖 */
  getPublicSchedulePoll(token: string): Observable<PublicStudentPoll> {
    if (!this.http) return throwError(() => new Error('HttpClient not available'));
    return this.http.get<PublicStudentPoll>(`${this.baseUrl}/public/schedule-polls/${encodeURIComponent(token)}`);
  }

  /** 專屬連結（免登入）：以 token 提交或重新提交作答 */
  submitPublicPollVote(token: string, payload: PublicPollVoteParams): Observable<PublicStudentPoll> {
    if (!this.http) return throwError(() => new Error('HttpClient not available'));
    return this.http.post<PublicStudentPoll>(
      `${this.baseUrl}/public/schedule-polls/${encodeURIComponent(token)}/vote`, payload
    );
  }

  /** 教務：將已結案調查之課堂草稿匯入所屬課程（同一調查僅能匯入一次） */
  importPollSessions(pollId: string, payload: PollImportSessionsParams): Observable<PollImportSessionsResponse> {
    if (!this.http) return throwError(() => new Error('HttpClient not available'));
    return this.http.post<PollImportSessionsResponse>(`${this.baseUrl}/schedule-polls/${pollId}/import-sessions`, payload);
  }

  getSchedulePollSummary(pollId: string): Observable<SchedulePollSummary> {
    if (!this.http) return throwError(() => new Error('HttpClient not available'));
    return this.http.get<SchedulePollSummary>(`${this.baseUrl}/schedule-polls/${pollId}/summary`);
  }

  closeSchedulePoll(pollId: string, payload: CloseSchedulePollParams): Observable<SchedulePoll> {
    if (!this.http) return throwError(() => new Error('HttpClient not available'));
    return this.http.patch<SchedulePoll>(`${this.baseUrl}/schedule-polls/${pollId}/close`, payload);
  }

  /** 刪除調查（後端回應 204，並一併移除登記與候選時段） */
  deleteSchedulePoll(pollId: string): Observable<void> {
    if (!this.http) return throwError(() => new Error('HttpClient not available'));
    return this.http.delete<void>(`${this.baseUrl}/schedule-polls/${pollId}`);
  }

  // 5. Teacher Profiles API
  getTeacherProfiles(): Observable<TeacherProfile[]> {
    if (!this.http) return of([]);
    return this.http.get<TeacherProfile[]>(`${this.baseUrl}/teacher-profiles`);
  }

  /** 教師本人檔案（不存在時由後端惰性建立；僅限教師角色） */
  getMyTeacherProfile(): Observable<TeacherProfile> {
    if (!this.http) return throwError(() => new Error('HttpClient not available'));
    return this.http.get<TeacherProfile>(`${this.baseUrl}/teacher-profiles/me`);
  }

  getTeacherProfile(profileId: string): Observable<TeacherProfile> {
    if (!this.http) return throwError(() => new Error('HttpClient not available'));
    return this.http.get<TeacherProfile>(`${this.baseUrl}/teacher-profiles/${profileId}`);
  }

  updateTeacherProfile(profileId: string, payload: UpdateTeacherProfilePayload): Observable<TeacherProfile> {
    if (!this.http) return throwError(() => new Error('HttpClient not available'));
    return this.http.put<TeacherProfile>(`${this.baseUrl}/teacher-profiles/${profileId}`, payload);
  }

  /** 管理員新增師資（後端同時建立教師占位帳號與檔案，回應 201） */
  createTeacherProfile(payload: CreateTeacherProfilePayload): Observable<TeacherProfile> {
    if (!this.http) return throwError(() => new Error('HttpClient not available'));
    return this.http.post<TeacherProfile>(`${this.baseUrl}/teacher-profiles`, payload);
  }

  // 6. System Utility
  resetSystem(): Observable<SystemResetResponse> {
    if (!this.http) return throwError(() => new Error('HttpClient not available'));
    return this.http.post<SystemResetResponse>(`${this.baseUrl}/system/reset`, {});
  }

  private pollListParams(courseId?: string): HttpParams | undefined {
    return courseId ? new HttpParams().set('course_id', courseId) : undefined;
  }
}
