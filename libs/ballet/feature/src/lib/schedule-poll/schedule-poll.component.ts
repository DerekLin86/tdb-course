import {
  Component,
  ChangeDetectionStrategy,
  ElementRef,
  Injector,
  afterNextRender,
  inject,
  signal,
  computed,
  effect,
  untracked,
  viewChild
} from '@angular/core';
import { CommonModule } from '@angular/common';
import { FormsModule } from '@angular/forms';
import { ActivatedRoute } from '@angular/router';
import {
  BalletStateService,
  AuthService,
  PollTimeSlot,
  PollTimeSlotInput,
  SchedulePoll,
  Student,
  Course,
  ClosedPollConfirmedSlot,
  PollImportSessionDraft,
  PollStudentLinkItem,
  PollStudentLinksResponse,
  getConfirmedSlotIds,
  isConfirmedSlot,
  slotsOverlap
} from '@libs/ballet/data-access';
import { DismissibleAlertComponent } from '@libs/shared/ui';
import { StudentLinksCardComponent } from './student-links-card/student-links-card.component';
import { ImportSessionsDialogComponent } from './import-sessions-dialog/import-sessions-dialog.component';

@Component({
  selector: 'lib-schedule-poll',
  standalone: true,
  imports: [CommonModule, FormsModule, StudentLinksCardComponent, ImportSessionsDialogComponent, DismissibleAlertComponent],
  templateUrl: './schedule-poll.component.html',
  styleUrl: './schedule-poll.component.scss',
  changeDetection: ChangeDetectionStrategy.OnPush
})
export class SchedulePollComponent {
  readonly stateService = inject(BalletStateService);
  readonly authService = inject(AuthService);
  private readonly route = inject(ActivatedRoute);
  private readonly injector = inject(Injector);

  readonly currentUser = this.authService.currentUser;
  readonly isTeacherOrAdmin = computed<boolean>(() => this.authService.isAdmin() || this.authService.isTeacher());

  readonly schedulePolls = this.stateService.schedulePolls;
  readonly selectedPollId = this.stateService.selectedPollId;
  readonly currentPoll = this.stateService.currentPoll;
  readonly currentPollSummary = this.stateService.currentPollSummary;
  readonly students = this.stateService.students;
  readonly courses = this.stateService.courses;
  readonly pollsLoading = this.stateService.pollsLoading;

  /** 已載入且屬於當前調查之學員專屬連結；其他調查或尚未載入時為 null */
  readonly currentPollLinks = computed<PollStudentLinksResponse | null>(() => {
    const links = this.stateService.pollStudentLinks();
    const poll = this.currentPoll();
    return links && poll && links.pollId === poll.id ? links : null;
  });

  /** 當前調查之在籍學員連結清單；無連結（如舊有已結案調查）時為 null，統計回退為全體學員名冊 */
  readonly activePollLinks = computed<PollStudentLinkItem[] | null>(() => {
    const items = this.currentPollLinks()?.items ?? [];
    return items.length > 0 ? items : null;
  });

  readonly currentPollSlots = computed<PollTimeSlot[]>(() => this.currentPoll()?.slots ?? []);

  /** 僅於選取之調查改變時變動；調查內容被重新取得之資料取代時維持不變 */
  private readonly currentPollId = computed<string | null>(() => this.currentPoll()?.id ?? null);

  readonly enrolledStudentIdSet = computed<Set<string>>(() => {
    const links = this.activePollLinks();
    if (links) return new Set(links.map(item => item.studentId));
    return new Set(this.students().map(s => s.id));
  });

  // Response rate, turnout, qualifying slots, and unresponded students
  readonly respondedStudentIds = computed<Set<string>>(() => {
    const poll = this.currentPoll();
    const enrolled = this.enrolledStudentIdSet();
    const set = new Set<string>();
    if (!poll) return set;
    poll.slots.forEach(slot => {
      slot.voterStudentIds.forEach(id => {
        if (enrolled.has(id)) {
          set.add(id);
        }
      });
    });
    return set;
  });

  readonly respondedCount = computed<number>(() => {
    return this.respondedStudentIds().size;
  });

  readonly totalActiveStudentsCount = computed<number>(() => {
    return this.activePollLinks()?.length ?? this.students().length;
  });

  readonly responseTurnoutRate = computed<number>(() => {
    const total = this.totalActiveStudentsCount();
    if (total === 0) return 0;
    const rate = Math.round((this.respondedCount() / total) * 100);
    return Math.min(100, Math.max(0, rate));
  });

  readonly unrespondedStudents = computed<Student[]>(() => {
    const responded = this.respondedStudentIds();
    const links = this.activePollLinks();
    if (!links) return this.students().filter(s => !responded.has(s.id));
    const byId = new Map(this.students().map(s => [s.id, s] as const));
    return links
      .filter(item => !responded.has(item.studentId))
      .map(item => byId.get(item.studentId)
        ?? { id: item.studentId, name: item.studentName, phone: item.phone ?? undefined, registeredAt: '' });
  });

  readonly qualifyingSlotsCount = computed<number>(() => {
    const poll = this.currentPoll();
    if (!poll) return 0;
    return poll.slots.filter(s => s.meetsThreshold).length;
  });

  readonly popularQualifyingSlot = computed<PollTimeSlot | null>(() => {
    const summary = this.currentPollSummary();
    if (!summary || !summary.rankedSlots) return null;
    const qualified = summary.rankedSlots.find(s => s.meetsThreshold);
    if (qualified) return qualified;
    const top = summary.rankedSlots[0];
    return top && top.voteCount > 0 ? top : null;
  });

  /** 教師於排序矩陣勾選、擬於結案時確認開課之時段 ID 清單 */
  readonly closingSlotIds = signal<string[]>([]);
  readonly actionFeedback = signal<{ type: 'success' | 'error'; message: string } | null>(null);

  /** 窄版面可收合區塊之展開狀態；桌機版面一律展開，不受此狀態影響 */
  readonly unrespondedExpanded = signal<boolean>(false);
  readonly expandedVoterSlotIds = signal<ReadonlySet<string>>(new Set<string>());

  /** 窄版面固定於畫面底部之結案操作列；null 表示已結案或無調查，不顯示操作列 */
  readonly fixedActionBar = computed<'teacher' | 'teacher-alert' | null>(() => {
    const poll = this.currentPoll();
    if (!poll || poll.status !== 'open') return null;
    return this.hasCloseSlotConflict() ? 'teacher-alert' : 'teacher';
  });

  // Delete Poll Dialog state
  readonly deleteTargetPollId = signal<string | null>(null);
  readonly deleteTargetPoll = computed<SchedulePoll | null>(() => {
    const id = this.deleteTargetPollId();
    return id ? this.schedulePolls().find(p => p.id === id) ?? null : null;
  });
  /** 開啟中刪除彈窗所屬調查之刪除失敗訊息 */
  readonly deleteError = computed<string | null>(() => {
    const result = this.stateService.pollActionResult();
    const targetId = this.deleteTargetPollId();
    return result && targetId && result.action === 'delete' && result.type === 'error' && result.pollId === targetId
      ? result.message
      : null;
  });
  private readonly deleteCancelBtn = viewChild<ElementRef<HTMLButtonElement>>('deleteCancelBtn');

  // Import sessions dialog state
  readonly isImportModalOpen = signal<boolean>(false);
  /** 當前調查之已確認開課時段（依日期與開始時間排序） */
  readonly confirmedSlotsOfCurrentPoll = computed<PollTimeSlot[]>(() => {
    const poll = this.currentPoll();
    if (!poll) return [];
    const confirmed = new Set(getConfirmedSlotIds(poll));
    return (poll.slots ?? [])
      .filter(slot => confirmed.has(slot.id))
      .sort((a, b) => a.date.localeCompare(b.date) || a.startTime.localeCompare(b.startTime));
  });
  readonly currentPollCourse = computed<Course | null>(() => {
    const courseId = this.currentPoll()?.courseId;
    return courseId ? this.courses().find(c => c.id === courseId) ?? null : null;
  });
  /** 開啟中匯入彈窗所屬調查之匯入失敗訊息 */
  readonly importError = computed<string | null>(() => {
    const result = this.stateService.pollActionResult();
    const pollId = this.currentPoll()?.id;
    return this.isImportModalOpen() && result && pollId
      && result.action === 'import' && result.type === 'error' && result.pollId === pollId
      ? result.message
      : null;
  });

  // Teacher Create Poll Modal state
  readonly isCreateModalOpen = signal<boolean>(false);
  readonly newPollTitle = signal<string>('');
  readonly newPollCourseId = signal<string>('');
  readonly newPollDesc = signal<string>('');
  readonly newPollStartDate = signal<string>('2026-12-01');
  readonly newPollEndDate = signal<string>('2026-12-31');
  readonly newPollSlots = signal<PollTimeSlotInput[]>([
    { date: '2026-12-12', dayOfWeek: '週六', startTime: '14:00', endTime: '15:30', venueName: '敦南日光舞蹈排練室 A 廳' },
    { date: '2026-12-13', dayOfWeek: '週日', startTime: '10:30', endTime: '12:00', venueName: '敦南日光舞蹈排練室 A 廳' }
  ]);

  // Recurring time slot generator state
  readonly recurringStartDate = signal<string>('2026-12-05');
  readonly recurringStartTime = signal<string>('14:00');
  readonly recurringEndTime = signal<string>('15:30');
  readonly recurringWeeks = signal<number>(4);
  readonly recurringVenue = signal<string>('敦南日光舞蹈排練室 A 廳');
  readonly recurringFeedback = signal<string | null>(null);

  readonly recurringWeekday = computed(() => {
    return this.getWeekdayName(this.recurringStartDate()) || '週六';
  });

  /** 範本用：判斷時段是否為調查之正式開課時段（含舊資料 selectedSlotId 回退） */
  readonly isConfirmedSlot = isConfirmedSlot;

  /** 已載入之已結案調查的正式開課時段（跨課程衝突預檢；後端仍會完整檢核） */
  readonly closedConfirmedSlots = computed<ClosedPollConfirmedSlot[]>(() => {
    const refs: ClosedPollConfirmedSlot[] = [];
    for (const poll of this.schedulePolls()) {
      if (poll.status !== 'closed') continue;
      const confirmed = new Set(getConfirmedSlotIds(poll));
      for (const slot of poll.slots ?? []) {
        if (confirmed.has(slot.id)) {
          refs.push({ pollId: poll.id, pollTitle: poll.title, courseTitle: poll.courseTitle, slot });
        }
      }
    }
    return refs;
  });

  /** 教師已勾選且屬於當前調查之擬開課時段（依勾選順序） */
  readonly closingSlots = computed<PollTimeSlot[]>(() => {
    const poll = this.currentPoll();
    if (!poll) return [];
    const byId = new Map(poll.slots.map(slot => [slot.id, slot] as const));
    return this.closingSlotIds()
      .map(id => byId.get(id))
      .filter((slot): slot is PollTimeSlot => !!slot);
  });

  /** 當前開放調查各時段之衝突原因：與已勾選時段重疊，或與其他已結案調查之正式時段重疊 */
  readonly closeSlotConflictMap = computed<Map<string, string>>(() => {
    const map = new Map<string, string>();
    const poll = this.currentPoll();
    if (!poll || poll.status !== 'open') return map;
    const chosen = this.closingSlots();
    const closedRefs = this.closedConfirmedSlots().filter(ref => ref.pollId !== poll.id);
    for (const slot of poll.slots) {
      const clash = chosen.find(other => other.id !== slot.id && slotsOverlap(slot, other));
      if (clash) {
        map.set(slot.id, `與已選時段 ${clash.date} ${clash.startTime}-${clash.endTime} 重疊`);
        continue;
      }
      const ref = closedRefs.find(r => slotsOverlap(slot, r.slot));
      if (ref) {
        map.set(slot.id, this.describeClosedSlotClash(ref));
      }
    }
    return map;
  });

  /** 已勾選時段中之第一個衝突說明；無衝突為 null */
  readonly closeConflictMessage = computed<string | null>(() => {
    const map = this.closeSlotConflictMap();
    for (const slot of this.closingSlots()) {
      const reason = map.get(slot.id);
      if (reason) return `時段衝突：${slot.date} ${slot.startTime}-${slot.endTime} ${reason}`;
    }
    return null;
  });

  readonly hasCloseSlotConflict = computed<boolean>(() => this.closeConflictMessage() !== null);

  /** 發起調查彈窗各候選列（index）之衝突原因 */
  readonly createSlotConflictMap = computed<Map<number, string>>(() => {
    const map = new Map<number, string>();
    const slots = this.newPollSlots();
    const closedRefs = this.closedConfirmedSlots();
    slots.forEach((slot, idx) => {
      const clashIdx = slots.findIndex((other, otherIdx) => otherIdx !== idx && slotsOverlap(slot, other));
      if (clashIdx !== -1) {
        const other = slots[clashIdx];
        map.set(idx, `與時段 #${clashIdx + 1}（${other.date} ${other.startTime}-${other.endTime}）重疊`);
        return;
      }
      const ref = closedRefs.find(r => slotsOverlap(slot, r.slot));
      if (ref) {
        map.set(idx, this.describeClosedSlotClash(ref));
      }
    });
    return map;
  });

  readonly hasCreateSlotConflicts = computed<boolean>(() => this.createSlotConflictMap().size > 0);

  constructor() {
    const pollIdParam = this.route.snapshot.queryParamMap.get('pollId');
    if (pollIdParam) {
      this.stateService.selectPoll(pollIdParam);
    }
    this.stateService.pollActionResult.set(null);

    effect(() => {
      this.currentUser();
      untracked(() => this.stateService.loadSchedulePolls());
    });

    // 教務切換調查時，同時重新取得該調查與其學員專屬連結，使統計、名冊與連結卡片為同一時點之資料。
    // 只追蹤調查 ID 與身分：重新取得之調查會取代 schedulePolls 中之物件，追蹤物件會造成重複請求。
    effect(() => {
      const pollId = this.currentPollId();
      const isStaff = this.isTeacherOrAdmin();
      untracked(() => {
        if (pollId && isStaff) {
          this.stateService.refreshSchedulePoll(pollId);
          this.stateService.loadPollStudentLinks(pollId);
        } else if (!isStaff) {
          // 非教務身分不得保留學員專屬連結之 token
          this.stateService.pollStudentLinks.set(null);
        }
      });
    });

    // 以 state 回報之 API 結果更新回饋訊息
    effect(() => {
      const result = this.stateService.pollActionResult();
      if (!result) return;
      untracked(() => {
        // 刪除失敗訊息由開啟中之刪除彈窗以 role="alert" 呈現，不重複顯示於頁面橫幅
        const shownInDeleteDialog = result.action === 'delete' && result.type === 'error'
          && result.pollId === this.deleteTargetPollId();
        // 匯入失敗訊息同理，由開啟中之匯入彈窗呈現
        const shownInImportDialog = result.action === 'import' && result.type === 'error'
          && this.isImportModalOpen();
        if (!shownInDeleteDialog && !shownInImportDialog) {
          this.actionFeedback.set({ type: result.type, message: result.message });
        }
        if (result.type === 'success' && result.action === 'import') {
          this.isImportModalOpen.set(false);
        }
        if (result.type === 'success' && result.action === 'create') {
          this.isCreateModalOpen.set(false);
        }
        if (result.type === 'success' && result.action === 'close') {
          this.closingSlotIds.set([]);
        }
        if (result.type === 'success' && result.action === 'delete') {
          this.deleteTargetPollId.set(null);
          this.closingSlotIds.set([]);
        }
      });
    });
  }

  onPollChange(pollId: string): void {
    this.stateService.selectPoll(pollId);
    this.actionFeedback.set(null);
    this.closingSlotIds.set([]);
  }

  /** 教師於排序矩陣切換擬開課時段（0..N 個） */
  toggleConfirmSlot(slotId: string): void {
    if (!this.isTeacherOrAdmin()) return;
    const poll = this.currentPoll();
    if (!poll || poll.status !== 'open') return;

    this.closingSlotIds.update(ids =>
      ids.includes(slotId) ? ids.filter(id => id !== slotId) : [...ids, slotId]
    );
  }

  isConfirmSlotSelected(slotId: string): boolean {
    return this.closingSlotIds().includes(slotId);
  }

  toggleUnresponded(): void {
    this.unrespondedExpanded.update(expanded => !expanded);
  }

  toggleVoterRoster(slotId: string): void {
    this.expandedVoterSlotIds.update(ids => {
      const next = new Set(ids);
      if (!next.delete(slotId)) {
        next.add(slotId);
      }
      return next;
    });
  }

  isVoterRosterExpanded(slotId: string): boolean {
    return this.expandedVoterSlotIds().has(slotId);
  }

  getMatrixSlotConflictReason(slot: PollTimeSlot): string | null {
    return this.closeSlotConflictMap().get(slot.id) ?? null;
  }

  /** 以已勾選之時段一次結案；有衝突時阻擋送出 */
  confirmClosePoll(): void {
    if (!this.isTeacherOrAdmin()) {
      this.actionFeedback.set({ type: 'error', message: '僅教師或管理員可結案調查' });
      return;
    }

    const poll = this.currentPoll();
    if (!poll || poll.status !== 'open') return;

    const conflict = this.closeConflictMessage();
    if (conflict) {
      this.actionFeedback.set({ type: 'error', message: conflict });
      return;
    }

    this.actionFeedback.set(null);
    this.stateService.closeSchedulePoll(poll.id, this.closingSlots().map(slot => slot.id));
  }

  /** 相容：以單一時段結案，同樣經過權限與衝突檢核 */
  confirmSlotAndClose(slotId: string): void {
    if (!this.isTeacherOrAdmin()) return;

    const poll = this.currentPoll();
    if (!poll || poll.status !== 'open') return;

    this.closingSlotIds.set([slotId]);
    this.confirmClosePoll();
  }

  openCreateModal(): void {
    this.newPollTitle.set('2027 春季古典芭蕾變奏專班時段調查');
    this.newPollCourseId.set('');
    this.actionFeedback.set(null);
    this.newPollDesc.set('調查學員便利出席時段，將依學員登記熱門度決定最終開班時段。');
    this.newPollStartDate.set('2026-12-01');
    this.newPollEndDate.set('2026-12-31');
    this.recurringStartDate.set('2026-12-05');
    this.recurringStartTime.set('14:00');
    this.recurringEndTime.set('15:30');
    this.recurringWeeks.set(4);
    this.recurringVenue.set('敦南日光舞蹈排練室 A 廳');
    this.recurringFeedback.set(null);
    this.newPollSlots.set([
      { date: '2026-12-12', dayOfWeek: '週六', startTime: '14:00', endTime: '15:30', venueName: '敦南日光舞蹈排練室 A 廳' },
      { date: '2026-12-13', dayOfWeek: '週日', startTime: '10:30', endTime: '12:00', venueName: '敦南日光舞蹈排練室 A 廳' }
    ]);
    this.isCreateModalOpen.set(true);
  }

  closeCreateModal(): void {
    this.isCreateModalOpen.set(false);
  }

  openDeleteDialog(pollId: string): void {
    if (!this.isTeacherOrAdmin() || this.stateService.deletingPollId() !== null) return;
    this.stateService.pollActionResult.set(null);
    this.actionFeedback.set(null);
    this.deleteTargetPollId.set(pollId);
    // 彈窗渲染後將焦點移至「取消」，使 Escape 與鍵盤操作立即作用於彈窗
    afterNextRender(() => this.deleteCancelBtn()?.nativeElement.focus(), { injector: this.injector });
  }

  closeDeleteDialog(): void {
    this.deleteTargetPollId.set(null);
  }

  /** 成功後由 pollActionResult effect 關閉彈窗並顯示訊息 */
  confirmDeletePoll(): void {
    const pollId = this.deleteTargetPollId();
    if (!pollId || !this.isTeacherOrAdmin() || this.stateService.deletingPollId() !== null) return;
    this.stateService.deleteSchedulePoll(pollId);
  }

  openImportModal(): void {
    const poll = this.currentPoll();
    if (!this.isTeacherOrAdmin() || !poll || poll.status !== 'closed' || !poll.courseId || poll.importedAt) return;
    if (this.confirmedSlotsOfCurrentPoll().length === 0 || this.stateService.importingPollId() !== null) return;
    this.stateService.pollActionResult.set(null);
    this.actionFeedback.set(null);
    this.isImportModalOpen.set(true);
  }

  closeImportModal(): void {
    this.isImportModalOpen.set(false);
  }

  /** 成功後由 pollActionResult effect 關閉彈窗並顯示訊息；失敗訊息顯示於彈窗內 */
  onImportSessionsSubmitted(drafts: PollImportSessionDraft[]): void {
    const poll = this.currentPoll();
    if (!poll || !this.isTeacherOrAdmin()) return;
    this.stateService.importPollSessions(poll.id, drafts);
  }

  getWeekdayName(dateStr: string): string {
    if (!dateStr) return '';
    const parts = dateStr.split('-');
    if (parts.length === 3) {
      const year = parseInt(parts[0], 10);
      const month = parseInt(parts[1], 10) - 1;
      const day = parseInt(parts[2], 10);
      const date = new Date(year, month, day);
      if (!isNaN(date.getTime())) {
        const weekdays = ['週日', '週一', '週二', '週三', '週四', '週五', '週六'];
        return weekdays[date.getDay()];
      }
    }
    return '';
  }

  onSlotDateChange(index: number, newDate: string): void {
    const dayOfWeek = this.getWeekdayName(newDate);
    this.newPollSlots.update(slots => {
      const copy = [...slots];
      copy[index] = {
        ...copy[index],
        date: newDate,
        dayOfWeek: dayOfWeek || copy[index].dayOfWeek || '週六'
      };
      return copy;
    });
  }

  generateRecurringSlots(): void {
    const startDateStr = this.recurringStartDate();
    const weeks = Math.max(1, Math.min(16, this.recurringWeeks() || 4));
    const startTime = this.recurringStartTime() || '14:00';
    const endTime = this.recurringEndTime() || '15:30';
    const venueName = this.recurringVenue().trim() || '敦南日光舞蹈排練室 A 廳';

    if (!startDateStr) {
      this.actionFeedback.set({ type: 'error', message: '請指定週期性時段的起始日期' });
      return;
    }

    const parts = startDateStr.split('-');
    if (parts.length !== 3) {
      this.actionFeedback.set({ type: 'error', message: '起始日期格式不正確' });
      return;
    }

    const year = parseInt(parts[0], 10);
    const month = parseInt(parts[1], 10) - 1;
    const day = parseInt(parts[2], 10);

    const generatedSlots: PollTimeSlotInput[] = [];
    for (let i = 0; i < weeks; i++) {
      const curDate = new Date(year, month, day + i * 7);
      const yyyy = curDate.getFullYear();
      const mm = String(curDate.getMonth() + 1).padStart(2, '0');
      const dd = String(curDate.getDate()).padStart(2, '0');
      const dateStr = `${yyyy}-${mm}-${dd}`;
      const dayOfWeek = this.getWeekdayName(dateStr);

      generatedSlots.push({
        date: dateStr,
        dayOfWeek: dayOfWeek || '週六',
        startTime,
        endTime,
        venueName
      });
    }

    this.newPollSlots.update(current => [...current, ...generatedSlots]);
    const weekday = this.getWeekdayName(startDateStr) || '週六';
    this.recurringFeedback.set(`已成功加入連續 ${weeks} 週（每${weekday} ${startTime} - ${endTime}）的排練時段！`);
    setTimeout(() => {
      this.recurringFeedback.set(null);
    }, 4000);
  }

  duplicateToNextWeek(index: number): void {
    const slots = this.newPollSlots();
    if (index < 0 || index >= slots.length) return;

    const sourceSlot = slots[index];
    const parts = sourceSlot.date.split('-');
    let nextDateStr = sourceSlot.date;
    if (parts.length === 3) {
      const year = parseInt(parts[0], 10);
      const month = parseInt(parts[1], 10) - 1;
      const day = parseInt(parts[2], 10);
      const nextDate = new Date(year, month, day + 7);
      const yyyy = nextDate.getFullYear();
      const mm = String(nextDate.getMonth() + 1).padStart(2, '0');
      const dd = String(nextDate.getDate()).padStart(2, '0');
      nextDateStr = `${yyyy}-${mm}-${dd}`;
    }

    const nextDayOfWeek = this.getWeekdayName(nextDateStr) || sourceSlot.dayOfWeek;
    const duplicatedSlot: PollTimeSlotInput = {
      date: nextDateStr,
      dayOfWeek: nextDayOfWeek,
      startTime: sourceSlot.startTime,
      endTime: sourceSlot.endTime,
      venueName: sourceSlot.venueName || '敦南日光舞蹈排練室 A 廳'
    };

    this.newPollSlots.update(current => {
      const copy = [...current];
      copy.splice(index + 1, 0, duplicatedSlot);
      return copy;
    });
  }

  addSlotRow(): void {
    const slots = this.newPollSlots();
    let nextDate = '2026-12-19';
    if (slots.length > 0) {
      const lastDate = slots[slots.length - 1].date;
      const parts = lastDate.split('-');
      if (parts.length === 3) {
        const d = new Date(parseInt(parts[0], 10), parseInt(parts[1], 10) - 1, parseInt(parts[2], 10) + 7);
        const yyyy = d.getFullYear();
        const mm = String(d.getMonth() + 1).padStart(2, '0');
        const dd = String(d.getDate()).padStart(2, '0');
        nextDate = `${yyyy}-${mm}-${dd}`;
      }
    }
    const dayOfWeek = this.getWeekdayName(nextDate) || '週六';

    this.newPollSlots.update(slots => [
      ...slots,
      {
        date: nextDate,
        dayOfWeek,
        startTime: '14:00',
        endTime: '15:30',
        venueName: '敦南日光舞蹈排練室 A 廳'
      }
    ]);
  }

  removeSlotRow(index: number): void {
    this.newPollSlots.update(slots => slots.filter((_, i) => i !== index));
  }

  updateSlotField(index: number, field: keyof PollTimeSlotInput, value: string): void {
    this.newPollSlots.update(slots => {
      const copy = [...slots];
      copy[index] = { ...copy[index], [field]: value };
      return copy;
    });
  }

  private describeClosedSlotClash(ref: ClosedPollConfirmedSlot): string {
    const course = ref.courseTitle ? `課程「${ref.courseTitle}」` : '';
    return `與${course}已結案調查「${ref.pollTitle}」的正式開課時段（${ref.slot.date} ${ref.slot.startTime}-${ref.slot.endTime}）重疊`;
  }

  submitCreatePoll(): void {
    if (!this.isTeacherOrAdmin()) return;

    const title = this.newPollTitle().trim();
    if (!title) {
      this.actionFeedback.set({ type: 'error', message: '請填寫調查主題' });
      return;
    }

    const courseId = this.newPollCourseId();
    if (!courseId) {
      this.actionFeedback.set({ type: 'error', message: '請選擇調查所屬課程' });
      return;
    }

    const slots = this.newPollSlots();
    if (!slots || slots.length === 0) {
      this.actionFeedback.set({ type: 'error', message: '請至少新增一個候選排練時段' });
      return;
    }

    const conflicts = this.createSlotConflictMap();
    if (conflicts.size > 0) {
      const [idx, reason] = Array.from(conflicts.entries())[0];
      this.actionFeedback.set({ type: 'error', message: `時段衝突：時段 #${idx + 1} ${reason}，請調整後再發起調查` });
      return;
    }

    this.actionFeedback.set(null);
    // 成功後由 pollActionResult effect 關閉彈窗並顯示訊息
    this.stateService.createSchedulePoll({
      courseId,
      title,
      description: this.newPollDesc().trim(),
      startDate: this.newPollStartDate(),
      endDate: this.newPollEndDate(),
      slots
    });
  }
}
