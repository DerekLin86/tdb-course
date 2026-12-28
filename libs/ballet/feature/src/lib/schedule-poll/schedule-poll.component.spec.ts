import { ComponentFixture, TestBed } from '@angular/core/testing';
import { provideRouter } from '@angular/router';
import { HttpErrorResponse } from '@angular/common/http';
import { of, throwError, Subject } from 'rxjs';
import { SchedulePollComponent } from './schedule-poll.component';
import {
  BalletStateService,
  AuthService,
  BalletApiService,
  Course,
  PollStudentLinksResponse,
  SchedulePoll,
  StudentWithActivePack,
  User
} from '@libs/ballet/data-access';

const TEACHER: User = { id: 'usr-teacher-1', displayName: '王美玲老師', role: 'teacher', isLinked: true };
const ADMIN: User = { id: 'usr-admin-1', displayName: '管理員', role: 'admin', isLinked: true };
const STUDENT: User = {
  id: 'usr-student-3', displayName: '林秋月', role: 'student', isLinked: true, studentId: 'stu-3', studentName: '林秋月'
};

const COURSES: Course[] = [
  { id: 'course-1', title: '成人優雅芭蕾美姿體雕班', description: '', totalSessions: 8, defaultVenueCost: 2000,
    defaultTeacherFee: 1200, defaultFeePerStudent: 500, minThreshold: 4, status: 'active' },
  { id: 'course-2', title: '成人芭蕾足尖技巧進階班', description: '', totalSessions: 6, defaultVenueCost: 2000,
    defaultTeacherFee: 1200, defaultFeePerStudent: 550, minThreshold: 4, status: 'active' }
];

const STUDENTS: StudentWithActivePack[] = [
  { id: 'stu-1', name: '陳秀琴', registeredAt: '2025-01-10' },
  { id: 'stu-2', name: '王美玲', registeredAt: '2025-02-15' },
  { id: 'stu-3', name: '林秋月', registeredAt: '2025-03-01' }
];

function staffPolls(): SchedulePoll[] {
  return [
    {
      id: 'poll-open', courseId: 'course-1', courseTitle: '成人優雅芭蕾美姿體雕班', title: '冬季新班時段調查',
      description: '冬季常態班時段', startDate: '2026-12-01', endDate: '2026-12-31', minThreshold: 2,
      status: 'open', selectedSlotId: null, totalVoters: 2,
      slots: [
        { id: 'slot-o1', pollId: 'poll-open', date: '2026-12-05', dayOfWeek: '週六', startTime: '14:00', endTime: '15:30',
          venueName: 'A 廳', voteCount: 2, voterNames: ['陳秀琴', '王美玲'], voterStudentIds: ['stu-1', 'stu-2'], meetsThreshold: true },
        { id: 'slot-o2', pollId: 'poll-open', date: '2026-12-06', dayOfWeek: '週日', startTime: '10:30', endTime: '12:00',
          venueName: 'A 廳', voteCount: 1, voterNames: ['陳秀琴'], voterStudentIds: ['stu-1'], meetsThreshold: false }
      ]
    },
    {
      id: 'poll-closed', courseId: 'course-2', courseTitle: '成人芭蕾足尖技巧進階班', title: '足尖班時段調查',
      description: '', startDate: '2026-11-01', endDate: '2026-11-20', minThreshold: 2,
      status: 'closed', selectedSlotId: 'slot-c1', totalVoters: 1,
      slots: [
        { id: 'slot-c1', pollId: 'poll-closed', date: '2026-11-26', dayOfWeek: '週四', startTime: '19:30', endTime: '21:00',
          venueName: 'B 廳', voteCount: 1, voterNames: ['林秋月'], voterStudentIds: ['stu-3'], meetsThreshold: false },
        { id: 'slot-c2', pollId: 'poll-closed', date: '2026-11-27', dayOfWeek: '週五', startTime: '19:30', endTime: '21:00',
          venueName: 'B 廳', voteCount: 0, voterNames: [], voterStudentIds: [], meetsThreshold: false }
      ]
    }
  ];
}

function createApiStub(): jasmine.SpyObj<BalletApiService> {
  const api = jasmine.createSpyObj<BalletApiService>('BalletApiService', [
    'getCourses', 'getStudents', 'getSessions', 'getSessionAttendance', 'getCourseAttendance',
    'getCourseStudents', 'getStudentById', 'getStudentAttendance',
    'getSchedulePolls', 'createSchedulePoll',
    'closeSchedulePoll', 'deleteSchedulePoll', 'getSchedulePollLinks', 'importPollSessions',
    'getSchedulePollById'
  ], { isAvailable: true, baseUrl: 'http://localhost:8010/api/v1' });
  // 預設單筆調查與清單一致（取自當下之清單 stub）；不存在時回 404
  api.getSchedulePollById.and.callFake(pollId => {
    let found: SchedulePoll | undefined;
    api.getSchedulePolls().subscribe(list => (found = list.find(p => p.id === pollId)));
    return found
      ? of(found)
      : throwError(() => new HttpErrorResponse({ status: 404, statusText: 'Not Found', error: null }));
  });
  api.deleteSchedulePoll.and.returnValue(of(undefined));
  // 預設無學員連結：統計回退為全體學員名冊
  api.getSchedulePollLinks.and.callFake(() =>
    of({ pollId: 'poll-open', courseId: 'course-1', totalStudents: 0, respondedCount: 0, items: [] })
  );
  api.getCourses.and.callFake(() => of(COURSES));
  api.getStudents.and.callFake(() => of(STUDENTS));
  api.getSessions.and.returnValue(of([]));
  api.getSessionAttendance.and.returnValue(of([]));
  api.getCourseAttendance.and.returnValue(of([]));
  api.getCourseStudents.and.returnValue(of([]));
  api.getStudentById.and.callFake(id => of(STUDENTS.find(s => s.id === id) as StudentWithActivePack));
  api.getStudentAttendance.and.returnValue(of([]));
  api.getSchedulePolls.and.callFake(() => of(staffPolls()));
  return api;
}

describe('SchedulePollComponent', () => {
  let component: SchedulePollComponent;
  let fixture: ComponentFixture<SchedulePollComponent>;
  let stateService: BalletStateService;
  let authService: AuthService;
  let api: jasmine.SpyObj<BalletApiService>;

  function loginAs(user: User): HTMLElement {
    authService.currentUser.set(user);
    fixture.detectChanges();
    fixture.detectChanges();
    return fixture.nativeElement as HTMLElement;
  }

  beforeEach(async () => {
    localStorage.clear();
    api = createApiStub();
    await TestBed.configureTestingModule({
      imports: [SchedulePollComponent],
      providers: [provideRouter([]), { provide: BalletApiService, useValue: api }]
    }).compileComponents();

    stateService = TestBed.inject(BalletStateService);
    authService = TestBed.inject(AuthService);
    fixture = TestBed.createComponent(SchedulePollComponent);
    component = fixture.componentInstance;
    fixture.detectChanges();
  });

  afterEach(() => {
    localStorage.clear();
  });

  it('教務身分應自 API 載入調查，選單以課程標示且不含 mock 調查', () => {
    const el = loginAs(TEACHER);
    expect(api.getSchedulePolls).toHaveBeenCalled();
    expect(component.currentPoll()?.id).toBe('poll-open');
    const options = Array.from(el.querySelectorAll('#pollSelect option')).map(o => o.textContent ?? '');
    expect(options.length).toBe(2);
    expect(options[0]).toContain('成人優雅芭蕾美姿體雕班｜冬季新班時段調查');
    expect(options[1]).toContain('已截止');
    expect(el.textContent).not.toContain('冬季成人優雅芭蕾新班開課時段意願調查');
  });

  it('名冊載入失敗時以 role="alert" 顯示錯誤，可關閉', () => {
    const el = loginAs(TEACHER);
    expect(el.querySelector('app-dismissible-alert')).toBeNull();

    stateService.rosterLoadError.set('名冊與課堂資料載入失敗，請稍後再試');
    fixture.detectChanges();
    expect(el.querySelector('app-dismissible-alert [role="alert"]')?.textContent).toContain('名冊與課堂資料載入失敗');

    el.querySelector<HTMLButtonElement>('app-dismissible-alert button')!.click();
    fixture.detectChanges();
    expect(el.querySelector('app-dismissible-alert')).toBeNull();

    stateService.rosterLoadError.set(null);
    stateService.unseenSaveError.set('【測試學員甲】簽到失敗：測試錯誤');
    fixture.detectChanges();
    expect(el.querySelector('app-dismissible-alert [role="alert"]')?.textContent).toContain('簽到失敗');
  });

  it('should switch to teacher decision matrix view and display ranked slots with threshold status', () => {
    const el = loginAs(TEACHER);
    const summary = component.currentPollSummary();
    expect(summary?.rankedSlots[0].id).toBe('slot-o1');
    expect(summary?.rankedSlots[0].meetsThreshold).toBeTrue();
    expect(el.textContent).toContain('時段登記統計排序矩陣');
    expect(el.textContent).toContain('達標開課門檻');
  });

  it('should allow teacher to confirm a slot and close the poll via API', () => {
    api.closeSchedulePoll.and.returnValue(of({ ...staffPolls()[0], status: 'closed', selectedSlotId: 'slot-o1' }));
    loginAs(TEACHER);

    component.confirmSlotAndClose('slot-o1');
    fixture.detectChanges();

    expect(api.closeSchedulePoll).toHaveBeenCalledWith('poll-open', { selectedSlotIds: ['slot-o1'] });
    expect(component.currentPoll()?.status).toBe('closed');
    expect(component.currentPoll()?.selectedSlotId).toBe('slot-o1');
    expect(component.actionFeedback()?.type).toBe('success');
  });

  it('should correctly deduce Traditional Chinese weekday from date string', () => {
    expect(component.getWeekdayName('2026-12-19')).toBe('週六');
    expect(component.getWeekdayName('2026-12-20')).toBe('週日');
    expect(component.getWeekdayName('2026-12-21')).toBe('週一');
    expect(component.getWeekdayName('2026-12-24')).toBe('週四');
    expect(component.getWeekdayName('')).toBe('');
  });

  it('should batch generate recurring weekly slots and duplicate slot to next week', () => {
    component.openCreateModal();
    const initialCount = component.newPollSlots().length;

    component.recurringStartDate.set('2026-12-05');
    component.recurringStartTime.set('14:00');
    component.recurringEndTime.set('15:30');
    component.recurringWeeks.set(4);
    expect(component.recurringWeekday()).toBe('週六');

    component.generateRecurringSlots();
    expect(component.newPollSlots().length).toBe(initialCount + 4);

    const generated = component.newPollSlots().slice(initialCount);
    expect(generated.map(s => s.date)).toEqual(['2026-12-05', '2026-12-12', '2026-12-19', '2026-12-26']);
    expect(generated.every(s => s.dayOfWeek === '週六')).toBeTrue();
    expect(generated[0].startTime).toBe('14:00');
    expect(generated[0].endTime).toBe('15:30');
    expect(component.recurringFeedback()).toContain('已成功加入連續 4 週');

    const countBeforeDup = component.newPollSlots().length;
    component.duplicateToNextWeek(0);
    expect(component.newPollSlots().length).toBe(countBeforeDup + 1);
    const duplicatedSlot = component.newPollSlots()[1];
    expect(duplicatedSlot.date).toBe('2026-12-19');
    expect(duplicatedSlot.dayOfWeek).toBe('週六');
    expect(duplicatedSlot.startTime).toBe('14:00');

    component.onSlotDateChange(0, '2026-12-21');
    expect(component.newPollSlots()[0].date).toBe('2026-12-21');
    expect(component.newPollSlots()[0].dayOfWeek).toBe('週一');

    component.removeSlotRow(0);
    expect(component.newPollSlots().length).toBe(countBeforeDup);
  });

  it('發起調查必須選擇所屬課程，並以 courseId 呼叫 API', () => {
    const created: SchedulePoll = {
      ...staffPolls()[0], id: 'poll-new', title: '2027 芭蕾伸展專班調查', minThreshold: 0, totalVoters: 0, slots: []
    };
    api.createSchedulePoll.and.returnValue(of(created));
    const el = loginAs(TEACHER);

    component.openCreateModal();
    fixture.detectChanges();
    const courseSelect = el.querySelector<HTMLSelectElement>('#newPollCourseSelect');
    expect(courseSelect).not.toBeNull();
    expect(courseSelect?.options.length).toBe(COURSES.length + 1);

    component.newPollTitle.set('2027 芭蕾伸展專班調查');
    component.submitCreatePoll();
    fixture.detectChanges();
    expect(api.createSchedulePoll).not.toHaveBeenCalled();
    expect(component.actionFeedback()?.message).toBe('請選擇調查所屬課程');
    expect(component.isCreateModalOpen()).toBeTrue();
    expect(el.querySelector('.modal-error-hint')?.textContent).toContain('請選擇調查所屬課程');

    component.newPollCourseId.set('course-1');
    component.newPollSlots.set([]);
    component.submitCreatePoll();
    expect(component.actionFeedback()?.message).toContain('請至少新增一個候選排練時段');
    expect(api.createSchedulePoll).not.toHaveBeenCalled();

    component.addSlotRow();
    component.submitCreatePoll();
    fixture.detectChanges();

    expect(api.createSchedulePoll).toHaveBeenCalledWith(
      jasmine.objectContaining({ courseId: 'course-1', title: '2027 芭蕾伸展專班調查' })
    );
    expect(component.actionFeedback()?.type).toBe('success');
    expect(component.isCreateModalOpen()).toBeFalse();
    expect(component.schedulePolls().some(p => p.id === 'poll-new')).toBeTrue();
    expect(component.selectedPollId()).toBe('poll-new');
  });

  it('建立彈窗以 basic-info-section 與 form-row-basic 分組，且 14 個合約欄位各恰有一個 label', () => {
    const el = loginAs(TEACHER);
    component.openCreateModal();
    fixture.detectChanges();

    const controlIds = (root: Element | null): string[] =>
      Array.from(root?.querySelectorAll('input, select, textarea') ?? []).map(control => control.id);
    const basicIds = [
      'newPollTitleInput', 'newPollCourseSelect', 'newPollStartDateInput', 'newPollEndDateInput', 'newPollDescTextarea'
    ];

    const basicRow = el.querySelector('.modal-body .form-row-basic');
    expect(basicRow).not.toBeNull();
    expect(controlIds(basicRow)).toEqual(['newPollTitleInput', 'newPollCourseSelect']);

    const basicSection = el.querySelector('.modal-body .basic-info-section');
    expect(basicSection).not.toBeNull();
    expect(basicSection?.contains(basicRow)).toBeTrue();
    expect(controlIds(basicSection)).toEqual(basicIds);
    expect(basicSection?.querySelector('.recurring-section')).toBeNull();
    expect(basicSection?.querySelector('.slots-management-section')).toBeNull();

    expect(el.querySelector('.modal-body .form-row-dates')).not.toBeNull();
    expect(el.querySelector('.modal-body .recurring-form-grid')).not.toBeNull();
    expect(el.querySelector('.modal-body .slot-card-fields')).not.toBeNull();

    const contractIds = [
      ...basicIds,
      'recurringStartDateInput', 'recurringStartTimeInput', 'recurringEndTimeInput', 'recurringWeeksInput',
      'recurringVenueInput', 'slotDate_0', 'slotStart_0', 'slotEnd_0', 'slotVenue_0'
    ];
    expect(contractIds.length).toBe(14);
    contractIds.forEach(id => {
      expect(el.querySelectorAll(`.modal-body [id="${id}"]`).length).withContext(`#${id}`).toBe(1);
      expect(el.querySelectorAll(`label[for="${id}"]`).length).withContext(`label[for="${id}"]`).toBe(1);
    });
  });

  it('教務無任何調查時顯示空狀態與發起按鈕', () => {
    api.getSchedulePolls.and.returnValue(of([]));
    const el = loginAs(TEACHER);
    expect(el.querySelector('.poll-meta-card')).toBeNull();
    expect(el.querySelector('.poll-empty-card')).not.toBeNull();
    expect(el.querySelector('.poll-empty-card .create-poll-btn')).not.toBeNull();
  });

  it('教師與管理員進入即顯示決策彙總，頁面無檢視模式切換與學員填寫區塊', () => {
    [ADMIN, TEACHER].forEach(user => {
      const el = loginAs(user);
      ['.teacher-flow-section', '.summary-overview-card', '.ranking-matrix-list'].forEach(selector =>
        expect(el.querySelector(selector)).withContext(`${user.role} ${selector}`).not.toBeNull()
      );
      [
        '[role="tablist"]', '.mode-tabs', '.student-flow-section', '.slot-selection-panel',
        '.identity-card', '.submit-action-bar', '.line-binding-notice'
      ].forEach(selector =>
        expect(el.querySelector(selector)).withContext(`${user.role} ${selector}`).toBeNull()
      );
      expect(el.textContent).withContext(user.role).not.toContain('學員意願填寫');
    });

    // 調查清單只隨身分變更重新載入，切換調查不重新載入
    api.getSchedulePollById.and.callFake(pollId => of(staffPolls().find(p => p.id === pollId) as SchedulePoll));
    const listLoads = api.getSchedulePolls.calls.count();
    component.onPollChange('poll-closed');
    fixture.detectChanges();

    expect(component.selectedPollId()).toBe('poll-closed');
    expect(api.getSchedulePolls.calls.count()).toBe(listLoads);
  });

  it('should accurately calculate response turnout rate, qualified slots count, and popular qualifying slot', () => {
    loginAs(TEACHER);
    expect(component.totalActiveStudentsCount()).toBe(3);
    expect(component.respondedCount()).toBe(2);
    expect(component.responseTurnoutRate()).toBe(67);
    expect(component.qualifyingSlotsCount()).toBe(1);
    expect(component.popularQualifyingSlot()?.id).toBe('slot-o1');
  });

  it('should list unresponded students correctly', () => {
    loginAs(TEACHER);
    expect(component.unrespondedStudents().map(s => s.id)).toEqual(['stu-3']);
  });

  it('should only count enrolled students in respondedCount', () => {
    loginAs(TEACHER);
    stateService.schedulePolls.update(list => list.map(p => p.id !== 'poll-open' ? p : {
      ...p,
      slots: p.slots.map((s, i) => i === 0 ? { ...s, voterStudentIds: [...s.voterStudentIds, 'external-voter-999'] } : s)
    }));
    fixture.detectChanges();

    expect(component.respondedCount()).toBe(2);
    expect(component.responseTurnoutRate()).toBeLessThanOrEqual(100);
  });

  it('should block non-teacher/admin from confirmSlotAndClose and submitCreatePoll', () => {
    loginAs(STUDENT);
    component.confirmSlotAndClose('slot-o1');
    component.submitCreatePoll();
    expect(api.closeSchedulePoll).not.toHaveBeenCalled();
    expect(api.createSchedulePoll).not.toHaveBeenCalled();
  });

  describe('多確認時段結案與時段衝突預檢', () => {
    /** 以 schedulePolls 更新 poll-open 之候選時段 */
    function patchOpenSlot(slotId: string, patch: Partial<SchedulePoll['slots'][number]>): void {
      stateService.schedulePolls.update(list => list.map(p => p.id !== 'poll-open' ? p : {
        ...p,
        slots: p.slots.map(s => s.id === slotId ? { ...s, ...patch } : s)
      }));
    }

    it('教師可於矩陣勾選多個時段並以單一按鈕結案，送出 selectedSlotIds 並顯示多個已確定時段', () => {
      api.closeSchedulePoll.and.returnValue(of({
        ...staffPolls()[0], status: 'closed', selectedSlotIds: ['slot-o1', 'slot-o2'], selectedSlotId: 'slot-o1'
      }));
      const el = loginAs(TEACHER);

      component.toggleConfirmSlot('slot-o1');
      component.toggleConfirmSlot('slot-o2');
      fixture.detectChanges();
      expect(component.isConfirmSlotSelected('slot-o1')).toBeTrue();
      expect(el.querySelector('.matrix-close-action-bar .close-bar-title')?.textContent).toContain('2 組');
      expect(el.querySelectorAll('.toggle-confirm-btn.chosen').length).toBe(2);

      el.querySelector<HTMLButtonElement>('.matrix-close-action-bar .close-poll-btn')?.click();
      fixture.detectChanges();

      expect(api.closeSchedulePoll).toHaveBeenCalledWith('poll-open', { selectedSlotIds: ['slot-o1', 'slot-o2'] });
      expect(component.actionFeedback()?.type).toBe('success');
      expect(component.closingSlotIds()).toEqual([]);
      expect(el.querySelectorAll('.matrix-slot-card .slot-confirmed-badge').length).toBe(2);
      expect(el.querySelector('.matrix-close-action-bar')).toBeNull();
    });

    it('教師未勾選任何時段亦可結案，送出空陣列', () => {
      api.closeSchedulePoll.and.returnValue(of({ ...staffPolls()[0], status: 'closed', selectedSlotIds: [], selectedSlotId: null }));
      loginAs(TEACHER);

      component.confirmClosePoll();
      fixture.detectChanges();

      expect(api.closeSchedulePoll).toHaveBeenCalledWith('poll-open', { selectedSlotIds: [] });
      expect(component.currentPoll()?.status).toBe('closed');
    });

    it('切換調查時應清空教師已勾選之擬開課時段', () => {
      loginAs(TEACHER);
      component.toggleConfirmSlot('slot-o1');
      expect(component.closingSlotIds()).toEqual(['slot-o1']);

      component.onPollChange('poll-closed');
      expect(component.closingSlotIds()).toEqual([]);
    });

    it('勾選同日時間重疊之時段時顯示衝突警告、禁用結案按鈕且不呼叫 API', () => {
      const el = loginAs(TEACHER);
      patchOpenSlot('slot-o2', { date: '2026-12-05', startTime: '15:00', endTime: '16:00' });

      component.toggleConfirmSlot('slot-o1');
      component.toggleConfirmSlot('slot-o2');
      fixture.detectChanges();

      expect(component.hasCloseSlotConflict()).toBeTrue();
      expect(el.querySelector('.slot-conflict-warning')?.textContent).toContain('重疊');
      expect(el.querySelectorAll('.matrix-slot-card.slot-conflict').length).toBe(2);
      expect(el.querySelector<HTMLButtonElement>('.close-poll-btn')?.disabled).toBeTrue();

      component.confirmClosePoll();
      expect(api.closeSchedulePoll).not.toHaveBeenCalled();
      expect(component.actionFeedback()?.type).toBe('error');
      expect(component.actionFeedback()?.message).toContain('時段衝突');
    });

    it('端點相接之時段不視為衝突', () => {
      const el = loginAs(TEACHER);
      patchOpenSlot('slot-o2', { date: '2026-12-05', startTime: '15:30', endTime: '17:00' });

      component.toggleConfirmSlot('slot-o1');
      component.toggleConfirmSlot('slot-o2');
      fixture.detectChanges();

      expect(component.hasCloseSlotConflict()).toBeFalse();
      expect(el.querySelector('.slot-conflict-warning')).toBeNull();
      expect(el.querySelector<HTMLButtonElement>('.close-poll-btn')?.disabled).toBeFalse();
    });

    it('時段與其他已結案調查之正式時段重疊時，標示衝突並註明課程與調查名稱', () => {
      const el = loginAs(TEACHER);
      patchOpenSlot('slot-o1', { date: '2026-11-26', startTime: '20:00', endTime: '21:30' });
      fixture.detectChanges();

      const slot = component.currentPoll()!.slots.find(s => s.id === 'slot-o1')!;
      expect(component.getMatrixSlotConflictReason(slot)).toContain('足尖班時段調查');
      expect(el.querySelector('.matrix-slot-card.slot-conflict .slot-conflict-hint')?.textContent).toContain('成人芭蕾足尖技巧進階班');
      expect(component.hasCloseSlotConflict()).toBeFalse();

      component.toggleConfirmSlot('slot-o1');
      fixture.detectChanges();
      expect(component.hasCloseSlotConflict()).toBeTrue();
      component.confirmClosePoll();
      expect(api.closeSchedulePoll).not.toHaveBeenCalled();
    });

    it('開放中調查無衝突時呈現結案操作列但不渲染衝突警告', () => {
      const el = loginAs(TEACHER);
      expect(el.querySelector('.matrix-close-action-bar')).not.toBeNull();
      expect(el.querySelector('.slot-conflict-warning')).toBeNull();
      expect(el.querySelector('.matrix-slot-card .slot-conflict-hint')).toBeNull();
    });

    it('已結案調查之教師矩陣不渲染結案操作列，舊資料 selectedSlotId 仍標示已確定開課', () => {
      const el = loginAs(TEACHER);
      component.onPollChange('poll-closed');
      fixture.detectChanges();

      expect(el.querySelector('.matrix-close-action-bar')).toBeNull();
      expect(el.querySelector('.toggle-confirm-btn')).toBeNull();
      const badges = el.querySelectorAll('.matrix-slot-card .slot-confirmed-badge');
      expect(badges.length).toBe(1);
      expect(el.querySelectorAll('.matrix-slot-card .closed-label').length).toBe(1);
      expect(el.querySelectorAll('.matrix-slot-card.selected-final').length).toBe(1);
      expect(el.querySelector('.matrix-slot-card.selected-pending')).toBeNull();
    });

    it('開放中調查勾選之時段標示 selected-pending 而非 selected-final，切換鈕標籤含時段且不隨狀態改變', () => {
      const el = loginAs(TEACHER);
      const btn = () => el.querySelector<HTMLButtonElement>('.matrix-slot-card .toggle-confirm-btn')!;
      const labelBefore = btn().getAttribute('aria-label');
      expect(labelBefore).toBe('選為開課時段 2026-12-05 14:00-15:30');
      expect(btn().getAttribute('aria-pressed')).toBe('false');

      component.toggleConfirmSlot('slot-o1');
      fixture.detectChanges();

      const pending = el.querySelectorAll('.matrix-slot-card.selected-pending');
      expect(pending.length).toBe(1);
      expect(pending[0].textContent).toContain('2026-12-05');
      expect(el.querySelector('.matrix-slot-card.selected-final')).toBeNull();
      expect(btn().getAttribute('aria-pressed')).toBe('true');
      expect(btn().getAttribute('aria-label')).toBe(labelBefore);
    });

    it('結案遇後端 409 時顯示後端衝突訊息', () => {
      const detail = '時段衝突：2026-12-05 14:00-15:30 與課程「成人芭蕾足尖技巧進階班」已結案調查「足尖班時段調查」的正式開課時段（14:00-15:30）重疊';
      api.closeSchedulePoll.and.returnValue(throwError(() => new HttpErrorResponse({
        status: 409, statusText: 'Conflict', error: { detail }
      })));
      const el = loginAs(TEACHER);

      component.toggleConfirmSlot('slot-o1');
      component.confirmClosePoll();
      fixture.detectChanges();

      expect(component.actionFeedback()).toEqual({ type: 'error', message: detail });
      expect(el.querySelector('.feedback-banner')?.textContent).toContain('足尖班時段調查');
    });

    it('發起調查時候選時段同日重疊（不同教室）應標示衝突列、禁用送出並阻擋 API', () => {
      const el = loginAs(TEACHER);
      component.openCreateModal();
      component.newPollTitle.set('衝突測試調查');
      component.newPollCourseId.set('course-1');
      component.newPollSlots.set([
        { date: '2027-01-09', dayOfWeek: '週六', startTime: '9:00', endTime: '10:30', venueName: 'A 廳' },
        { date: '2027-01-09', dayOfWeek: '週六', startTime: '10:00', endTime: '11:00', venueName: 'B 廳' },
        { date: '2027-01-09', dayOfWeek: '週六', startTime: '11:00', endTime: '12:00', venueName: 'A 廳' }
      ]);
      fixture.detectChanges();

      expect(component.hasCreateSlotConflicts()).toBeTrue();
      expect(component.createSlotConflictMap().has(0)).toBeTrue();
      expect(component.createSlotConflictMap().has(1)).toBeTrue();
      expect(component.createSlotConflictMap().has(2)).toBeFalse();
      expect(el.querySelectorAll('.slot-edit-card.slot-conflict').length).toBe(2);
      const createHints = el.querySelectorAll('.slot-edit-card .slot-conflict-hint');
      expect(createHints.length).toBe(2);
      createHints.forEach(hint => expect(hint.getAttribute('role')).toBe('note'));
      expect(el.querySelector<HTMLButtonElement>('.confirm-modal-btn')?.disabled).toBeTrue();

      component.submitCreatePoll();
      expect(api.createSchedulePoll).not.toHaveBeenCalled();
      expect(component.actionFeedback()?.message).toContain('時段衝突');

      component.removeSlotRow(1);
      fixture.detectChanges();
      expect(component.hasCreateSlotConflicts()).toBeFalse();
      expect(el.querySelector('.slot-edit-card .slot-conflict-hint')).toBeNull();
      expect(el.querySelector<HTMLButtonElement>('.confirm-modal-btn')?.disabled).toBeFalse();
    });

    it('發起調查時候選時段與已結案調查之正式時段重疊應標示衝突', () => {
      loginAs(TEACHER);
      component.openCreateModal();
      component.newPollSlots.set([
        { date: '2026-11-26', dayOfWeek: '週四', startTime: '20:00', endTime: '21:00', venueName: 'A 廳' }
      ]);

      expect(component.createSlotConflictMap().get(0)).toContain('足尖班時段調查');
      expect(component.hasCreateSlotConflicts()).toBeTrue();
    });

    it('預設週期產生器與預設第 1 列重複時應標示為衝突', () => {
      component.openCreateModal();
      expect(component.hasCreateSlotConflicts()).toBeFalse();

      component.generateRecurringSlots();

      expect(component.hasCreateSlotConflicts()).toBeTrue();
      expect(component.createSlotConflictMap().has(0)).toBeTrue();
    });

    it('發起調查遇後端 409 時於彈窗顯示後端衝突訊息', () => {
      const detail = '時段衝突：2026-12-12 14:00-15:30 與課程「成人芭蕾足尖技巧進階班」已結案調查「其他調查」的正式開課時段（14:00-15:30）重疊';
      api.createSchedulePoll.and.returnValue(throwError(() => new HttpErrorResponse({
        status: 409, statusText: 'Conflict', error: { detail }
      })));
      const el = loginAs(TEACHER);
      component.openCreateModal();
      component.newPollCourseId.set('course-1');
      component.submitCreatePoll();
      fixture.detectChanges();

      expect(api.createSchedulePoll).toHaveBeenCalled();
      expect(component.isCreateModalOpen()).toBeTrue();
      expect(el.querySelector('.modal-error-hint')?.textContent).toContain('其他調查');
    });
  });

  describe('學員專屬連結與回覆明細', () => {
    function linksFor(pollId: string): PollStudentLinksResponse {
      return {
        pollId, courseId: 'course-1', totalStudents: 2, respondedCount: 1,
        items: [
          { studentId: 'stu-1', studentName: '陳秀琴', phone: null, token: 'tok-stu-1', hasResponded: true,
            selectedSlotIds: ['slot-o1', 'slot-o2'], comment: '週末皆可', votedAt: '2026-12-02T10:00:00' },
          { studentId: 'stu-9', studentName: '新進學員', phone: '0911000999', token: 'tok-stu-9', hasResponded: false,
            selectedSlotIds: [], comment: '', votedAt: null }
        ]
      };
    }

    it('教務載入當前調查之連結並傳入子元件，顯示每位學員之連結與回覆狀態', () => {
      api.getSchedulePollLinks.and.callFake(pollId => of(linksFor(pollId)));
      const el = loginAs(TEACHER);

      expect(api.getSchedulePollLinks).toHaveBeenCalledWith('poll-open');
      const card = el.querySelector('lib-poll-student-links-card');
      expect(card).not.toBeNull();
      const rows = card?.querySelectorAll('.student-link-row') ?? [];
      expect(rows.length).toBe(2);
      expect(rows[0].textContent).toContain('陳秀琴');
      expect(rows[0].textContent).toContain('已回覆');
      expect(rows[0].querySelector('.student-link-url')?.textContent).toContain('/poll/tok-stu-1');
      expect(rows[0].querySelector('.student-response-detail')?.textContent).toContain('週末皆可');
      expect(rows[1].textContent).toContain('未回覆');
      expect(rows[1].querySelector('.student-response-detail')).toBeNull();
    });

    it('有連結時回覆統計改以連結名冊計算，未回覆名單含不在學員快取中之學員', () => {
      api.getSchedulePollLinks.and.callFake(pollId => of(linksFor(pollId)));
      const el = loginAs(TEACHER);

      expect(component.totalActiveStudentsCount()).toBe(2);
      expect(component.respondedCount()).toBe(1);
      expect(component.responseTurnoutRate()).toBe(50);
      expect(component.unrespondedStudents()).toEqual([
        { id: 'stu-9', name: '新進學員', phone: '0911000999', registeredAt: '' }
      ]);
      const tags = el.querySelectorAll('.unresponded-student-tag');
      expect(tags.length).toBe(1);
      expect(tags[0].textContent).toContain('新進學員');
      expect(tags[0].textContent).toContain('0911000999');
    });

    it('無連結之調查回退為全體學員名冊計算，子元件顯示空狀態而非空清單', () => {
      const el = loginAs(TEACHER);

      expect(component.activePollLinks()).toBeNull();
      expect(component.totalActiveStudentsCount()).toBe(3);
      expect(component.respondedCount()).toBe(2);
      expect(component.unrespondedStudents().map(s => s.id)).toEqual(['stu-3']);
      expect(el.querySelector('lib-poll-student-links-card .student-links-list')).toBeNull();
      expect(el.querySelector('lib-poll-student-links-card .links-empty-hint')).not.toBeNull();
    });

    it('已載入之連結屬於其他調查時不傳入子元件，統計回退為全體學員名冊', () => {
      api.getSchedulePollLinks.and.callFake(() => of(linksFor('poll-other')));
      const el = loginAs(TEACHER);

      expect(stateService.pollStudentLinks()?.pollId).toBe('poll-other');
      expect(component.currentPollLinks()).toBeNull();
      expect(component.totalActiveStudentsCount()).toBe(3);
      expect(el.querySelectorAll('lib-poll-student-links-card .student-link-row').length).toBe(0);
    });

    it('切換調查時重新載入該調查之連結；學員身分不載入連結', () => {
      api.getSchedulePollLinks.and.callFake(pollId => of(linksFor(pollId)));
      loginAs(TEACHER);
      component.onPollChange('poll-closed');
      fixture.detectChanges();
      expect(api.getSchedulePollLinks.calls.mostRecent().args).toEqual(['poll-closed']);
      expect(component.currentPollLinks()?.pollId).toBe('poll-closed');

      api.getSchedulePollLinks.calls.reset();
      loginAs(STUDENT);
      expect(api.getSchedulePollLinks).not.toHaveBeenCalled();
    });

    describe('切換調查時同步重新取得調查與連結', () => {
      /** poll-closed 於頁面開啟期間新增 stu-1 之回覆 */
      function closedAfterNewVote(): SchedulePoll {
        const closed = staffPolls()[1];
        return {
          ...closed, totalVoters: 2,
          slots: closed.slots.map(s => s.id !== 'slot-c2' ? s : {
            ...s, voteCount: 1, voterNames: ['陳秀琴'], voterStudentIds: ['stu-1']
          })
        };
      }
      function closedLinks(): PollStudentLinksResponse {
        return {
          pollId: 'poll-closed', courseId: 'course-2', totalStudents: 2, respondedCount: 2,
          items: [
            { studentId: 'stu-1', studentName: '陳秀琴', phone: null, token: 'tok-c-1', hasResponded: true,
              selectedSlotIds: ['slot-c2'], comment: '', votedAt: '2026-11-10T10:00:00' },
            { studentId: 'stu-3', studentName: '林秋月', phone: null, token: 'tok-c-3', hasResponded: true,
              selectedSlotIds: ['slot-c1'], comment: '', votedAt: '2026-11-09T10:00:00' }
          ]
        };
      }

      it('切換後統計、未回覆名單、排序矩陣與連結卡片一致，且套用回應後不重複請求', () => {
        const el = loginAs(TEACHER);
        api.getSchedulePollById.calls.reset();
        api.getSchedulePollLinks.calls.reset();
        api.getSchedulePollById.and.callFake(() => of(closedAfterNewVote()));
        api.getSchedulePollLinks.and.callFake(() => of(closedLinks()));

        component.onPollChange('poll-closed');
        fixture.detectChanges();
        fixture.detectChanges();

        expect(api.getSchedulePollById.calls.allArgs()).toEqual([['poll-closed']]);
        expect(api.getSchedulePollLinks.calls.allArgs()).toEqual([['poll-closed']]);
        expect(component.respondedCount()).toBe(2);
        expect(component.totalActiveStudentsCount()).toBe(2);
        expect(component.unrespondedStudents()).toEqual([]);
        expect(el.querySelector('.all-responded-hint')).not.toBeNull();
        expect(el.querySelectorAll('.unresponded-student-tag').length).toBe(0);
        const responded = el.querySelectorAll('lib-poll-student-links-card .response-status-tag.responded');
        expect(responded.length).toBe(2);
        expect(el.querySelector('lib-poll-student-links-card .links-count-chip')?.textContent).toContain('已回覆 2 / 2 位');
        expect(Array.from(el.querySelectorAll('.matrix-slot-card .voter-tag')).map(t => t.textContent)).toContain('陳秀琴');

        // 調查物件被取代後再次變更偵測，不得再發出請求
        fixture.detectChanges();
        TestBed.flushEffects();
        expect(api.getSchedulePollById).toHaveBeenCalledTimes(1);
        expect(api.getSchedulePollLinks).toHaveBeenCalledTimes(1);
      });

      it('先前選取之調查其回應晚到時不覆寫目前調查', () => {
        loginAs(TEACHER);
        const pending: Record<string, Subject<SchedulePoll>> = {
          'poll-closed': new Subject<SchedulePoll>(), 'poll-open': new Subject<SchedulePoll>()
        };
        api.getSchedulePollById.and.callFake(pollId => pending[pollId].asObservable());

        component.onPollChange('poll-closed');
        fixture.detectChanges();
        component.onPollChange('poll-open');
        fixture.detectChanges();

        pending['poll-open'].next({ ...staffPolls()[0], totalVoters: 3 });
        pending['poll-closed'].next({ ...closedAfterNewVote(), title: '過期回應' });
        fixture.detectChanges();

        expect(component.currentPoll()?.id).toBe('poll-open');
        expect(component.currentPoll()?.totalVoters).toBe(3);
        expect(component.schedulePolls().find(p => p.id === 'poll-closed')?.title).toBe('足尖班時段調查');
        expect(component.schedulePolls().map(p => p.id)).toEqual(['poll-open', 'poll-closed']);
      });

      it('重新取得調查失敗時保留既有調查資料，頁面不變為空狀態', () => {
        const el = loginAs(TEACHER);
        api.getSchedulePollById.and.returnValue(throwError(() => new HttpErrorResponse({
          status: 500, statusText: 'Internal Server Error', error: null
        })));

        component.onPollChange('poll-closed');
        fixture.detectChanges();

        expect(component.currentPoll()?.id).toBe('poll-closed');
        expect(el.querySelector('.poll-meta-card')).not.toBeNull();
        expect(el.querySelector('.poll-empty-card')).toBeNull();
        expect(el.querySelector('.feedback-banner')).toBeNull();
      });
    });

    it('登入身分不再是教務時清除已載入之學員連結', () => {
      api.getSchedulePollLinks.and.callFake(pollId => of(linksFor(pollId)));
      loginAs(TEACHER);
      expect(stateService.pollStudentLinks()?.items[0].token).toBe('tok-stu-1');

      loginAs(STUDENT);
      expect(stateService.pollStudentLinks()).toBeNull();

      loginAs(TEACHER);
      expect(stateService.pollStudentLinks()?.pollId).toBe('poll-open');
      authService.currentUser.set(null);
      fixture.detectChanges();
      expect(stateService.pollStudentLinks()).toBeNull();
    });

    it('連結載入失敗時於子元件以 role="alert" 顯示錯誤，統計回退為全體學員名冊', () => {
      api.getSchedulePollLinks.and.returnValue(throwError(() => new HttpErrorResponse({
        status: 500, statusText: 'Internal Server Error', error: null
      })));
      const el = loginAs(TEACHER);

      expect(el.querySelector('lib-poll-student-links-card [role="alert"]')?.textContent)
        .toContain('學員專屬連結載入失敗，請稍後再試');
      expect(component.totalActiveStudentsCount()).toBe(3);
    });
  });

  describe('匯入課堂至課程', () => {
    const closedConfirmed = (patch: Partial<SchedulePoll> = {}): SchedulePoll[] => {
      const [open, closed] = staffPolls();
      return [open, { ...closed, selectedSlotIds: ['slot-c1', 'slot-c2'], selectedSlotId: 'slot-c1', ...patch }];
    };

    function openClosedPoll(): HTMLElement {
      const el = loginAs(TEACHER);
      component.onPollChange('poll-closed');
      fixture.detectChanges();
      return el;
    }

    it('已結案且有確認時段之調查顯示「加入課程」', () => {
      api.getSchedulePolls.and.callFake(() => of(closedConfirmed()));
      const el = openClosedPoll();

      expect(el.querySelector('.poll-headline .import-sessions-btn')?.textContent).toContain('加入課程');
      expect(el.querySelector('.imported-poll-badge')).toBeNull();
    });

    it('未結案之調查不顯示「加入課程」與已匯入標記', () => {
      api.getSchedulePolls.and.callFake(() => of(closedConfirmed()));
      const el = loginAs(TEACHER);

      expect(component.currentPoll()?.status).toBe('open');
      expect(el.querySelector('.import-sessions-btn')).toBeNull();
      expect(el.querySelector('.imported-poll-badge')).toBeNull();
    });

    it('已結案但無確認時段之調查不顯示「加入課程」', () => {
      api.getSchedulePolls.and.callFake(() => of(closedConfirmed({ selectedSlotIds: [], selectedSlotId: null })));
      const el = openClosedPoll();

      expect(component.confirmedSlotsOfCurrentPoll()).toEqual([]);
      expect(el.querySelector('.import-sessions-btn')).toBeNull();
      expect(el.querySelector('.imported-poll-badge')).toBeNull();
      component.openImportModal();
      expect(component.isImportModalOpen()).toBeFalse();
    });

    it('未綁定課程之已結案調查不顯示「加入課程」，且不可開啟匯入', () => {
      api.getSchedulePolls.and.callFake(() => of(closedConfirmed({ courseId: null, courseTitle: null })));
      const el = openClosedPoll();

      expect(component.confirmedSlotsOfCurrentPoll().length).toBe(2);
      expect(el.querySelector('.import-sessions-btn')).toBeNull();
      expect(el.querySelector('.imported-poll-badge')).toBeNull();
      expect(el.querySelector('.poll-headline .delete-poll-btn')).not.toBeNull();
      component.openImportModal();
      expect(component.isImportModalOpen()).toBeFalse();
    });

    it('已匯入之調查顯示「已匯入課程」且不可再次開啟匯入', () => {
      api.getSchedulePolls.and.callFake(() => of(closedConfirmed({ importedAt: '2026-12-22T09:00:00' })));
      const el = openClosedPoll();

      expect(el.querySelector('.imported-poll-badge')?.textContent).toContain('已匯入課程');
      expect(el.querySelector('.import-sessions-btn')).toBeNull();
      component.openImportModal();
      expect(component.isImportModalOpen()).toBeFalse();
    });

    it('點擊「加入課程」開啟匯入彈窗，送出之草稿轉呼叫匯入 API，成功後關閉彈窗並顯示已匯入', () => {
      api.getSchedulePolls.and.callFake(() => of(closedConfirmed()));
      api.importPollSessions.and.callFake(pollId => of({
        poll: { ...closedConfirmed()[1], id: pollId, importedAt: '2026-12-22T09:00:00' }, createdSessions: []
      }));
      const el = openClosedPoll();

      (el.querySelector('.import-sessions-btn') as HTMLButtonElement).click();
      fixture.detectChanges();

      const dialog = el.querySelector('lib-import-sessions-dialog');
      expect(dialog).not.toBeNull();
      expect(dialog?.querySelectorAll('.import-draft-row').length).toBe(2);
      expect(dialog?.textContent).toContain('成人芭蕾足尖技巧進階班');

      const venue = dialog?.querySelector<HTMLInputElement>('#importVenue_slot-c2') as HTMLInputElement;
      venue.value = 'C 廳';
      venue.dispatchEvent(new Event('input'));
      fixture.detectChanges();
      (dialog?.querySelector('.import-confirm-btn') as HTMLButtonElement).click();
      fixture.detectChanges();

      expect(api.importPollSessions).toHaveBeenCalledWith('poll-closed', {
        sessions: [
          { sourceSlotId: 'slot-c1', date: '2026-11-26', startTime: '19:30', endTime: '21:00', venueName: 'B 廳' },
          { sourceSlotId: 'slot-c2', date: '2026-11-27', startTime: '19:30', endTime: '21:00', venueName: 'C 廳' }
        ]
      });
      expect(el.querySelector('lib-import-sessions-dialog')).toBeNull();
      expect(el.querySelector('.imported-poll-badge')).not.toBeNull();
      expect(el.querySelector('.import-sessions-btn')).toBeNull();
      expect(el.querySelector('.feedback-banner')?.textContent).toContain('加入課程');
    });

    it('匯入失敗時於彈窗內以 role="alert" 顯示後端訊息，不顯示頁面橫幅且保留彈窗', () => {
      const detail = '有 1 筆課堂草稿與該課程既有課堂時間重疊，已取消本次匯入';
      api.getSchedulePolls.and.callFake(() => of(closedConfirmed()));
      api.importPollSessions.and.returnValue(throwError(() => new HttpErrorResponse({
        status: 409, statusText: 'Conflict', error: { detail }
      })));
      const el = openClosedPoll();
      component.openImportModal();
      fixture.detectChanges();

      (el.querySelector('lib-import-sessions-dialog .import-confirm-btn') as HTMLButtonElement).click();
      fixture.detectChanges();

      expect(el.querySelector('lib-import-sessions-dialog [role="alert"]')?.textContent).toContain(detail);
      expect(el.querySelector('.feedback-banner')).toBeNull();
      expect(component.isImportModalOpen()).toBeTrue();
      expect(component.currentPoll()?.importedAt).toBeUndefined();
    });

    it('匯入請求進行中停用「加入課程」與彈窗確認按鈕', () => {
      const pending = new Subject<never>();
      api.getSchedulePolls.and.callFake(() => of(closedConfirmed()));
      api.importPollSessions.and.returnValue(pending.asObservable());
      const el = openClosedPoll();
      component.openImportModal();
      fixture.detectChanges();

      (el.querySelector('lib-import-sessions-dialog .import-confirm-btn') as HTMLButtonElement).click();
      fixture.detectChanges();

      expect((el.querySelector('.import-sessions-btn') as HTMLButtonElement).disabled).toBeTrue();
      expect((el.querySelector('lib-import-sessions-dialog .import-confirm-btn') as HTMLButtonElement).disabled).toBeTrue();
      pending.complete();
    });

    it('非教務呼叫 onImportSessionsSubmitted 不發出匯入請求', () => {
      loginAs(STUDENT);
      component.onImportSessionsSubmitted([
        { sourceSlotId: 'slot-c1', date: '2026-11-26', startTime: '19:30', endTime: '21:00', venueName: 'B 廳' }
      ]);
      expect(api.importPollSessions).not.toHaveBeenCalled();
    });
  });

  describe('刪除調查', () => {
    it('教務顯示「刪除調查」按鈕', () => {
      const el = loginAs(TEACHER);
      expect(el.querySelector('.poll-headline .delete-poll-btn')?.textContent).toContain('刪除調查');
    });

    it('非教務身分不載入調查：僅顯示空狀態標題，無調查卡片與任何教務操作', () => {
      const el = loginAs(STUDENT);

      expect(api.getSchedulePolls).not.toHaveBeenCalled();
      ['.poll-meta-card', '.teacher-flow-section', '.delete-poll-btn', '.create-poll-btn', '.poll-empty-text'].forEach(selector =>
        expect(el.querySelector(selector)).withContext(selector).toBeNull()
      );
      expect(el.querySelector('.poll-empty-card .poll-empty-title')).not.toBeNull();
      expect(el.querySelector('.poll-container')?.hasAttribute('data-action-bar')).toBeFalse();
    });

    it('開啟彈窗後焦點移至「取消」，按 Escape 關閉彈窗且不刪除', async () => {
      const el = loginAs(TEACHER);
      // 將 fixture 視圖納入 ApplicationRef.tick：點擊後的 zone tick 先渲染彈窗再執行 afterNextRender
      fixture.autoDetectChanges();

      (el.querySelector('.delete-poll-btn') as HTMLButtonElement).click();
      fixture.detectChanges();
      await fixture.whenStable();

      const dialog = el.querySelector('.modal-backdrop[role="dialog"]');
      expect(dialog?.getAttribute('aria-modal')).toBe('true');
      expect(dialog?.getAttribute('aria-labelledby')).toBe('deletePollModalTitle');
      expect(el.querySelector('#deletePollModalTitle')?.textContent).toContain('確認刪除');
      expect(el.querySelector('.delete-poll-warning')?.textContent).toContain('冬季新班時段調查');
      const cancelBtn = el.querySelector('.modal-delete-poll .cancel-modal-btn') as HTMLButtonElement;
      expect(document.activeElement).toBe(cancelBtn);

      cancelBtn.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
      fixture.detectChanges();
      await fixture.whenStable();

      expect(el.querySelector('.modal-delete-poll')).toBeNull();
      expect(component.deleteTargetPollId()).toBeNull();
      expect(api.deleteSchedulePoll).not.toHaveBeenCalled();
    });

    it('確認刪除以調查 ID 呼叫 API，成功後關閉彈窗、移除標題與選項並改選其他調查', () => {
      const el = loginAs(TEACHER);
      component.openDeleteDialog('poll-open');
      fixture.detectChanges();

      (el.querySelector('.modal-delete-poll .confirm-modal-btn') as HTMLButtonElement).click();
      fixture.detectChanges();

      expect(api.deleteSchedulePoll).toHaveBeenCalledWith('poll-open');
      expect(el.querySelector('.modal-delete-poll')).toBeNull();
      expect(component.currentPoll()?.id).toBe('poll-closed');
      expect(el.querySelector('.poll-name')?.textContent).toContain('足尖班時段調查');
      const options = Array.from(el.querySelectorAll('#pollSelect option')).map(o => o.textContent ?? '');
      expect(options.length).toBe(1);
      expect(options.join('')).not.toContain('冬季新班時段調查');
      expect(el.querySelector('.feedback-banner')?.textContent).toContain('已刪除');
    });

    it('刪除請求進行中停用刪除與確認按鈕', () => {
      const pending = new Subject<void>();
      api.deleteSchedulePoll.and.returnValue(pending.asObservable());
      const el = loginAs(TEACHER);
      component.openDeleteDialog('poll-open');
      fixture.detectChanges();

      component.confirmDeletePoll();
      fixture.detectChanges();
      expect((el.querySelector('.delete-poll-btn') as HTMLButtonElement).disabled).toBeTrue();
      expect((el.querySelector('.modal-delete-poll .confirm-modal-btn') as HTMLButtonElement).disabled).toBeTrue();

      pending.next();
      pending.complete();
      fixture.detectChanges();
      expect(el.querySelector('.modal-delete-poll')).toBeNull();
    });

    it('刪除失敗時於彈窗內以 role="alert" 顯示錯誤並保留調查', () => {
      api.deleteSchedulePoll.and.returnValue(throwError(() => new HttpErrorResponse({
        status: 500, statusText: 'Internal Server Error', error: null
      })));
      const el = loginAs(TEACHER);
      component.openDeleteDialog('poll-open');
      fixture.detectChanges();

      component.confirmDeletePoll();
      fixture.detectChanges();

      expect(el.querySelector('.modal-delete-poll [role="alert"]')?.textContent).toContain('刪除調查失敗，請稍後再試');
      expect(el.querySelector('.feedback-banner')).toBeNull();
      expect(component.schedulePolls().some(p => p.id === 'poll-open')).toBeTrue();
      expect(stateService.deletingPollId()).toBeNull();
    });
  });

  describe('窄版面收合區塊與底部固定操作列', () => {
    function actionBarMode(el: HTMLElement): string | null {
      return el.querySelector('.poll-container')?.getAttribute('data-action-bar') ?? null;
    }

    function expectCloseBar(el: HTMLElement, expected: boolean): void {
      expect(el.querySelector('.matrix-close-action-bar') !== null).withContext('.matrix-close-action-bar').toBe(expected);
    }

    /** 使 poll-open 之兩個候選時段於同日時間重疊 */
    function makeOpenSlotsOverlap(): void {
      stateService.schedulePolls.update(list => list.map(p => p.id !== 'poll-open' ? p : {
        ...p,
        slots: p.slots.map(s => s.id === 'slot-o2' ? { ...s, date: '2026-12-05', startTime: '15:00', endTime: '16:00' } : s)
      }));
    }

    it('未填寫名單預設收合，切換鈕以 aria-expanded 與 aria-controls 對應名單，展開後名單仍在 DOM', () => {
      const el = loginAs(TEACHER);
      const toggle = el.querySelector<HTMLButtonElement>('.unresponded-roster-box .roster-header .collapse-toggle')!;
      const body = el.querySelector<HTMLElement>('.unresponded-roster-box .unresponded-tags')!;

      expect(toggle.type).toBe('button');
      expect(toggle.getAttribute('aria-expanded')).toBe('false');
      expect(body.id).toBe('unrespondedRoster');
      expect(toggle.getAttribute('aria-controls')).toBe(body.id);
      expect(body.classList.contains('is-collapsed')).toBeTrue();
      expect(body.querySelectorAll('.unresponded-student-tag').length).toBe(1);

      toggle.click();
      fixture.detectChanges();
      expect(toggle.getAttribute('aria-expanded')).toBe('true');
      expect(body.classList.contains('is-collapsed')).toBeFalse();
      expect(body.querySelectorAll('.unresponded-student-tag').length).toBe(1);

      toggle.click();
      fixture.detectChanges();
      expect(toggle.getAttribute('aria-expanded')).toBe('false');
      expect(body.classList.contains('is-collapsed')).toBeTrue();
    });

    it('全體學員皆已回覆時不渲染名單切換鈕與空名單容器，改顯示完成提示', () => {
      const el = loginAs(TEACHER);
      stateService.schedulePolls.update(list => list.map(p => p.id !== 'poll-open' ? p : {
        ...p,
        slots: p.slots.map(s => s.id === 'slot-o2'
          ? { ...s, voterNames: [...s.voterNames, '林秋月'], voterStudentIds: [...s.voterStudentIds, 'stu-3'] }
          : s)
      }));
      fixture.detectChanges();

      expect(component.unrespondedStudents()).toEqual([]);
      expect(el.querySelector('.unresponded-roster-box .collapse-toggle')).toBeNull();
      expect(el.querySelector('.unresponded-tags')).toBeNull();
      expect(el.querySelector('#unrespondedRoster')).toBeNull();
      expect(el.querySelector('.unresponded-roster-box .all-responded-hint')).not.toBeNull();
    });

    it('各時段登記名冊預設收合，切換鈕標示人數且各時段獨立展開', () => {
      const el = loginAs(TEACHER);
      const toggles = Array.from(el.querySelectorAll<HTMLButtonElement>('.matrix-slot-card .voters-roster .collapse-toggle'));
      expect(toggles.length).toBe(2);
      expect(toggles[0].type).toBe('button');
      expect(toggles[0].textContent).toContain('登記名冊（2 人）');
      expect(toggles[1].textContent).toContain('登記名冊（1 人）');
      expect(toggles.map(t => t.getAttribute('aria-expanded'))).toEqual(['false', 'false']);
      expect(toggles.map(t => t.getAttribute('aria-controls'))).toEqual(['voterRoster_slot-o1', 'voterRoster_slot-o2']);

      const bodies = toggles.map(t => el.querySelector<HTMLElement>('#' + t.getAttribute('aria-controls'))!);
      bodies.forEach(body => {
        expect(body.classList.contains('voter-tags')).toBeTrue();
        expect(body.classList.contains('is-collapsed')).toBeTrue();
      });
      expect(bodies[0].querySelectorAll('.voter-tag').length).toBe(2);
      expect(el.querySelectorAll('.voters-roster.has-toggle').length).toBe(2);

      toggles[0].click();
      fixture.detectChanges();
      expect(toggles[0].getAttribute('aria-expanded')).toBe('true');
      expect(bodies[0].classList.contains('is-collapsed')).toBeFalse();
      expect(bodies[0].querySelectorAll('.voter-tag').length).toBe(2);
      expect(toggles[1].getAttribute('aria-expanded')).toBe('false');
      expect(bodies[1].classList.contains('is-collapsed')).toBeTrue();
    });

    it('無人登記之時段不渲染名冊切換鈕與空名冊容器，保留標籤與提示文字', () => {
      const el = loginAs(TEACHER);
      component.onPollChange('poll-closed');
      fixture.detectChanges();

      const rosters = el.querySelectorAll('.matrix-slot-card .voters-roster');
      expect(rosters.length).toBe(2);
      expect(rosters[0].querySelector('.collapse-toggle')).not.toBeNull();

      const empty = rosters[1];
      expect(empty.classList.contains('has-toggle')).toBeFalse();
      expect(empty.querySelector('.collapse-toggle')).toBeNull();
      expect(empty.querySelector('.voter-tags')).toBeNull();
      expect(el.querySelector('#voterRoster_slot-c2')).toBeNull();
      expect(empty.querySelector('.roster-label')).not.toBeNull();
      expect(empty.querySelector('.empty-voter-hint')?.textContent).toContain('尚無學員登記本時段');
    });

    it('教師於開放中調查標示 teacher 操作列，勾選重疊時段後改為 teacher-alert', () => {
      const el = loginAs(TEACHER);
      expect(actionBarMode(el)).toBe('teacher');
      expectCloseBar(el, true);

      makeOpenSlotsOverlap();
      component.toggleConfirmSlot('slot-o1');
      component.toggleConfirmSlot('slot-o2');
      fixture.detectChanges();
      expect(actionBarMode(el)).toBe('teacher-alert');
      expectCloseBar(el, true);

      component.toggleConfirmSlot('slot-o2');
      fixture.detectChanges();
      expect(actionBarMode(el)).toBe('teacher');
      expectCloseBar(el, true);
    });

    it('教師檢視已結案調查或無任何調查時不標示操作列', () => {
      const el = loginAs(TEACHER);

      component.onPollChange('poll-closed');
      fixture.detectChanges();
      expect(actionBarMode(el)).toBeNull();
      expectCloseBar(el, false);

      stateService.schedulePolls.set([]);
      fixture.detectChanges();
      expect(el.querySelector('.poll-empty-card')).not.toBeNull();
      expect(actionBarMode(el)).toBeNull();
    });

    it('衝突警告以 role="alert" 呈現於結案操作列內，且結案按鈕停用', () => {
      const el = loginAs(TEACHER);
      makeOpenSlotsOverlap();
      component.toggleConfirmSlot('slot-o1');
      component.toggleConfirmSlot('slot-o2');
      fixture.detectChanges();

      const bar = el.querySelector('.matrix-close-action-bar');
      expect(bar?.querySelector('.slot-conflict-warning[role="alert"]')?.textContent).toContain('時段衝突');
      expect(bar?.querySelector('.close-bar-title')?.textContent).toContain('2 組');
      expect(bar?.querySelector<HTMLButtonElement>('.close-poll-btn')?.disabled).toBeTrue();
    });
  });
});
