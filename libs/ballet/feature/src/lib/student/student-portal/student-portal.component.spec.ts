import { ComponentFixture, TestBed } from '@angular/core/testing';
import { provideRouter, Router } from '@angular/router';
import { provideHttpClient } from '@angular/common/http';
import { provideHttpClientTesting, HttpTestingController } from '@angular/common/http/testing';
import { StudentPortalComponent } from './student-portal.component';
import {
  AuthService,
  BalletStateService,
  StudentCoursePollOverview,
  StudentSchedulePoll,
  StudentPollTimeSlot,
  StudentOwnAttendanceItem,
  StudentWithActivePack,
  TicketPack
} from '@libs/ballet/data-access';

const API_URL = 'http://localhost:8010/api/v1';

const ownRecord = (packs: TicketPack[]): StudentWithActivePack => ({
  id: 'stu-1', name: '測試學員甲', registeredAt: '2026-01-05', ticketPacks: packs,
  totalRemainingCount: packs.reduce((sum, p) => sum + p.remainingCount, 0)
});
const historyItem = (id: string, extra: Partial<StudentOwnAttendanceItem>): StudentOwnAttendanceItem => ({
  id, sessionId: `session-${id}`, status: 'attended', signedAt: null, deductedCount: 0, leaveRequestedAt: null,
  sessionDate: '2026-10-03', sessionStartTime: '14:00', sessionTitle: null, courseId: null, ...extra
});
const OWN_PACK: TicketPack = {
  id: 'pack-own', studentId: 'stu-1', type: '10_class', totalCount: 10, remainingCount: 7,
  purchaseDate: '2026-08-01', expiryDate: '2099-12-31', status: 'active'
};
const OWN_HISTORY: StudentOwnAttendanceItem[] = [
  historyItem('att-3', { status: 'registered', sessionDate: '2026-10-17', sessionTitle: '測試課堂三' }),
  historyItem('att-2', { status: 'leave_advance', leaveRequestedAt: '2026-10-08T10:30:00', sessionDate: '2026-10-10' }),
  historyItem('att-1', { signedAt: '14:02:00', deductedCount: 1, sessionTitle: '測試課堂一' })
];

describe('StudentPortalComponent', () => {
  let component: StudentPortalComponent;
  let fixture: ComponentFixture<StudentPortalComponent>;
  let authService: AuthService;
  let stateService: BalletStateService;
  let router: Router;
  let httpMock: HttpTestingController;

  beforeEach(async () => {
    localStorage.clear();
    await TestBed.configureTestingModule({
      imports: [StudentPortalComponent],
      providers: [
        provideRouter([]),
        provideHttpClient(),
        provideHttpClientTesting(),
        AuthService,
        BalletStateService
      ]
    }).compileComponents();

    authService = TestBed.inject(AuthService);
    stateService = TestBed.inject(BalletStateService);
    router = TestBed.inject(Router);
    httpMock = TestBed.inject(HttpTestingController);

    authService.currentUser.set({
      id: 'usr-student-linked',
      displayName: 'Alice Student',
      role: 'student',
      isLinked: true,
      studentId: 'stu-1',
      studentName: 'Alice Student',
      lineUserId: 'line-alice-123'
    });

    fixture = TestBed.createComponent(StudentPortalComponent);
    component = fixture.componentInstance;
    fixture.detectChanges();
    httpMock.expectOne(`${API_URL}/students/stu-1`).flush(ownRecord([OWN_PACK]));
    httpMock.expectOne(`${API_URL}/students/stu-1/attendance`).flush(OWN_HISTORY);
    fixture.detectChanges();
  });

  afterEach(() => {
    // 調查清單與教務名冊之請求非本 spec 驗證範圍；其餘請求不得遺留
    ['schedule-polls/me/latest', 'courses', 'students', 'sessions'].forEach(path => httpMock.match(`${API_URL}/${path}`));
    httpMock.verify();
    localStorage.clear();
  });

  it('應正確建立學員專區元件實例', () => {
    expect(component).toBeTruthy();
  });

  it('應呈現個人帳號資訊卡片（姓名、角色、綁定狀態），已綁定學員不顯示內部識別碼但仍顯示綁定學員姓名', () => {
    const el = fixture.nativeElement as HTMLElement;
    expect(el.querySelector('.user-name')?.textContent).toContain('Alice Student');
    expect(el.querySelector('.role-badge')?.textContent).toContain('學員');
    expect(el.querySelector('.badge-linked')?.textContent).toContain('已綁定名冊');

    const details = el.querySelector('.account-details-grid')?.textContent ?? '';
    expect(details).toContain('綁定學員姓名');
    expect(details).toContain('Alice Student');
    expect(el.textContent).not.toContain('系統使用者 ID');
    expect(el.textContent).not.toContain('usr-student-linked');
    expect(el.textContent).not.toContain('LINE 授權識別碼');
    expect(el.textContent).not.toContain('line-alice-123');
    expect(el.textContent).not.toContain('學員名冊編號');
  });

  it('頁首應顯示中性「會員專區」標示', () => {
    const el = fixture.nativeElement as HTMLElement;
    expect(el.querySelector('.section-badge')?.textContent).toContain('會員專區');
  });

  it('已綁定學員之頁首副標應描述票卡與出勤紀錄', () => {
    const el = fixture.nativeElement as HTMLElement;
    expect(el.querySelector('.welcome-sub')?.textContent).toContain('查閱票卡剩餘堂數與課堂出勤紀錄');
  });

  it('點擊登出按鈕應呼叫 auth.logout 並重導向至 /login', () => {
    const navigateSpy = spyOn(router, 'navigate');
    const logoutSpy = spyOn(authService, 'logout').and.callThrough();

    component.handleLogout();

    expect(logoutSpy).toHaveBeenCalled();
    expect(navigateSpy).toHaveBeenCalledWith(['/login']);
  });

  it('已綁定學員應正確解析並呈現可用課堂剩餘堂數與出勤歷程', () => {
    expect(component.student()).toBeTruthy();
    expect(component.remainingClasses()).toBe(7);

    const el = fixture.nativeElement as HTMLElement;
    expect(el.querySelector('.kpi-grid')).toBeTruthy();
    expect(el.querySelector('.history-card')).toBeTruthy();
    expect(el.querySelector('.welcome-title')?.textContent).toContain('測試學員甲');

    const rows = Array.from(el.querySelectorAll('.history-card tbody tr')).map(r => r.textContent ?? '');
    expect(rows.length).toBe(3);
    expect(rows[0]).toContain('2026-10-17');
    expect(rows[1]).toContain('常態課堂');
    expect(rows[1]).toContain('提前請假 (免扣)');
    expect(rows[2]).toContain('測試課堂一');
    expect(rows[2]).toContain('14:02:00');
  });

  it('歷史累積出勤不計入尚未上課之預約', () => {
    const values = Array.from((fixture.nativeElement as HTMLElement).querySelectorAll('.kpi-box .kpi-val strong'));
    expect(values.map(v => v.textContent?.trim())).toEqual(['7', '2']);
  });

  it('出勤狀態以中文標示，已預約與缺席不顯示原始英文代碼', () => {
    stateService.myAttendanceHistory.set([
      historyItem('att-r', { status: 'registered', sessionTitle: '測試課堂甲' }),
      historyItem('att-a', { status: 'absent', sessionTitle: '測試課堂乙' })
    ]);
    fixture.detectChanges();

    const el = fixture.nativeElement as HTMLElement;
    const statuses = Array.from(el.querySelectorAll('.history-card .col-status'));
    expect(statuses[0].querySelector('.badge-muted')?.textContent).toContain('已預約');
    expect(statuses[1].querySelector('.badge-danger')?.textContent).toContain('缺席');
    expect(el.querySelector('.history-card')?.textContent).not.toContain('registered');
    expect(el.querySelector('.history-card')?.textContent).not.toContain('absent');
  });

  it('學員登入時不請求教務名冊端點', () => {
    ['courses', 'students', 'sessions'].forEach(path => httpMock.expectNone(`${API_URL}/${path}`));
    expect(stateService.students()).toEqual([]);
  });

  describe('不顯示票卡期效資訊', () => {
    const VALIDITY_TERMS = ['有效到期日', '有效期限', '無效期限制', '即將', '到期', '過期', '效期'];
    const host = (): HTMLElement => fixture.nativeElement as HTMLElement;
    const expectNoValidityText = (): void => {
      for (const term of VALIDITY_TERMS) {
        expect(host().textContent).not.toContain(term);
      }
    };
    const kpiLabels = (): string[] =>
      Array.from(host().querySelectorAll('.kpi-grid .kpi-box .kpi-label')).map(l => l.textContent!.trim());

    it('已綁定學員：票卡到期日在 14 天內時不顯示到期警示，KPI 僅有剩餘可用課堂與歷史累積出勤', () => {
      const nearExpiry = new Date(Date.now() + 3 * 24 * 60 * 60 * 1000).toISOString().slice(0, 10);
      stateService.myStudentRecord.set(ownRecord([
        { id: 'pack-portal-near', studentId: 'stu-1', type: '5_class', totalCount: 5, remainingCount: 2, purchaseDate: '2026-10-01', expiryDate: nearExpiry, status: 'active' }
      ]));
      fixture.detectChanges();

      expectNoValidityText();
      expect(host().textContent).not.toContain(nearExpiry);
      expect(host().querySelectorAll('.kpi-grid .kpi-box').length).toBe(2);
      expect(kpiLabels()).toEqual(['剩餘可用課堂', '歷史累積出勤']);
      expect(host().querySelector('.warning-badge')).toBeNull();
    });

    it('已綁定學員：到期日早於今日的票卡仍計入剩餘可用課堂，且不顯示到期日', () => {
      stateService.myStudentRecord.set(ownRecord([
        { id: 'pack-portal-past', studentId: 'stu-1', type: '5_class', totalCount: 5, remainingCount: 3, purchaseDate: '2020-01-01', expiryDate: '2020-03-01', status: 'expired' }
      ]));
      fixture.detectChanges();

      expect(component.remainingClasses()).toBe(3);
      expect(host().querySelector('.kpi-grid .kpi-box .kpi-val strong')!.textContent!.trim()).toBe('3');
      expectNoValidityText();
      expect(host().textContent).not.toContain('2020-03-01');
      expect(host().querySelectorAll('.kpi-grid .kpi-box').length).toBe(2);
    });

    it('已綁定學員沒有任何票卡時 KPI 仍為 2 張且每張皆有標題與數值', () => {
      stateService.myStudentRecord.set(ownRecord([]));
      fixture.detectChanges();

      const boxes = Array.from(host().querySelectorAll('.kpi-grid .kpi-box'));
      expect(boxes.length).toBe(2);
      expect(boxes.every(b => b.querySelector('.kpi-label')!.textContent!.trim().length > 0)).toBeTrue();
      expect(boxes.every(b => b.querySelector('.kpi-val strong')!.textContent!.trim().length > 0)).toBeTrue();
      expectNoValidityText();
    });

    it('未綁定學員：待審核說明不提及有效期限，且不渲染 KPI', () => {
      authService.currentUser.set({
        id: 'usr-pending',
        displayName: 'Pending Bob',
        role: 'student',
        isLinked: false,
        lineUserId: 'line-bob-999'
      });
      fixture.detectChanges();

      expect(host().querySelector('.notice-desc')!.textContent).toContain('此處將自動呈現您的票卡剩餘可用堂數與課堂出席歷程');
      expectNoValidityText();
      expect(host().querySelector('.kpi-grid')).toBeNull();
    });
  });

  it('未審核綁定之學員應優雅顯示待審核提示卡片，且不崩潰', () => {
    authService.currentUser.set({
      id: 'usr-pending',
      displayName: 'Pending Bob',
      role: 'student',
      isLinked: false,
      lineUserId: 'line-bob-999'
    });
    fixture.detectChanges();

    const el = fixture.nativeElement as HTMLElement;
    expect(el.querySelector('.badge-unlinked')?.textContent).toContain('待審核中');
    expect(el.querySelector('.pending-notice-card')).toBeTruthy();
    expect(el.querySelector('.notice-title')?.textContent).toContain('學員名冊檔案待審核綁定');
    expect(el.querySelector('.kpi-grid')).toBeNull();
  });

  it('教師或管理員登入時應顯示管理端資訊與快捷導覽', () => {
    authService.currentUser.set({
      id: 'usr-teacher-1',
      displayName: 'Teacher Wang',
      role: 'teacher',
      isLinked: true
    });
    fixture.detectChanges();

    const el = fixture.nativeElement as HTMLElement;
    expect(el.querySelector('.role-badge')?.textContent).toContain('授課教師');
    expect(el.querySelector('.admin-quick-links')).toBeTruthy();
    expect(el.querySelector('.role-info-card')).toBeTruthy();
  });

  it('管理員（未設 studentId）應可見系統使用者 ID 與 LINE 授權識別碼', () => {
    authService.currentUser.set({
      id: 'usr-admin-1',
      displayName: 'Admin Lin',
      role: 'admin',
      isLinked: true,
      lineUserId: 'line-admin-001'
    });
    fixture.detectChanges();

    const el = fixture.nativeElement as HTMLElement;
    expect(el.textContent).toContain('系統使用者 ID');
    expect(el.textContent).toContain('usr-admin-1');
    expect(el.textContent).toContain('LINE 授權識別碼');
    expect(el.textContent).toContain('line-admin-001');
  });

  it('教師之頁首副標應為教務導向文案', () => {
    authService.currentUser.set({
      id: 'usr-teacher-2',
      displayName: 'Teacher Chen',
      role: 'teacher',
      isLinked: true
    });
    fixture.detectChanges();

    const el = fixture.nativeElement as HTMLElement;
    expect(component.portalSubtitle()).toBe('檢視帳號資訊並前往教務後台');
    expect(el.querySelector('.welcome-sub')?.textContent).toContain('檢視帳號資訊並前往教務後台');
  });

  it('教師（無綁定學員姓名）不應渲染空的帳號明細區塊', () => {
    authService.currentUser.set({
      id: 'usr-teacher-3',
      displayName: 'Teacher Lee',
      role: 'teacher',
      isLinked: true
    });
    fixture.detectChanges();

    const el = fixture.nativeElement as HTMLElement;
    expect(el.querySelector('.account-details-grid')).toBeNull();
  });

  it('管理員之頁首副標應為教務導向文案', () => {
    authService.currentUser.set({
      id: 'usr-admin-2',
      displayName: 'Admin Wu',
      role: 'admin',
      isLinked: true
    });
    fixture.detectChanges();

    const el = fixture.nativeElement as HTMLElement;
    expect(el.querySelector('.welcome-sub')?.textContent).toContain('檢視帳號資訊並前往教務後台');
  });

  it('未綁定學員之頁首副標應提示待綁定後才可查看', () => {
    authService.currentUser.set({
      id: 'usr-pending-2',
      displayName: 'Pending Carol',
      role: 'student',
      isLinked: false
    });
    fixture.detectChanges();

    const el = fixture.nativeElement as HTMLElement;
    expect(el.querySelector('.welcome-sub')?.textContent).toContain('待授課老師完成綁定後即可查看票卡與出勤紀錄');
  });

  it('已綁定但 studentId 不在名冊資料中時，回應前顯示票卡同步中提示，404 後改顯示錯誤，皆不顯示 KPI', () => {
    authService.currentUser.set({
      id: 'usr-student-orphan',
      displayName: 'Orphan Dana',
      role: 'student',
      isLinked: true,
      studentId: 'stu-not-in-roster'
    });
    fixture.detectChanges();

    const el = fixture.nativeElement as HTMLElement;
    expect(component.student()).toBeNull();
    expect(el.querySelector('.kpi-grid')).toBeNull();
    expect(el.querySelector('.pack-sync-notice')?.textContent).toContain('票卡資料同步中；若持續未顯示，請聯絡授課老師');
    expect(el.textContent).not.toContain('票卡狀態良好');

    httpMock.expectOne(`${API_URL}/students/stu-not-in-roster/attendance`);
    httpMock.expectOne(`${API_URL}/students/stu-not-in-roster`).flush(null, { status: 404, statusText: 'Not Found' });
    fixture.detectChanges();

    expect(el.querySelector('.record-error-notice[role="alert"]')?.textContent).toContain('請聯絡授課老師');
    expect(el.querySelector('.pack-sync-notice')).toBeNull();
    expect(el.querySelector('.kpi-grid')).toBeNull();
  });

  it('本人資料載入 500 時顯示錯誤，不顯示 KPI，歷程亦不宣稱尚無紀錄', () => {
    stateService.myStudentRecord.set(null);
    stateService.myAttendanceHistory.set([]);
    stateService.loadMyStudentRecord();
    httpMock.expectOne(`${API_URL}/students/stu-1/attendance`);
    httpMock.expectOne(`${API_URL}/students/stu-1`).flush(null, { status: 500, statusText: 'Internal Server Error' });
    fixture.detectChanges();

    const el = fixture.nativeElement as HTMLElement;
    expect(el.querySelector('.record-error-notice[role="alert"]')?.textContent).toContain('票卡與出勤資料載入失敗');
    expect(el.querySelector('.kpi-grid')).toBeNull();
    expect(el.querySelector('.history-card .empty-cell')?.textContent).toContain('出勤紀錄載入失敗');
  });

  describe('課程時段調查結果', () => {
    const latestUrl = 'http://localhost:8010/api/v1/schedule-polls/me/latest';

    const slot = (id: string, pollId: string, date: string, voteCount: number): StudentPollTimeSlot => ({
      id, pollId, date, dayOfWeek: '週六', startTime: '14:00', endTime: '15:30', venueName: 'A 廳',
      voteCount, meetsThreshold: voteCount >= 2
    });
    const poll = (id: string, courseId: string, status: 'open' | 'closed', extra: Partial<StudentSchedulePoll> = {}): StudentSchedulePoll => ({
      id, courseId, courseTitle: null, title: `調查 ${id}`, description: '', startDate: '2026-11-01', endDate: '2026-12-31',
      minThreshold: 2, status, selectedSlotId: null, totalVoters: 0, slots: [], mySlotIds: [], hasResponded: false,
      myComment: '', ...extra
    });

    it('學員無任何課程調查時不渲染 .poll-results-card 容器', () => {
      TestBed.inject(HttpTestingController).expectOne(latestUrl).flush([]);
      fixture.detectChanges();

      const el = fixture.nativeElement as HTMLElement;
      expect(stateService.myCoursePolls()).toEqual([]);
      expect(el.querySelector('.poll-results-card')).toBeNull();
    });

    it('僅渲染有已截止調查之課程：無開放中調查之填寫入口，確定時段高亮與人數，且不顯示投票者姓名', () => {
      const overviews: StudentCoursePollOverview[] = [
        {
          courseId: 'course-1', courseTitle: '成人優雅芭蕾美姿體雕班',
          openPoll: poll('poll-open-1', 'course-1', 'open', { slots: [slot('s-o1', 'poll-open-1', '2026-12-05', 1)] }),
          latestClosedPoll: null
        },
        {
          courseId: 'course-2', courseTitle: '成人芭蕾足尖技巧進階班',
          openPoll: poll('poll-open-2', 'course-2', 'open', { hasResponded: true, mySlotIds: ['s-o2'] }),
          latestClosedPoll: poll('poll-closed-2', 'course-2', 'closed', {
            selectedSlotId: 's-c2',
            slots: [slot('s-c1', 'poll-closed-2', '2026-11-14', 1), slot('s-c2', 'poll-closed-2', '2026-11-21', 3)]
          })
        }
      ];
      // 即使後端誤傳名冊欄位，畫面亦不得呈現
      const leaked = JSON.parse(JSON.stringify(overviews));
      leaked[1].latestClosedPoll.slots[1].voterNames = ['王美玲', '林秋月'];

      TestBed.inject(HttpTestingController).expectOne(latestUrl).flush(leaked);
      fixture.detectChanges();

      const el = fixture.nativeElement as HTMLElement;
      const card = el.querySelector('.poll-results-card');
      expect(card).not.toBeNull();

      const items = el.querySelectorAll('.course-poll-item');
      expect(items.length).toBe(1);
      expect(items[0].textContent).toContain('成人芭蕾足尖技巧進階班');
      expect(card?.textContent).not.toContain('成人優雅芭蕾美姿體雕班');
      expect(card?.textContent).not.toContain('調查 poll-open-2');
      expect(el.querySelector('.open-poll-row')).toBeNull();
      expect(el.querySelector('.response-tag')).toBeNull();
      expect(el.querySelector('a.poll-link-btn')).toBeNull();
      expect(el.querySelector('a[href^="/schedule-poll"]')).toBeNull();

      expect(items[0].querySelectorAll('.result-slot').length).toBe(2);
      const confirmed = items[0].querySelectorAll('.result-slot.confirmed');
      expect(confirmed.length).toBe(1);
      expect(confirmed[0].textContent).toContain('2026-11-21');
      expect(confirmed[0].textContent).toContain('3 人');

      expect(card?.textContent).not.toContain('王美玲');
      expect(card?.textContent).not.toContain('林秋月');
    });

    it('課程調查載入失敗時顯示 role="alert" 錯誤提示，且不渲染結果容器', () => {
      httpMock.expectOne(latestUrl).flush(null, { status: 500, statusText: 'Internal Server Error' });
      fixture.detectChanges();

      const el = fixture.nativeElement as HTMLElement;
      expect(el.querySelector('.record-error-notice[role="alert"]')?.textContent).toContain('課程時段調查載入失敗');
      expect(el.querySelector('.poll-results-card')).toBeNull();
    });

    it('所有課程皆僅有開放中調查時不渲染 .poll-results-card 容器，亦無填寫入口', () => {
      const overviews: StudentCoursePollOverview[] = [
        { courseId: 'course-1', courseTitle: '成人優雅芭蕾美姿體雕班', openPoll: poll('poll-open-1', 'course-1', 'open'), latestClosedPoll: null },
        {
          courseId: 'course-2', courseTitle: '成人芭蕾足尖技巧進階班',
          openPoll: poll('poll-open-2', 'course-2', 'open', { hasResponded: true }), latestClosedPoll: null
        }
      ];

      TestBed.inject(HttpTestingController).expectOne(latestUrl).flush(overviews);
      fixture.detectChanges();

      const el = fixture.nativeElement as HTMLElement;
      expect(stateService.myCoursePolls().length).toBe(2);
      expect(component.closedCoursePolls()).toEqual([]);
      expect(el.querySelector('.poll-results-card')).toBeNull();
      expect(el.querySelector('.course-poll-item')).toBeNull();
      expect(el.querySelector('a[href^="/schedule-poll"]')).toBeNull();
    });

    it('已截止調查含多個 selectedSlotIds 時，所有確認時段皆高亮並標示「確定開課」', () => {
      const overviews: StudentCoursePollOverview[] = [
        {
          courseId: 'course-2', courseTitle: '成人芭蕾足尖技巧進階班',
          openPoll: null,
          latestClosedPoll: poll('poll-closed-2', 'course-2', 'closed', {
            selectedSlotIds: ['s-c1', 's-c3'],
            selectedSlotId: 's-c1',
            slots: [
              slot('s-c1', 'poll-closed-2', '2026-11-14', 1),
              slot('s-c2', 'poll-closed-2', '2026-11-21', 3),
              slot('s-c3', 'poll-closed-2', '2026-11-28', 2)
            ]
          })
        }
      ];

      TestBed.inject(HttpTestingController).expectOne(latestUrl).flush(overviews);
      fixture.detectChanges();

      const el = fixture.nativeElement as HTMLElement;
      expect(el.querySelectorAll('.result-slot').length).toBe(3);
      const confirmed = el.querySelectorAll('.result-slot.confirmed');
      expect(confirmed.length).toBe(2);
      expect(confirmed[0].textContent).toContain('2026-11-14');
      expect(confirmed[1].textContent).toContain('2026-11-28');
      const tags = el.querySelectorAll('.result-slot .confirmed-tag');
      expect(tags.length).toBe(2);
      tags.forEach(tag => expect(tag.textContent).toContain('確定開課'));
    });
  });
});
