import { ComponentFixture, TestBed } from '@angular/core/testing';
import { provideHttpClient } from '@angular/common/http';
import { HttpTestingController, provideHttpClientTesting, TestRequest } from '@angular/common/http/testing';
import { By } from '@angular/platform-browser';
import { KioskCheckinComponent } from './kiosk-checkin.component';
import { AuthService, BalletStateService } from '@libs/ballet/data-access';

describe('KioskCheckinComponent', () => {
  let component: KioskCheckinComponent;
  let fixture: ComponentFixture<KioskCheckinComponent>;
  let stateService: BalletStateService;

  beforeEach(async () => {
    localStorage.clear();
    await TestBed.configureTestingModule({
      imports: [KioskCheckinComponent],
      providers: [BalletStateService]
    }).compileComponents();

    stateService = TestBed.inject(BalletStateService);
    stateService.resetMockData();

    fixture = TestBed.createComponent(KioskCheckinComponent);
    component = fixture.componentInstance;
    fixture.detectChanges();
  });

  afterEach(() => {
    localStorage.clear();
  });

  it('應成功建立元件並預設選取當前課堂', () => {
    expect(component).toBeTruthy();
    expect(component.session()).toBeTruthy();
    expect(component.session().id).toBe('session-upcoming');
  });

  it('主視覺卡片不套用淡入動畫，簽到畫面載入即完整顯示', () => {
    const host = fixture.nativeElement as HTMLElement;
    expect(host.querySelector('.hero-card')).toBeTruthy();
    expect(host.querySelector('.tdb-reveal')).toBeNull();
  });

  it('品牌標題 Triple Dream Ballet 以 700 字重呈現', () => {
    const title = (fixture.nativeElement as HTMLElement).querySelector('.hero-title')!;
    expect(getComputedStyle(title).fontWeight).toBe('700');
  });

  it('白底區塊維持素底，不疊針織底紋', () => {
    document.documentElement.style.setProperty('--bg-knit-card', 'url("data:image/svg+xml,knit")');
    try {
      component.activeStudentForSigning.set({
        student: { id: 'stu-1', name: '陳秀琴', phone: '0912-345-678', registeredAt: '2025-01-10' },
        remainingCount: 7,
        sessionId: 'session-upcoming'
      });
      fixture.detectChanges();
      const host = fixture.nativeElement as HTMLElement;
      const style = (selector: string): CSSStyleDeclaration => getComputedStyle(host.querySelector(selector)!);

      // Karma 視窗寬 756px，落在手機斷點：.hero-card 為 display: contents，品牌區塊由 .hero-brand-head 繪製白底
      expect(style('.hero-card').display).toBe('contents');
      expect(style('.hero-card').backgroundImage).toBe('none');
      expect(style('.hero-brand-head').display).toBe('block');
      expect(style('.hero-brand-head').backgroundImage).toBe('none');
      expect(style('.student-card').backgroundImage).toBe('none');
      expect(style('.kiosk-selectors-dual').position).toBe('sticky');
      expect(style('.kiosk-selectors-dual').backgroundColor).toBe('rgb(255, 255, 255)');
      expect(style('app-signature-pad .canvas-wrapper').backgroundImage).toBe('none');
      expect(style('app-signature-pad .signature-canvas').backgroundImage).toBe('none');
    } finally {
      document.documentElement.style.removeProperty('--bg-knit-card');
    }
  });

  it('名冊載入失敗時以 role="alert" 顯示錯誤', () => {
    const host = fixture.nativeElement as HTMLElement;
    expect(host.querySelector('app-dismissible-alert')).toBeNull();

    stateService.rosterLoadError.set('名冊與課堂資料載入失敗，請稍後再試');
    fixture.detectChanges();

    expect(host.querySelector('app-dismissible-alert [role="alert"]')?.textContent).toContain('名冊與課堂資料載入失敗');
  });

  it('學員卡片只顯示剩餘堂數，不顯示票卡到期日', () => {
    const el = fixture.nativeElement as HTMLElement;
    const [first, second] = component.attendanceList().map(item => item.student.id);
    const nearExpiry = new Date(Date.now() + 3 * 24 * 60 * 60 * 1000).toISOString().slice(0, 10);
    stateService.ticketPacks.set([
      { id: 'pack-kiosk-past', studentId: first, type: '5_class', totalCount: 5, remainingCount: 3, purchaseDate: '2020-01-01', expiryDate: '2020-03-01', status: 'expired' },
      { id: 'pack-kiosk-near', studentId: second, type: '5_class', totalCount: 5, remainingCount: 2, purchaseDate: '2026-10-01', expiryDate: nearExpiry, status: 'active' }
    ]);
    fixture.detectChanges();

    const bottoms = Array.from(el.querySelectorAll<HTMLElement>('.student-card .card-bottom'));
    const bottomTexts = bottoms.map(b => b.textContent!.replace(/\s+/g, ' ').trim());

    expect(bottoms.length).toBe(component.attendanceList().length);
    expect(bottoms.length).toBeGreaterThan(2);
    expect(el.querySelector('.pack-date')).toBeNull();
    expect(el.textContent).not.toContain('2020-03-01');
    expect(el.textContent).not.toContain(nearExpiry);
    expect(el.querySelector('.roster-section')!.textContent).not.toContain('到期');
    expect(bottomTexts[0]).toBe('剩餘 3 堂');
    expect(bottomTexts[1]).toBe('剩餘 2 堂');
    expect(bottomTexts.slice(2).every(t => t === '剩餘 0 堂')).toBeTrue();
    expect(bottoms.every(b => b.children.length === 1 && b.children[0].classList.contains('pack-status'))).toBeTrue();
  });

  it('availableSessions 應過濾排除已取消課堂並按日期時間升冪排序', () => {
    // 新增一筆已取消課堂
    stateService.sessions.set([
      ...stateService.sessions(),
      {
        id: 'session-cancelled',
        date: '2026-09-26',
        dayOfWeek: '週六',
        startTime: '10:00',
        endTime: '11:30',
        title: '已取消的早班課堂',
        venueName: '敦南日光舞蹈排練室 A 廳',
        venueCost: 2000,
        feePerStudent: 500,
        maxCapacity: 10,
        minThreshold: 4,
        status: 'cancelled'
      }
    ]);

    const available = component.availableSessions();
    expect(available.some((s) => s.id === 'session-cancelled')).toBeFalse();
    expect(available.length).toBeGreaterThanOrEqual(1);

    // 檢查日期時段排序
    for (let i = 0; i < available.length - 1; i++) {
      const curr = available[i].date + available[i].startTime;
      const next = available[i + 1].date + available[i + 1].startTime;
      expect(curr.localeCompare(next)).toBeLessThanOrEqual(0);
    }
  });

  it('切換課堂時應更新 BalletStateService.selectedSessionId 並連動學員名冊', () => {
    // 預設 session-upcoming 有 stu-1, stu-2 等學員
    expect(component.attendanceList().length).toBeGreaterThan(0);

    // 模擬觸發 onSessionChange 切換至 session-prev
    const mockEvent = {
      target: {
        value: 'session-prev'
      }
    } as unknown as Event;

    component.onSessionChange(mockEvent);
    fixture.detectChanges();

    expect(stateService.selectedSessionId()).toBe('session-prev');
    expect(component.session().id).toBe('session-prev');
  });

  it('切換課堂時應關閉開啟中的簽名彈窗', () => {
    component.activeStudentForSigning.set({
      student: {
        id: 'stu-1',
        name: '陳秀琴',
        phone: '0912-345-678',
        registeredAt: '2025-01-10'
      },
      remainingCount: 7,
      sessionId: 'session-upcoming'
    });
    expect(component.activeStudentForSigning()).toBeTruthy();

    const mockEvent = {
      target: {
        value: 'session-prev'
      }
    } as unknown as Event;

    component.onSessionChange(mockEvent);
    expect(component.activeStudentForSigning()).toBeNull();
  });

  describe('期班與堂次選單', () => {
    const el = (): HTMLElement => fixture.nativeElement as HTMLElement;

    const choose = (selectId: string, value: string): void => {
      const select = el().querySelector<HTMLSelectElement>(`#${selectId}`);
      if (!select) {
        fail(`找不到選單 #${selectId}`);
        return;
      }
      select.value = value;
      select.dispatchEvent(new Event('change'));
      fixture.detectChanges();
    };

    const sessionOptionValues = (): string[] =>
      Array.from(el().querySelectorAll<HTMLOptionElement>('#kiosk-session-select option')).map((o) => o.value);

    it('由期班選單切換期班時應更新選取期班與可選堂次，並關閉開啟中的簽名彈窗', () => {
      component.activeStudentForSigning.set({
        student: { id: 'stu-1', name: '陳秀琴', phone: '0912-345-678', registeredAt: '2025-01-10' },
        remainingCount: 7,
        sessionId: 'session-upcoming'
      });
      fixture.detectChanges();
      expect(el().querySelector('app-signature-pad')).not.toBeNull();

      choose('kiosk-course-select', 'course-2');

      expect(stateService.selectedCourseId()).toBe('course-2');
      expect(component.availableSessions().length).toBeGreaterThan(0);
      expect(component.availableSessions().every((s) => s.courseId === 'course-2')).toBeTrue();
      expect(sessionOptionValues()).toEqual(component.availableSessions().map((s) => s.id));
      expect(component.session().courseId).toBe('course-2');
      expect(component.activeStudentForSigning()).toBeNull();
      expect(el().querySelector('app-signature-pad')).toBeNull();
    });

    it('由堂次選單切換堂次時應更新當前堂次並連動名冊', () => {
      choose('kiosk-session-select', 'session-prev');

      expect(stateService.selectedSessionId()).toBe('session-prev');
      expect(component.session().id).toBe('session-prev');
      expect(el().querySelector('.hero-meta-bar')?.textContent).toContain(component.session().date);

      const renderedNames = Array.from(el().querySelectorAll('.student-card .student-name')).map((n) =>
        n.textContent?.trim()
      );
      expect(renderedNames.length).toBeGreaterThan(0);
      expect(renderedNames).toEqual(stateService.currentSessionAttendance().map((a) => a.student.name));
    });
  });
});

describe('KioskCheckinComponent (簽到須經伺服器確認)', () => {
  const api = 'http://localhost:8010/api/v1';
  const student = { id: 'stu-a', name: '測試學員甲', registeredAt: '2026-10-01' };
  const pack = (id: string, remainingCount: number) => ({
    id, studentId: 'stu-a', type: '5_class', totalCount: 5, remainingCount, purchaseDate: '2026-10-01',
    expiryDate: '2099-12-31', status: remainingCount > 0 ? 'active' : 'depleted'
  });
  const record = {
    id: 'att-a', sessionId: 'session-a', studentId: 'stu-a', studentName: '測試學員甲', status: 'registered', deductedCount: 0
  };
  let fixture: ComponentFixture<KioskCheckinComponent>;
  let httpMock: HttpTestingController;

  const host = (): HTMLElement => fixture.nativeElement as HTMLElement;
  const remainingText = (): string => host().querySelector('.card-bottom')!.textContent!.replace(/\s+/g, ' ').trim();
  const confirmButton = (): HTMLButtonElement => host().querySelector<HTMLButtonElement>('app-signature-pad .btn-confirm')!;

  const sign = (): TestRequest => {
    host().querySelector<HTMLButtonElement>('.btn-sign')!.click();
    fixture.detectChanges();
    fixture.debugElement.query(By.css('app-signature-pad')).triggerEventHandler('signed', 'data:image/png;base64,c3BlYw==');
    fixture.detectChanges();
    return httpMock.expectOne(`${api}/sessions/session-a/check-in`);
  };

  beforeEach(async () => {
    localStorage.clear();
    await TestBed.configureTestingModule({
      imports: [KioskCheckinComponent],
      providers: [provideHttpClient(), provideHttpClientTesting()]
    }).compileComponents();
    httpMock = TestBed.inject(HttpTestingController);
    TestBed.inject(AuthService).currentUser.set({ id: 'usr-kiosk', displayName: '測試老師', role: 'teacher', isLinked: true });
    fixture = TestBed.createComponent(KioskCheckinComponent);
    fixture.detectChanges();
    httpMock.expectOne(`${api}/courses`).flush([{
      id: 'course-a', title: '測試期班', description: '', totalSessions: 8, defaultVenueCost: 1000, defaultTeacherFee: 2500,
      defaultFeePerStudent: 600, minThreshold: 4, status: 'active'
    }]);
    httpMock.expectOne(`${api}/students`).flush([{ ...student, ticketPacks: [pack('pack-a', 3)] }]);
    httpMock.expectOne(`${api}/sessions`).flush([{
      id: 'session-a', courseId: 'course-a', date: '2026-10-03', dayOfWeek: '週六', startTime: '14:00', endTime: '15:30',
      title: '測試課堂', venueName: '測試教室', venueCost: 1000, feePerStudent: 600, maxCapacity: 10, minThreshold: 4, status: 'scheduled'
    }]);
    httpMock.expectOne(`${api}/courses/course-a/students`).flush([]);
    httpMock.expectOne(`${api}/courses/course-a/attendance`).flush([record]);
    fixture.detectChanges();
  });

  afterEach(() => {
    httpMock.verify();
    localStorage.clear();
  });

  for (const status of [400, 401, 500, 0]) {
    it(`簽到回應 ${status} 時顯示錯誤、保留簽名彈窗，不顯示成功且堂數不變`, () => {
      const req = sign();
      expect(confirmButton().disabled).toBeTrue();
      expect(host().querySelector('.toast-card')).toBeNull();

      if (status === 0) req.error(new ProgressEvent('error'));
      else req.flush({ detail: '測試錯誤' }, { status, statusText: 'Error' });
      fixture.detectChanges();

      expect(host().querySelector('app-signature-pad [role="alert"]')!.textContent!.trim()).not.toBe('');
      expect(host().textContent).not.toContain('簽到成功');
      expect(host().querySelector('.toast-card')).toBeNull();
      expect(host().querySelector('.badge-attended')).toBeNull();
      expect(remainingText()).toBe('剩餘 3 堂');
      expect(confirmButton().disabled).toBeFalse();
    });
  }

  it('伺服器接受後才顯示成功，並以回應之全部票卡取代現有票卡', () => {
    const req = sign();
    expect(remainingText()).toBe('剩餘 3 堂');

    req.flush({
      success: true, message: '簽到成功',
      record: {
        ...record, status: 'attended', deductedCount: 1,
        student: { ...student, ticketPacks: [pack('pack-a', 0), pack('pack-b', 4)] }
      }
    });
    httpMock.expectOne(`${api}/courses/course-a/students`).flush([]);
    httpMock.expectOne(`${api}/courses/course-a/attendance`).flush([{ ...record, status: 'attended', deductedCount: 1 }]);
    fixture.detectChanges();

    expect(host().querySelector('app-signature-pad')).toBeNull();
    expect(host().querySelector('.toast-card')!.textContent).toContain('測試學員甲 簽到成功！剩餘 4 堂。');
    expect(remainingText()).toBe('剩餘 4 堂');
    expect(host().querySelector('.badge-attended')).toBeTruthy();
  });
  it('離開頁面後簽到才失敗時，於下次進入頁面顯示', () => {
    const req = sign();
    fixture.destroy();
    req.flush({ detail: '測試錯誤' }, { status: 500, statusText: 'Error' });

    fixture = TestBed.createComponent(KioskCheckinComponent);
    fixture.detectChanges();
    expect(host().querySelector('app-dismissible-alert [role="alert"]')!.textContent)
      .toContain('【測試學員甲】簽到失敗：測試錯誤');
  });

});

describe('KioskCheckinComponent (畫面所示課堂即為簽到課堂)', () => {
  const api = 'http://localhost:8010/api/v1';
  const course = (id: string, title: string) => ({
    id, title, description: '', totalSessions: 8, defaultVenueCost: 1000, defaultTeacherFee: 2500,
    defaultFeePerStudent: 600, minThreshold: 4, status: 'active'
  });
  const classOf = (id: string, courseId: string, date: string, status = 'scheduled') => ({
    id, courseId, date, dayOfWeek: '週六', startTime: '14:00', endTime: '15:30', title: '測試課堂',
    venueName: `${id} 教室`, venueCost: 1000, feePerStudent: 600, maxCapacity: 10, minThreshold: 4, status
  });
  const courses = [
    course('course-a', '測試期班甲'), course('course-b', '測試期班乙'), course('course-empty', '測試無課堂期班')
  ];
  const students = [{
    id: 'stu-a', name: '測試學員甲', registeredAt: '2026-10-01',
    ticketPacks: [{
      id: 'pack-a', studentId: 'stu-a', type: '5_class', totalCount: 5, remainingCount: 3,
      purchaseDate: '2026-10-01', expiryDate: '2099-12-31', status: 'active'
    }]
  }];
  let classes: ReturnType<typeof classOf>[];
  let state: BalletStateService;
  let fixture: ComponentFixture<KioskCheckinComponent>;
  let httpMock: HttpTestingController;

  const host = (): HTMLElement => fixture.nativeElement as HTMLElement;

  const responseFor = (url: string): object[] => {
    const path = url.slice(api.length);
    if (path === '/courses') return courses;
    if (path === '/students') return students;
    if (path === '/sessions') return classes;
    const courseId = /^\/courses\/([^/]+)\/attendance$/.exec(path)?.[1];
    return classes.filter(c => c.courseId === courseId).map(c => ({
      id: `att-${c.id}`, sessionId: c.id, studentId: 'stu-a', studentName: '測試學員甲', status: 'registered', deductedCount: 0
    }));
  };

  /** 回應所有載入請求，含因前一批回應而發出者 */
  const answerLoads = (): void => {
    let requests = httpMock.match(r => r.method === 'GET');
    while (requests.length > 0) {
      for (const req of requests) {
        if (!req.cancelled) req.flush(responseFor(req.request.url));
      }
      requests = httpMock.match(r => r.method === 'GET');
    }
  };

  const render = (): void => {
    fixture = TestBed.createComponent(KioskCheckinComponent);
    fixture.detectChanges();
  };

  /** 沿用上次選取之期班與課堂，於資料載入完成後開啟頁面 */
  const openWith = (courseId: string, sessionId: string): void => {
    state.selectedCourseId.set(courseId);
    state.selectedSessionId.set(sessionId);
    TestBed.flushEffects();
    answerLoads();
    render();
  };

  const displayed = (selectId: string): { value: string; text: string } => {
    const select = host().querySelector<HTMLSelectElement>(`#${selectId}`)!;
    return { value: select.value, text: select.selectedOptions[0]?.textContent?.replace(/\s+/g, ' ').trim() ?? '' };
  };

  const choose = (selectId: string, value: string): void => {
    const select = host().querySelector<HTMLSelectElement>(`#${selectId}`)!;
    select.value = value;
    expect(select.value).withContext('選單須有此選項').toBe(value);
    select.dispatchEvent(new Event('change'));
    answerLoads();
    fixture.detectChanges();
  };

  const openSignature = (): void => {
    host().querySelector<HTMLButtonElement>('.btn-sign')!.click();
    fixture.detectChanges();
  };

  const submitSignature = (): void => {
    fixture.debugElement.query(By.css('app-signature-pad')).triggerEventHandler('signed', 'data:image/png;base64,c3BlYw==');
    fixture.detectChanges();
  };

  const expectShownAndPosted = (courseId: string, courseTitle: string, sessionId: string, date: string): void => {
    expect(displayed('kiosk-course-select')).toEqual({ value: courseId, text: courseTitle });
    expect(displayed('kiosk-session-select').value).toBe(sessionId);
    expect(displayed('kiosk-session-select').text).toContain(date);
    expect(host().textContent).not.toContain('請選擇課堂');
    expect(host().querySelector('.kiosk-empty-state')).toBeNull();
    expect(host().querySelector('.hero-meta-bar')!.textContent).toContain(date);
    expect(host().querySelector('.hero-meta-bar')!.textContent).toContain(`${sessionId} 教室`);

    openSignature();
    submitSignature();
    const req = httpMock.expectOne(r => r.method === 'POST');
    expect(req.request.url).toBe(`${api}/sessions/${sessionId}/check-in`);
    expect(req.request.body.studentId).toBe('stu-a');
  };

  const expectNothingToSign = (): void => {
    expect(displayed('kiosk-session-select')).toEqual({ value: '', text: '請選擇課堂' });
    expect(host().querySelector('.kiosk-empty-state')!.textContent).toContain('尚未選擇可簽到的課堂');
    expect(host().querySelector('.hero-meta-bar')).toBeNull();
    expect(host().querySelector('.roster-section')).toBeNull();
    expect(host().querySelector('.student-card')).toBeNull();
    expect(host().querySelector('.btn-sign')).toBeNull();
  };

  beforeEach(async () => {
    localStorage.clear();
    classes = [
      classOf('session-a1', 'course-a', '2026-10-03'),
      classOf('session-b1', 'course-b', '2026-10-10'),
      classOf('session-b2', 'course-b', '2026-10-17')
    ];
    await TestBed.configureTestingModule({
      imports: [KioskCheckinComponent],
      providers: [provideHttpClient(), provideHttpClientTesting()]
    }).compileComponents();
    httpMock = TestBed.inject(HttpTestingController);
    TestBed.inject(AuthService).currentUser.set({ id: 'usr-kiosk', displayName: '測試老師', role: 'teacher', isLinked: true });
    state = TestBed.inject(BalletStateService);
  });

  afterEach(() => {
    httpMock.verify();
    localStorage.clear();
  });

  it('沿用上次選取之第二個期班與課堂時，選單顯示該課堂且簽到送往該課堂', () => {
    openWith('course-b', 'session-b2');

    expectShownAndPosted('course-b', '測試期班乙', 'session-b2', '2026-10-17');
  });

  it('期班與課堂於畫面顯示後才載入時，選單仍顯示所選課堂且簽到送往該課堂', () => {
    state.selectedCourseId.set('course-b');
    state.selectedSessionId.set('session-b2');
    render();
    expect(host().querySelectorAll('#kiosk-course-select option').length).toBe(0);

    answerLoads();
    fixture.detectChanges();

    expectShownAndPosted('course-b', '測試期班乙', 'session-b2', '2026-10-17');
  });

  it('期班沒有課堂時顯示請選擇課堂與提示且無法簽到，改選有課堂之期班後恢復', () => {
    openWith('course-a', 'session-a1');
    choose('kiosk-course-select', 'course-empty');

    expect(displayed('kiosk-course-select')).toEqual({ value: 'course-empty', text: '測試無課堂期班' });
    expectNothingToSign();

    choose('kiosk-course-select', 'course-b');
    expectShownAndPosted('course-b', '測試期班乙', 'session-b1', '2026-10-10');
  });

  it('目前課堂已取消時顯示請選擇課堂與提示且無法簽到，選擇課堂後恢復', () => {
    classes[2] = classOf('session-b2', 'course-b', '2026-10-17', 'cancelled');
    openWith('course-b', 'session-b2');

    expect(displayed('kiosk-course-select')).toEqual({ value: 'course-b', text: '測試期班乙' });
    expectNothingToSign();

    choose('kiosk-session-select', 'session-b1');
    expectShownAndPosted('course-b', '測試期班乙', 'session-b1', '2026-10-10');
  });

  const changes: { name: string; shown: string; apply: () => void }[] = [
    { name: '目前課堂改為另一堂', shown: 'session-b1', apply: () => state.setSelectedSession('session-b1') },
    {
      name: '目前課堂被取消',
      shown: '',
      apply: () => state.sessions.update(list =>
        list.map(s => (s.id === 'session-b2' ? { ...s, status: 'cancelled' as const } : s)))
    }
  ];
  for (const change of changes) {
    it(`簽名視窗開啟時${change.name}，送出後不發出簽到並於視窗顯示錯誤`, () => {
      openWith('course-b', 'session-b2');
      openSignature();

      change.apply();
      answerLoads();
      fixture.detectChanges();
      submitSignature();

      httpMock.expectNone(r => r.method === 'POST');
      expect(host().querySelector('app-signature-pad [role="alert"]')!.textContent).toContain('本次簽名未送出');
      expect(host().querySelector('.toast-card')).toBeNull();
      expect(host().querySelector('.badge-attended')).toBeNull();
      expect(displayed('kiosk-session-select').value).toBe(change.shown);
    });
  }
});
