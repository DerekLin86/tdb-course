import { Injectable, signal, computed, effect, inject, untracked } from '@angular/core';
import { HttpErrorResponse } from '@angular/common/http';
import { EMPTY, MonoTypeOperatorFunction, Observable, ReplaySubject, Subscription, catchError, filter, forkJoin, map, merge, of, switchMap, tap, throwError } from 'rxjs';
import { Student, TicketPack, StudentWithActivePack, TicketPackType, CreateStudentParams, UpdateStudentParams, PurchaseTicketPackParams } from '../types/student.type';
import { CancelThresholdResponse, CheckInResponse, SaveResult, TicketPackAdjustDelta } from '../types/api.type';
import { CreateTeacherProfilePayload, TeacherProfile, UpdateTeacherProfilePayload } from '../types/teacher.type';
import {
  SchedulePoll,
  StudentCoursePollOverview,
  CreateSchedulePollParams,
  SchedulePollSummary,
  SchedulePollAction,
  SchedulePollActionResult,
  PollStudentLinksResponse,
  PollImportSessionDraft
} from '../types/schedule-poll.type';
import { getConfirmedSlotIds } from '../utils/schedule-poll-slot.util';
import { newRandomId } from '../utils/random-id.util';
import { hasSessionEnded, isAttendanceRemovable, packUnitPrice, sessionRevenue } from '../utils/session-billing.util';
import {
  AttendanceRecord,
  AttendanceStatus,
  ClassSession,
  CreateClassSessionParams,
  BatchCreateClassSessionsParams,
  SessionFinancialStats,
  StudentAttendanceHistoryItem,
  StudentOwnAttendanceItem,
  Course,
  CourseFinancialStats,
  CreateCourseParams,
  StudentCourseProgress,
  StudentCourseSessionDetail,
  CourseEnrollment,
  EnrollStudentInCourseRequest,
  CourseEnrollmentBatchRequest,
  CourseEnrollmentBatchResponse,
  StudentBatchImportItem,
  CourseEnrollmentBatchImportRequest,
  CourseEnrollmentBatchImportResponse,
  DeleteCourseEnrollmentResponse
} from '../types/attendance.type';
import { BalletApiService } from './ballet-api.service';
import { User } from '../types/user.type';
import { AuthService, BALLET_STATE_STORAGE_KEY as STORAGE_KEY } from './auth.service';

/** 後端回 409（調查已截止）時統一顯示之訊息 */
export const SCHEDULE_POLL_CLOSED_MESSAGE = '此調查已截止，無法再修改';
const SCHEDULE_POLL_OFFLINE_MESSAGE = '目前無法連線至伺服器，請稍後再試';
const ROSTER_OFFLINE_MESSAGE = '目前無法連線至伺服器，畫面資料可能不是最新';
const ROSTER_LOAD_FAILED_MESSAGE = '名冊與課堂資料載入失敗，請稍後再試';
const MY_RECORD_LOAD_FAILED_MESSAGE = '票卡與出勤資料載入失敗，請稍後再試；若持續發生，請聯絡授課老師';
const PURCHASE_UNKNOWN_MESSAGE = '無法連線至伺服器，無法確認票卡是否已儲值；請先確認學員票卡餘額，再決定是否重新儲值';
/** 各票卡方案之堂數與效期（天） */
export const TICKET_PACK_PLANS = {
  trial: { count: 1, validityDays: 14 },
  '5_class': { count: 5, validityDays: 60 },
  '10_class': { count: 10, validityDays: 100 }
} as const;
const THRESHOLD_CANCELLATION_REASON = '人數未達最低開班門檻（場租損益防護退租）';
const MANUAL_ATTENDANCE_REMARK = '老師後台手動變更';
const CREATE_UNKNOWN_MESSAGE = '無法連線至伺服器，無法確認是否已建立。若表單仍開啟，可直接再次送出，不會重複建立；若已離開表單，請先重新整理確認，勿重新填寫';
const STUDENT_NOT_FOUND_MESSAGE = '查無該學員，請重新整理後再試';
const MY_COURSE_POLLS_LOAD_FAILED_MESSAGE = '課程時段調查載入失敗，請稍後再試；若持續發生，請聯絡授課老師';

/** 後端回傳空清單時之安全讀取回退（不顯示硬編碼 teacher-1） */
const EMPTY_TEACHER_PROFILE: TeacherProfile = {
  id: '', userId: '', name: '', englishName: '', title: '', quote: '', bio: '', avatarInitials: '',
  yearsOfExperience: 0, totalStudentsTaught: 0, credentials: [], specialties: [],
  philosophyPoints: [], timeline: [], showcaseClasses: [], studioLocation: '', contactNote: ''
};

@Injectable({
  providedIn: 'root'
})
export class BalletStateService {
  private readonly api = inject(BalletApiService, { optional: true });
  private readonly auth = inject(AuthService, { optional: true });

  // 基礎 Signals
  readonly courses = signal<Course[]>([]);
  readonly students = signal<Student[]>([]);
  readonly ticketPacks = signal<TicketPack[]>([]);
  readonly sessions = signal<ClassSession[]>([]);
  readonly attendance = signal<AttendanceRecord[]>([]);
  readonly courseEnrollments = signal<CourseEnrollment[]>([]);
  /** 判斷課堂是否已結束之目前時間；於資料載入、切換課堂與套用已接受之儲存時更新 */
  private readonly now = signal(Date.now());
  /** 師資檔案清單：後端為單一真實資料源，不寫入 localStorage；初始預設檔案僅作為離線回退 */
  private readonly _teacherProfiles = signal<TeacherProfile[]>([this.getDefaultTeacherProfile()]);
  readonly teacherProfiles = this._teacherProfiles.asReadonly();
  private readonly _selectedTeacherProfileId = signal<string>('teacher-1');
  readonly selectedTeacherProfileId = this._selectedTeacherProfileId.asReadonly();
  /** 首次載入（後端回應或離線回退）完成前為 false，頁面據此顯示載入卡片 */
  private readonly _teacherProfilesReady = signal<boolean>(false);
  readonly teacherProfilesReady = this._teacherProfilesReady.asReadonly();
  private teacherProfilesLoadSeq = 0;
  /** 是否已有一次成功之後端載入；成功前遇非連線類錯誤（如 500）改顯示空狀態，不回退內建預設檔案（D10） */
  private teacherProfilesLoadedFromBackend = false;
  readonly teacherProfile = computed<TeacherProfile>(() => {
    const list = this._teacherProfiles();
    return list.find(p => p.id === this._selectedTeacherProfileId()) ?? list[0] ?? EMPTY_TEACHER_PROFILE;
  });
  /** 教務（admin / teacher）調查清單，含登記名冊；不寫入 localStorage */
  readonly schedulePolls = signal<SchedulePoll[]>([]);
  /** 學員專區：每門已報名課程之最新進行中 / 已截止調查 */
  readonly myCoursePolls = signal<StudentCoursePollOverview[]>([]);
  /** 學員專區調查清單載入失敗時之提示訊息（顯示於學員專區） */
  readonly myCoursePollsError = signal<string | null>(null);
  readonly selectedPollId = signal<string>('');
  readonly pollsLoading = signal<boolean>(false);
  readonly pollActionResult = signal<SchedulePollActionResult | null>(null);
  /** 刪除請求進行中之調查 ID；進行中停用刪除操作 */
  readonly deletingPollId = signal<string | null>(null);
  private pollsLoadSeq = 0;
  /** 教務視角：最近一次載入之調查學員專屬連結與作答；不寫入 localStorage */
  readonly pollStudentLinks = signal<PollStudentLinksResponse | null>(null);
  readonly pollStudentLinksLoading = signal<boolean>(false);
  readonly pollStudentLinksError = signal<string | null>(null);
  /** 課堂匯入請求進行中之調查 ID；進行中停用匯入操作 */
  readonly importingPollId = signal<string | null>(null);
  private pollLinksLoadSeq = 0;
  private pollRefreshSeq = 0;

  readonly currentPoll = computed<SchedulePoll | null>(() => {
    const polls = this.schedulePolls();
    return polls.find(p => p.id === this.selectedPollId()) || polls[0] || null;
  });

  // 僅由教務視角 schedulePolls 計算；防禦缺少 voter 欄位之資料
  readonly currentPollSummary = computed<SchedulePollSummary | null>(() => {
    const poll = this.currentPoll();
    if (!poll) return null;

    const slots = poll.slots ?? [];
    const allVoters = new Set<string>();
    slots.forEach(slot => {
      (slot.voterStudentIds ?? []).forEach(id => allVoters.add(id));
      (slot.voterNames ?? []).forEach(name => allVoters.add(name));
    });

    const rankedSlots = [...slots].sort((a, b) => {
      if (b.voteCount !== a.voteCount) {
        return b.voteCount - a.voteCount;
      }
      return a.date.localeCompare(b.date) || a.startTime.localeCompare(b.startTime);
    });

    const recommended = rankedSlots.find(s => s.voteCount > 0) || null;
    const selectedSlotIds = getConfirmedSlotIds(poll);

    return {
      pollId: poll.id,
      title: poll.title,
      status: poll.status,
      minThreshold: poll.minThreshold,
      selectedSlotIds,
      selectedSlotId: selectedSlotIds[0] || null,
      totalVoters: poll.totalVoters || allVoters.size,
      recommendedSlotId: recommended ? recommended.id : null,
      rankedSlots
    };
  });

  // 當前課程學員名冊 Computed
  readonly currentCourseEnrollments = computed(() => {
    const course = this.currentCourse();
    if (!course) return [];
    return this.courseEnrollments().filter(e => e.courseId === course.id && e.status === 'active');
  });

  readonly currentCourseEnrolledStudents = computed(() => {
    const enrs = this.currentCourseEnrollments();
    const students = this.students();
    return enrs.map(e => {
      const stu = students.find(s => s.id === e.studentId);
      const activePack = this.getActiveTicketPack(e.studentId);
      return {
        enrollment: e,
        student: stu,
        activePack
      };
    });
  });

  // 遠端同步 Signals
  readonly isSyncing = signal<boolean>(false);
  readonly isOnline = signal<boolean>(true);
  readonly lastSyncError = signal<string | null>(null);
  /** 正在與後端同步中之票卡微調 id（同一張票卡同步完成前不接受下一次調整） */
  readonly pendingPackAdjustIds = signal<ReadonlySet<string>>(new Set());
  /** 票卡逐堂微調遭伺服器拒絕並還原時之提示訊息 */
  readonly packAdjustError = signal<string | null>(null);
  /** 正在向後端建立中之學員 id（建立完成前停用該學員之編輯、刪除與票卡操作） */
  readonly pendingStudentCreateIds = signal<ReadonlySet<string>>(new Set());
  /** 新增學員同步失敗時之提示訊息（伺服器拒絕並已還原，或無法連線而尚未同步） */
  readonly studentCreateError = signal<string | null>(null);
  /** 名冊、課堂或期班註冊載入失敗時之提示訊息（顯示於教務頁面） */
  readonly rosterLoadError = signal<string | null>(null);
  /** 儲存失敗時已無畫面等候其結果（如已離開頁面）之提示訊息；顯示於教務頁面，由使用者關閉 */
  readonly unseenSaveError = signal<string | null>(null);

  /** 學員本人檔案（含票卡）與出勤歷程；僅已綁定學員登入時載入，不寫入 localStorage */
  readonly myStudentRecord = signal<StudentWithActivePack | null>(null);
  readonly myAttendanceHistory = signal<StudentOwnAttendanceItem[]>([]);
  readonly myRecordError = signal<string | null>(null);

  /** 登入身分：僅於使用者、角色、綁定學員或綁定狀態改變時變動 */
  private readonly signedInIdentity = computed<User | null>(() => this.auth?.currentUser() ?? null, {
    equal: (a, b) =>
      a?.id === b?.id && a?.role === b?.role && a?.studentId === b?.studentId && a?.isLinked === b?.isLinked
  });
  /** 目前登入身分進行中之載入；身分改變或重新載入時取消 */
  private identityLoad = new Subscription();
  /** 最近一次期班資料載入；開始新的載入或身分改變時取消，使較晚抵達之舊回應不會套用 */
  private courseDataLoad = Subscription.EMPTY;
  /** 已接受之儲存次數；儲存送出時記錄，接受時比對，以判斷送出後是否另有儲存先被接受 */
  private acceptedSaves = 0;
  /** 最近一次學員與票卡之單獨重新載入 */
  private studentsLoad = Subscription.EMPTY;
  /** 最近一次全部期班名冊之載入 */
  private enrollmentsLoad = Subscription.EMPTY;

  // 當前選取狀態
  readonly selectedCourseId = signal<string>('course-1');
  readonly selectedSessionId = signal<string>('session-upcoming');
  readonly selectedStudentId = signal<string>('stu-1');

  // 1. 當前課程 Computed
  readonly currentCourse = computed(() => {
    const id = this.selectedCourseId();
    return this.courses().find(c => c.id === id) || this.courses()[0];
  });

  // 2. 當前課程包含之課堂清單 Computed
  readonly currentCourseSessions = computed(() => {
    const course = this.currentCourse();
    if (!course) return [];
    return this.sessions()
      .filter(s => s.courseId === course.id)
      .sort((a, b) => a.date.localeCompare(b.date) || a.startTime.localeCompare(b.startTime))
      .map((s, idx) => ({
        ...s,
        sessionIndex: idx + 1
      }));
  });

  // 3. 全期課程總體財務與營運統計 Computed
  readonly currentCourseFinancials = computed<CourseFinancialStats>(() => {
    const course = this.currentCourse();
    const sessions = this.currentCourseSessions();

    if (!course) {
      return {
        courseId: '',
        courseTitle: '',
        totalSessions: 0,
        completedSessions: 0,
        scheduledSessions: 0,
        totalVenueCost: 0,
        totalTeacherFee: 0,
        totalOtherCost: 0,
        totalCost: 0,
        totalRevenue: 0,
        accumulatedNetProfit: 0,
        averageAttendanceRate: 0
      };
    }

    const allAttendance = this.attendance();
    let totalVenueCost = 0;
    let totalTeacherFee = 0;
    let totalOtherCost = 0;
    let totalRevenue = 0;
    let completedCount = 0;
    let scheduledCount = 0;
    let totalAttendedCount = 0;
    let totalEnrolledCount = 0;

    for (const s of sessions) {
      if (s.status === 'completed') {
        completedCount++;
      } else if (s.status === 'scheduled') {
        scheduledCount++;
      }

      if (s.status !== 'cancelled') {
        const vCost = s.venueCost ?? course.defaultVenueCost ?? 1000;
        const tCost = s.teacherFee ?? course.defaultTeacherFee ?? 2500;
        const oCost = s.otherCost ?? 0;
        totalVenueCost += vCost;
        totalTeacherFee += tCost;
        totalOtherCost += oCost;

        totalRevenue += this.revenueOf(s);
        // 出席率僅以出勤紀錄計算，不含由期班名冊帶入之學員
        const records = allAttendance.filter(a => a.sessionId === s.id);
        totalAttendedCount += records.filter(r => r.status === 'attended').length;
        totalEnrolledCount += records.length;
      }
    }

    // 師資費為目標收入，由結餘支付，不列入成本
    const totalCost = totalVenueCost + totalOtherCost;
    const accumulatedNetProfit = totalRevenue - totalCost;
    const averageAttendanceRate = totalEnrolledCount > 0
      ? Math.round((totalAttendedCount / totalEnrolledCount) * 100)
      : 0;

    return {
      courseId: course.id,
      courseTitle: course.title,
      totalSessions: course.totalSessions,
      completedSessions: completedCount,
      scheduledSessions: scheduledCount,
      totalVenueCost,
      totalTeacherFee,
      totalOtherCost,
      totalCost,
      totalRevenue,
      accumulatedNetProfit,
      averageAttendanceRate
    };
  });

  // 4. 學員在該課程各堂課的出席狀態與進度明細 Computed
  readonly currentCourseStudentProgress = computed<StudentCourseProgress[]>(() => {
    const course = this.currentCourse();
    const sessions = this.currentCourseSessions();
    if (!course) return [];

    const students = this.students();
    const allAttendance = this.attendance();

    return students.map(stu => {
      let attendedCount = 0;
      let leaveCount = 0;
      let absentCount = 0;
      let registeredCount = 0;

      const sessionDetails: StudentCourseSessionDetail[] = sessions.map((s, idx) => {
        const rec = allAttendance.find(a => a.sessionId === s.id && a.studentId === stu.id);
        const sessionIndex = s.sessionIndex ?? (idx + 1);
        if (!rec) {
          return {
            sessionId: s.id,
            sessionIndex,
            date: s.date,
            status: 'unregistered' as const
          };
        }

        if (rec.status === 'attended') attendedCount++;
        else if (rec.status === 'leave_advance' || rec.status === 'leave_late') leaveCount++;
        else if (rec.status === 'absent') absentCount++;
        else if (rec.status === 'registered') registeredCount++;

        return {
          sessionId: s.id,
          sessionIndex,
          date: s.date,
          status: rec.status,
          signedAt: rec.signedAt
        };
      });

      const totalCourseSessions = course.totalSessions || (sessions.length > 0 ? sessions.length : 1);
      const attendanceRate = totalCourseSessions > 0
        ? Math.round((attendedCount / totalCourseSessions) * 100)
        : 0;

      return {
        studentId: stu.id,
        studentName: stu.name,
        attendedCount,
        leaveCount,
        absentCount,
        registeredCount,
        totalCourseSessions,
        attendanceRate,
        sessionDetails
      };
    });
  });

  /**
   * 5. 當前課堂 Computed：所選課堂屬於其他期班時為 undefined，避免顯示或操作非所選期班之課堂；
   * 未歸屬期班之課堂可直接選取。所選課堂不存在時，僅在第一堂屬於所選期班時以其代替；沒有任何期班時不限制。
   */
  readonly currentSession = computed<ClassSession | undefined>(() => {
    const id = this.selectedSessionId();
    const course = this.currentCourse();
    const sessions = this.sessions();
    const selected = sessions.find(s => s.id === id);
    const session = selected ?? sessions[0];
    if (!course || session?.courseId === course.id) return session;
    return selected && !selected.courseId ? selected : undefined;
  });

  /** 當前課堂是否已結束，與課堂名冊採用相同之目前時間 */
  readonly currentSessionEnded = computed(() => {
    const session = this.currentSession();
    return !!session && hasSessionEnded(session, this.now());
  });

  /** 課堂名冊：僅含該堂之出勤紀錄 */
  private sessionRoster(session: ClassSession): AttendanceRecord[] {
    return this.attendance().filter(a => a.sessionId === session.id);
  }

  private revenueOf(session: ClassSession): number {
    return sessionRevenue(session, this.sessionRoster(session), {
      packs: this.ticketPacks(),
      now: this.now(),
      courseFee: this.courses().find(c => c.id === session.courseId)?.defaultFeePerStudent
    });
  }

  // 6. 當前課堂所有學生簽到記錄 Computed
  readonly currentSessionAttendance = computed(() => {
    const curr = this.currentSession();
    if (!curr) return [];
    const stuList = this.students();

    return this.sessionRoster(curr).map(rec => {
      const stu = stuList.find(s => s.id === rec.studentId) || { id: rec.studentId, name: rec.studentName || '未知名稱', phone: '', registeredAt: '' };
      const activePack = this.getActiveTicketPack(rec.studentId);

      return {
        ...rec,
        student: stu,
        activePack
      };
    });
  });

  // 7. 當前課堂財務與開班門檻損益 Computed
  readonly currentSessionFinancials = computed<SessionFinancialStats>(() => {
    const curr = this.currentSession();
    if (!curr) {
      return {
        totalCapacity: 10,
        expectedAttendees: 0,
        actualAttendedCount: 0,
        advanceLeaveCount: 0,
        lateLeaveCount: 0,
        absentCount: 0,
        minThreshold: 4,
        isAtRisk: false,
        effectiveRevenue: 0,
        venueCost: 1000,
        teacherFee: 2500,
        otherCost: 0,
        totalCost: 1000,
        estimatedNetProfit: -1000,
        breakEvenAttendees: 2,
        targetAttendees: 6
      };
    }

    const records = this.currentSessionAttendance();
    let attended = 0;
    let registered = 0;
    let advanceLeave = 0;
    let lateLeave = 0;
    let absent = 0;

    for (const r of records) {
      switch (r.status) {
        case 'attended':
          attended++;
          break;
        case 'registered':
          registered++;
          break;
        case 'leave_advance':
          advanceLeave++;
          break;
        case 'leave_late':
          lateLeave++;
          break;
        case 'absent':
          absent++;
          break;
      }
    }

    const expectedAttendees = registered + attended;
    const effectiveRevenue = this.revenueOf(curr);
    const venueCost = curr.venueCost;
    const teacherFee = curr.teacherFee ?? 2500;
    const otherCost = curr.otherCost ?? 0;
    // 師資費為目標收入，由結餘支付，不列入成本
    const totalCost = venueCost + otherCost;
    // 已取消課堂不計營收與結餘，與全期統計一致
    const estimatedNetProfit = curr.status === 'cancelled' ? 0 : effectiveRevenue - totalCost;
    const breakEvenAttendees = Math.ceil(totalCost / (curr.feePerStudent || 1));
    const targetAttendees = Math.ceil((totalCost + teacherFee) / (curr.feePerStudent || 1));
    const isAtRisk = expectedAttendees < curr.minThreshold;

    return {
      totalCapacity: curr.maxCapacity,
      expectedAttendees,
      actualAttendedCount: attended,
      advanceLeaveCount: advanceLeave,
      lateLeaveCount: lateLeave,
      absentCount: absent,
      minThreshold: curr.minThreshold,
      isAtRisk,
      effectiveRevenue,
      venueCost,
      teacherFee,
      otherCost,
      totalCost,
      estimatedNetProfit,
      breakEvenAttendees,
      targetAttendees
    };
  });

  // 4. 當前選取的學生 Computed (供學員自助手機能查閱)
  readonly currentStudent = computed(() => {
    const id = this.selectedStudentId();
    return this.students().find(s => s.id === id);
  });

  getActiveTicketPack(studentId: string): TicketPack | undefined {
    return this.ticketPacks()
      .filter(p => p.studentId === studentId && p.remainingCount > 0)
      .sort((a, b) => a.expiryDate.localeCompare(b.expiryDate) || a.purchaseDate.localeCompare(b.purchaseDate))[0];
  }

  getTotalRemainingCount(studentId: string): number {
    return this.ticketPacks()
      .filter(p => p.studentId === studentId && p.remainingCount > 0)
      .reduce((acc, p) => acc + p.remainingCount, 0);
  }

  readonly currentStudentPack = computed(() => {
    const id = this.selectedStudentId();
    return this.getActiveTicketPack(id);
  });

  readonly currentStudentAttendanceRecord = computed(() => {
    const curr = this.currentSession();
    const stuId = this.selectedStudentId();
    if (!curr) return null;
    return this.attendance().find(a => a.sessionId === curr.id && a.studentId === stuId);
  });

  // 5. 所有學生及其票卡總覽 Computed
  readonly studentsWithPacks = computed<StudentWithActivePack[]>(() => {
    const stus = this.students();

    return stus.map(stu => {
      const activePack = this.getActiveTicketPack(stu.id);
      const totalRemainingCount = this.getTotalRemainingCount(stu.id);
      const stuPacks = this.ticketPacks().filter(p => p.studentId === stu.id);

      return {
        ...stu,
        activePack,
        ticketPacks: stuPacks,
        totalRemainingCount,
        daysUntilExpiry: undefined,
        isNearExpiry: false
      };
    });
  });

  constructor() {
    if (!this.api?.isAvailable) {
      this.loadInitialData();
    } else {
      if (this.isStaff()) this.restoreSavedState();

      effect(onCleanup => {
        const user = this.signedInIdentity();
        untracked(() => this.loadForIdentity(user));
        onCleanup(() => {
          this.identityLoad.unsubscribe();
          this.courseDataLoad.unsubscribe();
          this.studentsLoad.unsubscribe();
          this.enrollmentsLoad.unsubscribe();
        });
      });
    }

    // 當狀態改變時自動同步至 LocalStorage；API 可用時僅教務身分寫入
    effect(() => {
      if (this.api?.isAvailable && !this.isStaff()) return;
      const stateToSave = {
        savedBy: this.signedInIdentity()?.id ?? null,
        courses: this.courses(),
        courseEnrollments: this.courseEnrollments(),
        selectedCourseId: this.selectedCourseId(),
        students: this.students(),
        ticketPacks: this.ticketPacks(),
        sessions: this.sessions(),
        attendance: this.attendance(),
        selectedSessionId: this.selectedSessionId(),
        selectedStudentId: this.selectedStudentId()
      };
      try {
        // 手寫簽名屬個資且體積大，不留存於裝置
        localStorage.setItem(
          STORAGE_KEY,
          JSON.stringify(stateToSave, (key, value) => (key === 'signatureDataUrl' ? undefined : value))
        );
      } catch (e) {
        console.warn('Could not save to localStorage', e);
      }
    });
  }

  private isStaff(): boolean {
    const role = this.signedInIdentity()?.role;
    return role === 'admin' || role === 'teacher';
  }

  private refreshNow(): void {
    this.now.set(Date.now());
  }

  /** 回傳判斷函式：登入身分自呼叫當下起已改變時為 true，此時之回應一律丟棄 */
  private identityGuard(): () => boolean {
    const user = this.signedInIdentity();
    return () => this.signedInIdentity() !== user;
  }

  /** 依登入身分載入資料：教務載入名冊，已綁定學員僅載入本人資料，其餘不發出請求 */
  private loadForIdentity(user: User | null): void {
    this.studentCreateError.set(null);
    this.unseenSaveError.set(null);
    this.myStudentRecord.set(null);
    this.myAttendanceHistory.set([]);
    this.myRecordError.set(null);
    this.myCoursePolls.set([]);
    this.myCoursePollsError.set(null);

    if (user?.role === 'admin' || user?.role === 'teacher') {
      this.refreshFromBackend();
      return;
    }
    this.clearRoster();
    this.loadMyStudentRecord();
  }

  /** 清空名冊資料與裝置快取；保留選取之課程與課堂 id，供下次教務登入沿用 */
  private clearRoster(): void {
    localStorage.removeItem(STORAGE_KEY);
    this.courses.set([]);
    this.courseEnrollments.set([]);
    this.students.set([]);
    this.ticketPacks.set([]);
    this.sessions.set([]);
    this.attendance.set([]);
    this.selectedStudentId.set('');
    this.isSyncing.set(false);
    this.lastSyncError.set(null);
    this.rosterLoadError.set(null);
    this.packAdjustError.set(null);
    this.pendingStudentCreateIds.set(new Set());
    this.pendingPackAdjustIds.set(new Set());
    this.schedulePolls.set([]);
    this.pollStudentLinks.set(null);
    this.pollActionResult.set(null);
  }

  /** 已綁定學員：載入本人檔案與出勤歷程；兩者皆成功才套用，使票卡與歷程為同一時點之資料 */
  loadMyStudentRecord(): void {
    const api = this.api;
    const user = this.signedInIdentity();
    if (!api?.isAvailable || user?.role !== 'student' || !user.isLinked || !user.studentId) return;

    const isStale = this.identityGuard();
    this.identityLoad.unsubscribe();
    this.myRecordError.set(null);
    this.identityLoad = forkJoin({
      student: api.getStudentById(user.studentId),
      history: api.getStudentAttendance(user.studentId)
    }).subscribe({
      next: ({ student, history }) => {
        if (isStale()) return;
        this.myStudentRecord.set(student);
        this.myAttendanceHistory.set(history);
      },
      error: (err: unknown) => {
        if (isStale()) return;
        this.myRecordError.set(
          this.isServerUnreachable(err) ? SCHEDULE_POLL_OFFLINE_MESSAGE : MY_RECORD_LOAD_FAILED_MESSAGE
        );
      }
    });
  }

  // 從後端 FastAPI 服務重整最新資料（僅教務身分發出請求）；失敗時保留現有資料並回報錯誤
  refreshFromBackend(): void {
    const api = this.api;
    if (!api?.isAvailable || !this.isStaff()) return;

    const isStale = this.identityGuard();
    this.identityLoad.unsubscribe();
    this.studentsLoad.unsubscribe();
    this.enrollmentsLoad.unsubscribe();
    this.isSyncing.set(true);

    let loadError: unknown = null;
    const orNull = <T>(source: Observable<T>): Observable<T | null> =>
      source.pipe(catchError((err: unknown) => {
        loadError ??= err ?? new Error('API sync failed');
        return of(null);
      }));
    this.identityLoad = forkJoin({
      courses: orNull(api.getCourses()),
      students: orNull(api.getStudents()),
      sessions: orNull(api.getSessions())
    }).subscribe(({ courses, students, sessions }) => {
      if (isStale()) return;
      this.refreshNow();
      this.isSyncing.set(false);
      this.rosterLoadError.set(loadError ? this.rosterErrorMessage(loadError) : null);

      if (!students || !sessions) {
        this.isOnline.set(false);
        this.lastSyncError.set((loadError as Error | null)?.message || 'API sync failed');
        return;
      }

      this.isOnline.set(true);
      this.lastSyncError.set(null);
      this.applyStudents(students);
      this.sessions.set(sessions);

      if (courses) {
        this.courses.set(courses);
        if (!courses.find(c => c.id === this.selectedCourseId())) {
          this.selectedCourseId.set(courses[0]?.id ?? '');
        }
        const courseIds = courses.map(c => c.id);
        this.courseEnrollments.update(list => list.filter(e => courseIds.includes(e.courseId)));
        this.loadAllEnrollments();
      }
      // 其他期班之出勤保留至該期班被選取時更新，僅移除課堂已不存在之紀錄
      const sessionIds = new Set(sessions.map(s => s.id));
      this.attendance.update(list => list.filter(a => sessionIds.has(a.sessionId)));

      if (!sessions.find(s => s.id === this.selectedSessionId())) {
        // 第一堂屬於其他期班時仍保留其編號，切換至該期班即沿用；未歸屬期班者不代替沒有課堂之期班
        const first = sessions[0];
        const course = this.currentCourse();
        const isCourseEmpty = !!course && !sessions.some(s => s.courseId === course.id);
        this.selectedSessionId.set(first && (first.courseId || !isCourseEmpty) ? first.id : '');
      }

      this.loadCourseData(false);
    });
  }

  /** 載入全部期班之註冊名冊 */
  private loadAllEnrollments(): void {
    const api = this.api;
    if (!api?.isAvailable) return;
    this.enrollmentsLoad.unsubscribe();
    this.enrollmentsLoad = this.loadCourseEnrollments(api, this.courses().map(c => c.id)).subscribe();
  }

  /**
   * 載入目前畫面所需之出勤與期班名冊：所選期班及目前課堂所屬期班；目前課堂未歸屬期班時載入該堂出勤。
   * 取代範圍於送出請求時決定，載入期間新增之課堂不受影響。
   */
  private loadCourseData(reloadEnrollments = true): void {
    const api = this.api;
    if (!api?.isAvailable || !this.isStaff()) return;

    const sessions = this.sessions();
    const current = this.currentSession();
    const courseIds = [...new Set([this.currentCourse()?.id, current?.courseId])]
      .filter((id): id is string => !!id && sessions.some(s => s.courseId === id));

    const loads: Observable<unknown>[] = courseIds.map(id => this.loadAttendance(
      api.getCourseAttendance(id),
      sessions.filter(s => s.courseId === id).map(s => s.id)
    ));
    if (current && !current.courseId) {
      loads.push(this.loadAttendance(api.getSessionAttendance(current.id), [current.id]));
    }
    if (reloadEnrollments && courseIds.length > 0) {
      loads.push(this.loadCourseEnrollments(api, courseIds));
    }

    this.courseDataLoad.unsubscribe();
    this.courseDataLoad = merge(...loads).subscribe();
  }

  /** 以伺服器紀錄取代指定課堂之出勤（含空結果）；失敗時保留現有紀錄並顯示錯誤 */
  private loadAttendance(request: Observable<AttendanceRecord[]>, sessionIds: string[]): Observable<AttendanceRecord[]> {
    const isStale = this.identityGuard();
    return request.pipe(
      catchError((err: unknown) => {
        this.reportRosterError(err, isStale);
        return EMPTY;
      }),
      tap(records => {
        if (isStale()) return;
        this.refreshNow();
        const replaced = new Set([...sessionIds, ...records.map(r => r.sessionId)]);
        this.attendance.set([...this.attendance().filter(a => !replaced.has(a.sessionId)), ...records]);
      })
    );
  }

  /** 以伺服器名冊取代指定期班之註冊紀錄；其他期班與載入失敗之期班保留現有紀錄 */
  private loadCourseEnrollments(api: BalletApiService, courseIds: string[]): Observable<(CourseEnrollment[] | null)[]> {
    const isStale = this.identityGuard();
    const requests = courseIds.map(courseId =>
      api.getCourseStudents(courseId).pipe(catchError((err: unknown) => {
        this.reportRosterError(err, isStale);
        return of(null);
      }))
    );
    return forkJoin(requests).pipe(tap(lists => {
      if (isStale()) return;
      const loadedIds = new Set(courseIds.filter((_, i) => lists[i]));
      this.courseEnrollments.set([
        ...this.courseEnrollments().filter(e => !loadedIds.has(e.courseId)),
        ...lists.flatMap(list => list ?? [])
      ]);
    }));
  }

  private reportRosterError(err: unknown, isStale: () => boolean): void {
    if (!isStale()) this.rosterLoadError.set(this.rosterErrorMessage(err));
  }

  /** 登入身分於回應抵達前已改變時，略過其後之 next 與 error，僅通知完成 */
  private currentIdentityOnly<T>(): MonoTypeOperatorFunction<T> {
    const isStale = this.identityGuard();
    return source => source.pipe(
      filter(() => !isStale()),
      catchError((err: unknown) => (isStale() ? EMPTY : throwError(() => err)))
    );
  }

  /**
   * 送出須經伺服器確認之儲存：接受後才以 apply 更新狀態，失敗時狀態不變並回傳錯誤訊息。
   * 登入身分已改變時，成功回應不寫入狀態，亦不發出結果。
   */
  private confirmSave<T>(
    action: string,
    subject: string,
    request: Observable<T>,
    apply: (response: T) => SaveResult,
    unreachableMessage = `無法連線至伺服器，無法確認${action}是否完成；請重新整理確認後再試`
  ): Observable<SaveResult> {
    const isStale = this.identityGuard();
    const sentAt = this.acceptedSaves;
    return this.runToCompletion(subject, request.pipe(
      map(response => ({ response })),
      catchError((err: unknown) => of({
        message: this.saveErrorMessage(err, action, unreachableMessage),
        unconfirmed: this.isServerUnreachable(err)
      })),
      filter(outcome => 'message' in outcome || !isStale()),
      map((outcome): SaveResult =>
        'message' in outcome
          ? { success: false, message: outcome.message, unconfirmed: outcome.unconfirmed }
          : this.applyWithFreshLoads(() => apply(outcome.response), sentAt)
      )
    ));
  }

  /**
   * 套用已接受之儲存，並重新送出套用前即在進行中之載入：其回應可能早於本次儲存，會蓋回舊資料。
   * 套用時已重新送出之載入不再重複送出。
   * 送出後若另有儲存先被接受，本次回應所附之學員票卡可能早於該儲存，會蓋回其結果，故重新載入學員與票卡餘額；
   * 仍在進行中之學員載入是在該儲存接受後才送出，已含其結果，不另送出。
   */
  private applyWithFreshLoads(apply: () => SaveResult, sentAt: number): SaveResult {
    const { identityLoad, studentsLoad, enrollmentsLoad, courseDataLoad } = this;
    this.refreshNow();
    const result = apply();

    if (this.isSyncing() && this.identityLoad === identityLoad) this.refreshFromBackend();
    if (this.studentsLoad === studentsLoad && !studentsLoad.closed) this.reloadStudents();
    const reloadEnrollments = this.enrollmentsLoad === enrollmentsLoad && !enrollmentsLoad.closed;
    if (reloadEnrollments) this.loadAllEnrollments();
    if (this.courseDataLoad === courseDataLoad && !courseDataLoad.closed) this.loadCourseData(!reloadEnrollments);
    const overlapped = this.acceptedSaves !== sentAt;
    this.acceptedSaves++;
    if (overlapped && !this.isSyncing() && this.studentsLoad.closed) this.reloadStudents();
    return result;
  }

  /**
   * 立即執行一次並保留結果；呼叫端取消訂閱（如離開頁面）不會中斷儲存，重複訂閱不會重複送出。
   * 失敗抵達時若已無訂閱者，改以 unseenSaveError 顯示；同步完成者由呼叫端隨後訂閱取得，不在此列。
   */
  private runToCompletion(subject: string, source: Observable<SaveResult>): Observable<SaveResult> {
    const isStale = this.identityGuard();
    const result = new ReplaySubject<SaveResult>(1);
    let returned = false;
    source.pipe(tap(value => {
      if (!returned || value.success || result.observed || isStale()) return;
      const message = `【${subject}】${value.message}`;
      this.unseenSaveError.update(previous => (previous ? `${previous}；${message}` : message));
    })).subscribe(result);
    returned = true;
    return result.asObservable();
  }

  private saveErrorMessage(err: unknown, action: string, unreachableMessage: string): string {
    if (this.isServerUnreachable(err)) return unreachableMessage;
    if (err instanceof HttpErrorResponse && err.status === 401) return '登入已過期，請重新登入';
    return `${action}失敗：${this.extractErrorDetail(err) ?? '伺服器發生錯誤，請稍後再試'}`;
  }

  /** 重新載入學員與票卡餘額；整體重新整理進行中時改為重新整理，失敗時保留現有資料並顯示錯誤 */
  reloadStudents(): void {
    if (!this.api?.isAvailable || !this.isStaff()) return;
    if (this.isSyncing()) {
      this.refreshFromBackend();
      return;
    }
    const isStale = this.identityGuard();
    this.studentsLoad.unsubscribe();
    this.studentsLoad = this.api.getStudents().subscribe({
      next: students => {
        if (!isStale()) this.applyStudents(students);
      },
      error: (err: unknown) => this.reportRosterError(err, isStale)
    });
  }

  private applyStudents(students: StudentWithActivePack[]): void {
    this.students.set(students);
    this.ticketPacks.set(students.flatMap(s =>
      s.ticketPacks?.length ? s.ticketPacks : s.activePack ? [s.activePack] : []
    ));
  }

  private rosterErrorMessage(err: unknown): string {
    if (this.isServerUnreachable(err)) return ROSTER_OFFLINE_MESSAGE;
    const detail = this.extractErrorDetail(err);
    return detail ? `名冊與課堂資料載入失敗：${detail}` : ROSTER_LOAD_FAILED_MESSAGE;
  }

  // 手寫簽名簽到核心 (iPad 模式 A)
  checkInWithSignature(studentId: string, signatureDataUrl: string): Observable<SaveResult> {
    const session = this.currentSession();
    if (!session) return of({ success: false, message: '查無當前課程' });

    const student = this.students().find(s => s.id === studentId);
    if (!student) return of({ success: false, message: '查無該學員' });

    const pack = this.getActiveTicketPack(studentId);
    if (!pack) return of({ success: false, message: `${student.name} 的票卡堂數已用罄，請先儲值！` });

    const request: Observable<Pick<CheckInResponse, 'record'>> = this.api?.isAvailable
      ? this.api.checkIn(session.id, studentId, signatureDataUrl)
      : of({ record: this.localCheckInRecord(session, student, pack, signatureDataUrl) });

    return this.confirmSave('簽到', student.name, request, ({ record }) => {
      const { student: owner, ...attendance } = record;
      this.upsertAttendance(attendance);
      const packs = owner?.ticketPacks;
      if (packs) {
        this.ticketPacks.set([...this.ticketPacks().filter(p => p.studentId !== studentId), ...packs]);
      }
      this.loadCourseData();
      const remaining = this.getActiveTicketPack(studentId)?.remainingCount ?? 0;
      return { success: true, message: `${student.name} 簽到成功！剩餘 ${remaining} 堂。` };
    });
  }

  /** 無 API 之單機模式：產生與伺服器回應相同結構之簽到紀錄 */
  private localCheckInRecord(
    session: ClassSession, student: Student, pack: TicketPack, signatureDataUrl: string
  ): CheckInResponse['record'] {
    const now = new Date();
    const pad = (n: number): string => String(n).padStart(2, '0');
    const remainingCount = pack.remainingCount - 1;
    return {
      id: `att-${session.id}-${student.id}`,
      sessionId: session.id,
      studentId: student.id,
      studentName: student.name,
      status: 'attended',
      signatureDataUrl,
      signedAt: `${pad(now.getHours())}:${pad(now.getMinutes())}:${pad(now.getSeconds())}`,
      deductedCount: 1,
      ticketPackId: pack.id,
      unitPrice: packUnitPrice(pack),
      remark: '教室 iPad 現場手寫簽到',
      student: {
        ...student,
        ticketPacks: this.ticketPacks()
          .filter(p => p.studentId === student.id)
          .map(p => (p.id === pack.id ? { ...p, remainingCount, status: this.computePackStatus(remainingCount) } : p))
      }
    };
  }

  // 學員端提出請假 (手動確認或依參數判斷提前/逾期請假)
  requestLeave(studentId: string, reason?: string, isAdvance?: boolean): { success: boolean; isAdvance: boolean; message: string } {
    const session = this.currentSession();
    if (!session) return { success: false, isAdvance: false, message: '查無當前課程' };

    const student = this.students().find(s => s.id === studentId);
    if (!student) return { success: false, isAdvance: false, message: '查無該學員' };

    const pack = this.getActiveTicketPack(studentId);

    let advance = isAdvance;
    if (advance === undefined) {
      if (typeof window !== 'undefined' && typeof window.confirm === 'function') {
        advance = window.confirm(
          `請確認學員【${student.name}】之請假性質：\n\n・點擊「確定」：提前請假（開課 24 小時前，保留堂數不扣除）\n・點擊「取消」：逾期請假（開課 24 小時內，扣抵 1 堂場租）`
        );
      } else {
        advance = true;
      }
    }

    const hoursLeft = advance ? 36 : 12;
    const now = new Date().toISOString();

    if (advance) {
      // 24 小時前：不扣堂數
      const newRecord: AttendanceRecord = {
        id: `att-${session.id}-${studentId}`,
        sessionId: session.id,
        studentId,
        studentName: student.name,
        status: 'leave_advance',
        deductedCount: 0,
        ticketPackId: null,
        unitPrice: null,
        leaveRequestedAt: now,
        leaveReason: reason || '提前請假 (保有堂數)',
        remark: '開課 24 小時前線上請假，完整保留堂數'
      };

      this.upsertAttendance(newRecord);

      // 背景非同步同步至後端 API
      if (this.api?.isAvailable) {
        this.api.requestLeave(session.id, studentId, reason, hoursLeft).pipe(this.currentIdentityOnly()).subscribe({
          next: (res) => {
            if (res.record) {
              this.upsertAttendance(res.record);
              if (res.record.activePack) {
                this.upsertTicketPack(res.record.activePack);
              }
            }
            this.loadCourseData();
          },
          error: (err) => {
            console.warn('Background leave request sync failed', err);
            this.lastSyncError.set(err.message || '請假同步失敗');
          }
        });
      }

      return {
        success: true,
        isAdvance: true,
        message: `學員【${student.name}】已成功辦理提前請假，堂數完整保留不扣除。`
      };
    } else {
      // 24 小時內：扣除 1 堂（場租防虧損規則）
      if (pack && pack.remainingCount > 0) {
        const updatedPacks = this.ticketPacks().map(p => {
          if (p.id === pack.id) {
            const remaining = p.remainingCount - 1;
            return {
              ...p,
              remainingCount: remaining,
              status: remaining <= 0 ? ('depleted' as const) : ('active' as const)
            };
          }
          return p;
        });
        this.ticketPacks.set(updatedPacks);
      }

      const newRecord: AttendanceRecord = {
        id: `att-${session.id}-${studentId}`,
        sessionId: session.id,
        studentId,
        studentName: student.name,
        status: 'leave_late',
        deductedCount: 1,
        ticketPackId: pack?.id ?? null,
        unitPrice: packUnitPrice(pack),
        leaveRequestedAt: now,
        leaveReason: reason || '逾時請假 (分攤場租扣堂)',
        remark: '開課 24 小時內請假，依規則扣抵 1 堂場租'
      };

      this.upsertAttendance(newRecord);

      // 背景非同步同步至後端 API
      if (this.api?.isAvailable) {
        this.api.requestLeave(session.id, studentId, reason, hoursLeft).pipe(this.currentIdentityOnly()).subscribe({
          next: (res) => {
            if (res.record) {
              this.upsertAttendance(res.record);
              if (res.record.activePack) {
                this.upsertTicketPack(res.record.activePack);
              }
            }
            this.loadCourseData();
          },
          error: (err) => {
            console.warn('Background leave request sync failed', err);
            this.lastSyncError.set(err.message || '請假同步失敗');
          }
        });
      }

      return {
        success: true,
        isAdvance: false,
        message: `學員【${student.name}】逾時請假（未達開課24小時前），已完成請假紀錄，並依教室場租分攤規定扣抵 1 堂。`
      };
    }
  }

  // 取消請假，恢復預約出席
  cancelLeave(studentId: string) {
    const session = this.currentSession();
    if (!session) return;

    const existingRec = this.attendance().find(
      a => a.sessionId === session.id && a.studentId === studentId
    );

    // 若先前是逾時請假被扣堂，取消請假時歸還堂數
    if (existingRec && existingRec.status === 'leave_late' && existingRec.deductedCount > 0) {
      const pack = this.getActiveTicketPack(studentId);
      if (pack) {
        const updatedPacks = this.ticketPacks().map(p => {
          if (p.id === pack.id) {
            return { ...p, remainingCount: p.remainingCount + 1, status: 'active' as const };
          }
          return p;
        });
        this.ticketPacks.set(updatedPacks);
      }
    }

    if (existingRec && (existingRec.status === 'leave_advance' || existingRec.status === 'leave_late')) {
      this.upsertAttendance({
        ...existingRec,
        status: 'registered',
        deductedCount: 0,
        ticketPackId: null,
        unitPrice: null,
        leaveRequestedAt: undefined,
        leaveReason: undefined,
        remark: '取消請假，恢復預約出席'
      });
    }

    // 背景非同步同步至後端 API
    if (this.api?.isAvailable) {
      this.api.cancelLeave(session.id, studentId).pipe(this.currentIdentityOnly()).subscribe({
        next: () => this.loadCourseData(),
        error: (err) => {
          console.warn('Background cancel leave sync failed', err);
          this.lastSyncError.set(err.message || '取消請假同步失敗');
        }
      });
    }
  }

  // 老師手動操作 (如直接幫忙記出席或特例免扣堂)
  setStudentAttendanceStatus(studentId: string, status: AttendanceStatus): Observable<SaveResult> {
    const session = this.currentSession();
    if (!session) return of({ success: false, message: '查無當前課程' });
    const student = this.students().find(s => s.id === studentId);
    if (!student) return of({ success: false, message: STUDENT_NOT_FOUND_MESSAGE });

    const request: Observable<AttendanceRecord & { student?: Student }> = this.api?.isAvailable
      ? this.api.updateAttendanceStatus(session.id, studentId, status, MANUAL_ATTENDANCE_REMARK)
      : of(this.localAttendanceRecord(session, student, status));
    return this.confirmSave('更新出勤狀態', student.name, request, response => {
      // 回應附有學員個人資料，不存入出勤紀錄
      const { activePack, student: _student, ...record } = response;
      this.upsertAttendance(record);
      if (activePack) this.upsertTicketPack(activePack);
      // 票卡用罄後回應不附票卡，餘額以重新載入者為準
      this.reloadStudents();
      this.loadCourseData();
      return { success: true, message: `已更新【${record.studentName}】的出勤狀態` };
    });
  }

  /** 無 API 之單機模式：產生手動變更後之出勤紀錄，並附上扣抵或退還後之票卡 */
  private localAttendanceRecord(session: ClassSession, student: Student, status: AttendanceStatus): AttendanceRecord {
    const existing = this.attendance().find(a => a.sessionId === session.id && a.studentId === student.id);
    const deductedCount = status === 'attended' || status === 'leave_late' || status === 'absent' ? 1 : 0;
    const diff = deductedCount - (existing?.deductedCount ?? 0);
    const pack = this.getActiveTicketPack(student.id)
      ?? (diff < 0 ? this.ticketPacks().find(p => p.studentId === student.id && p.status === 'depleted') : undefined);
    const remainingCount = pack ? Math.min(pack.totalCount, pack.remainingCount - diff) : 0;

    const now = new Date();
    const pad = (n: number): string => String(n).padStart(2, '0');
    const time = `${pad(now.getHours())}:${pad(now.getMinutes())}:${pad(now.getSeconds())}`;
    return {
      ...existing,
      id: existing?.id ?? `att-${session.id}-${student.id}`,
      sessionId: session.id,
      studentId: student.id,
      studentName: student.name,
      status,
      signedAt: status === 'attended' ? (existing?.signedAt || time) : existing?.signedAt,
      deductedCount,
      ...(diff !== 0 && {
        ticketPackId: diff > 0 ? pack?.id ?? null : null,
        unitPrice: diff > 0 ? packUnitPrice(pack) : null
      }),
      remark: MANUAL_ATTENDANCE_REMARK,
      activePack: pack && diff !== 0
        ? { ...pack, remainingCount, status: this.computePackStatus(remainingCount) }
        : undefined
    };
  }

  // 將學員加入期班名冊（同步登錄於尚未結束之課堂）
  enrollStudentInCourse(courseId: string, studentId: string): Observable<SaveResult> {
    const student = this.students().find(s => s.id === studentId);
    if (!student || !this.courses().some(c => c.id === courseId)) {
      return of({ success: false, message: '查無期班課程或學員，請重新整理後再試' });
    }
    const request = this.api?.isAvailable
      ? this.api.enrollStudentInCourse(courseId, { studentId })
      : of(this.localEnrollment(courseId, studentId));
    return this.confirmSave('加入期班名冊', student.name, request, enrollment => {
      this.applyEnrollments(courseId, [enrollment]);
      return { success: true, message: `已將【${student.name}】加入期班名冊` };
    });
  }

  // 將多位現有學員批次加入期班名冊；查無之學員列於結果訊息
  enrollStudentsBatchInCourse(courseId: string, studentIds: string[]): Observable<SaveResult> {
    if (!studentIds?.length || !this.courses().some(c => c.id === courseId)) {
      return of({ success: false, message: '請選擇期班課程與至少一位學員' });
    }
    const uniqueIds = [...new Set(studentIds)];
    const nameOf = (id: string): string | undefined => this.students().find(s => s.id === id)?.name;
    const request: Observable<Pick<CourseEnrollmentBatchResponse, 'enrollments' | 'skippedStudentIds'>> =
      this.api?.isAvailable
        ? this.api.enrollStudentsBatchInCourse(courseId, { studentIds: uniqueIds })
        : of({
            enrollments: uniqueIds.filter(id => nameOf(id)).map(id => this.localEnrollment(courseId, id)),
            skippedStudentIds: uniqueIds.filter(id => !nameOf(id))
          });
    return this.confirmSave('加入期班名冊', `${uniqueIds.length} 位學員`, request, ({ enrollments, skippedStudentIds }) => {
      this.applyEnrollments(courseId, enrollments);
      const skipped = (skippedStudentIds ?? []).map(id => nameOf(id) ?? `編號 ${id}`);
      return skipped.length === 0
        ? { success: true, message: `已將 ${enrollments.length} 位學員加入期班名冊` }
        : {
            success: false,
            message: `已加入 ${enrollments.length} 位學員；下列學員未加入，請重新整理後再試：${skipped.join('、')}`
          };
    });
  }

  // 批次匯入學員並加入期班（以電話比對既有學員，否則建立新學員）；初始票卡建立失敗之學員列於結果訊息
  batchImportStudentsToCourse(courseId: string, items: StudentBatchImportItem[]): Observable<SaveResult> {
    if (!items?.length || !this.courses().some(c => c.id === courseId)) {
      return of({ success: false, message: '請選擇期班課程並提供至少一位學員資料' });
    }
    const request: Observable<Pick<CourseEnrollmentBatchImportResponse, 'enrollments' | 'failedPacks'>> =
      this.api?.isAvailable
        ? this.api.batchImportStudentsToCourse(courseId, { students: items })
        : of({ enrollments: this.localBatchImport(courseId, items) });
    return this.confirmSave('批次匯入學員', `${items.length} 位學員`, request, ({ enrollments, failedPacks }) => {
      this.applyEnrollments(courseId, enrollments);
      this.reloadStudents();
      const failed = (failedPacks ?? []).map(p => `${p.studentName}（${p.reason}）`);
      return failed.length === 0
        ? { success: true, message: `已匯入 ${enrollments.length} 位學員並加入期班名冊` }
        : {
            success: false,
            message: `已匯入 ${enrollments.length} 位學員；下列學員之初始票卡未建立：${failed.join('、')}`
          };
    });
  }

  /**
   * 套用期班註冊紀錄，並為新加入者於該期班尚未結束之課堂補上待簽到紀錄；已在期班者不補，以免復原已移出之課堂。
   * 其後以伺服器之出勤為準；全部期班名冊載入中時，由 applyWithFreshLoads 重新送出，此處不另載入名冊。
   */
  private applyEnrollments(courseId: string, enrollments: CourseEnrollment[]): void {
    const enrolledIds = new Set(
      this.courseEnrollments().filter(e => e.courseId === courseId && e.status === 'active').map(e => e.studentId)
    );
    const studentIds = new Set(enrollments.map(e => e.studentId));
    this.courseEnrollments.set([
      ...this.courseEnrollments().filter(e => e.courseId !== courseId || !studentIds.has(e.studentId)),
      ...enrollments
    ]);

    this.addMissingRosterRows(
      this.sessions().filter(s => s.courseId === courseId && !hasSessionEnded(s, this.now())),
      enrollments.filter(e => !enrolledIds.has(e.studentId)),
      '期班報名自動登錄課堂名冊'
    );
    this.loadCourseData(this.enrollmentsLoad.closed);
  }

  /** 為指定課堂補上註冊學員之待簽到紀錄；已有紀錄之課堂與學員不變更 */
  private addMissingRosterRows(sessions: ClassSession[], enrollments: CourseEnrollment[], remark: string): void {
    const existing = new Set(this.attendance().map(a => `${a.sessionId}|${a.studentId}`));
    const added = sessions.flatMap(s => enrollments
      .filter(e => e.courseId === s.courseId && !existing.has(`${s.id}|${e.studentId}`))
      .map(e => this.registeredRecord(s, e, remark)));
    if (added.length > 0) {
      this.attendance.set([...this.attendance(), ...added]);
    }
  }

  private registeredRecord(session: ClassSession, enrollment: CourseEnrollment, remark: string): AttendanceRecord {
    const { studentId, student } = enrollment;
    return {
      id: `att-${session.id}-${studentId}`,
      sessionId: session.id,
      studentId,
      studentName: this.students().find(s => s.id === studentId)?.name || student?.name || '期班學員',
      status: 'registered',
      deductedCount: 0,
      remark
    };
  }

  /** 無 API 之單機模式：建立或重新啟用註冊紀錄 */
  private localEnrollment(courseId: string, studentId: string): CourseEnrollment {
    const existing = this.courseEnrollments().find(e => e.courseId === courseId && e.studentId === studentId);
    if (existing?.status === 'active') return existing;
    return {
      id: `enr-${courseId}-${studentId}`,
      courseId,
      studentId,
      ...existing,
      enrolledAt: new Date().toISOString().slice(0, 10),
      status: 'active'
    };
  }

  /** 無 API 之單機模式：以電話比對既有學員或建立新學員（含初始票卡） */
  private localBatchImport(courseId: string, items: StudentBatchImportItem[]): CourseEnrollment[] {
    const digits = (phone: string): string => phone.replace(/\D/g, '');
    const studentIds = new Set<string>();
    for (const item of items) {
      const name = item.name?.trim();
      const phone = item.phone?.trim();
      if (!name || !phone) continue;
      const existing = this.students().find(s =>
        !!s.phone && (s.phone.trim() === phone || (digits(phone).length >= 8 && digits(s.phone) === digits(phone)))
      );
      const student = existing ?? this.addStudent({
        name, phone, notes: item.notes?.trim() || undefined, initialPackType: item.initialPackType
      });
      studentIds.add(student.id);
    }
    return [...studentIds].map(id => this.localEnrollment(courseId, id));
  }

  // 自期班名冊移出學員（安全清除未履約之 registered 堂數，完整保留歷史簽到與請假）
  removeStudentFromCourse(courseId: string, studentId: string): Observable<SaveResult> {
    const course = this.courses().find(c => c.id === courseId);
    if (!course) return of({ success: false, message: '查無此期班，請重新整理後再試' });

    const studentName = this.students().find(s => s.id === studentId)?.name ?? '期班學員';
    const request: Observable<unknown> = this.api?.isAvailable
      ? this.api.removeStudentFromCourse(courseId, studentId)
      : of(null);
    return this.confirmSave('移出期班名冊', studentName, request, () => {
      this.courseEnrollments.set(
        this.courseEnrollments().filter(e => !(e.courseId === courseId && e.studentId === studentId))
      );
      const sessionIds = new Set(this.sessions().filter(s => s.courseId === courseId).map(s => s.id));
      this.attendance.set(this.attendance().filter(a =>
        !(a.studentId === studentId && a.status === 'registered' && sessionIds.has(a.sessionId))
      ));
      return { success: true, message: `已將【${studentName}】自期班【${course.title}】名冊中移出` };
    });
  }

  // 手動將學員加入指定課堂名冊（相容舊介面，若所屬期班則同步註冊期班）
  enrollStudentInSession(sessionId: string, studentId: string): Observable<SaveResult> {
    const session = this.sessions().find(s => s.id === sessionId);
    const student = this.students().find(s => s.id === studentId);
    if (!session || !student) {
      return of({ success: false, message: '查無課堂或學員，請重新整理後再試' });
    }
    if (session.courseId) return this.enrollStudentInCourse(session.courseId, studentId);
    if (this.attendance().some(a => a.sessionId === sessionId && a.studentId === studentId)) {
      return of({ success: true, message: `【${student.name}】已在課堂名冊中` });
    }

    const remark = '老師手動加入課堂名冊';
    const local: AttendanceRecord = {
      id: `att-${sessionId}-${studentId}`, sessionId, studentId, studentName: student.name,
      status: 'registered', deductedCount: 0, remark
    };
    const request = this.api?.isAvailable
      ? this.api.updateAttendanceStatus(sessionId, studentId, 'registered', remark)
      : of(local);
    return this.confirmSave('加入課堂名冊', student.name, request, record => {
      this.upsertAttendance(record);
      return { success: true, message: `已將【${student.name}】加入課堂名冊` };
    });
  }

  /**
   * 自單一課堂名冊移出未扣堂之學員；期班報名、其他課堂與票卡不變。
   * 有 API 時是否可移出由伺服器判斷，單機模式採用相同條件。
   * 伺服器回 400 或 404 表示本地紀錄已過時（如已於其他裝置簽到或移出），故重新載入出勤與票卡餘額。
   */
  removeStudentFromSession(sessionId: string, studentId: string): Observable<SaveResult> {
    const record = this.attendance().find(a => a.sessionId === sessionId && a.studentId === studentId);
    const studentName = this.students().find(s => s.id === studentId)?.name ?? record?.studentName ?? '學員';
    let request: Observable<unknown> = of(null);
    if (this.api?.isAvailable) {
      const isStale = this.identityGuard();
      request = this.api.removeStudentFromSession(sessionId, studentId).pipe(tap({
        error: (err: unknown) => {
          if (isStale() || !(err instanceof HttpErrorResponse) || ![400, 404].includes(err.status)) return;
          this.reloadStudents();
          this.loadCourseData(this.enrollmentsLoad.closed);
        }
      }));
    } else if (!record) {
      return of({ success: false, message: `【${studentName}】不在本堂名冊中，請重新整理後再試` });
    } else if (!isAttendanceRemovable(record)) {
      const cancelled = this.sessions().find(s => s.id === sessionId)?.status === 'cancelled';
      return of({
        success: false,
        message: cancelled
          ? '本堂已停課，出勤紀錄予以保留，無法移出'
          : '該學員本堂已有出勤或扣堂紀錄，請先改回「待簽到」再移出'
      });
    }
    return this.confirmSave('移出本堂', studentName, request, () => {
      this.attendance.set(this.attendance().filter(a => !(a.sessionId === sessionId && a.studentId === studentId)));
      return { success: true, message: `已將【${studentName}】自本堂名冊移出` };
    });
  }

  // 新增學員
  addStudent(params: CreateStudentParams): Student {
    const newStudent = this.buildStudent(params);
    this.students.set([...this.students(), newStudent]);

    if (!this.api?.isAvailable) {
      this.purchaseInitialPack(newStudent.id, params.initialPackType);
      return newStudent;
    }

    this.studentCreateError.set(null);
    this.setStudentCreatePending(newStudent.id, true);
    this.api.createStudent(newStudent).pipe(this.currentIdentityOnly()).subscribe({
      next: () => {
        this.setStudentCreatePending(newStudent.id, false);
        this.purchaseInitialPack(newStudent.id, params.initialPackType)
          .pipe(this.currentIdentityOnly())
          .subscribe(result => {
            if (!result.success) {
              this.studentCreateError.set(`學員【${newStudent.name}】已建立，但初始票卡尚未確認：${result.message}`);
            }
          });
      },
      error: (err) => {
        this.setStudentCreatePending(newStudent.id, false);
        console.warn('Background create student sync failed', err);
        this.lastSyncError.set(err?.message || '新增學員同步失敗');
        // 僅伺服器無法連線時保留本地學員；其餘錯誤自「目前」狀態移除本次新增之學員及其關聯資料
        if (this.isServerUnreachable(err)) {
          this.studentCreateError.set(`無法連線伺服器，學員【${newStudent.name}】尚未同步`);
        } else {
          this.removeStudentLocally(newStudent.id, { keepHistory: false });
          this.studentCreateError.set(
            `新增學員【${newStudent.name}】失敗：${this.extractErrorDetail(err) ?? '伺服器發生錯誤'}`
          );
        }
      },
      complete: () => this.setStudentCreatePending(newStudent.id, false)
    });

    return newStudent;
  }

  /**
   * 依序建立學員、儲值初始票卡並加入期班（或未歸屬期班之課堂）名冊，每一步皆待伺服器接受。
   * 學員建立後，票卡或名冊失敗時仍保留學員，並於訊息列出未完成之步驟。
   */
  addStudentAndEnroll(
    params: CreateStudentParams,
    target: { courseId?: string; sessionId?: string }
  ): Observable<SaveResult> {
    const isStale = this.identityGuard();
    const student = this.buildStudent(params);
    const request = this.api?.isAvailable ? this.api.createStudent(student) : of(student);
    const created = this.confirmSave('新增學員', student.name, request, () => {
      this.students.set([...this.students(), student]);
      return { success: true, message: `已建立學員【${student.name}】並加入名冊` };
    });

    return this.runToCompletion(student.name, created.pipe(switchMap(result => {
      if (!result.success) return of(result);
      return this.purchaseInitialPack(student.id, params.initialPackType).pipe(
        switchMap(pack => {
          // 登入已失效時不再送出後續請求
          if (isStale()) return of([pack]);
          const enroll = target.courseId
            ? this.enrollStudentInCourse(target.courseId, student.id)
            : target.sessionId
              ? this.enrollStudentInSession(target.sessionId, student.id)
              : of(result);
          return enroll.pipe(map(enrolled => [pack, enrolled]));
        }),
        map((steps): SaveResult => {
          const failures = steps.filter(step => !step.success).map(step => step.message);
          return failures.length === 0
            ? result
            : { success: false, message: `學員【${student.name}】已建立；${failures.join('；')}` };
        })
      );
    })));
  }

  private buildStudent(params: CreateStudentParams): Student {
    const today = new Date();
    const pad = (n: number): string => String(n).padStart(2, '0');
    return {
      id: `stu-${Date.now()}-${Math.floor(Math.random() * 1000)}`,
      name: params.name,
      phone: params.phone,
      emergencyContact: params.emergencyContact,
      notes: params.notes,
      registeredAt: `${today.getFullYear()}-${pad(today.getMonth() + 1)}-${pad(today.getDate())}`
    };
  }

  private purchaseInitialPack(
    studentId: string,
    type: CreateStudentParams['initialPackType']
  ): Observable<SaveResult> {
    if (!type || type === 'none') return of({ success: true, message: '' });
    const { count, validityDays } = TICKET_PACK_PLANS[type];
    return this.addTicketPack(studentId, type, count, validityDays);
  }

  private setStudentCreatePending(studentId: string, pending: boolean): void {
    const current = this.pendingStudentCreateIds();
    if (current.has(studentId) === pending) return;
    const next = new Set(current);
    if (pending) {
      next.add(studentId);
    } else {
      next.delete(studentId);
    }
    this.pendingStudentCreateIds.set(next);
  }

  /** 伺服器無法連線：非 HTTP 錯誤，或 status 為 0 / 502 / 503 / 504 */
  private isServerUnreachable(err: unknown): boolean {
    return !(err instanceof HttpErrorResponse) || [0, 502, 503, 504].includes(err.status);
  }

  /** 取出後端錯誤回應之 detail 字串；非字串或空字串時回傳 null */
  private extractErrorDetail(err: unknown): string | null {
    const body = (err as { error?: unknown } | null)?.error;
    const detail = (body as { detail?: unknown } | null)?.detail;
    return typeof detail === 'string' && detail ? detail : null;
  }

  /** 自本地狀態移除學員及其票卡、期班名冊與出勤紀錄；keepHistory 為 true 時僅移除待簽到，保留其他出勤 */
  private removeStudentLocally(studentId: string, options: { keepHistory: boolean }): void {
    this.students.set(this.students().filter(s => s.id !== studentId));
    this.ticketPacks.set(this.ticketPacks().filter(p => p.studentId !== studentId));
    this.attendance.set(this.attendance().filter(a =>
      a.studentId !== studentId || (options.keepHistory && a.status !== 'registered')
    ));
    this.courseEnrollments.set(this.courseEnrollments().filter(e => e.studentId !== studentId));

    if (this.selectedStudentId() === studentId) {
      const remaining = this.students();
      this.selectedStudentId.set(remaining.length > 0 ? remaining[0].id : '');
    }
  }

  // 編輯學員資料
  updateStudent(studentId: string, data: UpdateStudentParams): Observable<SaveResult> {
    return this.saveStudent(studentId, data, '更新學員資料', name => `已更新學員【${name}】的資料！`);
  }

  private saveStudent(
    studentId: string,
    data: UpdateStudentParams,
    action: string,
    successMessage: (name: string) => string
  ): Observable<SaveResult> {
    const student = this.students().find(s => s.id === studentId);
    if (!student) return of({ success: false, message: STUDENT_NOT_FOUND_MESSAGE });

    const request: Observable<Student> = this.api?.isAvailable
      ? this.api.updateStudent(studentId, data)
      : of({
          ...student,
          name: data.name,
          phone: data.phone ?? undefined,
          emergencyContact: data.emergencyContact ?? undefined,
          notes: data.notes ?? undefined
        });
    return this.confirmSave(action, student.name, request, ({ name, phone, emergencyContact, notes }) => {
      this.students.set(this.students().map(s =>
        s.id === studentId ? { ...s, name, phone, emergencyContact, notes } : s
      ));
      this.attendance.set(this.attendance().map(a =>
        a.studentId === studentId ? { ...a, studentName: name } : a
      ));
      return { success: true, message: successMessage(name) };
    });
  }

  // 刪除 / 減少學員
  deleteStudent(studentId: string): Observable<SaveResult> {
    const student = this.students().find(s => s.id === studentId);
    if (!student) return of({ success: false, message: STUDENT_NOT_FOUND_MESSAGE });

    const request: Observable<unknown> = this.api?.isAvailable ? this.api.deleteStudent(studentId) : of(null);
    return this.confirmSave('刪除學員', student.name, request, () => {
      this.removeStudentLocally(studentId, { keepHistory: true });
      return { success: true, message: `已成功將【${student.name}】自班級名單中移除。` };
    });
  }

  // 取得特定學員的完整上課歷程（依日期與開始時間降冪排序）
  getStudentAttendanceHistory(studentId: string): StudentAttendanceHistoryItem[] {
    const studentRecords = this.attendance().filter(a => a.studentId === studentId);
    const sessionList = this.sessions();

    const items: StudentAttendanceHistoryItem[] = studentRecords.map(record => ({
      record,
      session: sessionList.find(s => s.id === record.sessionId)
    }));

    return items.sort((a, b) => {
      const dateA = (a.session?.date || '') + ' ' + (a.session?.startTime || '');
      const dateB = (b.session?.date || '') + ' ' + (b.session?.startTime || '');
      return dateB.localeCompare(dateA);
    });
  }

  // 取得特定學員的所有票卡記錄（依購買日期降冪排序）
  getStudentTicketPacks(studentId: string): TicketPack[] {
    return this.ticketPacks()
      .filter(p => p.studentId === studentId)
      .sort((a, b) => b.purchaseDate.localeCompare(a.purchaseDate));
  }

  // 更新學員備註；空白備註以 null 送出，伺服器據以清除
  updateStudentNotes(studentId: string, notes: string): Observable<SaveResult> {
    const student = this.students().find(s => s.id === studentId);
    if (!student) return of({ success: false, message: STUDENT_NOT_FOUND_MESSAGE });
    return this.saveStudent(studentId, {
      name: student.name,
      phone: student.phone,
      emergencyContact: student.emergencyContact,
      notes: notes.trim() || null
    }, '儲存備註', () => '備註已成功儲存！');
  }

  // 判斷學員是否曾購買過體驗課 (終身限購 1 次)
  hasPurchasedTrial(studentId: string): boolean {
    return this.ticketPacks().some(p => p.studentId === studentId && p.type === 'trial');
  }

  // 加購票卡 (體驗課 1 堂 / 5 堂 / 10 堂)
  addTicketPack(
    studentId: string,
    type: TicketPackType,
    count: number,
    validityDays: number,
    customPrice?: number,
    packId = this.newTicketPackId()
  ): Observable<SaveResult> {
    // 終身限購 1 次體驗課；同一 packId 為重試，不受此限
    if (type === 'trial' && this.ticketPacks().some(p => p.studentId === studentId && p.type === 'trial' && p.id !== packId)) {
      return of({
        success: false,
        message: '每位學員終身限購 1 次體驗課，無法重複購買！建議選購 5 堂或 10 堂常規方案。'
      });
    }

    const purchase: Required<PurchaseTicketPackParams> = {
      id: packId,
      studentId,
      type,
      totalCount: count,
      validityDays,
      pricePaid: customPrice ?? (type === 'trial' ? 400 : count * 600)
    };
    const request = this.api?.isAvailable
      ? this.api.purchaseTicketPack(purchase).pipe(tap({
          // 票卡可能已儲值，重新載入餘額供核對
          error: (err: unknown) => {
            if (this.isServerUnreachable(err)) this.reloadStudents();
          }
        }))
      : of(this.localTicketPack(purchase));
    const planLabel = type === 'trial' ? '單堂體驗課（1 堂）' : `${count} 堂課`;
    const studentName = this.students().find(s => s.id === studentId)?.name ?? '學員';
    return this.confirmSave('票卡儲值', studentName, request, pack => {
      this.upsertTicketPack(pack);
      this.loadCourseData();
      return { success: true, message: `已成功為學員儲值 ${planLabel}！` };
    }, PURCHASE_UNKNOWN_MESSAGE);
  }

  /** 票卡編號：伺服器以編號辨識重試，同一筆儲值重試時須沿用 */
  newTicketPackId(): string {
    return `pack-${Date.now()}-${Math.floor(Math.random() * 1000)}`;
  }

  /** 無 API 之單機模式：產生本地票卡 */
  private localTicketPack(purchase: Required<PurchaseTicketPackParams>): TicketPack {
    const pad = (n: number): string => String(n).padStart(2, '0');
    const format = (d: Date): string => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
    const today = new Date();
    const expiry = new Date(today);
    expiry.setDate(today.getDate() + purchase.validityDays);
    return {
      id: purchase.id,
      studentId: purchase.studentId,
      type: purchase.type,
      totalCount: purchase.totalCount,
      remainingCount: purchase.totalCount,
      purchaseDate: format(today),
      expiryDate: format(expiry),
      status: 'active',
      pricePaid: purchase.pricePaid
    };
  }

  // 展延票卡效期
  extendPackExpiry(packId: string, extraDays: number) {
    const updated = this.ticketPacks().map(p => {
      if (p.id === packId) {
        const currExpiry = new Date(p.expiryDate);
        currExpiry.setDate(currExpiry.getDate() + extraDays);
        const pad = (n: number) => String(n).padStart(2, '0');
        const newExpiryStr = `${currExpiry.getFullYear()}-${pad(currExpiry.getMonth() + 1)}-${pad(currExpiry.getDate())}`;
        return {
          ...p,
          expiryDate: newExpiryStr,
          status: p.remainingCount > 0 ? ('active' as const) : p.status
        };
      }
      return p;
    });
    this.ticketPacks.set(updated);

    // 背景非同步同步至後端 API
    if (this.api?.isAvailable) {
      this.api.extendTicketPack(packId, extraDays).pipe(this.currentIdentityOnly()).subscribe({
        next: () => this.loadCourseData(),
        error: (err) => {
          console.warn('Background extend ticket pack sync failed', err);
          this.lastSyncError.set(err.message || '展延票卡同步失敗');
        }
      });
    }
  }

  // 管理員單張票卡逐堂微調 (+1 / -1)：樂觀更新，伺服器回應後同步；4xx/500 僅對該張票卡反向套用本次調整量
  adjustTicketPackCount(
    packId: string,
    delta: TicketPackAdjustDelta
  ): { success: boolean; message: string; pack?: TicketPack } {
    this.packAdjustError.set(null);

    if (this.pendingPackAdjustIds().has(packId)) {
      return { success: false, message: '此票卡正在同步中，請稍候' };
    }

    const pack = this.ticketPacks().find(p => p.id === packId);
    if (!pack) {
      return { success: false, message: '查無指定票卡' };
    }
    if (delta === -1 && pack.remainingCount <= 0) {
      return { success: false, message: '票卡剩餘堂數已為 0，無法再扣減' };
    }

    const nextRemaining = pack.remainingCount + delta;
    const bumpedTotal = delta === 1 && nextRemaining > pack.totalCount;
    const updatedPack: TicketPack = {
      ...pack,
      remainingCount: nextRemaining,
      totalCount: bumpedTotal ? nextRemaining : pack.totalCount,
      status: this.computePackStatus(nextRemaining)
    };
    this.ticketPacks.set(this.ticketPacks().map(p => (p.id === packId ? updatedPack : p)));

    // 背景非同步同步至後端 API（僅實際呼叫 API 時標記同步中）
    if (this.api?.isAvailable) {
      this.setPackAdjustPending(packId, true);
      this.api.adjustTicketPack(packId, delta).pipe(this.currentIdentityOnly()).subscribe({
        next: (serverPack) => {
          this.setPackAdjustPending(packId, false);
          if (serverPack) {
            this.upsertTicketPack(serverPack);
          }
          this.loadCourseData();
        },
        error: (err) => {
          this.setPackAdjustPending(packId, false);
          console.warn('Background adjust ticket pack sync failed', err);
          this.lastSyncError.set(err?.message || '調整票卡堂數同步失敗');
          // 僅伺服器無法連線（非 HTTP 錯誤或 status 0 / 502 / 503 / 504）時保留本地更新；其餘錯誤反向套用本次調整
          if (!this.isServerUnreachable(err)) {
            this.revertPackAdjust(packId, delta, bumpedTotal);
            this.packAdjustError.set(this.extractErrorDetail(err) ?? '票卡堂數調整失敗，已還原');
          }
        },
        complete: () => this.setPackAdjustPending(packId, false)
      });
    }

    return {
      success: true,
      message: `已${delta === 1 ? '增加' : '扣減'} 1 堂，剩餘 ${nextRemaining} 堂`,
      pack: updatedPack
    };
  }

  /** 票卡狀態規則：0 堂 → depleted；仍有剩餘堂數 → active */
  private computePackStatus(remainingCount: number): TicketPack['status'] {
    return remainingCount <= 0 ? 'depleted' : 'active';
  }

  /** 對「目前」票卡反向套用調整量，保留期間其他路徑（如簽到扣堂）對同一張票卡之異動 */
  private revertPackAdjust(packId: string, delta: TicketPackAdjustDelta, bumpedTotal: boolean): void {
    this.ticketPacks.set(this.ticketPacks().map(p => {
      if (p.id !== packId) return p;
      const remainingCount = Math.max(0, p.remainingCount - delta);
      const baseTotal = bumpedTotal ? p.totalCount - 1 : p.totalCount;
      const totalCount = Math.max(remainingCount, baseTotal);
      return { ...p, remainingCount, totalCount, status: this.computePackStatus(remainingCount) };
    }));
  }

  private setPackAdjustPending(packId: string, pending: boolean): void {
    const current = this.pendingPackAdjustIds();
    if (current.has(packId) === pending) return;
    const next = new Set(current);
    if (pending) {
      next.add(packId);
    } else {
      next.delete(packId);
    }
    this.pendingPackAdjustIds.set(next);
  }

  // 開班門檻不足時，老師一鍵順延/停課 (避免場租損失)
  cancelSessionDueToThreshold(sessionId: string): Observable<SaveResult> {
    const session = this.sessions().find(s => s.id === sessionId);
    if (!session) return of({ success: false, message: '查無此課堂，請重新整理後再試' });

    const isLocal = !this.api?.isAvailable;
    const request: Observable<Pick<CancelThresholdResponse, 'refundedCount'>> = this.api?.isAvailable
      ? this.api.cancelSessionDueToThreshold(sessionId)
      : of({
          refundedCount: this.attendance()
            .filter(a => a.sessionId === sessionId)
            .reduce((sum, a) => sum + a.deductedCount, 0)
        });
    const label = session.title ?? session.date;
    return this.confirmSave('取消課堂', label, request, ({ refundedCount }) => {
      if (isLocal) this.refundSessionLocally(sessionId);
      this.sessions.set(this.sessions().map(s => (
        s.id === sessionId
          ? { ...s, status: 'cancelled' as const, cancellationReason: THRESHOLD_CANCELLATION_REASON }
          : s
      )));
      this.attendance.set(this.attendance().map(a => (
        a.sessionId === sessionId && a.deductedCount > 0
          ? { ...a, deductedCount: 0, ticketPackId: null, unitPrice: null }
          : a
      )));
      this.reloadStudents();
      this.loadCourseData();
      return { success: true, message: `已成功取消並順延課堂【${label}】，共退還學員 ${refundedCount} 堂！` };
    });
  }

  /** 無 API 之單機模式：退還該課堂已扣之堂數 */
  private refundSessionLocally(sessionId: string): void {
    const packs = [...this.ticketPacks()];
    for (const record of this.attendance()) {
      if (record.sessionId !== sessionId || record.deductedCount <= 0) continue;
      const index = packs.findIndex(p => p.studentId === record.studentId);
      if (index < 0) continue;
      packs[index] = {
        ...packs[index],
        remainingCount: packs[index].remainingCount + record.deductedCount,
        status: 'active'
      };
    }
    this.ticketPacks.set(packs);
  }

  // 建立新期班課程；重試時傳入相同 id，不會重複建立
  createCourse(params: CreateCourseParams): Observable<SaveResult> {
    const course: Course = {
      id: params.id || newRandomId('course'),
      title: params.title,
      description: params.description || '',
      totalSessions: params.totalSessions,
      defaultVenueCost: params.defaultVenueCost ?? 1000,
      defaultTeacherFee: params.defaultTeacherFee ?? 2500,
      defaultFeePerStudent: params.defaultFeePerStudent ?? 600,
      minThreshold: params.minThreshold ?? 4,
      status: 'active',
      startDate: params.startDate,
      endDate: params.endDate
    };
    const request = this.api?.isAvailable ? this.api.createCourse(course) : of(course);
    return this.confirmSave('建立期班', course.title, request, created => {
      const courses = this.courses();
      this.courses.set(courses.some(c => c.id === created.id)
        ? courses.map(c => (c.id === created.id ? created : c))
        : [...courses, created]);
      this.selectedCourseId.set(created.id);
      this.deselectUnassignedSession();
      return { success: true, message: `已成功建立期班課程【${created.title}】！` };
    }, CREATE_UNKNOWN_MESSAGE);
  }

  // 切換當前選取的期班課程
  setSelectedCourse(courseId: string): void {
    this.refreshNow();
    this.selectedCourseId.set(courseId);
    const courseSessions = this.sessions()
      .filter(s => s.courseId === courseId)
      .sort((a, b) => a.date.localeCompare(b.date) || a.startTime.localeCompare(b.startTime));

    if (courseSessions.length > 0) {
      const current = this.currentSession();
      if (!current || current.courseId !== courseId) {
        // 優先切換至尚未結束（scheduled）的課堂，若皆已結束或取消則回退至第一堂課
        const nextTargetSession = courseSessions.find(s => s.status === 'scheduled') || courseSessions[0];
        this.setSelectedSession(nextTargetSession.id);
      } else {
        this.loadCourseData();
      }
    } else {
      this.deselectUnassignedSession();
    }
  }

  /** 取消選取未歸屬期班之課堂，使其不顯示於沒有課堂之期班；其他期班之課堂保留選取，切回時沿用 */
  private deselectUnassignedSession(): void {
    const selected = this.sessions().find(s => s.id === this.selectedSessionId());
    if (selected && !selected.courseId) this.selectedSessionId.set('');
  }

  // 刪除指定期班課程；伺服器接受後移除本地資料並重新載入退還後之票卡餘額
  deleteCourse(courseId: string): Observable<SaveResult> {
    const course = this.courses().find(c => c.id === courseId);
    if (!course) return of({ success: false, message: '查無此期班，請重新整理後再試' });
    const request: Observable<unknown> = this.api?.isAvailable ? this.api.deleteCourse(courseId) : of(null);
    return this.confirmSave('刪除期班', course.title, request, () => {
      this.removeCourseLocally(courseId);
      this.reloadStudents();
      this.loadCourseData();
      return { success: true, message: `已刪除期班【${course.title}】` };
    });
  }

  private removeCourseLocally(courseId: string): void {

    // 找出隸屬該期班的所有課堂 ID
    const relatedSessionIds = new Set(
      this.sessions().filter(s => s.courseId === courseId).map(s => s.id)
    );

    // 1. 自 courses 移除
    const remainingCourses = this.courses().filter(c => c.id !== courseId);
    this.courses.set(remainingCourses);

    // 2. 級聯清理所屬課堂與出勤
    this.sessions.set(this.sessions().filter(s => s.courseId !== courseId));
    this.attendance.set(this.attendance().filter(a => !relatedSessionIds.has(a.sessionId)));

    // 3. 處理選取狀態回退
    if (this.selectedCourseId() === courseId) {
      if (remainingCourses.length > 0) {
        const nextCourse = remainingCourses[0];
        this.setSelectedCourse(nextCourse.id);
      } else {
        this.selectedCourseId.set('');
        this.selectedSessionId.set('');
      }
    } else if (relatedSessionIds.has(this.selectedSessionId())) {
      const currentCourseSessions = this.sessions().filter(s => s.courseId === this.selectedCourseId());
      this.selectedSessionId.set(currentCourseSessions[0]?.id || '');
    }
  }

  // 為指定期班新增課堂
  addSessionToCourse(
    courseId: string,
    params: Partial<CreateClassSessionParams> & { date: string; title?: string }
  ): Observable<SaveResult> {
    const course = this.courses().find(c => c.id === courseId);
    const existingSessions = this.sessions().filter(s => s.courseId === courseId);
    const sessionIndex = params.sessionIndex ?? (existingSessions.length + 1);

    const title = params.title || (course ? `${course.title} (第 ${sessionIndex} 堂)` : `第 ${sessionIndex} 堂課`);
    const venueCost = params.venueCost ?? course?.defaultVenueCost ?? 1000;
    const teacherFee = params.teacherFee ?? course?.defaultTeacherFee ?? 2500;
    const feePerStudent = params.feePerStudent ?? course?.defaultFeePerStudent ?? 600;
    const minThreshold = params.minThreshold ?? course?.minThreshold ?? 4;

    return this.createSession({
      courseId,
      sessionIndex,
      title,
      date: params.date,
      dayOfWeek: params.dayOfWeek,
      startTime: params.startTime || '14:00',
      endTime: params.endTime || '15:30',
      venueName: params.venueName || '敦南日光舞蹈排練室 A 廳',
      venueCost,
      teacherFee,
      otherCost: params.otherCost ?? 0,
      feePerStudent,
      maxCapacity: params.maxCapacity ?? 10,
      minThreshold
    });
  }

  // 取得特定學員在指定課程中的進度與出勤明細
  getStudentCourseProgress(studentId: string, courseId?: string): StudentCourseProgress | null {
    const targetCourseId = courseId || this.selectedCourseId();
    const course = this.courses().find(c => c.id === targetCourseId);
    if (!course) return null;
    const stu = this.students().find(s => s.id === studentId);
    if (!stu) return null;

    const sessions = this.sessions()
      .filter(s => s.courseId === course.id)
      .sort((a, b) => a.date.localeCompare(b.date) || a.startTime.localeCompare(b.startTime));
    const allAttendance = this.attendance();

    let attendedCount = 0;
    let leaveCount = 0;
    let absentCount = 0;
    let registeredCount = 0;

    const sessionDetails: StudentCourseSessionDetail[] = sessions.map((s, idx) => {
      const rec = allAttendance.find(a => a.sessionId === s.id && a.studentId === stu.id);
      const sessionIndex = s.sessionIndex ?? (idx + 1);
      if (!rec) {
        return {
          sessionId: s.id,
          sessionIndex,
          date: s.date,
          status: 'unregistered' as const
        };
      }

      if (rec.status === 'attended') attendedCount++;
      else if (rec.status === 'leave_advance' || rec.status === 'leave_late') leaveCount++;
      else if (rec.status === 'absent') absentCount++;
      else if (rec.status === 'registered') registeredCount++;

      return {
        sessionId: s.id,
        sessionIndex,
        date: s.date,
        status: rec.status,
        signedAt: rec.signedAt
      };
    });

    const totalCourseSessions = course.totalSessions || (sessions.length > 0 ? sessions.length : 1);
    const attendanceRate = totalCourseSessions > 0
      ? Math.round((attendedCount / totalCourseSessions) * 100)
      : 0;

    return {
      studentId: stu.id,
      studentName: stu.name,
      attendedCount,
      leaveCount,
      absentCount,
      registeredCount,
      totalCourseSessions,
      attendanceRate,
      sessionDetails
    };
  }

  getStudentCourseStats(studentId: string, courseId?: string): StudentCourseProgress | null {
    return this.getStudentCourseProgress(studentId, courseId);
  }

  // 重新計算特定期班內所有課堂之堂數序號 sessionIndex 與標題
  private reindexCourseSessions(courseId: string, allSessions: ClassSession[]): ClassSession[] {
    const courseSessions = allSessions.filter(s => s.courseId === courseId);
    courseSessions.sort((a, b) => a.date.localeCompare(b.date) || a.startTime.localeCompare(b.startTime));

    const reindexedMap = new Map<string, ClassSession>();
    courseSessions.forEach((s, idx) => {
      const newIndex = idx + 1;
      let newTitle = s.title;
      if (newTitle && /第\s*\d+\s*堂/.test(newTitle)) {
        newTitle = newTitle.replace(/第\s*\d+\s*堂/, `第 ${newIndex} 堂`);
      }
      reindexedMap.set(s.id, {
        ...s,
        sessionIndex: newIndex,
        title: newTitle
      });
    });

    return allSessions.map(s => reindexedMap.get(s.id) || s);
  }

  // 建立新課堂班次；重試時傳入相同內容與 id，不會重複建立
  createSession(sessionData: CreateClassSessionParams): Observable<SaveResult> {
    const [session] = this.buildSessions([sessionData]);
    const request = this.api?.isAvailable ? this.api.createSession(session) : of(session);
    return this.confirmSave('排定課堂', session.title ?? session.date, request, created => {
      this.applyCreatedSessions([created]);
      return { success: true, message: `已成功排定【${created.title}】（${created.date} ${created.dayOfWeek}）！` };
    }, CREATE_UNKNOWN_MESSAGE);
  }

  // 批次建立課堂班次；重試時傳入相同內容與 id，不會重複建立
  createSessionsBatch(sessionsData: CreateClassSessionParams[]): Observable<SaveResult> {
    if (!sessionsData?.length) return of({ success: false, message: '請至少提供一堂課堂資料' });

    const sessions = this.buildSessions(sessionsData);
    const request = this.api?.isAvailable ? this.api.createSessionsBatch(sessions) : of(sessions);
    return this.confirmSave('批次排定課堂', `${sessions.length} 堂課`, request, created => {
      this.applyCreatedSessions(created);
      return { success: true, message: `已成功批次排定 ${created.length} 堂課！名冊學員已全數自動登錄。` };
    }, CREATE_UNKNOWN_MESSAGE);
  }

  /** 補齊課堂預設值與編號，並依所屬期班現有課堂編排序號；不變更狀態，依上課時間升冪回傳 */
  private buildSessions(items: CreateClassSessionParams[]): ClassSession[] {
    const days = ['週日', '週一', '週二', '週三', '週四', '週五', '週六'];
    const sessions = items.map((item, i): ClassSession => {
      const date = new Date(`${item.date}T00:00:00`);
      const course = item.courseId ? this.courses().find(c => c.id === item.courseId) : undefined;
      const sessionIndex = item.sessionIndex || i + 1;
      return {
        id: item.id || newRandomId('session'),
        courseId: item.courseId,
        sessionIndex,
        date: item.date,
        dayOfWeek: item.dayOfWeek || (days[date.getDay()] ?? '週六'),
        startTime: item.startTime,
        endTime: item.endTime,
        title: item.title || `${course?.title ?? '芭蕾課堂'} (第 ${sessionIndex} 堂)`,
        venueName: item.venueName,
        venueCost: item.venueCost ?? course?.defaultVenueCost ?? 1000,
        teacherFee: item.teacherFee ?? course?.defaultTeacherFee ?? 2500,
        otherCost: item.otherCost ?? 0,
        feePerStudent: item.feePerStudent ?? course?.defaultFeePerStudent ?? 600,
        maxCapacity: item.maxCapacity ?? 10,
        minThreshold: item.minThreshold ?? course?.minThreshold ?? 4,
        status: item.status || 'scheduled',
        cancellationReason: item.cancellationReason
      };
    });
    const ids = new Set(sessions.map(s => s.id));
    return this.mergeSessions(sessions).filter(s => ids.has(s.id));
  }

  /** 將課堂併入現有清單（相同 id 者取代），並重新編排所屬期班之序號與時間順序；不變更狀態 */
  private mergeSessions(incoming: ClassSession[]): ClassSession[] {
    const ids = new Set(incoming.map(s => s.id));
    let merged = [...incoming, ...this.sessions().filter(s => !ids.has(s.id))];
    for (const courseId of new Set(incoming.map(s => s.courseId))) {
      if (courseId) merged = this.reindexCourseSessions(courseId, merged);
    }
    return merged.sort((a, b) => a.date.localeCompare(b.date) || a.startTime.localeCompare(b.startTime));
  }

  /** 套用已建立之課堂：帶入期班名冊，並選取其中最早之未結束課堂 */
  private applyCreatedSessions(created: ClassSession[]): void {
    const ids = new Set(created.map(s => s.id));
    this.sessions.set(this.mergeSessions(created));
    const sessions = this.sessions().filter(s => ids.has(s.id));
    this.addMissingRosterRows(
      sessions, this.courseEnrollments().filter(e => e.status === 'active'), '期班建立課堂自動帶入名冊'
    );

    const target = sessions.find(s => s.status === 'scheduled') ?? sessions[0];
    if (!target) return;
    this.selectedSessionId.set(target.id);
    if (target.courseId) this.selectedCourseId.set(target.courseId);
    this.loadCourseData();
  }

  // 刪除指定課堂；伺服器接受後移除本地資料並重新載入退還後之票卡餘額
  deleteSession(sessionId: string): Observable<SaveResult> {
    const session = this.sessions().find(s => s.id === sessionId);
    if (!session) return of({ success: false, message: '查無此課堂，請重新整理後再試' });
    const request: Observable<unknown> = this.api?.isAvailable ? this.api.deleteSession(sessionId) : of(null);
    return this.confirmSave('刪除課堂', session.title ?? session.date, request, () => {
      this.removeSessionLocally(session);
      this.reloadStudents();
      this.loadCourseData();
      return { success: true, message: `已刪除課堂【${session.title}】` };
    });
  }

  private removeSessionLocally(session: ClassSession): void {
    const { id: sessionId, courseId } = session;

    // 1. 自 sessions 移除
    let remainingSessions = this.sessions().filter(s => s.id !== sessionId);

    // 2. 級聯清理出勤記錄
    this.attendance.set(this.attendance().filter(a => a.sessionId !== sessionId));

    // 3. 若隸屬於期班，重新計算剩餘課堂序號 sessionIndex 與標題
    if (courseId) {
      remainingSessions = this.reindexCourseSessions(courseId, remainingSessions);
    }
    this.sessions.set(remainingSessions);

    // 4. 若當前選取的課堂正是被刪除的課堂，平滑回退至所屬期班的第一堂課或空字串
    if (this.selectedSessionId() === sessionId) {
      const currentCourseSessions = remainingSessions.filter(s => s.courseId === this.selectedCourseId());
      this.selectedSessionId.set(currentCourseSessions[0]?.id || '');
    }
  }

  // 切換當前選定的課堂
  setSelectedSession(sessionId: string): void {
    this.refreshNow();
    this.selectedSessionId.set(sessionId);
    const session = this.sessions().find(s => s.id === sessionId);
    if (session?.courseId) {
      this.selectedCourseId.set(session.courseId);
    }

    this.loadCourseData();
  }

  setSelectedStudent(studentId: string) {
    this.selectedStudentId.set(studentId);
  }

  private upsertAttendance(newRecord: AttendanceRecord) {
    const idx = this.attendance().findIndex(
      a => a.sessionId === newRecord.sessionId && a.studentId === newRecord.studentId
    );
    if (idx >= 0) {
      const updated = [...this.attendance()];
      updated[idx] = newRecord;
      this.attendance.set(updated);
    } else {
      this.attendance.set([...this.attendance(), newRecord]);
    }
  }

  private upsertTicketPack(newPack: TicketPack) {
    const idx = this.ticketPacks().findIndex(p => p.id === newPack.id);
    if (idx >= 0) {
      const updated = [...this.ticketPacks()];
      updated[idx] = newPack;
      this.ticketPacks.set(updated);
    } else {
      this.ticketPacks.set([...this.ticketPacks(), newPack]);
    }
  }

  // 重置回預設範例資料：API 可用時由後端重置後重新載入，否則載入內建範例
  resetMockData() {
    localStorage.removeItem(STORAGE_KEY);
    if (!this.api?.isAvailable) {
      this.loadInitialData();
      return;
    }
    this.api.resetSystem().pipe(this.currentIdentityOnly()).subscribe({
      next: () => {
        this.refreshFromBackend();
      },
      error: (err) => {
        console.warn('Background reset system sync failed', err);
      }
    });
  }

  /**
   * 自 localStorage 還原上次狀態；無有效資料時不變更任何 signal 並回傳 false。
   * API 可用時僅接受目前使用者本人儲存之資料，排除內建範例與其他使用者之快取。
   */
  private restoreSavedState(fallbackCourses: Course[] = []): boolean {
    const saved = localStorage.getItem(STORAGE_KEY);
    if (!saved) return false;
    try {
      const parsed = JSON.parse(saved);
      if (!parsed.students || !parsed.sessions) return false;
      if (this.api?.isAvailable && parsed.savedBy !== this.signedInIdentity()?.id) return false;

      this.courses.set(parsed.courses && parsed.courses.length > 0 ? parsed.courses : fallbackCourses);
      if (parsed.courseEnrollments && Array.isArray(parsed.courseEnrollments)) {
        this.courseEnrollments.set(parsed.courseEnrollments);
      }
      this.selectedCourseId.set(parsed.selectedCourseId || 'course-1');
      this.students.set(parsed.students);
      // 還原時依剩餘堂數重算每張票卡的狀態
      this.ticketPacks.set(
        Array.isArray(parsed.ticketPacks)
          ? parsed.ticketPacks.map((p: TicketPack) => ({ ...p, status: this.computePackStatus(p.remainingCount) }))
          : parsed.ticketPacks
      );
      this.sessions.set(parsed.sessions);
      this.attendance.set(parsed.attendance);
      this.selectedSessionId.set(parsed.selectedSessionId || 'session-upcoming');
      this.selectedStudentId.set(parsed.selectedStudentId || 'stu-1');
      return true;
    } catch (e) {
      console.warn('Failed parsing saved state', e);
      return false;
    }
  }

  /** 無 API 之單機模式：還原本地資料，無資料時載入內建範例 */
  private loadInitialData() {
    this.refreshNow();
    // 預設期班課程
    const initialCourses: Course[] = [
      {
        id: 'course-1',
        title: '成人優雅芭蕾美姿體雕班 (秋季初階期班)',
        description: '專為初學者量身打造，結合芭蕾核心體態雕塑與優雅身形延展。',
        totalSessions: 8,
        defaultVenueCost: 1000,
        defaultTeacherFee: 2500,
        defaultFeePerStudent: 600,
        minThreshold: 4,
        status: 'active',
        startDate: '2026-09-12',
        endDate: '2026-10-31'
      },
      {
        id: 'course-2',
        title: '成人芭蕾足尖技巧進階班 (週四夜間期班)',
        description: '針對具備基礎學員，深入訓練腳踝足弓肌力與足尖平穩度。',
        totalSessions: 6,
        defaultVenueCost: 1000,
        defaultTeacherFee: 2500,
        defaultFeePerStudent: 600,
        minThreshold: 4,
        status: 'active',
        startDate: '2026-09-17',
        endDate: '2026-10-22'
      }
    ];

    if (this.restoreSavedState(initialCourses)) return;

    // 10 位學員（40~70 歲真實姓名情境）
    const initialStudents: Student[] = [
      { id: 'stu-1', name: '陳秀琴', phone: '0912-345-678', notes: '芭蕾3年經驗', registeredAt: '2025-01-10' },
      { id: 'stu-2', name: '王美玲', phone: '0923-456-789', notes: '膝蓋舊傷，動作適度', registeredAt: '2025-02-15' },
      { id: 'stu-3', name: '林秋月', phone: '0934-567-890', notes: '退休公務員', registeredAt: '2025-03-01' },
      { id: 'stu-4', name: '張月霞', phone: '0945-678-901', notes: '全勤模範生', registeredAt: '2025-01-20' },
      { id: 'stu-5', name: '許素貞', phone: '0956-789-012', notes: '常與桂芬一起報名', registeredAt: '2025-04-12' },
      { id: 'stu-6', name: '黃桂芬', phone: '0967-890-123', notes: '核心肌力極佳', registeredAt: '2025-04-12' },
      { id: 'stu-7', name: '曾美雲', phone: '0978-901-234', notes: '熱心班長', registeredAt: '2025-02-01' },
      { id: 'stu-8', name: '吳淑慧', phone: '0989-012-345', notes: '喜歡軟度伸展', registeredAt: '2025-05-05' },
      { id: 'stu-9', name: '蔡玉蓮', phone: '0911-222-333', notes: '每週固定週六到課', registeredAt: '2025-03-20' },
      { id: 'stu-10', name: '鄭麗卿', phone: '0922-333-444', notes: '新加入學員', registeredAt: '2025-06-01' }
    ];

    // 票卡資料 (5堂與10堂方案，設定具體到期日)
    const initialPacks: TicketPack[] = [
      { id: 'pack-1', studentId: 'stu-1', type: '10_class', totalCount: 10, remainingCount: 7, purchaseDate: '2026-08-01', expiryDate: '2026-12-15', status: 'active', pricePaid: 5000 },
      { id: 'pack-2', studentId: 'stu-2', type: '5_class', totalCount: 5, remainingCount: 1, purchaseDate: '2026-07-20', expiryDate: '2026-11-28', status: 'active', pricePaid: 2500 },
      { id: 'pack-3', studentId: 'stu-3', type: '10_class', totalCount: 10, remainingCount: 4, purchaseDate: '2026-08-10', expiryDate: '2026-12-20', status: 'active', pricePaid: 5000 },
      { id: 'pack-4', studentId: 'stu-4', type: '10_class', totalCount: 10, remainingCount: 9, purchaseDate: '2026-09-01', expiryDate: '2026-12-15', status: 'active', pricePaid: 5000 },
      { id: 'pack-5', studentId: 'stu-5', type: '5_class', totalCount: 5, remainingCount: 3, purchaseDate: '2026-08-15', expiryDate: '2026-12-30', status: 'active', pricePaid: 2500 },
      { id: 'pack-6', studentId: 'stu-6', type: '10_class', totalCount: 10, remainingCount: 5, purchaseDate: '2026-08-05', expiryDate: '2026-12-25', status: 'active', pricePaid: 5000 },
      { id: 'pack-7', studentId: 'stu-7', type: '10_class', totalCount: 10, remainingCount: 6, purchaseDate: '2026-08-20', expiryDate: '2026-12-30', status: 'active', pricePaid: 5000 },
      { id: 'pack-8', studentId: 'stu-8', type: '5_class', totalCount: 5, remainingCount: 2, purchaseDate: '2026-08-18', expiryDate: '2026-12-25', status: 'active', pricePaid: 2500 },
      { id: 'pack-9', studentId: 'stu-9', type: '10_class', totalCount: 10, remainingCount: 8, purchaseDate: '2026-09-05', expiryDate: '2026-12-20', status: 'active', pricePaid: 5000 },
      { id: 'pack-10', studentId: 'stu-10', type: '5_class', totalCount: 5, remainingCount: 4, purchaseDate: '2026-08-25', expiryDate: '2026-12-05', status: 'active', pricePaid: 2500 }
    ];

    // 多堂課班次 (涵蓋 course-1 與 course-2)
    const initialSessions: ClassSession[] = [
      {
        id: 'session-upcoming',
        courseId: 'course-1',
        sessionIndex: 2,
        date: '2026-09-19',
        dayOfWeek: '週六',
        startTime: '14:00',
        endTime: '15:30',
        title: '成人優雅芭蕾美姿體雕班 (第 2 堂)',
        venueName: '敦南日光舞蹈排練室 A 廳',
        venueCost: 1000,
        teacherFee: 2500,
        otherCost: 0,
        feePerStudent: 600,
        maxCapacity: 10,
        minThreshold: 4,
        status: 'scheduled'
      },
      {
        id: 'session-prev',
        courseId: 'course-1',
        sessionIndex: 1,
        date: '2026-09-12',
        dayOfWeek: '週六',
        startTime: '14:00',
        endTime: '15:30',
        title: '成人優雅芭蕾美姿體雕班 (第 1 堂)',
        venueName: '敦南日光舞蹈排練室 A 廳',
        venueCost: 1000,
        teacherFee: 2500,
        otherCost: 0,
        feePerStudent: 600,
        maxCapacity: 10,
        minThreshold: 4,
        status: 'completed'
      },
      {
        id: 'session-course-1-3',
        courseId: 'course-1',
        sessionIndex: 3,
        date: '2026-09-26',
        dayOfWeek: '週六',
        startTime: '14:00',
        endTime: '15:30',
        title: '成人優雅芭蕾美姿體雕班 (第 3 堂)',
        venueName: '敦南日光舞蹈排練室 A 廳',
        venueCost: 1000,
        teacherFee: 2500,
        otherCost: 0,
        feePerStudent: 600,
        maxCapacity: 10,
        minThreshold: 4,
        status: 'scheduled'
      },
      {
        id: 'session-course-2-1',
        courseId: 'course-2',
        sessionIndex: 1,
        date: '2026-09-17',
        dayOfWeek: '週四',
        startTime: '19:30',
        endTime: '21:00',
        title: '成人芭蕾足尖技巧進階班 (第 1 堂)',
        venueName: '敦南日光舞蹈排練室 B 廳',
        venueCost: 1000,
        teacherFee: 2500,
        otherCost: 0,
        feePerStudent: 600,
        maxCapacity: 10,
        minThreshold: 4,
        status: 'completed'
      },
      {
        id: 'session-course-2-2',
        courseId: 'course-2',
        sessionIndex: 2,
        date: '2026-09-24',
        dayOfWeek: '週四',
        startTime: '19:30',
        endTime: '21:00',
        title: '成人芭蕾足尖技巧進階班 (第 2 堂)',
        venueName: '敦南日光舞蹈排練室 B 廳',
        venueCost: 1000,
        teacherFee: 2500,
        otherCost: 0,
        feePerStudent: 600,
        maxCapacity: 10,
        minThreshold: 4,
        status: 'scheduled'
      }
    ];

    // 初始出勤展示：
    const sampleSignatureSvg = 'data:image/svg+xml;utf8,<svg xmlns="http://www.w3.org/2000/svg" width="200" height="80"><path d="M20,50 Q60,10 90,45 T170,30" fill="none" stroke="%231a365d" stroke-width="4" stroke-linecap="round"/></svg>';

    const initialAttendance: AttendanceRecord[] = [
      // 第 1 堂已完成課堂出勤
      ...initialStudents.slice(0, 8).map((s, idx) => ({
        id: `att-prev-${s.id}`,
        sessionId: 'session-prev',
        studentId: s.id,
        studentName: s.name,
        status: 'attended' as const,
        signatureDataUrl: sampleSignatureSvg,
        signedAt: `13:5${idx}:10`,
        deductedCount: 1,
        remark: '首堂課完成簽名出席'
      })),
      // 第 2 堂課出勤
      {
        id: 'att-upcoming-stu-1',
        sessionId: 'session-upcoming',
        studentId: 'stu-1',
        studentName: '陳秀琴',
        status: 'attended',
        signatureDataUrl: sampleSignatureSvg,
        signedAt: '13:55:20',
        deductedCount: 1,
        remark: '教室 iPad 現場手寫簽到'
      },
      {
        id: 'att-upcoming-stu-2',
        sessionId: 'session-upcoming',
        studentId: 'stu-2',
        studentName: '王美玲',
        status: 'leave_advance',
        deductedCount: 0,
        leaveRequestedAt: '2026-09-17T10:30:00',
        leaveReason: '家族聚餐提前請假',
        remark: '開課前 36 小時請假，完整保留堂數'
      },
      ...initialStudents.slice(2).map(s => ({
        id: `att-upcoming-${s.id}`,
        sessionId: 'session-upcoming',
        studentId: s.id,
        studentName: s.name,
        status: 'registered' as const,
        deductedCount: 0
      }))
    ];

    const initialCourseEnrollments: CourseEnrollment[] = [
      { id: 'enr-course-1-stu-1', courseId: 'course-1', studentId: 'stu-1', enrolledAt: '2026-08-01', status: 'active' },
      { id: 'enr-course-1-stu-2', courseId: 'course-1', studentId: 'stu-2', enrolledAt: '2026-08-01', status: 'active' },
      { id: 'enr-course-1-stu-3', courseId: 'course-1', studentId: 'stu-3', enrolledAt: '2026-08-01', status: 'active' },
      { id: 'enr-course-1-stu-4', courseId: 'course-1', studentId: 'stu-4', enrolledAt: '2026-08-01', status: 'active' },
      { id: 'enr-course-1-stu-5', courseId: 'course-1', studentId: 'stu-5', enrolledAt: '2026-08-01', status: 'active' },
      { id: 'enr-course-1-stu-6', courseId: 'course-1', studentId: 'stu-6', enrolledAt: '2026-08-01', status: 'active' },
      { id: 'enr-course-1-stu-7', courseId: 'course-1', studentId: 'stu-7', enrolledAt: '2026-08-01', status: 'active' },
      { id: 'enr-course-1-stu-8', courseId: 'course-1', studentId: 'stu-8', enrolledAt: '2026-08-01', status: 'active' },
      { id: 'enr-course-1-stu-9', courseId: 'course-1', studentId: 'stu-9', enrolledAt: '2026-08-01', status: 'active' },
    ];

    this.courses.set(initialCourses);
    this.courseEnrollments.set(initialCourseEnrollments);
    this.selectedCourseId.set('course-1');
    this.students.set(initialStudents);
    this.ticketPacks.set(initialPacks);
    this.sessions.set(initialSessions);
    this.attendance.set(initialAttendance);
    this.selectedSessionId.set('session-upcoming');
    this.selectedStudentId.set('stu-1');
  }

  selectTeacherProfile(profileId: string): void {
    this._selectedTeacherProfileId.set(profileId);
  }

  /**
   * 師資檔案唯一載入入口（由 TeacherProfileComponent 呼叫，不放入 refreshFromBackend）。
   * 教師先呼叫 /me 惰性建立本人檔案再取清單；伺服器無法連線（0 / 502 / 503 / 504）時保留現有清單（首次即為內建離線回退檔案），
   * 其他錯誤（如 500）於首次成功載入前清空清單以顯示空狀態，之後則保留現有清單。
   */
  loadTeacherProfiles(currentUser?: { id: string; role: string } | null): Observable<TeacherProfile[]> {
    const seq = ++this.teacherProfilesLoadSeq;
    const api = this.api;
    if (!api?.isAvailable) {
      this.applyTeacherProfiles(this._teacherProfiles(), currentUser);
      this._teacherProfilesReady.set(true);
      return of(this._teacherProfiles());
    }

    const ensureOwn$: Observable<unknown> = currentUser?.role === 'teacher'
      ? api.getMyTeacherProfile().pipe(catchError(err => {
          console.warn('Ensure own teacher profile failed', err);
          return of(null);
        }))
      : of(null);

    return ensureOwn$.pipe(
      switchMap(() => api.getTeacherProfiles()),
      tap(list => {
        if (seq !== this.teacherProfilesLoadSeq) return;
        this.teacherProfilesLoadedFromBackend = true;
        this.applyTeacherProfiles(list, currentUser);
        this._teacherProfilesReady.set(true);
      }),
      catchError(err => {
        console.warn('Load teacher profiles failed', err);
        if (seq === this.teacherProfilesLoadSeq) {
          // 僅伺服器無法連線（status 0 / 502 / 503 / 504 或非 HTTP 錯誤）時保留現有清單作為離線回退
          const unreachable = !(err instanceof HttpErrorResponse) || [0, 502, 503, 504].includes(err.status);
          if (!unreachable && !this.teacherProfilesLoadedFromBackend) {
            this.applyTeacherProfiles([], currentUser);
          }
          this._teacherProfilesReady.set(true);
        }
        return of(this._teacherProfiles());
      })
    );
  }

  /** 儲存師資檔案：API 可用時 PUT 後以回應覆寫；離線時於記憶體套用（payload 已由元件 trim 與過濾） */
  saveTeacherProfile(profileId: string, payload: UpdateTeacherProfilePayload): Observable<TeacherProfile> {
    if (this.api?.isAvailable) {
      const isStale = this.identityGuard();
      return this.api.updateTeacherProfile(profileId, payload).pipe(
        tap(updated => { if (!isStale()) this.replaceTeacherProfile(updated); })
      );
    }
    const current = this._teacherProfiles().find(p => p.id === profileId);
    if (!current) return throwError(() => new Error('找不到指定的師資檔案'));
    const updated: TeacherProfile = {
      ...current,
      ...payload,
      name: payload.name ?? current.name,
      englishName: payload.englishName ?? current.englishName
    };
    this.replaceTeacherProfile(updated);
    return of(updated);
  }

  /**
   * 管理員新增師資：僅於後端回應 201 後附加至清單並設為選取；
   * 建立操作不製造本機假資料（AC5 no phantom profile），API 不可用時直接回傳錯誤。
   */
  createTeacherProfile(payload: CreateTeacherProfilePayload): Observable<TeacherProfile> {
    if (this.api?.isAvailable) {
      const isStale = this.identityGuard();
      return this.api.createTeacherProfile(payload).pipe(
        tap(created => {
          if (isStale()) return;
          this._teacherProfiles.update(list => [...list, created]);
          this._selectedTeacherProfileId.set(created.id);
        })
      );
    }
    return throwError(() => new Error('無法連線至伺服器'));
  }

  private applyTeacherProfiles(list: TeacherProfile[], currentUser?: { id: string; role: string } | null): void {
    this._teacherProfiles.set(list);
    const ownUserId = currentUser?.role === 'teacher' ? currentUser.id : null;
    const own = ownUserId ? list.find(p => p.userId === ownUserId) : undefined;
    if (own) {
      this._selectedTeacherProfileId.set(own.id);
    } else if (!list.some(p => p.id === this._selectedTeacherProfileId())) {
      this._selectedTeacherProfileId.set(list[0]?.id ?? '');
    }
  }

  private replaceTeacherProfile(updated: TeacherProfile): void {
    this._teacherProfiles.update(list => list.map(p => (p.id === updated.id ? updated : p)));
  }

  // 取得預設師資簡介資料
  getDefaultTeacherProfile(): TeacherProfile {
    return {
      id: 'teacher-1',
      userId: 'usr-teacher',
      name: '林映璇',
      englishName: 'Cynthia Lin',
      title: 'Triple-D 芭蕾藝術總監 / 首席導師',
      quote: '芭蕾不是少數人的特權，而是每個人傾聽身體、重塑優雅的溫柔途徑。',
      bio: '畢業於英國皇家舞蹈學院 (RAD)，曾任職於歐洲知名芭蕾舞團。擁有超過 15 年的專業演出與成人芭蕾教學經驗。深信成人學習芭蕾重在肌肉控制、脊椎延伸與身心平衡，致力於打造溫暖、嚴謹且無壓力的成人芭蕾學習空間。',
      avatarInitials: 'CL',
      yearsOfExperience: 15,
      totalStudentsTaught: 380,
      credentials: [
        '英國皇家舞蹈學院 RAD 註冊教師 (RTS)',
        '美國芭蕾舞劇院 ABT® 認證國家培訓導師',
        'Pilates 核心皮拉提斯國際墊上與器械認證'
      ],
      specialties: [
        '成人初階芭蕾體態塑造',
        '足尖技巧 (Pointe Work) 安全引導',
        '古典芭蕾經典變奏詮釋',
        '筋膜伸展與傷後修復訓練'
      ],
      philosophyPoints: [
        {
          title: '精準肌群認知與安全第一',
          description: '強調關節中立位與深層核心發力，讓每位學員在無傷的前提下穩健進步。'
        },
        {
          title: '動作背後的音樂呼吸',
          description: '引導學員感受節拍與旋律中的留白，將芭蕾技巧轉化為身體自然的抒情流動。'
        },
        {
          title: '個人節奏的優雅累積',
          description: '不盲目追求開度與軟度，而是專注於自身極限內的延伸、控制與專注之美。'
        }
      ],
      timeline: [
        {
          year: '2022 - 迄今',
          title: '創辦人兼藝術總監',
          organization: 'Triple-D 芭蕾 (TDB)',
          description: '深耕台北成人芭蕾精緻小班教學，創立美姿體雕與足尖技巧體系。'
        },
        {
          year: '2016 - 2021',
          title: '資深客席芭蕾導師',
          organization: '當代舞蹈藝術中心',
          description: '主持 RAD 檢定輔導班與成人芭蕾推廣工作坊，累積數百位學員教學口碑。'
        },
        {
          year: '2012 - 2015',
          title: '獨舞者 / 群舞團員',
          organization: '歐洲市立芭蕾舞團',
          description: '參與《天鵝湖》、《胡桃鉗》、《吉賽兒》等多齣古典全本舞劇巡演。'
        },
        {
          year: '2011',
          title: '芭蕾教育學士榮譽畢業',
          organization: '英國皇家舞蹈學院 (RAD)',
          description: '主修古典芭蕾教學法與解剖力學，獲頒 Distinction 榮譽認證。'
        }
      ],
      showcaseClasses: [
        {
          id: 'showcase-1',
          title: '成人優雅芭蕾美姿體雕班',
          level: '初階 / 基礎',
          schedule: '每週六 14:00 - 15:30',
          focusPoints: ['把桿基本動作 (Plié & Tendu)', '核心背肌收緊與肩頸延伸', '柔和音樂律動組合']
        },
        {
          id: 'showcase-2',
          title: '成人芭蕾足尖技巧進階班',
          level: '中階 / 進階',
          schedule: '每週四 19:30 - 21:00',
          focusPoints: ['踝關節力量與足弓推力', '中間小跳與旋轉重心轉換', '經典變奏劇目實作']
        }
      ],
      studioLocation: '敦南日光舞蹈排練室（台北市大安區敦化南路一段）',
      contactNote: '專屬一對一評估或課程諮詢，請洽課堂現場助教或於官方 LINE@ 留言預約。'
    };
  }

  selectPoll(pollId: string): void {
    this.selectedPollId.set(pollId);
  }

  /** 載入教務（admin / teacher）調查清單；非教務身分清空清單且不發出請求 */
  loadSchedulePolls(courseId?: string): void {
    if (!this.api?.isAvailable) return;
    // 每次載入遞增序號；較舊請求或登入身分已變更時之回應一律丟棄
    const seq = ++this.pollsLoadSeq;
    const user = this.auth?.currentUser() ?? null;
    if (!user || (user.role !== 'admin' && user.role !== 'teacher')) {
      this.schedulePolls.set([]);
      this.pollsLoading.set(false);
      return;
    }

    const isStale = (): boolean => {
      const current = this.auth?.currentUser() ?? null;
      return seq !== this.pollsLoadSeq || current?.id !== user.id || current?.role !== user.role;
    };
    const settle = (): void => {
      if (seq === this.pollsLoadSeq) this.pollsLoading.set(false);
    };

    this.pollsLoading.set(true);
    this.api.getSchedulePolls(courseId).subscribe({
      next: polls => {
        settle();
        if (isStale()) return;
        this.schedulePolls.set(polls);
        this.ensureSelectedPoll(polls);
      },
      error: err => {
        settle();
        if (isStale()) return;
        this.schedulePolls.set([]);
        console.warn('Load schedule polls failed', err);
      }
    });
  }

  /** 學員專區：載入每門已報名課程之最新調查（僅學員） */
  loadMyCoursePolls(): void {
    if (!this.api?.isAvailable) return;
    const isStale = this.identityGuard();
    this.myCoursePollsError.set(null);
    this.api.getMyLatestPolls().subscribe({
      next: overviews => {
        if (isStale()) return;
        this.myCoursePolls.set(overviews);
      },
      error: err => {
        if (isStale()) return;
        this.myCoursePolls.set([]);
        this.myCoursePollsError.set(
          this.isServerUnreachable(err) ? SCHEDULE_POLL_OFFLINE_MESSAGE : MY_COURSE_POLLS_LOAD_FAILED_MESSAGE
        );
        console.warn('Load my course polls failed', err);
      }
    });
  }

  createSchedulePoll(params: CreateSchedulePollParams): void {
    this.pollActionResult.set(null);
    if (!this.api?.isAvailable) {
      this.reportPollAction('create', 'error', SCHEDULE_POLL_OFFLINE_MESSAGE);
      return;
    }
    this.api.createSchedulePoll(params).pipe(this.currentIdentityOnly()).subscribe({
      next: poll => {
        this.schedulePolls.update(list => this.upsertPoll(list, poll));
        this.selectedPollId.set(poll.id);
        this.reportPollAction('create', 'success', `已成功發起「${poll.title}」時段意願調查！`, poll.id);
      },
      error: err => this.reportPollAction('create', 'error', this.pollErrorMessage(err, '發起調查失敗，請稍後再試', 'create'))
    });
  }

  /** 結案並確認 0..N 個正式開課時段；相容傳入單一時段 ID */
  closeSchedulePoll(pollId: string, selectedSlotIds?: string[] | string | null): void {
    this.pollActionResult.set(null);
    if (!this.api?.isAvailable) {
      this.reportPollAction('close', 'error', SCHEDULE_POLL_OFFLINE_MESSAGE, pollId);
      return;
    }
    const requested = Array.isArray(selectedSlotIds) ? selectedSlotIds : (selectedSlotIds ? [selectedSlotIds] : []);
    const ids = Array.from(new Set(requested.filter(id => !!id)));
    this.api.closeSchedulePoll(pollId, { selectedSlotIds: ids }).pipe(this.currentIdentityOnly()).subscribe({
      next: poll => {
        this.schedulePolls.update(list => this.upsertPoll(list, poll));
        this.reportPollAction('close', 'success', '調查已正式結案，已確認最終開課時段！', poll.id);
      },
      error: err => this.reportPollAction('close', 'error', this.pollErrorMessage(err, '結案失敗，請稍後再試', 'close'), pollId)
    });
  }

  /** 刪除調查（不論狀態）；成功後僅自目前清單移除該筆並重新選取，失敗時保留 */
  deleteSchedulePoll(pollId: string): void {
    if (this.deletingPollId() !== null) return;
    this.pollActionResult.set(null);
    if (!this.api?.isAvailable) {
      this.reportPollAction('delete', 'error', SCHEDULE_POLL_OFFLINE_MESSAGE, pollId);
      return;
    }
    const isStale = this.identityGuard();
    this.deletingPollId.set(pollId);
    this.api.deleteSchedulePoll(pollId).subscribe({
      next: () => {
        this.deletingPollId.set(null);
        if (isStale()) return;
        const removed = this.schedulePolls().find(p => p.id === pollId);
        this.schedulePolls.update(list => list.filter(p => p.id !== pollId));
        this.ensureSelectedPoll(this.schedulePolls());
        if (this.pollStudentLinks()?.pollId === pollId) {
          this.pollStudentLinks.set(null);
        }
        const message = removed ? `已刪除「${removed.title}」時段意願調查` : '已刪除時段意願調查';
        this.reportPollAction('delete', 'success', message, pollId);
      },
      error: err => {
        this.deletingPollId.set(null);
        if (isStale()) return;
        this.reportPollAction('delete', 'error', this.pollErrorMessage(err, '刪除調查失敗，請稍後再試', 'delete'), pollId);
        if (err instanceof HttpErrorResponse && err.status === 404) {
          // 調查已於他處刪除：重新載入以同步清單
          this.loadSchedulePolls();
        }
      }
    });
  }

  /**
   * 教務：重新取得單一調查並取代清單中之該筆，使票數與名冊和學員連結為同一時點之資料。
   * 較舊請求、登入身分已變更或該調查已自清單移除時丟棄回應；失敗時保留既有資料。
   */
  refreshSchedulePoll(pollId: string): void {
    const seq = ++this.pollRefreshSeq;
    const user = this.auth?.currentUser() ?? null;
    const isStaff = user?.role === 'admin' || user?.role === 'teacher';
    if (!this.api?.isAvailable || !pollId || !user || !isStaff) return;

    this.api.getSchedulePollById(pollId).subscribe({
      next: poll => {
        if (seq !== this.pollRefreshSeq || this.auth?.currentUser()?.id !== user.id) return;
        this.schedulePolls.update(list => (list.some(p => p.id === poll.id) ? this.upsertPoll(list, poll) : list));
      },
      error: err => console.warn('Refresh schedule poll failed', err)
    });
  }

  /** 教務：載入調查之學員專屬連結與作答；失敗時清空並顯示錯誤，不以其他資料替代 */
  loadPollStudentLinks(pollId: string): void {
    const seq = ++this.pollLinksLoadSeq;
    const user = this.auth?.currentUser() ?? null;
    const isStaff = user?.role === 'admin' || user?.role === 'teacher';
    if (!this.api?.isAvailable || !pollId || !user || !isStaff) {
      this.pollStudentLinks.set(null);
      this.pollStudentLinksError.set(null);
      this.pollStudentLinksLoading.set(false);
      return;
    }

    // 較舊請求或登入身分已變更時之回應一律丟棄
    const isStale = (): boolean => seq !== this.pollLinksLoadSeq || this.auth?.currentUser()?.id !== user.id;
    const settle = (): void => {
      if (seq === this.pollLinksLoadSeq) this.pollStudentLinksLoading.set(false);
    };

    this.pollStudentLinksLoading.set(true);
    this.pollStudentLinksError.set(null);
    this.api.getSchedulePollLinks(pollId).subscribe({
      next: links => {
        settle();
        if (isStale()) return;
        this.pollStudentLinks.set(links);
      },
      error: err => {
        settle();
        if (isStale()) return;
        this.pollStudentLinks.set(null);
        this.pollStudentLinksError.set(this.pollLinksErrorMessage(err));
      }
    });
  }

  /**
   * 將已結案調查之課堂草稿匯入所屬課程。
   * 以伺服器回應為準（非樂觀寫入）：成功後更新調查並重新取得課堂清單，失敗時不更動任何狀態。
   */
  importPollSessions(pollId: string, sessions: PollImportSessionDraft[]): void {
    if (this.importingPollId() !== null) return;
    this.pollActionResult.set(null);
    if (!this.api?.isAvailable) {
      this.reportPollAction('import', 'error', SCHEDULE_POLL_OFFLINE_MESSAGE, pollId);
      return;
    }
    const api = this.api;
    const isStale = this.identityGuard();
    this.importingPollId.set(pollId);
    api.importPollSessions(pollId, { sessions }).subscribe({
      next: res => {
        this.importingPollId.set(null);
        if (isStale()) return;
        this.schedulePolls.update(list => this.upsertPoll(list, res.poll));
        const created = res.createdSessions ?? [];
        this.reportPollAction('import', 'success', `已將 ${created.length} 堂課加入課程`, pollId);
        // 伺服器會重編該課程既有課堂之堂次與標題，故重新取得完整清單
        api.getSessions().pipe(this.currentIdentityOnly()).subscribe({
          next: list => {
            this.sessions.set(list);
            this.loadCourseData();
          },
          error: () => {
            const createdIds = new Set(created.map(s => s.id));
            this.sessions.update(list => [...list.filter(s => !createdIds.has(s.id)), ...created]);
            this.loadCourseData();
          }
        });
      },
      error: err => {
        this.importingPollId.set(null);
        if (isStale()) return;
        this.reportPollAction('import', 'error', this.pollErrorMessage(err, '匯入課堂失敗，請稍後再試', 'import'), pollId);
        if (err instanceof HttpErrorResponse && err.status === 409) {
          // 已由他人匯入或時段重疊：重新取得該調查以同步 importedAt
          this.refreshSchedulePoll(pollId);
        }
      }
    });
  }

  private pollLinksErrorMessage(err: unknown): string {
    if (err instanceof HttpErrorResponse) {
      if ([0, 502, 503, 504].includes(err.status)) return SCHEDULE_POLL_OFFLINE_MESSAGE;
      const detail = (err.error as { detail?: unknown } | null)?.detail;
      if (typeof detail === 'string' && detail) return detail;
    }
    return '學員專屬連結載入失敗，請稍後再試';
  }

  /** 保留已選取（含 ?pollId=）且存在之調查，否則改選第一筆 */
  private ensureSelectedPoll(polls: ReadonlyArray<{ id: string }>): void {
    if (polls.length === 0) {
      this.selectedPollId.set('');
      return;
    }
    if (!polls.some(p => p.id === this.selectedPollId())) {
      this.selectedPollId.set(polls[0].id);
    }
  }

  private upsertPoll<T extends { id: string }>(list: T[], poll: T): T[] {
    const idx = list.findIndex(p => p.id === poll.id);
    if (idx === -1) return [poll, ...list];
    const next = [...list];
    next[idx] = poll;
    return next;
  }

  private reportPollAction(action: SchedulePollAction, type: 'success' | 'error', message: string, pollId?: string): void {
    this.pollActionResult.set({ action, type, message, pollId });
  }

  /**
   * 409：建立 / 結案 / 匯入時透傳後端 detail（時段衝突原因、重疊筆數或已匯入），
   * 其餘 409 統一顯示 SCHEDULE_POLL_CLOSED_MESSAGE。
   */
  private pollErrorMessage(err: unknown, fallback: string, action: SchedulePollAction): string {
    if (err instanceof HttpErrorResponse) {
      const detail = (err.error as { detail?: unknown } | null)?.detail;
      const detailText = typeof detail === 'string' && detail ? detail : null;
      if (err.status === 409) {
        return detailText && (action === 'create' || action === 'close' || action === 'import')
          ? detailText
          : SCHEDULE_POLL_CLOSED_MESSAGE;
      }
      if (detailText) return detailText;
    }
    return fallback;
  }
}
