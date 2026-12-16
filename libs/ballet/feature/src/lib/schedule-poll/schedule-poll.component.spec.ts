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
  SchedulePoll,
  StudentSchedulePoll,
  StudentWithActivePack,
  User
} from '@libs/ballet/data-access';

const TEACHER: User = { id: 'usr-teacher-1', displayName: '王美玲老師', role: 'teacher', isLinked: true };
const STUDENT: User = {
  id: 'usr-student-3', displayName: '林秋月', role: 'student', isLinked: true, studentId: 'stu-3', studentName: '林秋月'
};
const UNLINKED: User = { id: 'usr-line-pending', displayName: 'LINE User', role: 'student', isLinked: false };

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

function toStudentPoll(poll: SchedulePoll, mySlotIds: string[]): StudentSchedulePoll {
  return {
    id: poll.id, courseId: poll.courseId, courseTitle: poll.courseTitle, title: poll.title,
    description: poll.description, startDate: poll.startDate, endDate: poll.endDate,
    minThreshold: poll.minThreshold, status: poll.status, selectedSlotIds: poll.selectedSlotIds,
    selectedSlotId: poll.selectedSlotId,
    totalVoters: poll.totalVoters, mySlotIds, hasResponded: mySlotIds.length > 0, myComment: '',
    slots: poll.slots.map(s => ({
      id: s.id, pollId: s.pollId, date: s.date, dayOfWeek: s.dayOfWeek, startTime: s.startTime,
      endTime: s.endTime, venueName: s.venueName, voteCount: s.voteCount, meetsThreshold: s.meetsThreshold
    }))
  };
}

function studentPolls(): StudentSchedulePoll[] {
  const [open, closed] = staffPolls();
  return [toStudentPoll(open, ['slot-o2']), toStudentPoll(closed, ['slot-c1'])];
}

function createApiStub(): jasmine.SpyObj<BalletApiService> {
  const api = jasmine.createSpyObj<BalletApiService>('BalletApiService', [
    'getCourses', 'getStudents', 'getSessions', 'getSessionAttendance',
    'getSchedulePolls', 'getStudentSchedulePolls', 'createSchedulePoll',
    'submitPollVote', 'submitStudentPollVote', 'closeSchedulePoll', 'deleteSchedulePoll'
  ], { isAvailable: true, baseUrl: 'http://localhost:8010/api/v1' });
  api.deleteSchedulePoll.and.returnValue(of(undefined));
  api.getCourses.and.callFake(() => of(COURSES));
  api.getStudents.and.callFake(() => of(STUDENTS));
  api.getSessions.and.returnValue(of([]));
  api.getSessionAttendance.and.returnValue(of([]));
  api.getSchedulePolls.and.callFake(() => of(staffPolls()));
  api.getStudentSchedulePolls.and.callFake(() => of(studentPolls()));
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

  it('should lock student role to current user studentId, hide identity card and teacher decision tab', () => {
    const el = loginAs(STUDENT);

    expect(component.isStudentRole()).toBeTrue();
    expect(component.isTeacherOrAdmin()).toBeFalse();
    expect(component.viewMode()).toBe('student');
    expect(component.selectedStudentId()).toBe('stu-3');
    expect(component.activeStudentName()).toBe('林秋月');

    component.onStudentChange('stu-1');
    expect(component.selectedStudentId()).toBe('stu-3');

    component.switchViewMode('teacher');
    expect(component.viewMode()).toBe('student');

    expect(el.querySelector('.mode-tab-btn[aria-selected="false"]')).toBeNull();
    expect(el.querySelector('.identity-card')).toBeNull();
    expect(el.textContent).not.toContain('選擇既有學員');
  });

  it('學員應讀取 studentPolls（非教務清單），開放中調查以 mySlotIds 預填', () => {
    const el = loginAs(STUDENT);
    expect(api.getStudentSchedulePolls).toHaveBeenCalled();
    expect(component.schedulePolls()).toEqual([]);
    expect(component.activePoll()?.id).toBe('poll-open');
    expect(component.isSlotSelected('slot-o2')).toBeTrue();
    expect(component.isSlotSelected('slot-o1')).toBeFalse();
    expect(el.querySelector('.slot-selection-panel')).not.toBeNull();
    expect(el.querySelector('.primary-submit-btn')).not.toBeNull();
    expect(el.querySelector('.line-binding-notice')).toBeNull();
  });

  it('學員送出時段應呼叫學員投票 API 並以回應更新本人作答', () => {
    api.submitStudentPollVote.and.callFake((_pollId, payload) =>
      of({ ...studentPolls()[0], mySlotIds: payload.slotIds, hasResponded: true })
    );
    loginAs(STUDENT);

    component.toggleSlotSelection('slot-o1');
    component.submitVote();
    fixture.detectChanges();

    expect(api.submitStudentPollVote).toHaveBeenCalledWith(
      'poll-open', jasmine.objectContaining({ studentId: 'stu-3', slotIds: ['slot-o2', 'slot-o1'] })
    );
    expect(api.submitPollVote).not.toHaveBeenCalled();
    expect(component.actionFeedback()?.type).toBe('success');
    expect(component.currentStudentPoll()?.mySlotIds).toEqual(['slot-o2', 'slot-o1']);
  });

  it('已截止調查於學員模式為唯讀：無送出按鈕、時段停用、顯示「已截止」與本人作答', () => {
    const el = loginAs(STUDENT);
    component.onPollChange('poll-closed');
    fixture.detectChanges();

    expect(component.activePoll()?.status).toBe('closed');
    expect(el.querySelector('.primary-submit-btn')).toBeNull();
    expect(el.querySelector('.closed-notice')?.textContent).toContain('已截止');

    const cards = Array.from(el.querySelectorAll('.slot-card'));
    expect(cards.length).toBe(2);
    cards.forEach(card => {
      expect(card.classList.contains('disabled')).toBeTrue();
      expect(card.getAttribute('aria-disabled')).toBe('true');
    });

    expect(el.querySelector('.my-answer-box')?.textContent).toContain('2026-11-26');
    expect(component.isSlotSelected('slot-c1')).toBeTrue();

    component.toggleSlotSelection('slot-c2');
    expect(component.isSlotSelected('slot-c2')).toBeFalse();
    component.submitVote();
    expect(api.submitStudentPollVote).not.toHaveBeenCalled();
  });

  it('後端回 409 時顯示「此調查已截止，無法再修改」並重新載入', () => {
    api.submitStudentPollVote.and.returnValue(throwError(() => new HttpErrorResponse({
      status: 409, statusText: 'Conflict', error: { detail: '此調查已截止，無法再進行投票' }
    })));
    const el = loginAs(STUDENT);

    component.submitVote();
    fixture.detectChanges();

    expect(component.actionFeedback()).toEqual({ type: 'error', message: '此調查已截止，無法再修改' });
    expect(el.querySelector('.feedback-banner')?.textContent).toContain('此調查已截止，無法再修改');
    expect(api.getStudentSchedulePolls.calls.count()).toBeGreaterThan(1);
  });

  it('should default to teacher view for teacher/admin role, and prevent teacher from voting on behalf of students', () => {
    loginAs(TEACHER);
    expect(component.isTeacherOrAdmin()).toBeTrue();
    expect(component.viewMode()).toBe('teacher');

    component.submitVote();
    fixture.detectChanges();

    expect(component.actionFeedback()?.type).toBe('error');
    expect(component.actionFeedback()?.message).toContain('不可代學員投票');
    expect(api.submitPollVote).not.toHaveBeenCalled();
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

  it('should retain student preview mode when teacher switches polls (untracked effect guard)', () => {
    loginAs(TEACHER);
    expect(component.viewMode()).toBe('teacher');

    component.switchViewMode('student');
    component.onPollChange('poll-closed');
    fixture.detectChanges();

    expect(component.viewMode()).toBe('student');
    expect(component.selectedPollId()).toBe('poll-closed');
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

  it('should hide slot panel and identity card for unlinked student, show LINE binding notice, and block voting', () => {
    const el = loginAs(UNLINKED);

    expect(el.querySelector('.slot-selection-panel')).toBeNull();
    expect(el.querySelector('.identity-card')).toBeNull();
    expect(el.querySelector('.poll-empty-card')).toBeNull();
    const notice = el.querySelector('.line-binding-notice');
    expect(notice).not.toBeNull();
    expect(notice?.getAttribute('role')).toBe('note');
    expect(notice?.textContent).toContain('尚未完成 LINE 帳號綁定');
    expect(notice?.querySelector('a[href="/member"]')?.textContent).toContain('前往會員專區');

    component.toggleSlotSelection('slot-o1');
    component.submitVote();
    fixture.detectChanges();

    expect(api.submitStudentPollVote).not.toHaveBeenCalled();
    expect(api.submitPollVote).not.toHaveBeenCalled();
    expect(component.actionFeedback()?.type).not.toBe('success');
  });

  it('should keep identity picker and slot panel for teacher in student preview mode', () => {
    const el = loginAs(TEACHER);
    component.switchViewMode('student');
    fixture.detectChanges();

    expect(el.querySelector('.identity-card')).not.toBeNull();
    expect(el.querySelector('.slot-selection-panel')).not.toBeNull();
    expect(el.querySelector('.teacher-preview-notice')).not.toBeNull();
    expect(el.querySelector('.line-binding-notice')).toBeNull();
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

    it('學員視角下已結案調查之多個確認時段皆標示「正式開課時段」', () => {
      const [open, closed] = staffPolls();
      api.getStudentSchedulePolls.and.returnValue(of([
        toStudentPoll(open, []),
        toStudentPoll({ ...closed, selectedSlotIds: ['slot-c1', 'slot-c2'], selectedSlotId: 'slot-c1' }, ['slot-c1'])
      ]));
      const el = loginAs(STUDENT);
      component.onPollChange('poll-closed');
      fixture.detectChanges();

      expect(el.querySelectorAll('.slot-card.confirmed').length).toBe(2);
      const tags = el.querySelectorAll('.official-slot-tag');
      expect(tags.length).toBe(2);
      expect(tags[0].textContent).toContain('正式開課時段');
    });

    it('學員視角下舊資料僅有 selectedSlotId 時仍標示該時段為正式開課時段', () => {
      const el = loginAs(STUDENT);
      component.onPollChange('poll-closed');
      fixture.detectChanges();

      const confirmed = el.querySelectorAll('.slot-card.confirmed');
      expect(confirmed.length).toBe(1);
      expect(confirmed[0].textContent).toContain('2026-11-26');
      expect(el.querySelectorAll('.official-slot-tag').length).toBe(1);
    });
  });

  describe('刪除調查', () => {
    it('教務於決策彙總視角顯示「刪除調查」按鈕，切換至學員預覽時不顯示', () => {
      const el = loginAs(TEACHER);
      expect(el.querySelector('.poll-headline .delete-poll-btn')?.textContent).toContain('刪除調查');

      component.switchViewMode('student');
      fixture.detectChanges();
      expect(el.querySelector('.delete-poll-btn')).toBeNull();
    });

    it('學員不顯示「刪除調查」按鈕', () => {
      const el = loginAs(STUDENT);
      expect(el.querySelector('.poll-meta-card')).not.toBeNull();
      expect(el.querySelector('.delete-poll-btn')).toBeNull();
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
});
