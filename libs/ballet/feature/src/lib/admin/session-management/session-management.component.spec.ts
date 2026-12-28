import { ComponentFixture, TestBed } from '@angular/core/testing';
import { SessionManagementComponent } from './session-management.component';
import { provideHttpClient } from '@angular/common/http';
import { HttpTestingController, provideHttpClientTesting } from '@angular/common/http/testing';
import { AuthService, BalletStateService, User } from '@libs/ballet/data-access';

const ADMIN_USER: User = { id: 'usr-admin', displayName: '管理員', role: 'admin', isLinked: true };
const TEACHER_USER: User = { id: 'usr-teacher', displayName: '授課老師', role: 'teacher', isLinked: true };

describe('SessionManagementComponent (期班課堂管理與學員名冊加入單元測試)', () => {
  let component: SessionManagementComponent;
  let fixture: ComponentFixture<SessionManagementComponent>;
  let stateService: BalletStateService;

  beforeEach(async () => {
    localStorage.clear();
    await TestBed.configureTestingModule({
      imports: [SessionManagementComponent],
      providers: [BalletStateService]
    }).compileComponents();

    stateService = TestBed.inject(BalletStateService);
    stateService.resetMockData();

    fixture = TestBed.createComponent(SessionManagementComponent);
    component = fixture.componentInstance;
    fixture.detectChanges();
  });

  afterEach(() => {
    localStorage.clear();
  });

  describe('1. 元件初始化與預設值 (Component Initialization & Defaults)', () => {
    it('應成功建立元件實例', () => {
      expect(component).toBeTruthy();
    });

    it('初始加入學員模式 enrollMode 應為 "existing"', () => {
      expect(component.enrollMode()).toBe('existing');
    });

    it('初始已選取的學員清單 selectedStudentIdsToEnroll 應為空陣列', () => {
      expect(component.selectedStudentIdsToEnroll()).toEqual([]);
    });
  });

  describe('1-1. 新增學員同步失敗提示 (Student Create Error Banner)', () => {
    const el = (): HTMLElement => fixture.nativeElement as HTMLElement;

    it('studentCreateError 為 null 時不應渲染 app-dismissible-alert', () => {
      expect(el().querySelector('app-dismissible-alert')).toBeNull();
    });

    it('studentCreateError 有值時應於頁面層級以 role="alert" 顯示訊息，且位於加入學員彈窗之外', () => {
      stateService.studentCreateError.set('新增學員【王小美】失敗：電話號碼或學員 ID 已存在');
      fixture.detectChanges();

      const alertEl = el().querySelector('app-dismissible-alert [role="alert"]');
      expect(alertEl).toBeTruthy();
      expect(alertEl!.textContent).toContain('新增學員【王小美】失敗：電話號碼或學員 ID 已存在');
      expect(alertEl!.closest('.modal-backdrop')).toBeNull();
    });

    it('點擊關閉按鈕應清除 studentCreateError 並移除提示', () => {
      stateService.studentCreateError.set('無法連線伺服器，學員【王小美】尚未同步');
      fixture.detectChanges();

      el().querySelector<HTMLButtonElement>('app-dismissible-alert button')!.click();
      fixture.detectChanges();

      expect(stateService.studentCreateError()).toBeNull();
      expect(el().querySelector('app-dismissible-alert')).toBeNull();
    });

    it('名冊載入失敗時以 role="alert" 顯示錯誤', () => {
      const host = fixture.nativeElement as HTMLElement;
      expect(host.querySelector('app-dismissible-alert')).toBeNull();

      stateService.rosterLoadError.set('名冊與課堂資料載入失敗，請稍後再試');
      fixture.detectChanges();

      expect(host.querySelector('app-dismissible-alert [role="alert"]')?.textContent).toContain('名冊與課堂資料載入失敗');

      stateService.rosterLoadError.set(null);
      stateService.unseenSaveError.set('【測試學員甲】簽到失敗：測試錯誤');
      fixture.detectChanges();

      expect(host.querySelector('app-dismissible-alert [role="alert"]')?.textContent).toContain('簽到失敗');
    });

    it('離開頁面時清除已顯示之 studentCreateError；離開後才抵達者於下次進入時顯示', () => {
      stateService.studentCreateError.set('新增學員【測試學員甲】失敗：伺服器發生錯誤');
      fixture.destroy();
      expect(stateService.studentCreateError()).toBeNull();

      stateService.studentCreateError.set('新增學員【測試學員乙】失敗：伺服器發生錯誤');
      fixture = TestBed.createComponent(SessionManagementComponent);
      fixture.detectChanges();
      expect(el().querySelector('app-dismissible-alert [role="alert"]')!.textContent).toContain('測試學員乙');
    });
  });

  describe('2. 既有學員多選核取清單操作 (Multi-select Checklist Operations)', () => {
    it('toggleStudentSelection 應在學員未選取時加入清單，已選取時自清單移除', () => {
      expect(component.selectedStudentIdsToEnroll()).toEqual([]);

      component.toggleStudentSelection('stu-10');
      expect(component.selectedStudentIdsToEnroll()).toEqual(['stu-10']);

      component.toggleStudentSelection('stu-9');
      expect(component.selectedStudentIdsToEnroll()).toEqual(['stu-10', 'stu-9']);

      component.toggleStudentSelection('stu-10');
      expect(component.selectedStudentIdsToEnroll()).toEqual(['stu-9']);

      component.toggleStudentSelection('stu-9');
      expect(component.selectedStudentIdsToEnroll()).toEqual([]);
    });

    it('selectAllAvailableStudents 應將目前 filteredAvailableStudents 的所有學員 ID 全部加入', () => {
      stateService.setSelectedCourse('course-2');
      fixture.detectChanges();

      const available = component.filteredAvailableStudents();
      expect(available.length).toBeGreaterThan(0);

      component.selectAllAvailableStudents();
      const selected = component.selectedStudentIdsToEnroll();

      expect(selected.length).toBe(available.length);
      available.forEach(student => {
        expect(selected).toContain(student.id);
      });
    });

    it('clearSelectedStudents 應清空所有已選取的學員 ID', () => {
      component.toggleStudentSelection('stu-1');
      component.toggleStudentSelection('stu-2');
      expect(component.selectedStudentIdsToEnroll().length).toBe(2);

      component.clearSelectedStudents();
      expect(component.selectedStudentIdsToEnroll()).toEqual([]);
    });
  });

  describe('3. 既有學員搜尋與過濾 (Existing Students Search Filtering)', () => {
    beforeEach(() => {
      stateService.setSelectedCourse('course-2');
      fixture.detectChanges();
    });

    it('filteredAvailableStudents 應正確依學員姓名進行不分大小寫過濾', () => {
      component.existingSearchQuery.set('陳秀琴');
      const filteredByName = component.filteredAvailableStudents();
      expect(filteredByName.length).toBe(1);
      expect(filteredByName[0].name).toBe('陳秀琴');

      component.existingSearchQuery.set('non-existent-student-name');
      expect(component.filteredAvailableStudents().length).toBe(0);
    });

    it('filteredAvailableStudents 應正確依電話號碼純數字進行模糊過濾', () => {
      component.existingSearchQuery.set('0912');
      const filteredByPhone = component.filteredAvailableStudents();
      expect(filteredByPhone.length).toBeGreaterThanOrEqual(1);
      expect(filteredByPhone.some(s => s.phone.includes('0912'))).toBeTrue();
    });

    it('當 existingSearchQuery 為空時應回傳全部可選取的學員', () => {
      component.existingSearchQuery.set('');
      const allAvailable = component.availableStudentsToEnroll();
      expect(component.filteredAvailableStudents().length).toBe(allAvailable.length);
    });
  });

  describe('4. 既有學員批次加入名冊提交 (Batch Enroll Existing Students Submission)', () => {
    it('若未選取任何學員，submitBatchEnrollStudents 應設定 enrollError 且不呼叫服務', () => {
      const enrollSpy = spyOn(stateService, 'enrollStudentsBatchInCourse');
      component.selectedStudentIdsToEnroll.set([]);

      component.submitBatchEnrollStudents();

      expect(component.enrollError()).toBe('請至少選取一位學員');
      expect(enrollSpy).not.toHaveBeenCalled();
    });

    it('若無當前期班課程與課堂，submitBatchEnrollStudents 應提示未指定期班課程', () => {
      stateService.courses.set([]);
      stateService.sessions.set([]);
      fixture.detectChanges();

      component.selectedStudentIdsToEnroll.set(['stu-1']);
      component.submitBatchEnrollStudents();

      expect(component.enrollError()).toBe('未指定期班課程');
    });

    it('選取有效學員時，應呼叫 state.enrollStudentsBatchInCourse 並關閉彈窗', () => {
      const enrollSpy = spyOn(stateService, 'enrollStudentsBatchInCourse').and.callThrough();
      component.openEnrollModal();
      component.selectedStudentIdsToEnroll.set(['stu-10']);

      component.submitBatchEnrollStudents();

      expect(enrollSpy).toHaveBeenCalledWith('course-1', ['stu-10']);
      expect(component.showEnrollModal()).toBeFalse();
    });
  });

  describe('5. 建立單筆新學員並加入名冊 (Quick Create & Enroll Submission)', () => {
    it('姓名為空時，submitQuickCreateAndEnroll 應設定 enrollError 且不呼叫 addStudent', () => {
      const addSpy = spyOn(stateService, 'addStudentAndEnroll');
      component.openEnrollModal();
      component.newQuickStudentName.set('');
      component.newQuickStudentPhone.set('0988111222');

      component.submitQuickCreateAndEnroll();

      expect(component.enrollError()).toBe('請輸入學員姓名');
      expect(addSpy).not.toHaveBeenCalled();
    });

    it('電話為空時，submitQuickCreateAndEnroll 應設定 enrollError 且不呼叫 addStudent', () => {
      const addSpy = spyOn(stateService, 'addStudentAndEnroll');
      component.openEnrollModal();
      component.newQuickStudentName.set('新同學');
      component.newQuickStudentPhone.set('');

      component.submitQuickCreateAndEnroll();

      expect(component.enrollError()).toBe('請輸入聯絡電話');
      expect(addSpy).not.toHaveBeenCalled();
    });

    it('電話已被既有學員使用時，應設定 enrollError 提示重複且不呼叫 addStudent', () => {
      const addSpy = spyOn(stateService, 'addStudentAndEnroll');
      component.openEnrollModal();
      component.newQuickStudentName.set('重名同學');
      component.newQuickStudentPhone.set('0912345678');

      component.submitQuickCreateAndEnroll();

      expect(component.enrollError()).toContain('已被學員【陳秀琴】使用');
      expect(addSpy).not.toHaveBeenCalled();
    });

    it('資料有效時，應呼叫 state.addStudentAndEnroll 並關閉彈窗', () => {
      const addSpy = spyOn(stateService, 'addStudentAndEnroll').and.callThrough();
      component.authService.currentUser.set(ADMIN_USER);

      component.openEnrollModal();
      component.newQuickStudentName.set('芭蕾新手');
      component.newQuickStudentPhone.set('0999888777');
      component.newQuickStudentNotes.set('腳踝曾扭傷');
      component.newQuickStudentPackType.set('trial');

      component.submitQuickCreateAndEnroll();

      expect(addSpy).toHaveBeenCalledWith({
        name: '芭蕾新手',
        phone: '0999888777',
        notes: '腳踝曾扭傷',
        initialPackType: 'trial'
      }, { courseId: 'course-1', sessionId: 'session-upcoming' });
      const createdStudent = stateService.students().find(s => s.phone === '0999888777');
      expect(createdStudent).toBeTruthy();
      expect(stateService.courseEnrollments().some(e => e.courseId === 'course-1' && e.studentId === createdStudent!.id)).toBeTrue();
      expect(component.showEnrollModal()).toBeFalse();
    });
  });

  describe('5-1. 初始票卡方案僅限管理員 (Initial Pack Admin-only)', () => {
    const packLabel = (): Element | undefined =>
      Array.from((fixture.nativeElement as HTMLElement).querySelectorAll('.modal-body .form-group label'))
        .find(l => l.textContent?.includes('初始票卡方案'));

    it('admin 切換至建立新學員時應渲染初始票卡方案 .form-group，預設 10_class', () => {
      component.authService.currentUser.set(ADMIN_USER);
      component.openEnrollModal();
      component.enrollMode.set('new');
      fixture.detectChanges();

      expect(packLabel()).toBeTruthy();
      expect((fixture.nativeElement as HTMLElement).querySelectorAll('.modal-body .form-group').length).toBe(4);
      expect(component.newQuickStudentPackType()).toBe('10_class');
    });

    it('teacher 切換至建立新學員時不渲染初始票卡方案 .form-group，其餘欄位保留', () => {
      component.authService.currentUser.set(TEACHER_USER);
      component.openEnrollModal();
      component.enrollMode.set('new');
      fixture.detectChanges();

      const host = fixture.nativeElement as HTMLElement;
      expect(packLabel()).toBeUndefined();
      expect(host.querySelector('.modal-body select')).toBeNull();
      expect(host.querySelectorAll('.modal-body .form-group').length).toBe(3);
      expect(component.newQuickStudentPackType()).toBe('none');
    });

    it('teacher 即使 newQuickStudentPackType 被設為 10_class，送出時仍帶 initialPackType: none 且不建立票卡', () => {
      component.authService.currentUser.set(TEACHER_USER);
      const addSpy = spyOn(stateService, 'addStudentAndEnroll').and.callThrough();

      component.openEnrollModal();
      component.newQuickStudentName.set('老師新增學員');
      component.newQuickStudentPhone.set('0955000111');
      component.newQuickStudentPackType.set('10_class');
      component.submitQuickCreateAndEnroll();

      expect(addSpy).toHaveBeenCalledWith(jasmine.objectContaining({
        name: '老師新增學員',
        phone: '0955000111',
        initialPackType: 'none'
      }), jasmine.anything());
      const created = stateService.students().find(s => s.phone === '0955000111')!;
      expect(created).toBeTruthy();
      expect(stateService.ticketPacks().some(p => p.studentId === created.id)).toBeFalse();
    });
  });

  describe('5-2. 加入學員彈窗不顯示票卡期效 (No Ticket Validity In Enroll Modal)', () => {
    const host = (): HTMLElement => fixture.nativeElement as HTMLElement;
    const cardOf = (name: string): HTMLElement =>
      Array.from(host().querySelectorAll<HTMLElement>('.student-select-card'))
        .find(card => card.querySelector('.student-name')?.textContent?.trim() === name)!;
    const metaText = (name: string): string =>
      cardOf(name).querySelector('.student-meta')!.textContent!.replace(/\s+/g, ' ').trim();

    beforeEach(() => {
      const nearExpiry = new Date(Date.now() + 3 * 24 * 60 * 60 * 1000).toISOString().slice(0, 10);
      stateService.students.set([
        ...stateService.students(),
        { id: 'stu-near', name: '近期票卡學員', phone: '0900-111-001', registeredAt: '2026-10-01' },
        { id: 'stu-past', name: '舊票卡學員', phone: '0900-111-002', registeredAt: '2020-01-01' },
        { id: 'stu-none', name: '無票卡學員', phone: '0900-111-003', registeredAt: '2026-10-01' }
      ]);
      stateService.ticketPacks.set([
        ...stateService.ticketPacks(),
        { id: 'pack-near', studentId: 'stu-near', type: '5_class', totalCount: 5, remainingCount: 2, purchaseDate: '2026-10-01', expiryDate: nearExpiry, status: 'active' },
        { id: 'pack-past', studentId: 'stu-past', type: '5_class', totalCount: 5, remainingCount: 3, purchaseDate: '2020-01-01', expiryDate: '2020-03-01', status: 'expired' }
      ]);
      component.authService.currentUser.set(ADMIN_USER);
      component.openEnrollModal();
      component.enrollMode.set('existing');
      fixture.detectChanges();
    });

    it('有剩餘堂數的學員只顯示剩餘堂數，不出現「即將到期」或其他徽章', () => {
      const modal = host().querySelector('.modal-body')!;

      expect(modal.textContent).not.toContain('即將到期');
      expect(modal.textContent).not.toContain('到期');
      expect(modal.textContent).not.toContain('過期');
      expect(metaText('近期票卡學員')).toBe('剩餘 2 堂');
      expect(cardOf('近期票卡學員').querySelector('.student-meta .badge')).toBeNull();
      expect(metaText('舊票卡學員')).toBe('剩餘 3 堂');
      expect(cardOf('舊票卡學員').querySelector('.student-meta .badge')).toBeNull();
    });

    it('沒有剩餘堂數的學員仍顯示「無剩餘堂數」徽章', () => {
      expect(metaText('無票卡學員')).toBe('剩餘 0 堂 無剩餘堂數');
      expect(cardOf('無票卡學員').querySelectorAll('.student-meta .badge').length).toBe(1);
    });

    it('每張學員卡的 .student-meta 皆有剩餘堂數文字，徽章皆有文字', () => {
      const metas = Array.from(host().querySelectorAll('.student-select-card .student-meta'));
      const badges = Array.from(host().querySelectorAll('.student-select-card .student-meta .badge'));

      expect(metas.length).toBe(component.filteredAvailableStudents().length);
      expect(metas.every(m => m.querySelector('.ticket-balance')!.textContent!.includes('剩餘'))).toBeTrue();
      expect(badges.every(b => b.textContent!.trim() === '無剩餘堂數')).toBeTrue();
    });

    it('建立新學員的初始票卡方案選項不含天數與效期', () => {
      component.enrollMode.set('new');
      fixture.detectChanges();

      const options = Array.from(host().querySelectorAll<HTMLOptionElement>('.modal-body select option'));
      expect(options.map(o => o.textContent!.trim())).toEqual([
        '單堂體驗課優惠方案（1 堂 / NT$ 400）',
        '10 堂票卡方案 ($6,000)',
        '5 堂票卡方案 ($3,000)',
        '暫不購買票卡 (0 堂)'
      ]);
      expect(host().querySelector('.modal-body')!.textContent).not.toContain('效期');
      expect(host().querySelector('.modal-body')!.textContent).not.toContain('14 天');
    });
  });

  describe('6. 彈窗重設行為 (Modal Reset Behavior)', () => {
    it('openEnrollModal 應重設選取清單、搜尋字串與錯誤訊息，並開啟彈窗', () => {
      component.selectedStudentIdsToEnroll.set(['stu-1', 'stu-2']);
      component.existingSearchQuery.set('關鍵字');
      component.enrollError.set('舊錯誤');

      component.openEnrollModal();

      expect(component.showEnrollModal()).toBeTrue();
      expect(component.selectedStudentIdsToEnroll()).toEqual([]);
      expect(component.existingSearchQuery()).toBe('');
      expect(component.enrollError()).toBeNull();
    });

    it('closeEnrollModal 應關閉彈窗並清空暫存選取狀態與錯誤', () => {
      component.openEnrollModal();
      component.selectedStudentIdsToEnroll.set(['stu-1']);
      component.existingSearchQuery.set('搜尋');
      component.enrollError.set('錯誤');

      component.closeEnrollModal();

      expect(component.showEnrollModal()).toBeFalse();
      expect(component.selectedStudentIdsToEnroll()).toEqual([]);
      expect(component.existingSearchQuery()).toBe('');
      expect(component.enrollError()).toBeNull();
    });

    it('openEnrollModal 當無期班亦無課堂時應跳出提示警告並不開啟彈窗', () => {
      stateService.courses.set([]);
      stateService.sessions.set([]);
      fixture.detectChanges();

      const alertSpy = spyOn(window, 'alert');
      component.openEnrollModal();

      expect(alertSpy).toHaveBeenCalledWith('請先選擇期班或排定課堂，再為名冊加入學員。');
      expect(component.showEnrollModal()).toBeFalse();
    });
  });

  describe('7. 刪除課堂彈窗與操作 (Delete Session Modal & Operations)', () => {
    it('openDeleteSessionModal() 未帶參數時，應預設將目前選定的 session 設為 sessionToDelete 並開啟彈窗', () => {
      const current = component.session();
      expect(current).toBeTruthy();

      component.openDeleteSessionModal();

      expect(component.showDeleteSessionModal()).toBeTrue();
      expect(component.sessionToDelete()).toEqual(current);
    });

    it('openDeleteSessionModal() 帶入指定 session 時，應將該 session 設為 sessionToDelete 並開啟彈窗', () => {
      const all = stateService.sessions();
      const specificSession = all[1];
      expect(specificSession).toBeTruthy();

      component.openDeleteSessionModal(specificSession);

      expect(component.showDeleteSessionModal()).toBeTrue();
      expect(component.sessionToDelete()).toEqual(specificSession);
    });

    it('openDeleteSessionModal() 當無任何課堂且未傳參數時，不應開啟彈窗', () => {
      stateService.sessions.set([]);
      fixture.detectChanges();

      component.openDeleteSessionModal();

      expect(component.showDeleteSessionModal()).toBeFalse();
      expect(component.sessionToDelete()).toBeNull();
    });

    it('closeDeleteSessionModal() 應關閉彈窗並將 sessionToDelete 清空為 null', () => {
      component.openDeleteSessionModal();
      expect(component.showDeleteSessionModal()).toBeTrue();
      expect(component.sessionToDelete()).toBeTruthy();

      component.closeDeleteSessionModal();

      expect(component.showDeleteSessionModal()).toBeFalse();
      expect(component.sessionToDelete()).toBeNull();
    });

    it('confirmDeleteSession() 應呼叫 state.deleteSession 刪除指定課堂並關閉彈窗', () => {
      const deleteSpy = spyOn(stateService, 'deleteSession').and.callThrough();
      const current = component.session();
      expect(current).toBeTruthy();

      component.openDeleteSessionModal();
      component.confirmDeleteSession();

      expect(deleteSpy).toHaveBeenCalledWith(current!.id);
      expect(component.showDeleteSessionModal()).toBeFalse();
      expect(component.sessionToDelete()).toBeNull();
    });

    it('confirmDeleteSession() 當無 target 課堂時應直接返回不進行任何操作', () => {
      const deleteSpy = spyOn(stateService, 'deleteSession').and.callThrough();
      stateService.sessions.set([]);
      fixture.detectChanges();

      component.confirmDeleteSession();

      expect(deleteSpy).not.toHaveBeenCalled();
      expect(component.showDeleteSessionModal()).toBeFalse();
    });
  });

  describe('8. 出勤名冊凍結學員姓名欄 (Sticky Name Column)', () => {
    it('學員姓名表頭與姓名儲存格應為 position: sticky、固定於左側且背景不透明', () => {
      fixture.detectChanges();
      const el = fixture.nativeElement as HTMLElement;
      expect(component.attendanceList().length).toBeGreaterThan(0);

      const nameHeader = el.querySelector('.data-table thead th:first-child') as HTMLElement;
      const nameCell = el.querySelector('.data-table tbody td.col-name') as HTMLElement;
      expect(nameHeader.textContent).toContain('學員姓名');
      expect(getComputedStyle(nameHeader).position).toBe('sticky');
      expect(getComputedStyle(nameHeader).left).toBe('0px');
      expect(getComputedStyle(nameCell).position).toBe('sticky');
      expect(getComputedStyle(nameCell).left).toBe('0px');
      expect(getComputedStyle(nameCell).backgroundColor).toBe('rgb(255, 255, 255)');
    });
  });

  describe('9. 兩層式版面 (Course / Session Scope Layout)', () => {
    it('admin 期班區塊應含期班選單、期班操作與全期營運統計；課堂區塊應含課堂選單、課堂操作、單堂防虧損監控與出席名冊', () => {
      component.authService.currentUser.set(ADMIN_USER);
      fixture.detectChanges();

      const host = fixture.nativeElement as HTMLElement;
      const courseScope = host.querySelector('.scope-course') as HTMLElement;
      const sessionScope = host.querySelector('.scope-session') as HTMLElement;
      expect(courseScope).toBeTruthy();
      expect(sessionScope).toBeTruthy();
      expect(host.querySelector('.admin-header select')).toBeNull();

      ['#courseSelect', '.btn-create-course', '.btn-delete-course', '.course-financial-card']
        .forEach(selector => expect(courseScope.querySelector(selector)).withContext(selector).toBeTruthy());
      expect(courseScope.querySelector('#sessionSelect')).toBeNull();

      ['#sessionSelect', '.btn-create-session', '.btn-delete-session', '.session-status-tag', '.financial-guard-card', '.admin-table-card']
        .forEach(selector => expect(sessionScope.querySelector(selector)).withContext(selector).toBeTruthy());
      expect(sessionScope.querySelector('.course-financial-card')).toBeNull();
    });

    it('teacher 期班區塊僅含期班選單，課堂區塊應含課堂選單與教師出勤概況卡且無課堂操作按鈕', () => {
      component.authService.currentUser.set(TEACHER_USER);
      fixture.detectChanges();

      const host = fixture.nativeElement as HTMLElement;
      const courseScope = host.querySelector('.scope-course') as HTMLElement;
      const sessionScope = host.querySelector('.scope-session') as HTMLElement;

      expect(courseScope.querySelector('#courseSelect')).toBeTruthy();
      ['.btn-create-course', '.btn-delete-course', '.course-financial-card']
        .forEach(selector => expect(courseScope.querySelector(selector)).withContext(selector).toBeNull());

      expect(sessionScope.querySelector('#sessionSelect')).toBeTruthy();
      const teacherCard = sessionScope.querySelector('.course-financial-card') as HTMLElement;
      expect(teacherCard).toBeTruthy();
      expect(teacherCard.textContent).toContain('TEACHER OVERVIEW');
      ['.btn-create-session', '.btn-delete-session']
        .forEach(selector => expect(sessionScope.querySelector(selector)).withContext(selector).toBeNull());
    });

    it('admin 期班與課堂的建立／刪除按鈕應各自收在所屬區塊的 scope-actions-row 內，選單仍留在原區塊', () => {
      component.authService.currentUser.set(ADMIN_USER);
      fixture.detectChanges();

      const host = fixture.nativeElement as HTMLElement;
      const courseRows = host.querySelectorAll<HTMLElement>('.scope-course .scope-actions-row');
      const sessionRows = host.querySelectorAll<HTMLElement>('.scope-session .scope-actions-row');
      expect(courseRows.length).toBe(1);
      expect(sessionRows.length).toBe(1);

      ['.btn-create-course', '.btn-delete-course']
        .forEach(selector => expect(courseRows[0].querySelector(selector)).withContext(selector).toBeTruthy());
      ['.btn-create-session', '.btn-delete-session']
        .forEach(selector => expect(sessionRows[0].querySelector(selector)).withContext(selector).toBeTruthy());

      expect(host.querySelector('.scope-course #courseSelect')).toBeTruthy();
      expect(host.querySelector('.scope-session #sessionSelect')).toBeTruthy();
      expect(host.querySelector('.scope-actions-row select')).toBeNull();
    });

    it('teacher 不渲染 scope-actions-row，不留空的按鈕列容器，期班與課堂選單仍在原區塊', () => {
      component.authService.currentUser.set(TEACHER_USER);
      fixture.detectChanges();

      const host = fixture.nativeElement as HTMLElement;
      expect(host.querySelector('.scope-actions-row')).toBeNull();
      expect(host.querySelector('.scope-course #courseSelect')).toBeTruthy();
      expect(host.querySelector('.scope-session #sessionSelect')).toBeTruthy();
    });

    it('admin 財務看板顯示目標師資收入、場租打平與達標人數，結餘標示為師資收入', () => {
      component.authService.currentUser.set(ADMIN_USER);
      fixture.detectChanges();

      const host = fixture.nativeElement as HTMLElement;
      const guardText = (host.querySelector('.financial-guard-card') as HTMLElement).textContent ?? '';
      expect(guardText).toContain('目標師資收入 $2500');
      expect(guardText).toContain('場租打平 2 人');
      expect(guardText).toContain('達標 6 人');
      expect(guardText).toContain('已達目標師資收入');

      const courseText = (host.querySelector('.scope-course .course-financial-card') as HTMLElement).textContent ?? '';
      expect(courseText).toContain('目標師資收入 $7500');
      expect(courseText).toContain('全期累積淨結餘（師資收入）');
    });

    it('netProfitNote 依結餘與目標師資收入顯示達標、尚差或倒貼場租', () => {
      const setVenueCost = (venueCost: number) => stateService.sessions.update(list =>
        list.map(s => s.id === 'session-upcoming' ? { ...s, venueCost } : s));

      expect(component.netProfitNote()).toBe('已達目標師資收入');

      setVenueCost(4000); // 5400 − 4000 = 1400
      expect(component.netProfitNote()).toBe('距目標尚差 $1100');

      setVenueCost(6000); // 5400 − 6000 = −600
      expect(component.netProfitNote()).toBe('倒貼場租 $600');
    });

    it('teacher 不渲染單堂財務監控，教師概況卡不含成本、結餘與金額', () => {
      component.authService.currentUser.set(TEACHER_USER);
      fixture.detectChanges();

      const host = fixture.nativeElement as HTMLElement;
      expect(host.querySelector('.financial-guard-card')).toBeNull();
      expect(host.textContent).not.toContain('預估淨結餘');

      const teacherCard = host.querySelector('.course-financial-card') as HTMLElement;
      expect(teacherCard).toBeTruthy();
      const text = teacherCard.textContent ?? '';
      expect(text).not.toContain('全期總營運成本');
      expect(text).not.toContain('全期累積淨');
      expect(text).not.toMatch(/\$\s*\d/);
    });
  });

  describe('10. 出勤名冊手動操作欄 (Action Column Cell Layout)', () => {
    it('手機寬度下手動操作儲存格應位於同列姓名下方並自表格左緣起算，操作群組落在捲動區可視範圍內，選單與移出按鈕由內層 action-group 以 flex 排列', () => {
      fixture.detectChanges();
      const el = fixture.nativeElement as HTMLElement;
      expect(component.attendanceList().length).toBeGreaterThan(0);

      const actionCell = el.querySelector('.data-table tbody td.col-action') as HTMLElement;
      expect(actionCell).toBeTruthy();
      expect(window.innerWidth).withContext('以下版面斷言描述 767px 以下的手機版面').toBeLessThanOrEqual(767);

      const wrapper = actionCell.closest('.table-responsive') as HTMLElement;
      const table = actionCell.closest('.data-table') as HTMLElement;
      const nameCell = (actionCell.closest('tr') as HTMLElement).querySelector('td.col-name') as HTMLElement;
      wrapper.scrollLeft = 0;

      const cellRect = actionCell.getBoundingClientRect();
      expect(cellRect.top).toBeGreaterThanOrEqual(nameCell.getBoundingClientRect().bottom - 1);
      expect(Math.abs(cellRect.left - table.getBoundingClientRect().left)).toBeLessThanOrEqual(1);

      const actionGroup = actionCell.querySelector('.action-group') as HTMLElement;
      expect(actionGroup).toBeTruthy();
      expect(getComputedStyle(actionGroup).display).toBe('flex');
      expect(actionGroup.querySelector('.action-select')).toBeTruthy();
      expect(actionGroup.querySelector('.btn-remove-session')).toBeTruthy();

      const wrapperRect = wrapper.getBoundingClientRect();
      const groupRect = actionGroup.getBoundingClientRect();
      expect(groupRect.left).toBeGreaterThanOrEqual(wrapperRect.left - 1);
      expect(groupRect.right).toBeLessThanOrEqual(wrapperRect.right + 1);
    });
  });
});

describe('SessionManagementComponent (儲存須經伺服器確認)', () => {
  const api = 'http://localhost:8010/api/v1';
  const pack = (remainingCount: number) => ({
    id: 'pack-a', studentId: 'stu-a', type: '5_class', totalCount: 5, remainingCount, purchaseDate: '2026-10-01',
    expiryDate: '2099-12-31', status: 'active'
  });
  const roster = (remainingCount: number) => [
    { id: 'stu-a', name: '測試學員甲', registeredAt: '2026-10-01', ticketPacks: [pack(remainingCount)] },
    { id: 'stu-b', name: '測試學員乙', registeredAt: '2026-10-01', ticketPacks: [] }
  ];
  const session = (id: string, date: string) => ({
    id, courseId: 'course-a', date, dayOfWeek: '週六', startTime: '14:00', endTime: '15:30', title: '測試課堂',
    venueName: '測試教室', venueCost: 1000, feePerStudent: 600, maxCapacity: 10, minThreshold: 4, status: 'scheduled'
  });
  let fixture: ComponentFixture<SessionManagementComponent>;
  let component: SessionManagementComponent;
  let state: BalletStateService;
  let httpMock: HttpTestingController;

  const host = (): HTMLElement => fixture.nativeElement as HTMLElement;
  const alertText = (): string => host().querySelector('.modal-card [role="alert"]')?.textContent?.trim() ?? '';
  const press = (selector: string): void => {
    fixture.detectChanges();
    host().querySelector<HTMLButtonElement>(selector)!.click();
    fixture.detectChanges();
  };
  const openBatch = (): void => {
    component.openEnrollModal();
    component.selectedStudentIdsToEnroll.set(['stu-b']);
  };
  const openQuickCreate = (): void => {
    component.openEnrollModal();
    component.enrollMode.set('new');
    component.newQuickStudentName.set('測試學員丙');
    component.newQuickStudentPhone.set('0900-000-103');
  };

  beforeEach(async () => {
    localStorage.clear();
    await TestBed.configureTestingModule({
      imports: [SessionManagementComponent],
      providers: [provideHttpClient(), provideHttpClientTesting()]
    }).compileComponents();
    httpMock = TestBed.inject(HttpTestingController);
    state = TestBed.inject(BalletStateService);
    TestBed.inject(AuthService).currentUser.set(ADMIN_USER);
    fixture = TestBed.createComponent(SessionManagementComponent);
    component = fixture.componentInstance;
    fixture.detectChanges();
    httpMock.expectOne(`${api}/courses`).flush([{
      id: 'course-a', title: '測試期班', description: '', totalSessions: 8, defaultVenueCost: 1000, defaultTeacherFee: 2500,
      defaultFeePerStudent: 600, minThreshold: 4, status: 'active'
    }]);
    httpMock.expectOne(`${api}/students`).flush(roster(3));
    httpMock.expectOne(`${api}/sessions`).flush([session('session-a', '2026-10-03'), session('session-b', '2026-10-10')]);
    httpMock.expectOne(`${api}/courses/course-a/students`).flush([
      { id: 'enr-a', courseId: 'course-a', studentId: 'stu-a', enrolledAt: '2026-10-01', status: 'active' }
    ]);
    httpMock.expectOne(`${api}/courses/course-a/attendance`).flush([]);
    fixture.detectChanges();
  });

  afterEach(() => {
    httpMock.verify();
    localStorage.clear();
  });

  const saves = [
    { name: '批次加入名冊', open: openBatch, button: '.modal-enroll .btn-primary',
      url: `${api}/courses/course-a/students/batch`, count: () => state.courseEnrollments().length },
    { name: '建立學員並加入名冊', open: openQuickCreate, button: '.modal-enroll .btn-primary',
      url: `${api}/students`, count: () => state.students().length },
    { name: '刪除課堂', open: () => component.openDeleteSessionModal(), button: '.modal-delete-session .btn-danger-confirm',
      url: `${api}/sessions/session-a`, count: () => state.sessions().length },
    { name: '刪除期班', open: () => component.openDeleteCourseModal(), button: '.modal-delete-course .btn-danger-confirm',
      url: `${api}/courses/course-a`, count: () => state.courses().length }
  ];
  for (const save of saves) {
    for (const status of [400, 401, 500, 0]) {
      it(`${save.name}回應 ${status} 時顯示錯誤、保留彈窗且資料不變`, () => {
        const before = save.count();
        save.open();
        press(save.button);
        const req = httpMock.expectOne(save.url);
        expect(host().querySelector<HTMLButtonElement>(save.button)!.disabled).toBeTrue();
        expect(save.count()).toBe(before);

        if (status === 0) req.error(new ProgressEvent('error'));
        else req.flush({ detail: '測試錯誤' }, { status, statusText: 'Error' });
        fixture.detectChanges();

        expect(alertText()).not.toBe('');
        expect(alertText()).not.toMatch(/^已|已建立|已加入|已刪除/);
        expect(save.count()).toBe(before);
        expect(state.getTotalRemainingCount('stu-a')).toBe(3);
        expect(host().querySelector<HTMLButtonElement>(save.button)!.disabled).toBeFalse();
      });
    }
  }

  it('批次加入有學員被略過時以姓名顯示', () => {
    openBatch();
    press('.modal-enroll .btn-primary');
    httpMock.expectOne(`${api}/courses/course-a/students/batch`).flush({
      courseId: 'course-a', enrolledCount: 0, existingCount: 0, enrollments: [], skippedStudentIds: ['stu-b']
    });
    fixture.detectChanges();
    expect(alertText()).toContain('測試學員乙');
  });

  it('建立學員後票卡儲值失敗時仍加入名冊，並指出失敗步驟', () => {
    openQuickCreate();
    press('.modal-enroll .btn-primary');
    const create = httpMock.expectOne(`${api}/students`);
    httpMock.expectNone(`${api}/ticket-packs`);
    create.flush(create.request.body);
    httpMock.expectOne(`${api}/ticket-packs`).flush({ detail: '測試錯誤' }, { status: 500, statusText: 'Error' });
    const studentId = (create.request.body as { id: string }).id;
    httpMock.expectOne(`${api}/courses/course-a/students`).flush({
      id: 'enr-c', courseId: 'course-a', studentId, enrolledAt: '2026-10-01', status: 'active'
    });
    fixture.detectChanges();

    expect(alertText()).toContain('學員【測試學員丙】已建立；票卡儲值失敗：測試錯誤');
    expect(state.courseEnrollments().some(e => e.studentId === studentId)).toBeTrue();
    expect(state.ticketPacks().some(p => p.studentId === studentId)).toBeFalse();
  });

  for (const target of [
    { name: '課堂', open: () => component.openDeleteSessionModal(), button: '.modal-delete-session .btn-danger-confirm', url: `${api}/sessions/session-a` },
    { name: '期班', open: () => component.openDeleteCourseModal(), button: '.modal-delete-course .btn-danger-confirm', url: `${api}/courses/course-a` }
  ]) {
    it(`刪除${target.name}成功後關閉彈窗，並重新載入退還後之餘額`, () => {
      target.open();
      press(target.button);
      httpMock.expectOne(target.url).flush({ success: true, message: '已刪除', refundedCount: 1 });
      httpMock.expectOne(`${api}/students`).flush(roster(4));
      fixture.detectChanges();

      expect(host().querySelector('.modal-card')).toBeNull();
      expect(state.sessions().some(s => s.id === 'session-a')).toBeFalse();
      expect(state.getTotalRemainingCount('stu-a')).toBe(4);
    });
  }
});
