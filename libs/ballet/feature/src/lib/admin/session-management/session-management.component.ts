import {
  Component,
  ChangeDetectionStrategy,
  ChangeDetectorRef,
  DestroyRef,
  ElementRef,
  Injector,
  WritableSignal,
  afterNextRender,
  computed,
  inject,
  signal,
  viewChild
} from '@angular/core';
import { CommonModule } from '@angular/common';
import { FormsModule } from '@angular/forms';
import { takeUntilDestroyed } from '@angular/core/rxjs-interop';
import { Observable, finalize, tap } from 'rxjs';
import {
  BalletStateService,
  AttendanceStatus,
  ClassSession,
  TicketPack,
  Course,
  CreateClassSessionParams,
  AuthService,
  SaveResult,
  hasSessionEnded,
  isAttendanceRemovable,
  newRandomId
} from '@libs/ballet/data-access';
import { DismissibleAlertComponent, MultiDateCalendarComponent } from '@libs/shared/ui';

export interface PreviewSessionItem {
  sessionIndex: number;
  date: string;
  dayOfWeek: string;
  startTime: string;
  endTime: string;
  venueName: string;
  venueCost: number;
  teacherFee: number;
  otherCost: number;
  feePerStudent: number;
  maxCapacity: number;
  minThreshold: number;
  enrolledCount: number;
}

@Component({
  selector: 'app-session-management',
  standalone: true,
  imports: [CommonModule, FormsModule, MultiDateCalendarComponent, DismissibleAlertComponent],
  templateUrl: './session-management.component.html',
  styleUrls: ['./session-management.component.scss'],
  changeDetection: ChangeDetectionStrategy.OnPush
})
export class SessionManagementComponent {
  readonly state = inject(BalletStateService);
  readonly authService = inject(AuthService);
  private readonly destroyRef = inject(DestroyRef);
  private readonly cdr = inject(ChangeDetectorRef);
  private readonly injector = inject(Injector);

  constructor() {
    // 離開頁面時清除已顯示之訊息；離開後才抵達者保留至下次進入頁面
    this.destroyRef.onDestroy(() => this.state.studentCreateError.set(null));
  }

  readonly courses = this.state.courses;
  readonly currentCourse = this.state.currentCourse;
  readonly courseFinancials = this.state.currentCourseFinancials;
  readonly courseSessions = this.state.currentCourseSessions;
  readonly session = this.state.currentSession;
  readonly financials = this.state.currentSessionFinancials;

  // 預估淨結餘（師資收入）相對目標師資收入的狀態說明
  readonly netProfitNote = computed(() => {
    if (this.session()?.status === 'cancelled') return '本堂已停課，不計營收與結餘';
    const { estimatedNetProfit, teacherFee } = this.financials();
    if (estimatedNetProfit < 0) return `倒貼場租 $${Math.abs(estimatedNetProfit)}`;
    if (estimatedNetProfit >= teacherFee) return '已達目標師資收入';
    return `距目標尚差 $${teacherFee - estimatedNetProfit}`;
  });
  readonly attendanceList = this.state.currentSessionAttendance;
  /**
   * 名冊為空時之說明：課堂未結束且所屬期班無人報名時引導加入期班；未歸屬期班之課堂沒有期班可加入，故不適用。
   * 其餘未結束課堂（含未歸屬期班者）引導加入本堂，已結束者引導補登實際到課者；已取消課堂不可補登
   */
  readonly emptyRosterHint = computed<'enroll' | 'upcoming' | 'makeup' | 'cancelled'>(() => {
    const ended = this.state.currentSessionEnded();
    const session = this.session();
    const isSelectedCourse = !!session?.courseId && session.courseId === this.currentCourse()?.id;
    if (isSelectedCourse && this.enrolledStudentIds().size === 0 && !ended) return 'enroll';
    if (session?.status === 'cancelled') return 'cancelled';
    return ended ? 'makeup' : 'upcoming';
  });
  readonly studentsWithPacks = this.state.studentsWithPacks;
  readonly allSessions = this.state.sessions;

  // 建立新期班彈窗與表單 Signals
  readonly showCreateCourseModal = signal<boolean>(false);
  readonly newCourseTitle = signal<string>('');
  readonly newCourseDescription = signal<string>('');
  readonly newCourseTotalSessions = signal<number>(8);
  readonly newCourseDefaultVenueCost = signal<number>(1000);
  readonly newCourseDefaultTeacherFee = signal<number>(2500);
  readonly newCourseDefaultFeePerStudent = signal<number>(600);
  readonly newCourseMinThreshold = signal<number>(4);
  readonly createCourseError = signal<string | null>(null);
  /** 本次開啟表單所用之期班編號，重試時沿用，避免重複建立 */
  private newCourseId = '';
  /** 本次表單曾有無法確認之建立，關閉時須重新載入 */
  private courseUnconfirmed = false;

  // 刪除期班確認彈窗 Signals
  readonly showDeleteCourseModal = signal<boolean>(false);

  // 刪除課堂確認彈窗 Signals
  readonly showDeleteSessionModal = signal<boolean>(false);
  readonly sessionToDelete = signal<ClassSession | null>(null);

  readonly deleteError = signal<string | null>(null);

  // 彈窗之儲存送出中：停用送出按鈕，且不可關閉或開啟彈窗
  readonly savePending = signal<boolean>(false);

  /** 送出中之出勤變更（課堂與學員 → 所選狀態） */
  private readonly pendingAttendance = signal<ReadonlyMap<string, AttendanceStatus>>(new Map());
  /** 送出中之取消課堂、移出本堂與移出期班 */
  private readonly pendingActions = signal<ReadonlySet<string>>(new Set());
  /** 頁面層級之操作錯誤，各操作分別保留至關閉或重試 */
  readonly actionErrors = signal<ReadonlyMap<string, string>>(new Map());
  readonly cancelPending = computed(() => this.pendingActions().has(`cancel:${this.session()?.id}`));

  // 排定新課堂彈窗與表單 Signals
  readonly showCreateSessionModal = signal<boolean>(false);
  readonly newSessionCourseId = signal<string>('course-1');

  // 視覺化月曆選取開課日期 Signals (多日點選)
  readonly selectedDates = signal<string[]>([]);

  readonly newSessionStartTime = signal<string>('14:00');
  readonly newSessionEndTime = signal<string>('15:30');
  readonly newSessionVenue = signal<string>('敦南日光舞蹈排練室 A 廳');
  readonly newSessionVenueCost = signal<number>(1000);
  readonly newSessionTeacherFee = signal<number>(2500);
  readonly newSessionOtherCost = signal<number>(0);
  readonly newSessionFeePerStudent = signal<number>(600);
  readonly newSessionMaxCapacity = signal<number>(10);
  readonly newSessionMinThreshold = signal<number>(4);
  readonly createSessionError = signal<string | null>(null);
  /** 無法確認是否已建立之課堂內容；有值時鎖定表單，重試須送出相同內容與編號 */
  readonly unconfirmedSessions = signal<CreateClassSessionParams[] | null>(null);

  // 即時預覽排定課堂清單 (依據月曆所選日期自動推算)
  readonly previewSessions = computed<PreviewSessionItem[]>(() => {
    const courseId = this.newSessionCourseId();
    const existingSessions = this.allSessions().filter(s => s.courseId === courseId);
    const existingCount = existingSessions.length;
    const enrolledCount = this.state.courseEnrollments()
      .filter(e => e.courseId === courseId && e.status === 'active').length;

    const startTime = this.newSessionStartTime();
    const endTime = this.newSessionEndTime();
    const venueName = this.newSessionVenue();
    const venueCost = Number(this.newSessionVenueCost());
    const teacherFee = Number(this.newSessionTeacherFee());
    const otherCost = Number(this.newSessionOtherCost());
    const feePerStudent = Number(this.newSessionFeePerStudent());
    const maxCapacity = Number(this.newSessionMaxCapacity());
    const minThreshold = Number(this.newSessionMinThreshold());

    const dates = [...this.selectedDates()].sort((a, b) => a.localeCompare(b));

    return dates.map((dateStr, i) => ({
      sessionIndex: existingCount + i + 1,
      date: dateStr,
      dayOfWeek: this.getDayOfWeekString(dateStr),
      startTime,
      endTime,
      venueName,
      venueCost,
      teacherFee,
      otherCost,
      feePerStudent,
      maxCapacity,
      minThreshold,
      enrolledCount
    }));
  });

  // 簽名放大查看彈窗
  readonly viewingSignature = signal<{
    name: string;
    time: string;
    imgUrl: string;
  } | null>(null);

  // 手動加入學員至當前課堂彈窗 Signals
  readonly showEnrollModal = signal<boolean>(false);
  readonly selectedStudentToEnroll = signal<string>('');
  readonly enrollError = signal<string | null>(null);
  readonly enrollMode = signal<'existing' | 'new'>('existing');
  readonly newQuickStudentName = signal<string>('');
  readonly newQuickStudentPhone = signal<string>('');
  readonly newQuickStudentNotes = signal<string>('');
  readonly newQuickStudentPackType = signal<'none' | '5_class' | '10_class' | 'trial'>('10_class');

  // 尚未加入當前期班名冊的學員 (以期班為核心綁定)
  readonly availableStudentsToEnroll = computed(() => {
    const currentCourse = this.currentCourse();
    if (!currentCourse) {
      const currentEnrolledStudentIds = new Set(this.attendanceList().map(item => item.student.id));
      return this.studentsWithPacks().filter(stu => !currentEnrolledStudentIds.has(stu.id));
    }
    const enrolledIds = new Set(
      this.state.courseEnrollments()
        .filter(ce => ce.courseId === currentCourse.id && ce.status === 'active')
        .map(ce => ce.studentId)
    );
    return this.studentsWithPacks().filter(stu => !enrolledIds.has(stu.id));
  });

  // 補登本堂學員彈窗 Signals；課堂與是否結束於開啟時決定，使提示與送出之狀態一致
  readonly makeupDraft = signal<{ session: ClassSession; ended: boolean } | null>(null);
  readonly makeupStudentId = signal<string>('');
  readonly makeupError = signal<string | null>(null);
  private readonly makeupStudentSelect = viewChild<ElementRef<HTMLSelectElement>>('makeupStudentSelect');

  // 不在目前課堂名冊之學員
  readonly makeupCandidates = computed(() => {
    const listedIds = new Set(this.attendanceList().map(item => item.studentId));
    return this.studentsWithPacks().filter(stu => !listedIds.has(stu.id));
  });

  private readonly enrolledStudentIds = computed(() =>
    new Set(
      this.state.courseEnrollments()
        .filter(e => e.courseId === this.session()?.courseId && e.status === 'active')
        .map(e => e.studentId)
    )
  );

  // 既有學員批次多選與搜尋 Signals
  readonly selectedStudentIdsToEnroll = signal<string[]>([]);
  readonly existingSearchQuery = signal<string>('');

  readonly filteredAvailableStudents = computed(() => {
    const query = this.existingSearchQuery().trim().toLowerCase();
    const students = this.availableStudentsToEnroll();
    if (!query) return students;

    const queryDigits = query.replace(/\D/g, '');
    return students.filter(student => {
      const matchName = student.name.toLowerCase().includes(query);
      const studentPhoneDigits = (student.phone || '').replace(/\D/g, '');
      const matchPhone = (student.phone || '').toLowerCase().includes(query) ||
        (queryDigits.length > 0 && studentPhoneDigits.includes(queryDigits));
      return matchName || matchPhone;
    });
  });

  // 切換選取的期班課程
  handleSelectCourse(courseId: string): void {
    this.state.setSelectedCourse(courseId);
  }

  // 切換選取的課堂
  handleSelectSession(sessionId: string): void {
    this.state.setSelectedSession(sessionId);
  }

  // 開啟建立新期班彈窗
  openCreateCourseModal(): void {
    if (this.savePending() || this.showCreateCourseModal()) return;
    this.newCourseId = newRandomId('course');
    this.createCourseError.set(null);
    this.newCourseTitle.set('');
    this.newCourseDescription.set('');
    this.newCourseTotalSessions.set(8);
    this.newCourseDefaultVenueCost.set(1000);
    this.newCourseDefaultTeacherFee.set(2500);
    this.newCourseDefaultFeePerStudent.set(600);
    this.newCourseMinThreshold.set(4);
    this.showCreateCourseModal.set(true);
  }

  // 關閉建立新期班彈窗
  closeCreateCourseModal(): void {
    if (this.savePending()) return;
    this.showCreateCourseModal.set(false);
    this.createCourseError.set(null);
    if (this.courseUnconfirmed) {
      this.courseUnconfirmed = false;
      this.state.refreshFromBackend();
    }
  }

  // 提交建立新期班課程
  submitCreateCourse(): void {
    if (this.savePending()) return;
    const title = this.newCourseTitle().trim();
    const description = this.newCourseDescription().trim();
    const totalSessions = Number(this.newCourseTotalSessions());
    const defaultVenueCost = Number(this.newCourseDefaultVenueCost());
    const defaultTeacherFee = Number(this.newCourseDefaultTeacherFee());
    const defaultFeePerStudent = Number(this.newCourseDefaultFeePerStudent());
    const minThreshold = Number(this.newCourseMinThreshold());

    if (!title) {
      this.createCourseError.set('請填寫期班課程名稱');
      return;
    }
    if (!totalSessions || totalSessions <= 0) {
      this.createCourseError.set('全期總堂數必須大於 0');
      return;
    }
    if (defaultVenueCost < 0 || defaultTeacherFee < 0 || defaultFeePerStudent <= 0 || minThreshold <= 0) {
      this.createCourseError.set('預設成本與學費不可為負數，開班門檻與學費必須大於 0');
      return;
    }

    const save = this.state.createCourse({
      id: this.newCourseId,
      title,
      description,
      totalSessions,
      defaultVenueCost,
      defaultTeacherFee,
      defaultFeePerStudent,
      minThreshold
    });

    this.runSave(save, this.createCourseError, message => {
      this.courseUnconfirmed = false;
      this.closeCreateCourseModal();
      alert(message);
    }, () => (this.courseUnconfirmed = true));
  }

  openDeleteCourseModal(): void {
    if (this.savePending()) return;
    if (this.currentCourse()) {
      this.deleteError.set(null);
      this.showDeleteCourseModal.set(true);
    }
  }

  closeDeleteCourseModal(): void {
    if (this.savePending()) return;
    this.showDeleteCourseModal.set(false);
  }

  confirmDeleteCourse(): void {
    const curr = this.currentCourse();
    if (!curr || this.savePending()) return;
    this.runSave(this.state.deleteCourse(curr.id), this.deleteError, () => this.closeDeleteCourseModal());
  }

  openDeleteSessionModal(session?: ClassSession): void {
    if (this.savePending()) return;
    const target = session || this.session();
    if (target) {
      this.sessionToDelete.set(target);
      this.deleteError.set(null);
      this.showDeleteSessionModal.set(true);
    }
  }

  closeDeleteSessionModal(): void {
    if (this.savePending()) return;
    this.showDeleteSessionModal.set(false);
    this.sessionToDelete.set(null);
  }

  confirmDeleteSession(): void {
    const target = this.sessionToDelete() || this.session();
    if (!target || this.savePending()) return;
    this.runSave(this.state.deleteSession(target.id), this.deleteError, () => this.closeDeleteSessionModal());
  }

  /** 伺服器接受後執行 onSaved；失敗時顯示錯誤並保留彈窗，無法確認是否完成時另執行 onUnconfirmed */
  private runSave(
    save: Observable<SaveResult>,
    error: WritableSignal<string | null>,
    onSaved: (message: string) => void,
    onUnconfirmed?: () => void
  ): void {
    this.savePending.set(true);
    error.set(null);
    save.pipe(
      finalize(() => this.savePending.set(false)),
      takeUntilDestroyed(this.destroyRef)
    ).subscribe(result => {
      this.savePending.set(false);
      if (result.success) {
        onSaved(result.message);
      } else {
        if (result.unconfirmed) onUnconfirmed?.();
        error.set(result.message);
      }
    });
  }

  /** 頁面層級之儲存：與彈窗及其他列互不影響；結束時（含未發出結果者）執行 onSettled，失敗時顯示頁面錯誤 */
  private runPageSave(
    key: string,
    subject: string,
    save: Observable<SaveResult>,
    onSettled: () => void,
    onSaved?: (message: string) => void
  ): void {
    this.dismissActionError(key);
    save.pipe(
      finalize(onSettled),
      takeUntilDestroyed(this.destroyRef)
    ).subscribe(result => {
      if (result.success) {
        onSaved?.(result.message);
      } else {
        this.actionErrors.update(errors => new Map(errors).set(key, `【${subject}】${result.message}`));
      }
    });
  }

  /** 取消課堂、移出本堂與移出期班：送出中停用按鈕，成功後才提示 */
  private runAction(key: string, subject: string, save: Observable<SaveResult>): void {
    this.pendingActions.update(keys => new Set(keys).add(key));
    this.runPageSave(key, subject, save, () => this.pendingActions.update(keys => {
      const next = new Set(keys);
      next.delete(key);
      return next;
    }), message => alert(message));
  }

  dismissActionError(key: string): void {
    this.actionErrors.update(errors => {
      const next = new Map(errors);
      next.delete(key);
      return next;
    });
  }

  // 開啟排定新課堂彈窗
  openCreateSessionModal(): void {
    if (this.savePending() || this.showCreateSessionModal()) return;
    this.createSessionError.set(null);
    const currCourse = this.state.currentCourse();
    const courseId = currCourse ? currCourse.id : (this.courses()[0]?.id || 'course-1');

    this.newSessionCourseId.set(courseId);
    this.selectedDates.set([]);

    this.newSessionStartTime.set('14:00');
    this.newSessionEndTime.set('15:30');
    this.newSessionVenue.set('敦南日光舞蹈排練室 A 廳');
    const course = this.courses().find(c => c.id === courseId) || currCourse;
    this.applyCourseDefaults(course);
    this.showCreateSessionModal.set(true);
  }

  // 排定課堂彈窗中切換所屬課程連動預設值
  onCourseSelectInCreateSession(courseId: string): void {
    this.newSessionCourseId.set(courseId);
    const course = this.courses().find(c => c.id === courseId);
    if (course) {
      this.applyCourseDefaults(course);
    }
  }

  private applyCourseDefaults(course?: Course): void {
    if (!course) return;
    this.newSessionVenueCost.set(course.defaultVenueCost ?? 1000);
    this.newSessionTeacherFee.set(course.defaultTeacherFee ?? 2500);
    this.newSessionFeePerStudent.set(course.defaultFeePerStudent ?? 600);
    this.newSessionMinThreshold.set(course.minThreshold ?? 4);
  }

  onSelectedDatesChange(dates: string[]): void {
    this.selectedDates.set(dates);
  }

  removeSelectedDate(dateToRemove: string): void {
    this.selectedDates.set(this.selectedDates().filter(d => d !== dateToRemove));
  }

  clearSelectedDates(): void {
    this.selectedDates.set([]);
  }

  // 關閉排定新課堂彈窗
  closeCreateSessionModal(): void {
    if (this.savePending()) return;
    this.showCreateSessionModal.set(false);
    this.createSessionError.set(null);
    if (this.unconfirmedSessions()) {
      this.unconfirmedSessions.set(null);
      this.state.refreshFromBackend();
    }
  }

  // 提交排定新課堂
  submitCreateSession(): void {
    if (this.savePending()) return;
    const sessions = this.unconfirmedSessions() ?? this.buildSessionsToCreate();
    if (!sessions) return;

    const save = sessions.length === 1
      ? this.state.createSession(sessions[0])
      : this.state.createSessionsBatch(sessions);
    this.runSave(save, this.createSessionError, message => {
      this.unconfirmedSessions.set(null);
      this.closeCreateSessionModal();
      alert(message);
    }, () => this.unconfirmedSessions.set(sessions));
  }

  /** 驗證表單並產生課堂內容，每次皆使用新編號；未通過驗證時顯示錯誤並回傳 null */
  private buildSessionsToCreate(): CreateClassSessionParams[] | null {
    const courseId = this.newSessionCourseId();
    const startTime = this.newSessionStartTime().trim();
    const endTime = this.newSessionEndTime().trim();
    const venueName = this.newSessionVenue().trim();
    const venueCost = Number(this.newSessionVenueCost());
    const teacherFee = Number(this.newSessionTeacherFee());
    const otherCost = Number(this.newSessionOtherCost());
    const feePerStudent = Number(this.newSessionFeePerStudent());
    const maxCapacity = Number(this.newSessionMaxCapacity());
    const minThreshold = Number(this.newSessionMinThreshold());

    if (!startTime || !endTime) {
      this.createSessionError.set('請填寫完整上課時段');
      return null;
    }
    if (startTime >= endTime) {
      this.createSessionError.set('下課時間必須晚於開課時間');
      return null;
    }
    if (!venueName) {
      this.createSessionError.set('請填寫上課教室地點');
      return null;
    }
    if (venueCost <= 0 || feePerStudent <= 0 || maxCapacity <= 0 || minThreshold <= 0 || teacherFee < 0 || otherCost < 0) {
      this.createSessionError.set('成本與學費設定不可為負數，場租與學費必須大於 0');
      return null;
    }
    if (minThreshold > maxCapacity) {
      this.createSessionError.set('開班門檻人數不能大於滿額人數');
      return null;
    }

    const previews = this.previewSessions();
    if (previews.length === 0) {
      this.createSessionError.set('請於月曆中至少點選選取一個開課日期');
      return null;
    }

    return previews.map(p => ({
      id: newRandomId('session'),
      courseId,
      date: p.date,
      dayOfWeek: p.dayOfWeek,
      startTime,
      endTime,
      venueName,
      venueCost,
      teacherFee,
      otherCost,
      feePerStudent,
      maxCapacity,
      minThreshold
    }));
  }

  getDayOfWeekString(dateStr: string): string {
    if (!dateStr) return '';
    const days = ['週日', '週一', '週二', '週三', '週四', '週五', '週六'];
    const parts = dateStr.split('-');
    if (parts.length < 3) return '';
    const y = Number(parts[0]);
    const m = Number(parts[1]);
    const d = Number(parts[2]);
    const dateObj = new Date(y, m - 1, d);
    return !isNaN(dateObj.getDay()) ? days[dateObj.getDay()] : '';
  }

  formatDate(d: Date): string {
    const pad = (n: number) => String(n).padStart(2, '0');
    return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
  }

  // 開班門檻不足時一鍵取消順延
  handleCancelSession(): void {
    const s = this.session();
    if (!s || this.cancelPending()) return;
    const name = this.courses().find(c => c.id === s.courseId)?.title || s.title || '未命名課堂';
    if (
      confirm(
        `確定要順延【${name}】${s.date}（${s.dayOfWeek}）${s.startTime}~${s.endTime} 的課堂嗎？\n\n系統將自動取消本週課堂，並全數退還學員已扣除之堂數，保障教室場租不虧本。`
      )
    ) {
      this.runAction(`cancel:${s.id}`, s.title || s.date, this.state.cancelSessionDueToThreshold(s.id));
    }
  }

  /** 該學員於目前課堂送出中之出勤狀態 */
  pendingStatus(studentId: string): AttendanceStatus | undefined {
    return this.pendingAttendance().get(`${this.session()?.id}:${studentId}`);
  }

  /** 該列之出勤變更送出中，或該學員之移出本堂（任一課堂）或移出期班送出中 */
  isRowPending(studentId: string): boolean {
    return this.pendingStatus(studentId) !== undefined
      || [...this.pendingActions()].some(key => key.startsWith('remove') && key.endsWith(`:${studentId}`));
  }

  /** 該列已停用，或該學員於任一課堂之出勤變更送出中；變更可能於移出後才寫入名冊，故不可同時移出 */
  private isStudentBusy(studentId: string): boolean {
    return this.isRowPending(studentId)
      || [...this.pendingAttendance().keys()].some(key => key.endsWith(`:${studentId}`));
  }

  /** 期班課堂中未報名該期班之學員（如僅補登單堂者），無期班名冊可移出 */
  isNotEnrolled(studentId: string): boolean {
    return !!this.session()?.courseId && !this.enrolledStudentIds().has(studentId);
  }

  /** 「移出期班」停用：未報名期班，或該學員有變更送出中 */
  isRemovalBlocked(studentId: string): boolean {
    return this.isNotEnrolled(studentId) || this.isStudentBusy(studentId);
  }

  /** 「移出本堂」停用：不在本堂名冊、已有出勤或扣堂紀錄，或該學員有變更送出中 */
  isSessionRemovalBlocked(studentId: string): boolean {
    const record = this.attendanceList().find(item => item.studentId === studentId);
    return !record || !isAttendanceRemovable(record) || this.isStudentBusy(studentId);
  }

  // 手動變更出勤狀態
  changeAttendance(studentId: string, status: AttendanceStatus): void {
    const curr = this.session();
    if (!curr || this.isRowPending(studentId)) return;

    const key = `${curr.id}:${studentId}`;
    const name = this.attendanceList().find(item => item.student.id === studentId)?.student.name ?? '學員';
    this.pendingAttendance.update(pending => new Map(pending).set(key, status));
    // 儲存可能同步失敗：須先將所選狀態寫入 ngModel，清除後才會視為變更並還原選單
    this.cdr.detectChanges();
    this.runPageSave(`attendance:${key}`, name, this.state.setStudentAttendanceStatus(studentId, status), () =>
      this.pendingAttendance.update(pending => {
        const next = new Map(pending);
        next.delete(key);
        return next;
      })
    );
  }

  // 檢視放大簽名
  openSignatureModal(name: string, time: string, imgUrl?: string): void {
    if (!imgUrl) return;
    this.viewingSignature.set({ name, time, imgUrl });
  }

  closeSignatureModal(): void {
    this.viewingSignature.set(null);
  }

  openEnrollModal(): void {
    if (this.savePending()) return;
    if (!this.currentCourse() && !this.session()) {
      alert('請先選擇期班或排定課堂，再為名冊加入學員。');
      return;
    }
    this.enrollError.set(null);
    this.selectedStudentIdsToEnroll.set([]);
    this.existingSearchQuery.set('');
    const available = this.availableStudentsToEnroll();
    this.selectedStudentToEnroll.set(available.length > 0 ? available[0].id : '');
    this.enrollMode.set(available.length > 0 ? 'existing' : 'new');
    this.newQuickStudentName.set('');
    this.newQuickStudentPhone.set('');
    this.newQuickStudentNotes.set('');
    this.newQuickStudentPackType.set(this.authService.isAdmin() ? '10_class' : 'none');
    this.showEnrollModal.set(true);
  }

  closeEnrollModal(): void {
    if (this.savePending()) return;
    this.showEnrollModal.set(false);
    this.selectedStudentIdsToEnroll.set([]);
    this.existingSearchQuery.set('');
    this.enrollError.set(null);
  }

  openMakeupModal(): void {
    const session = this.session();
    if (!session || session.status === 'cancelled' || this.savePending()) return;
    this.makeupStudentId.set('');
    this.makeupError.set(null);
    this.makeupDraft.set({ session, ended: hasSessionEnded(session, Date.now()) });
    this.focusMakeupSelect();
  }

  closeMakeupModal(): void {
    if (this.savePending()) return;
    this.makeupDraft.set(null);
    this.makeupError.set(null);
  }

  // 已結束之課堂登記為已出席並扣堂；未結束者僅加入本堂名冊，由學員照常簽到
  submitMakeup(): void {
    const draft = this.makeupDraft();
    if (!draft || this.savePending()) return;

    // 可選學員與出勤皆依目前課堂，故須先確認其仍為開啟彈窗時之課堂
    if (this.session()?.id !== draft.session.id) {
      this.makeupError.set('課堂已變更，本次補登未送出；請關閉視窗，確認課堂後重新補登');
      this.focusMakeupSelect();
      return;
    }
    const studentId = this.makeupStudentId();
    if (!this.makeupCandidates().some(stu => stu.id === studentId)) {
      this.makeupError.set('請選擇要補登的學員');
      this.focusMakeupSelect();
      return;
    }

    const save = this.state.setStudentAttendanceStatus(studentId, draft.ended ? 'attended' : 'registered').pipe(
      tap(result => {
        if (!result.success) this.focusMakeupSelect();
      })
    );
    this.runSave(save, this.makeupError, () => this.closeMakeupModal());
  }

  /** 送出時停用表單會失去焦點，失敗後須移回，Escape 才能關閉彈窗 */
  private focusMakeupSelect(): void {
    afterNextRender(() => this.makeupStudentSelect()?.nativeElement.focus(), { injector: this.injector });
  }

  toggleStudentSelection(studentId: string): void {
    const current = this.selectedStudentIdsToEnroll();
    if (current.includes(studentId)) {
      this.selectedStudentIdsToEnroll.set(current.filter(id => id !== studentId));
    } else {
      this.selectedStudentIdsToEnroll.set([...current, studentId]);
    }
  }

  selectAllAvailableStudents(): void {
    const availableIds = this.filteredAvailableStudents().map(s => s.id);
    const currentSet = new Set(this.selectedStudentIdsToEnroll());
    availableIds.forEach(id => currentSet.add(id));
    this.selectedStudentIdsToEnroll.set(Array.from(currentSet));
  }

  clearSelectedStudents(): void {
    this.selectedStudentIdsToEnroll.set([]);
  }

  submitBatchEnrollStudents(): void {
    if (this.savePending()) return;
    const course = this.currentCourse();
    const curr = this.session();
    const courseId = course?.id || curr?.courseId;

    if (this.selectedStudentIdsToEnroll().length === 0) {
      this.enrollError.set('請至少選取一位學員');
      return;
    }

    if (!courseId) {
      this.enrollError.set('未指定期班課程');
      return;
    }

    const save = this.state.enrollStudentsBatchInCourse(courseId, this.selectedStudentIdsToEnroll()).pipe(
      // 部分學員未加入時，自選取清單移除已加入者
      tap(() => {
        const available = new Set(this.availableStudentsToEnroll().map(s => s.id));
        this.selectedStudentIdsToEnroll.update(ids => ids.filter(id => available.has(id)));
      })
    );
    this.runSave(save, this.enrollError, () => this.closeEnrollModal());
  }

  submitEnrollStudent(): void {
    if (this.savePending()) return;
    const studentId = this.selectedStudentToEnroll();
    const course = this.currentCourse();
    const curr = this.session();
    const courseId = course?.id || curr?.courseId;

    if (!studentId) {
      this.enrollError.set('請選擇要加入的學員');
      return;
    }

    if (!courseId && !curr) {
      this.enrollError.set('加入期班名冊失敗');
      return;
    }
    const save = courseId
      ? this.state.enrollStudentInCourse(courseId, studentId)
      : this.state.enrollStudentInSession(curr!.id, studentId);
    this.runSave(save, this.enrollError, () => this.closeEnrollModal());
  }

  submitQuickCreateAndEnroll(): void {
    if (this.savePending()) return;
    const course = this.currentCourse();
    const curr = this.session();
    const courseId = course?.id || curr?.courseId;

    const name = this.newQuickStudentName().trim();
    const phone = this.newQuickStudentPhone().trim();
    const notes = this.newQuickStudentNotes().trim();
    const packType = this.newQuickStudentPackType();

    if (!name) {
      this.enrollError.set('請輸入學員姓名');
      return;
    }
    if (!phone) {
      this.enrollError.set('請輸入聯絡電話');
      return;
    }

    const phoneDigits = phone.replace(/\D/g, '');
    const existing = this.state.students().find(s => {
      if (!s.phone) return false;
      const sDigits = s.phone.replace(/\D/g, '');
      return (phoneDigits.length >= 8 && sDigits === phoneDigits) || s.phone === phone;
    });
    if (existing) {
      this.enrollError.set(`此電話已被學員【${existing.name}】使用`);
      return;
    }

    const save = this.state.addStudentAndEnroll({
      name,
      phone,
      notes: notes || undefined,
      initialPackType: this.authService.isAdmin() ? packType : 'none'
    }, { courseId, sessionId: curr?.id });
    this.runSave(save, this.enrollError, () => this.closeEnrollModal());
  }

  // 自課堂所屬期班移出學員
  handleRemoveFromCourse(studentId: string, studentName: string): void {
    const courseId = this.session()?.courseId;
    if (!courseId || this.isRemovalBlocked(studentId)) return;

    const courseTitle = this.courses().find(c => c.id === courseId)?.title || '當前期班';
    if (confirm(`確定要將學員【${studentName}】自期班【${courseTitle}】名冊中移出嗎？\n（未上課之待簽到堂數將自名冊移出，已完成之歷史出席與扣堂記錄將安全保留）`)) {
      this.runAction(`remove-course:${courseId}:${studentId}`, studentName, this.state.removeStudentFromCourse(courseId, studentId));
    }
  }

  // 僅自目前課堂移出學員
  handleRemoveFromSession(studentId: string, studentName: string): void {
    const curr = this.session();
    if (!curr || this.isSessionRemovalBlocked(studentId)) return;

    if (confirm(`確定要將學員【${studentName}】自本堂（${curr.date} ${curr.startTime}）名冊中移出嗎？\n（只影響本堂，期班報名與其他課堂不變；本堂留存之簽名存根將一併刪除）`)) {
      this.runAction(`remove-session:${curr.id}:${studentId}`, studentName, this.state.removeStudentFromSession(curr.id, studentId));
    }
  }
}
