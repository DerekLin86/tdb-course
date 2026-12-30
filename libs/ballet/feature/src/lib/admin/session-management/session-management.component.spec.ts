import { ComponentFixture, TestBed } from '@angular/core/testing';
import { SessionManagementComponent } from './session-management.component';
import { provideHttpClient } from '@angular/common/http';
import { HttpTestingController, TestRequest, provideHttpClientTesting } from '@angular/common/http/testing';
import { Subject, of } from 'rxjs';
import { AttendanceStatus, AuthService, BalletStateService, SaveResult, User } from '@libs/ballet/data-access';

const ADMIN_USER: User = { id: 'usr-admin', displayName: '管理員', role: 'admin', isLinked: true };
const TEACHER_USER: User = { id: 'usr-teacher', displayName: '授課老師', role: 'teacher', isLinked: true };

/** 固定「現在」，以判斷課堂是否已結束；每次讀取遞增 1 毫秒，使以時間產生之編號不重複 */
function setClock(iso: string): void {
  let now = Date.parse(iso);
  const tick = (): number => now++;
  if (jasmine.isSpy(Date.now)) (Date.now as jasmine.Spy).and.callFake(tick);
  else spyOn(Date, 'now').and.callFake(tick);
}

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
      // 課堂結束前；無票卡時以課堂學費 600 預估
      setClock('2026-09-19T12:00:00+08:00');
      stateService.resetMockData();
      stateService.ticketPacks.set([]);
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
      // 課堂結束前；無票卡時以課堂學費 600 預估
      setClock('2026-09-19T12:00:00+08:00');
      stateService.resetMockData();
      stateService.ticketPacks.set([]);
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

/** 寬高比大於縮圖上限之簽名圖，使縮圖以最大寬度 65px 呈現 */
const SIGNATURE = `data:image/svg+xml,${encodeURIComponent('<svg xmlns="http://www.w3.org/2000/svg" width="650" height="200"/>')}`;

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
  const registered = (sessionId: string, studentId: string, studentName: string) => ({
    id: `att-${sessionId}-${studentId}`, sessionId, studentId, studentName, status: 'registered' as const, deductedCount: 0
  });
  const course = (id: string, title: string) => ({
    id, title, description: '', totalSessions: 8, defaultVenueCost: 1000, defaultTeacherFee: 2500,
    defaultFeePerStudent: 600, minThreshold: 4, status: 'active'
  });
  const flushLoad = (
    courses = [course('course-a', '測試期班')],
    sessions = [session('session-a', '2026-10-03'), session('session-b', '2026-10-10')]
  ): void => {
    httpMock.expectOne(`${api}/courses`).flush(courses);
    httpMock.expectOne(`${api}/students`).flush(roster(3));
    httpMock.expectOne(`${api}/sessions`).flush(sessions);
    for (const { id } of courses) {
      httpMock.expectOne(`${api}/courses/${id}/students`).flush(id === 'course-a'
        ? [{ id: 'enr-a', courseId: 'course-a', studentId: 'stu-a', enrolledAt: '2026-10-01', status: 'active' }]
        : []);
    }
    httpMock.expectOne(`${api}/courses/course-a/attendance`).flush(sessions.map(s => registered(s.id, 'stu-a', '測試學員甲')));
    fixture.detectChanges();
  };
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
    // session-a 與 session-b 皆尚未結束
    setClock('2026-10-01T00:00:00+08:00');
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
    flushLoad();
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
    flushCourseData();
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
    flushCourseData([registered('session-a', studentId, '測試學員丙')], ['stu-a', studentId]);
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
      // 刪除期班後已無課堂，不載入出勤
      if (target.name === '課堂') flushCourseData();
      fixture.detectChanges();

      expect(host().querySelector('.modal-card')).toBeNull();
      expect(state.sessions().some(s => s.id === 'session-a')).toBeFalse();
      expect(state.getTotalRemainingCount('stu-a')).toBe(4);
    });
  }

  const query = <T extends HTMLElement>(selector: string): T => host().querySelector<T>(selector)!;
  const pageErrors = (): string[] =>
    Array.from(host().querySelectorAll('app-dismissible-alert [role="alert"]')).map(el => el.textContent!.trim());
  /** ngModel 於微任務中寫入 DOM，須等候後再斷言 */
  const settle = async (): Promise<void> => {
    fixture.detectChanges();
    await new Promise(resolve => setTimeout(resolve));
    fixture.detectChanges();
  };
  const reject = async (req: TestRequest, status: number): Promise<void> => {
    if (status === 0) req.error(new ProgressEvent('error'));
    else req.flush({ detail: '測試錯誤' }, { status, statusText: 'Error' });
    await settle();
  };
  const flushCourseData = (records: object[] = [], enrolledIds = ['stu-a']): void => {
    httpMock.expectOne(`${api}/courses/course-a/attendance`).flush(records);
    httpMock.expectOne(`${api}/courses/course-a/students`).flush(enrolledIds.map(studentId => ({
      id: `enr-${studentId}`, courseId: 'course-a', studentId, enrolledAt: '2026-10-01', status: 'active'
    })));
  };

  describe('建立期班與排定課堂', () => {
    const submit = '.session-form-card .btn-submit';
    const cancel = '.session-form-card .btn-cancel';
    const coursesUrl = `${api}/courses`;
    const batchUrl = `${api}/sessions/batch`;
    const formError = (): string => query('.session-form-card [role="alert"]')?.textContent?.trim() ?? '';
    const type = (selector: string, value: string): void => {
      const input = query<HTMLInputElement>(selector);
      input.value = value;
      input.dispatchEvent(new Event('input'));
      fixture.detectChanges();
    };
    const openCourseForm = async (): Promise<void> => {
      press('.btn-create-course');
      await settle();
      type('#newCourseTitle', '測試新期班');
    };
    const openClassForm = async (dates = ['2026-11-07', '2026-11-14']): Promise<void> => {
      press('.btn-create-session');
      component.onSelectedDatesChange(dates);
      await settle();
      type('#newSessionVenue', '測試教室二');
    };
    const send = (url: string): TestRequest => {
      press(submit);
      return httpMock.expectOne(url);
    };
    const sentIds = (req: TestRequest): string[] => req.request.body.sessions.map((s: { id: string }) => s.id);
    let alertSpy: jasmine.Spy;

    beforeEach(() => {
      alertSpy = spyOn(window, 'alert');
    });

    const forms = [
      { name: '建立期班', open: openCourseForm, url: coursesUrl, field: '#newCourseTitle', value: '測試新期班',
        locks: false, count: () => state.courses().length },
      { name: '排定課堂', open: openClassForm, url: batchUrl, field: '#newSessionVenue', value: '測試教室二',
        locks: true, count: () => state.sessions().length }
    ];
    for (const form of forms) {
      for (const status of [400, 500, 0]) {
        it(`${form.name}送出中不可關閉或重送；回應 ${status} 時保留表單內容，${status === 0 ? '關閉後重新載入' : '關閉後不重新載入'}`, async () => {
          const before = form.count();
          await form.open();
          const req = send(form.url);

          for (const selector of [submit, cancel, '.session-form-card .close-btn']) {
            expect(query<HTMLButtonElement>(selector).disabled).withContext(selector).toBeTrue();
          }
          expect(query('.form-card-body').matches(':disabled')).toBeTrue();
          press(submit);
          press('.modal-backdrop');
          document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
          fixture.detectChanges();
          expect(query('.session-form-card')).not.toBeNull();
          expect(form.count()).toBe(before);

          await reject(req, status);
          expect(formError()).not.toBe('');
          expect(alertSpy).not.toHaveBeenCalled();
          expect(form.count()).toBe(before);
          expect(query<HTMLInputElement>(form.field).value).toBe(form.value);
          expect(query(form.field).matches(':disabled')).toBe(form.locks && status === 0);
          expect(query<HTMLButtonElement>(submit).disabled).toBeFalse();

          press(cancel);
          expect(query('.session-form-card')).toBeNull();
          if (status === 0) flushLoad();
          httpMock.verify();
        });
      }
    }

    it('期班表單修改後重試沿用同一編號，成功後關閉、提示並選取新期班', async () => {
      await openCourseForm();
      const first = send(coursesUrl);
      expect(first.request.body.id).toMatch(/^course-[0-9a-f]{32}$/);
      await reject(first, 0);
      type('#newCourseTitle', '測試新期班修改');
      const second = send(coursesUrl);
      expect(second.request.body.id).toBe(first.request.body.id);
      expect(second.request.body.title).toBe('測試新期班修改');

      second.flush(second.request.body);
      await settle();
      expect(query('.session-form-card')).toBeNull();
      expect(alertSpy).toHaveBeenCalledOnceWith('已成功建立期班課程【測試新期班修改】！');
      expect(query('.page-subtitle').textContent).toContain('測試新期班修改');
    });

    it('期班無法確認後再遭拒絕，關閉時仍重新載入並顯示已建立者；再次開啟使用新編號', async () => {
      await openCourseForm();
      const first = send(coursesUrl);
      await reject(first, 0);
      await reject(send(coursesUrl), 400);
      press(cancel);
      flushLoad([course('course-a', '測試期班'), course(first.request.body.id, '測試新期班')]);
      expect(query('#courseSelect').textContent).toContain('測試新期班');

      await openCourseForm();
      const next = send(coursesUrl);
      expect(next.request.body.id).not.toBe(first.request.body.id);
      await reject(next, 400);
    });

    it('課堂遭拒絕後可修改，再次送出使用新編號', async () => {
      await openClassForm();
      const first = send(batchUrl);
      expect(new Set(sentIds(first)).size).toBe(2);
      expect(sentIds(first).every(id => /^session-[0-9a-f]{32}$/.test(id))).toBeTrue();
      await reject(first, 400);
      type('#newSessionVenue', '測試教室三');

      const second = send(batchUrl);
      expect(second.request.body.sessions[0].venueName).toBe('測試教室三');
      expect(sentIds(second).some(id => sentIds(first).includes(id))).toBeFalse();
      await reject(second, 500);
    });

    it('課堂無法確認後鎖定所有欄位，其後遭拒絕仍送出相同內容與編號直到成功', async () => {
      await openClassForm();
      const first = send(batchUrl);
      const sent = JSON.stringify(first.request.body);

      for (const status of [0, 500, 400]) {
        await reject(status === 0 ? first : send(batchUrl), status);
        const controls = Array.from(host().querySelectorAll('.form-card-body :is(input, select, button)'));
        expect(controls.every(el => el.matches(':disabled'))).toBeTrue();
        expect(query('.session-form-card [role="alert"]').textContent).toContain('內容已鎖定');
      }
      const cell = query('.form-card-body .mat-calendar-body-cell');
      expect(cell).not.toBeNull();
      cell.click();
      press('.btn-remove-chip');
      expect(query('.selected-count-badge').textContent).toContain('2');

      const last = send(batchUrl);
      expect(JSON.stringify(last.request.body)).toBe(sent);
      last.flush(last.request.body.sessions);
      flushCourseData();
      await settle();
      expect(query('.session-form-card')).toBeNull();
      expect(alertSpy).toHaveBeenCalledOnceWith('已成功批次排定 2 堂課！名冊學員已全數自動登錄。');
      expect(query('#sessionSelect').textContent).toContain('2026-11-14');
    });

    it('單堂課無法確認後以相同編號重試，關閉後重新載入並顯示已建立者，再次開啟時解除鎖定', async () => {
      await openClassForm(['2026-11-07']);
      const first = send(`${api}/sessions`);
      await reject(first, 0);
      const second = send(`${api}/sessions`);
      expect(second.request.body).toEqual(first.request.body);
      await reject(second, 500);
      press(cancel);
      flushLoad(undefined, [session('session-a', '2026-10-03'), session(first.request.body.id, '2026-11-07')]);
      expect(query('#sessionSelect').textContent).toContain('2026-11-07');

      await openClassForm(['2026-11-21']);
      expect(query('#newSessionVenue').matches(':disabled')).toBeFalse();
      expect(query('.form-locked-hint')).toBeNull();
      const next = send(`${api}/sessions`);
      expect(next.request.body.id).not.toBe(first.request.body.id);
      next.flush(next.request.body);
      flushCourseData();
      await settle();
      expect(alertSpy).toHaveBeenCalledTimes(1);
      expect(alertSpy.calls.mostRecent().args[0]).toContain('已成功排定');
    });
  });

  describe('名冊操作與取消課堂', () => {
    const rowOf = (name: string): HTMLElement =>
      Array.from(host().querySelectorAll<HTMLElement>('.data-table tbody tr'))
        .find(row => row.querySelector('.col-name')?.textContent?.trim() === name)!;
    const selectOf = (name: string): HTMLSelectElement => rowOf(name).querySelector<HTMLSelectElement>('.action-select')!;
    const removeOf = (name: string): HTMLButtonElement => rowOf(name).querySelector<HTMLButtonElement>('.btn-remove-session')!;
    const balanceOf = (name: string): string => rowOf(name).querySelector('.pack-count')!.textContent!.trim();
    const choose = async (name: string, status: string): Promise<void> => {
      const select = selectOf(name);
      select.value = status;
      select.dispatchEvent(new Event('change'));
      await settle();
    };
    const attendanceUrl = (studentId: string): string => `${api}/sessions/session-a/attendance/${studentId}`;
    const record = (studentId: string, studentName: string, status: string, deductedCount: number) => ({
      id: `att-${studentId}`, sessionId: 'session-a', studentId, studentName, status, deductedCount
    });
    const cancelUrl = `${api}/sessions/session-a/cancel-threshold`;
    const cancelButton = '.btn-defer-session';
    const removeUrl = `${api}/courses/course-a/students/stu-a`;
    let alertSpy: jasmine.Spy;
    let confirmSpy: jasmine.Spy;

    beforeEach(async () => {
      alertSpy = spyOn(window, 'alert');
      confirmSpy = spyOn(window, 'confirm').and.returnValue(true);
      state.courseEnrollments.update(list => [
        ...list, { id: 'enr-b', courseId: 'course-a', studentId: 'stu-b', enrolledAt: '2026-10-01', status: 'active' }
      ]);
      state.attendance.update(list => [...list, registered('session-a', 'stu-b', '測試學員乙')]);
      await settle();
    });

    for (const status of [400, 500, 0]) {
      it(`出勤變更回應 ${status} 時選單還原為原狀態，並以學員姓名顯示可關閉之錯誤`, async () => {
        await choose('測試學員甲', 'attended');
        expect(selectOf('測試學員甲').value).toBe('attended');
        expect(selectOf('測試學員甲').disabled).toBeTrue();
        expect(removeOf('測試學員甲').disabled).toBeTrue();
        expect(selectOf('測試學員乙').disabled).toBeFalse();
        expect(rowOf('測試學員甲').querySelector('.col-status')!.textContent).toContain('待簽到');

        await reject(httpMock.expectOne(attendanceUrl('stu-a')), status);
        expect(selectOf('測試學員甲').value).toBe('registered');
        expect(selectOf('測試學員甲').disabled).toBeFalse();
        expect(removeOf('測試學員甲').disabled).toBeFalse();
        expect(balanceOf('測試學員甲')).toBe('3 堂');
        expect(pageErrors().length).toBe(1);
        expect(pageErrors()[0]).toContain('測試學員甲');

        press('app-dismissible-alert button');
        expect(pageErrors()).toEqual([]);
      });
    }

    it('出勤變更同步失敗時選單仍還原為原狀態', async () => {
      spyOn(state, 'setStudentAttendanceStatus').and.returnValue(of({ success: false, message: '查無該學員' }));
      await choose('測試學員甲', 'absent');
      expect(selectOf('測試學員甲').value).toBe('registered');
      expect(pageErrors()).toEqual(['【測試學員甲】查無該學員']);
    });

    it('出勤變更成功並重新載入後，狀態、選單與餘額一致', async () => {
      await choose('測試學員甲', 'attended');
      httpMock.expectOne(attendanceUrl('stu-a')).flush({ ...record('stu-a', '測試學員甲', 'attended', 1), activePack: pack(2) });
      httpMock.expectOne(`${api}/students`).flush(roster(2));
      flushCourseData([record('stu-a', '測試學員甲', 'attended', 1)]);
      await settle();
      expect(rowOf('測試學員甲').querySelector('.col-status')!.textContent).toContain('已簽名出席');
      expect(selectOf('測試學員甲').value).toBe('attended');
      expect(balanceOf('測試學員甲')).toBe('2 堂');
      expect(pageErrors()).toEqual([]);
    });

    for (const failsFirst of [true, false]) {
      it(`兩位學員同時變更出勤，${failsFirst ? '先' : '後'}抵達之失敗不影響另一位，錯誤保留至重試`, async () => {
        await choose('測試學員甲', 'attended');
        await choose('測試學員乙', 'leave_advance');
        const failing = httpMock.expectOne(attendanceUrl('stu-a'));
        const accepted = httpMock.expectOne(attendanceUrl('stu-b'));

        if (failsFirst) await reject(failing, 500);
        accepted.flush(record('stu-b', '測試學員乙', 'leave_advance', 0));
        httpMock.expectOne(`${api}/students`).flush(roster(3));
        flushCourseData([
          registered('session-a', 'stu-a', '測試學員甲'), record('stu-b', '測試學員乙', 'leave_advance', 0)
        ], ['stu-a', 'stu-b']);
        await settle();
        if (!failsFirst) {
          expect(selectOf('測試學員甲').disabled).toBeTrue();
          await reject(failing, 500);
        }

        expect(selectOf('測試學員甲').value).toBe('registered');
        expect(selectOf('測試學員乙').value).toBe('leave_advance');
        expect(rowOf('測試學員乙').querySelector('.col-status')!.textContent).toContain('提前請假');
        expect(pageErrors().length).toBe(1);
        expect(pageErrors()[0]).toContain('測試學員甲');

        await choose('測試學員甲', 'attended');
        expect(pageErrors()).toEqual([]);
        await reject(httpMock.expectOne(attendanceUrl('stu-a')), 500);
      });
    }

    it('出勤變更送出中切換課堂時，另一堂之同一學員不受影響', async () => {
      await choose('測試學員甲', 'attended');
      const req = httpMock.expectOne(attendanceUrl('stu-a'));
      component.handleSelectSession('session-b');
      flushCourseData([registered('session-a', 'stu-a', '測試學員甲'), registered('session-b', 'stu-a', '測試學員甲')]);
      await settle();
      expect(selectOf('測試學員甲').value).toBe('registered');
      expect(selectOf('測試學員甲').disabled).toBeFalse();
      expect(removeOf('測試學員甲').disabled).toBeTrue();
      await reject(req, 500);
      expect(removeOf('測試學員甲').disabled).toBeFalse();
      expect(pageErrors()[0]).toContain('測試學員甲');
    });

    it('取消課堂或移出期班未經確認時不送出請求', () => {
      confirmSpy.and.returnValue(false);
      press(cancelButton);
      removeOf('測試學員甲').click();
      expect(confirmSpy).toHaveBeenCalledTimes(2);
      httpMock.verify();
    });

    for (const status of [409, 500, 0]) {
      it(`取消課堂回應 ${status} 時僅送出一次、顯示可關閉之錯誤且課堂不變`, async () => {
        press(cancelButton);
        const req = httpMock.expectOne(cancelUrl);
        expect(query<HTMLButtonElement>(cancelButton).disabled).toBeTrue();
        press(cancelButton);
        expect(confirmSpy).toHaveBeenCalledTimes(1);

        await reject(req, status);
        expect(alertSpy).not.toHaveBeenCalled();
        expect(pageErrors().length).toBe(1);
        expect(query('.session-status-tag').textContent).toContain('課堂進行中');
        expect(query<HTMLButtonElement>(cancelButton).disabled).toBeFalse();
        press('app-dismissible-alert button');
        expect(pageErrors()).toEqual([]);
      });

      it(`移出期班回應 ${status} 時僅送出一次、以姓名顯示錯誤且名冊不變`, async () => {
        removeOf('測試學員甲').click();
        await settle();
        const req = httpMock.expectOne(removeUrl);
        expect(removeOf('測試學員甲').disabled).toBeTrue();
        expect(selectOf('測試學員甲').disabled).toBeTrue();
        expect(removeOf('測試學員乙').disabled).toBeFalse();
        removeOf('測試學員甲').click();
        expect(confirmSpy).toHaveBeenCalledTimes(1);

        await reject(req, status);
        expect(alertSpy).not.toHaveBeenCalled();
        expect(pageErrors()[0]).toContain('測試學員甲');
        expect(removeOf('測試學員甲').disabled).toBeFalse();
      });
    }

    it('取消課堂成功後才提示，重新載入後課堂狀態與餘額一致', async () => {
      press(cancelButton);
      expect(alertSpy).not.toHaveBeenCalled();
      httpMock.expectOne(cancelUrl).flush({ success: true, message: '已取消', refundedCount: 1 });
      httpMock.expectOne(`${api}/students`).flush(roster(4));
      flushCourseData([registered('session-a', 'stu-a', '測試學員甲')]);
      await settle();
      expect(alertSpy).toHaveBeenCalledTimes(1);
      expect(alertSpy.calls.mostRecent().args[0]).toContain('共退還學員 1 堂');
      expect(query('.session-status-tag').textContent).toContain('本週已順延取消');
      expect(query(cancelButton)).toBeNull();
      expect(balanceOf('測試學員甲')).toBe('4 堂');
    });

    it('移出期班成功後才提示並自名冊移除', async () => {
      removeOf('測試學員甲').click();
      expect(alertSpy).not.toHaveBeenCalled();
      httpMock.expectOne(removeUrl).flush({ success: true, message: '已移出' });
      await settle();
      expect(alertSpy).toHaveBeenCalledOnceWith('已將【測試學員甲】自期班【測試期班】名冊中移出');
      expect(rowOf('測試學員甲')).toBeUndefined();
      expect(rowOf('測試學員乙')).toBeDefined();
    });

    it('取消課堂送出中不影響刪除彈窗，其結果亦不解除刪除之停用', async () => {
      const confirmDelete = '.modal-delete-course .btn-danger-confirm';
      press(cancelButton);
      const cancelReq = httpMock.expectOne(cancelUrl);
      press('.btn-delete-course');
      expect(query<HTMLButtonElement>(confirmDelete).disabled).toBeFalse();
      press(confirmDelete);
      const deleteReq = httpMock.expectOne(`${api}/courses/course-a`);

      await reject(cancelReq, 500);
      expect(query<HTMLButtonElement>(confirmDelete).disabled).toBeTrue();
      await reject(deleteReq, 500);
      expect(query<HTMLButtonElement>(confirmDelete).disabled).toBeFalse();
      expect(pageErrors().length).toBe(1);
      expect(alertText()).not.toBe('');
    });

    it('儲存未發出結果即完成時解除停用且不提示', async () => {
      const save = new Subject<SaveResult>();
      spyOn(state, 'removeStudentFromCourse').and.returnValue(save);
      removeOf('測試學員甲').click();
      await settle();
      expect(removeOf('測試學員甲').disabled).toBeTrue();
      save.complete();
      await settle();
      expect(removeOf('測試學員甲').disabled).toBeFalse();
      expect(alertSpy).not.toHaveBeenCalled();
      expect(pageErrors()).toEqual([]);
    });
  });

  describe('移出本堂', () => {
    const url = `${api}/sessions/session-a/attendance/stu-a`;
    const courseUrl = `${api}/courses/course-a/students/stu-a`;
    const select = (): HTMLSelectElement => query<HTMLSelectElement>('.action-select');
    const sessionButton = (): HTMLButtonElement => query<HTMLButtonElement>('.btn-remove-attendance');
    const courseButton = (): HTMLButtonElement => query<HTMLButtonElement>('.btn-remove-session');
    const names = (): string[] =>
      Array.from(host().querySelectorAll('.data-table .col-name')).map(el => el.textContent!.trim());
    const tip = (): string => query('#sessionRemovalTip').textContent!.trim();
    const setRecord = async (status: AttendanceStatus, deductedCount: number): Promise<void> => {
      state.attendance.set([{ ...registered('session-a', 'stu-a', '測試學員甲'), status, deductedCount }]);
      await settle();
    };
    const flushReload = async (records: object[], remainingCount = 3): Promise<void> => {
      httpMock.expectOne(`${api}/students`).flush(roster(remainingCount));
      flushCourseData(records);
      await settle();
    };
    let alertSpy: jasmine.Spy;
    let confirmSpy: jasmine.Spy;

    beforeEach(() => {
      alertSpy = spyOn(window, 'alert');
      confirmSpy = spyOn(window, 'confirm').and.returnValue(true);
    });

    for (const user of [ADMIN_USER, TEACHER_USER]) {
      it(`${user.role} 可移出：確認內容載明範圍，成功後才提示並自名冊移除，期班報名與另一堂不變`, async () => {
        if (user !== ADMIN_USER) {
          TestBed.inject(AuthService).currentUser.set(user);
          fixture.detectChanges();
          flushLoad();
        }
        expect(sessionButton().textContent!.trim()).toBe('移出本堂');
        expect(courseButton().textContent!.trim()).toBe('移出期班');
        sessionButton().click();
        const text = confirmSpy.calls.mostRecent().args[0] as string;
        for (const part of ['測試學員甲', '2026-10-03 14:00', '只影響本堂', '期班報名與其他課堂不變', '簽名存根將一併刪除']) {
          expect(text).toContain(part);
        }
        const req = httpMock.expectOne(url);
        expect(req.request.method).toBe('DELETE');
        await settle();
        expect(names()).toEqual(['測試學員甲']);
        expect(alertSpy).not.toHaveBeenCalled();

        req.flush({ success: true, message: '已移出' });
        await settle();
        expect(alertSpy).toHaveBeenCalledOnceWith('已將【測試學員甲】自本堂名冊移出');
        expect(names()).toEqual([]);
        expect(state.currentCourseEnrollments().map(e => e.studentId)).toEqual(['stu-a']);
        expect(state.attendance().map(a => a.sessionId)).toEqual(['session-b']);
        expect(component.makeupCandidates().map(s => s.id)).toEqual(['stu-a', 'stu-b']);
      });
    }

    it('「移出期班」送至期班端點；兩者未經確認皆不送出', () => {
      courseButton().click();
      expect(confirmSpy.calls.mostRecent().args[0]).toContain('自期班【測試期班】名冊中移出');
      const req = httpMock.expectOne(courseUrl);
      expect(req.request.method).toBe('DELETE');
      req.flush({ success: true, message: '已移出' });

      state.attendance.set([registered('session-a', 'stu-a', '測試學員甲')]);
      state.courseEnrollments.set([{ id: 'enr-a', courseId: 'course-a', studentId: 'stu-a', enrolledAt: '2026-10-01', status: 'active' }]);
      fixture.detectChanges();
      confirmSpy.calls.reset();
      confirmSpy.and.returnValue(false);
      sessionButton().click();
      courseButton().click();
      expect(confirmSpy).toHaveBeenCalledTimes(2);
      httpMock.verify();
    });

    for (const status of [400, 404, 500, 0]) {
      it(`回應 ${status} 時僅送出一次、以姓名顯示錯誤且名冊不變`, async () => {
        sessionButton().click();
        await settle();
        const req = httpMock.expectOne(url);
        sessionButton().click();
        component.handleRemoveFromSession('stu-a', '測試學員甲');
        expect(confirmSpy).toHaveBeenCalledTimes(1);

        await reject(req, status);
        if (status === 400 || status === 404) await flushReload([registered('session-a', 'stu-a', '測試學員甲')]);
        expect(alertSpy).not.toHaveBeenCalled();
        expect(pageErrors().length).toBe(1);
        expect(pageErrors()[0]).toContain('測試學員甲');
        if (status !== 0) expect(pageErrors()[0]).toContain('移出本堂失敗：測試錯誤');
        expect(names()).toEqual(['測試學員甲']);
        expect(sessionButton().disabled).toBeFalse();
        expect(courseButton().disabled).toBeFalse();
        expect(select().disabled).toBeFalse();
      });
    }

    it('學員已於其他裝置簽到而遭拒絕時，該列改為伺服器之狀態與餘額並保留錯誤，改回待簽到後可再移出', async () => {
      sessionButton().click();
      await reject(httpMock.expectOne(url), 400);
      const attended = { ...registered('session-a', 'stu-a', '測試學員甲'), status: 'attended', deductedCount: 1 };
      await flushReload([attended], 2);
      expect(select().value).toBe('attended');
      expect(query('.col-status').textContent).toContain('已簽名出席');
      expect(query('.pack-count').textContent).toContain('2 堂');
      expect(sessionButton().disabled).toBeTrue();
      expect(pageErrors()).toEqual(['【測試學員甲】移出本堂失敗：測試錯誤']);

      select().value = 'registered';
      select().dispatchEvent(new Event('change'));
      const req = httpMock.expectOne(url);
      expect(req.request.method).toBe('PUT');
      expect(req.request.body.status).toBe('registered');
      req.flush(registered('session-a', 'stu-a', '測試學員甲'));
      await flushReload([registered('session-a', 'stu-a', '測試學員甲')]);
      expect(sessionButton().disabled).toBeFalse();
    });

    it('紀錄已不存在而遭拒絕時，重新載入後該列消失並保留錯誤', async () => {
      sessionButton().click();
      await reject(httpMock.expectOne(url), 404);
      await flushReload([]);
      expect(names()).toEqual([]);
      expect(pageErrors()).toEqual(['【測試學員甲】移出本堂失敗：測試錯誤']);
    });

    it('所選期班無課堂時顯示空白卡片，不可自另一期班之課堂移出學員', async () => {
      state.courses.update(list => [...list, { ...list[0], id: 'course-b', title: '另一期班' }]);
      component.handleSelectCourse('course-b');
      await settle();
      expect(component.currentCourse()?.id).toBe('course-b');
      expect(component.session()).toBeUndefined();
      expect(query('.empty-sessions-card').textContent).toContain('本期班尚未排定任何課堂');
      expect(sessionButton()).toBeNull();
      expect(courseButton()).toBeNull();

      component.handleRemoveFromSession('stu-a', '測試學員甲');
      component.handleRemoveFromCourse('stu-a', '測試學員甲');
      expect(confirmSpy).not.toHaveBeenCalled();
      httpMock.verify();
    });

    const operations = [
      { name: '移出本堂', start: () => component.handleRemoveFromSession('stu-a', '測試學員甲'), url },
      { name: '移出期班', start: () => component.handleRemoveFromCourse('stu-a', '測試學員甲'), url: courseUrl },
      { name: '出勤變更', start: () => component.changeAttendance('stu-a', 'attended'), url }
    ];
    for (const operation of operations) {
      it(`${operation.name}送出中，同一學員於本堂不可再送出任一操作，另一堂亦不可移出`, async () => {
        operation.start();
        await settle();
        const req = httpMock.expectOne(operation.url);
        const startOthers = (): void => {
          component.handleRemoveFromSession('stu-a', '測試學員甲');
          component.handleRemoveFromCourse('stu-a', '測試學員甲');
        };
        expect([sessionButton().disabled, courseButton().disabled, select().disabled]).toEqual([true, true, true]);
        startOthers();
        component.changeAttendance('stu-a', 'absent');

        component.handleSelectSession('session-b');
        flushCourseData(['session-a', 'session-b'].map(id => registered(id, 'stu-a', '測試學員甲')));
        await settle();
        expect([sessionButton().disabled, courseButton().disabled]).toEqual([true, true]);
        startOthers();
        httpMock.verify();

        await reject(req, 500);
        expect([sessionButton().disabled, courseButton().disabled, select().disabled]).toEqual([false, false, false]);
      });
    }

    for (const [status, deductedCount, removable] of [
      ['registered', 0, true], ['leave_advance', 0, true], ['attended', 1, false], ['leave_late', 1, false],
      ['absent', 1, false], ['attended', 0, false]
    ] as const) {
      it(`${status}（扣 ${deductedCount} 堂）${removable ? '可' : '不可'}移出本堂，「移出期班」不受影響`, async () => {
        await setRecord(status, deductedCount);
        expect(sessionButton().disabled).toBe(!removable);
        expect(courseButton().disabled).toBeFalse();
        if (!removable) {
          component.handleRemoveFromSession('stu-a', '測試學員甲');
          expect(confirmSpy).not.toHaveBeenCalled();
        }
      });
    }

    it('停用原因以可見文字說明並與按鈕關聯；已停課者說明紀錄予以保留', async () => {
      await setRecord('attended', 1);
      expect(sessionButton().getAttribute('aria-describedby')).toBe('sessionRemovalTip');
      expect(query('#sessionRemovalTip').classList).toContain('table-tip');
      expect(query('#sessionRemovalTip').getBoundingClientRect().height).toBeGreaterThan(0);
      expect(tip()).toContain('請先改回「待簽到」再移出本堂');

      state.sessions.update(list => list.map(s => ({ ...s, status: 'cancelled' as const })));
      await settle();
      expect(tip()).toContain('本堂已停課');
      expect(tip()).not.toContain('改回');
      expect(sessionButton().disabled).toBeTrue();
      await setRecord('registered', 0);
      expect(sessionButton().disabled).toBeFalse();
    });

    it('未歸屬期班之課堂不顯示「移出期班」，移出本堂只送出單堂請求', async () => {
      state.sessions.update(list => list.map(s => ({ ...s, courseId: undefined })));
      await settle();
      expect(courseButton()).toBeNull();
      sessionButton().click();
      httpMock.expectOne(url).flush({ success: true, message: '已移出' });
      await settle();
      expect(names()).toEqual([]);
    });

    /** 測試頁面位於 Karma 之 iframe，調整其寬度即改變 media query 與 vw；body 邊距與應用程式之全域樣式一致 */
    const atWidth = async (width: number, check: () => void): Promise<void> => {
      const frame = window.frameElement as HTMLElement;
      const frameWidth = frame.style.width;
      frame.style.width = `${width}px`;
      document.body.style.margin = '0';
      document.body.appendChild(host());
      try {
        await settle();
        expect(window.innerWidth).toBe(width);
        check();
      } finally {
        frame.style.width = frameWidth;
        document.body.style.margin = '';
        host().remove();
      }
    };
    /** 選單與兩個按鈕皆在捲動區可視範圍內、高度足夠且互不重疊 */
    const expectActionsVisible = (minHeight: number): void => {
      const area = query('.table-responsive').getBoundingClientRect();
      const rects = [select(), sessionButton(), courseButton()].map(el => el.getBoundingClientRect());
      for (const rect of rects) {
        expect(rect.left).toBeGreaterThanOrEqual(area.left);
        expect(rect.right).toBeLessThanOrEqual(area.right);
        expect(rect.height).toBeGreaterThanOrEqual(minHeight);
      }
      const overlaps = (a: DOMRect, b: DOMRect): boolean =>
        a.left < b.right && b.left < a.right && a.top < b.bottom && b.top < a.bottom;
      expect(overlaps(rects[0], rects[1]) || overlaps(rects[1], rects[2]) || overlaps(rects[0], rects[2])).toBeFalse();
    };

    for (const user of [ADMIN_USER, TEACHER_USER]) {
      describe(`${user.role} 版面`, () => {
        beforeEach(() => {
          if (user === ADMIN_USER) return;
          TestBed.inject(AuthService).currentUser.set(user);
          fixture.detectChanges();
          flushLoad();
        });

        for (const width of [320, 390, 756]) {
          it(`${width}px 手機寬度下選單與兩個按鈕皆可見且觸控高度至少 44px，橫向捲動後亦同`, () => atWidth(width, () => {
            expect(getComputedStyle(query('.data-table')).display).toBe('grid');
            expect(getComputedStyle(query('.action-group')).flexWrap).toBe('wrap');
            const wrapper = query('.table-responsive');
            for (const scrollLeft of [0, wrapper.scrollWidth]) {
              wrapper.scrollLeft = scrollLeft;
              expectActionsVisible(44);
            }
          }));
        }

        for (const width of [768, 834, 1024, 1100]) {
          it(`${width}px 寬度下，列中有電話與簽名縮圖時無須橫向捲動即可見選單與兩個按鈕`, async () => {
            state.students.update(list => list.map(s => ({ ...s, phone: '0900-000-101' })));
            state.attendance.set([{
              ...registered('session-a', 'stu-a', '測試學員甲'), status: 'attended', deductedCount: 1, signedAt: '14:05:30',
              signatureDataUrl: SIGNATURE
            }]);
            await settle();
            await query<HTMLImageElement>('.sig-thumb').decode();
            await atWidth(width, () => {
              expect(getComputedStyle(query('.data-table')).display).toBe('table');
              expect(query('.sig-thumb').getBoundingClientRect().width).toBeCloseTo(65, 0);
              expect(query('.table-responsive').scrollLeft).toBe(0);
              expectActionsVisible(40);
            });
          });
        }

        for (const [width, lines] of [[1100, 1], [834, 2], [768, 2]]) {
          it(`${width}px 寬度下兩則說明共 ${lines} 行，標題與按鈕位於同一列`, () => atWidth(width, () => {
            const title = query('.title-with-desc').getBoundingClientRect();
            const buttons = query('.table-header-buttons').getBoundingClientRect();
            expect(buttons.left).toBeGreaterThanOrEqual(title.right);
            expect(query('.table-tips').getBoundingClientRect().height)
              .toBeLessThan(query('.table-tip').getBoundingClientRect().height * (lines + 0.5));
          }));
        }
      });
    }
  });

  describe('已取消課堂', () => {
    it('netProfitNote 顯示停課說明，不顯示距目標差額；營收與淨結餘為 0，成本仍為原定金額', async () => {
      state.sessions.update(list => list.map(s => (s.id === 'session-a' ? { ...s, status: 'cancelled' as const } : s)));
      await settle();
      const text = query('.financial-guard-card').textContent!;
      expect(text).toContain('本堂已停課，不計營收與結餘');
      expect(text).not.toContain('距目標尚差');
      expect(text).toContain('成本 $1000');
      expect(state.currentSessionFinancials().effectiveRevenue).toBe(0);
      expect(state.currentSessionFinancials().estimatedNetProfit).toBe(0);
    });
  });

  describe('名冊為空之說明', () => {
    const emptyText = (): string => query('.empty-roster-box').textContent!.replace(/\s+/g, ' ').trim();
    const load = async (now: string, enrolledIds: string[], status: 'scheduled' | 'cancelled' = 'scheduled'): Promise<void> => {
      setClock(now);
      state.sessions.update(list => list.map(s => (s.id === 'session-a' ? { ...s, status } : s)));
      component.handleSelectSession('session-a');
      flushCourseData([], enrolledIds);
      await settle();
    };
    const BEFORE_END = '2026-10-03T15:29:00+08:00';
    const AFTER_END = '2026-10-03T15:30:00+08:00';

    for (const status of ['scheduled', 'cancelled'] as const) {
      it(`期班無人報名且課堂未結束（${status}）時引導加入期班`, async () => {
        await load(BEFORE_END, [], status);
        expect(emptyText()).toContain('目前本期班名冊尚無學員');
        expect(emptyText()).not.toContain('補登本堂學員');
        expect(query('.btn-enroll-inline')).not.toBeNull();
      });
    }

    for (const enrolledIds of [['stu-a'], []]) {
      it(`課堂已結束且期班有 ${enrolledIds.length} 位報名者時引導補登本堂學員`, async () => {
        await load(AFTER_END, enrolledIds);
        expect(emptyText()).toContain('本堂名冊尚無學員');
        expect(emptyText()).toContain('「補登本堂學員」');
        expect(query('.btn-enroll-inline')).toBeNull();
        expect(query<HTMLButtonElement>('.btn-makeup-student').disabled).toBeFalse();
      });
    }

    it('課堂未結束且期班有人報名時僅作中性說明，不提實際到課', async () => {
      await load(BEFORE_END, ['stu-a']);
      expect(emptyText()).toBe('本堂名冊尚無學員 如需加入學員，請點擊上方「補登本堂學員」。');
      expect(query('.btn-enroll-inline')).toBeNull();
      expect(query('#sessionRemovalTip')).toBeNull();
    });

    for (const enrolledIds of [['stu-a'], []]) {
      it(`切換至沒有課堂之期班時（原期班有 ${enrolledIds.length} 位報名者）顯示空白卡片，不顯示名冊說明`, async () => {
        await load(BEFORE_END, enrolledIds);
        state.courses.update(list => [...list, { ...list[0], id: 'course-b', title: '另一期班' }]);
        component.handleSelectCourse('course-b');
        await settle();
        expect(component.currentCourse()?.id).toBe('course-b');
        expect(query('.empty-sessions-card').textContent).toContain('本期班尚未排定任何課堂');
        expect(query('.empty-roster-box')).toBeNull();
        expect(query('.btn-remove-attendance')).toBeNull();
        expect(query('.btn-remove-session')).toBeNull();
        httpMock.verify();
      });
    }

    it('未歸屬期班之課堂引導補登本堂學員，且可由該入口加入', async () => {
      await load(BEFORE_END, []);
      state.sessions.update(list => list.map(s => ({ ...s, courseId: undefined })));
      await settle();
      expect(emptyText()).toBe('本堂名冊尚無學員 如需加入學員，請點擊上方「補登本堂學員」。');
      expect(query('.btn-enroll-inline')).toBeNull();

      press('.btn-makeup-student');
      await settle();
      const select = query<HTMLSelectElement>('#makeupStudent');
      select.value = 'stu-b';
      select.dispatchEvent(new Event('change'));
      await settle();
      press('.makeup-dialog .btn-submit');
      const added = registered('session-a', 'stu-b', '測試學員乙');
      httpMock.expectOne(`${api}/sessions/session-a/attendance/stu-b`).flush(added);
      httpMock.expectOne(`${api}/students`).flush(roster(3));
      httpMock.expectOne(`${api}/sessions/session-a/attendance`).flush([added]);
      await settle();
      expect(state.currentSessionAttendance().map(a => a.studentId)).toEqual(['stu-b']);
    });

    it('已取消且未結束之課堂，期班有人報名時僅說明停課', async () => {
      await load(BEFORE_END, ['stu-a'], 'cancelled');
      expect(emptyText()).toBe('本堂名冊尚無學員 本堂已停課，無法加入學員。');
    });

    it('已取消且已結束之課堂不引導補登', async () => {
      await load(AFTER_END, ['stu-a'], 'cancelled');
      expect(emptyText()).toBe('本堂名冊尚無學員 本堂已停課，無法加入學員。');
      expect(query('.btn-enroll-inline')).toBeNull();
      expect(query<HTMLButtonElement>('.btn-makeup-student').disabled).toBeTrue();
    });
  });

  describe('沒有目前課堂', () => {
    const courseA = course('course-a', '測試期班');
    const courseB = course('course-b', '測試空期班');
    const inA = [session('session-a', '2026-10-03'), session('session-b', '2026-10-10')];
    const inB = { ...session('session-c', '2026-10-02'), courseId: 'course-b' };
    const single = { ...session('session-single', '2026-10-01'), courseId: undefined, title: '測試單堂課' };
    let confirmSpy: jasmine.Spy;

    /** 回應進行中之學員、期班名冊與出勤載入；每堂課之名冊皆有測試學員甲 */
    const flushGets = (): void => {
      const loads = httpMock.match(req => req.method === 'GET' && /\/(students|attendance)$/.test(req.url));
      for (const load of loads.filter(req => !req.cancelled)) {
        const [, scope, id] = /\/(courses|sessions)\/([^/]+)\/attendance$/.exec(load.request.url) ?? [];
        if (scope === 'sessions') load.flush([registered(id, 'stu-a', '測試學員甲')]);
        else if (scope) {
          load.flush(state.sessions().filter(s => s.courseId === id).map(s => registered(s.id, 'stu-a', '測試學員甲')));
        } else load.flush(load.request.url === `${api}/students` ? roster(3) : []);
      }
    };
    const reload = async (courses: object[], sessions: object[]): Promise<void> => {
      state.refreshFromBackend();
      httpMock.expectOne(`${api}/courses`).flush(courses);
      httpMock.expectOne(`${api}/students`).flush(roster(3));
      httpMock.expectOne(`${api}/sessions`).flush(sessions);
      flushGets();
      await settle();
    };
    const signInAs = async (user: User): Promise<void> => {
      if (user === ADMIN_USER) return;
      TestBed.inject(AuthService).currentUser.set(user);
      fixture.detectChanges();
      flushLoad();
      await settle();
    };
    const selectCourse = async (id: string): Promise<void> => {
      component.handleSelectCourse(id);
      flushGets();
      await settle();
    };
    const card = (): string => query('.empty-sessions-card')?.textContent?.replace(/\s+/g, ' ').trim() ?? '';
    const sessionSelect = (): HTMLSelectElement => query<HTMLSelectElement>('#sessionSelect');
    const selectedOption = (): string => sessionSelect().selectedOptions[0]?.textContent?.trim() ?? '';
    const kpiLabels = (): string[] =>
      Array.from(host().querySelectorAll('.scope-session .kpi-label')).map(el => el.textContent!.trim());

    const expectInoperable = (): void => {
      for (const selector of ['.btn-defer-session', '.data-table', '.btn-makeup-student', '.financial-guard-card']) {
        expect(query(selector)).withContext(selector).toBeNull();
      }
      expect(query<HTMLButtonElement>('.btn-delete-session')?.disabled ?? true).toBeTrue();
      component.handleCancelSession();
      component.changeAttendance('stu-a', 'attended');
      component.handleRemoveFromSession('stu-a', '測試學員甲');
      component.handleRemoveFromCourse('stu-a', '測試學員甲');
      component.openMakeupModal();
      component.openDeleteSessionModal();
      expect(confirmSpy).not.toHaveBeenCalled();
      expect(component.makeupDraft()).toBeNull();
      expect(component.showDeleteSessionModal()).toBeFalse();
      httpMock.verify();
    };
    const expectEmptyCourse = (): void => {
      expect(card()).toContain('本期班尚未排定任何課堂');
      expect(query('.session-status-tag').textContent).toContain('尚無課堂');
      expect(sessionSelect().value).toBe('');
      expect(selectedOption()).toContain('本期班尚無排定課堂');
      expectInoperable();
    };

    beforeEach(() => {
      spyOn(window, 'alert');
      confirmSpy = spyOn(window, 'confirm').and.returnValue(true);
    });

    const scenarios = [
      { name: '切換至沒有課堂之期班', courses: () => [courseA, courseB], enter: async () => {
        await reload([courseA, courseB], inA);
        await selectCourse('course-b');
      } },
      { name: '建立期班', courses: () => state.courses(), enter: async () => {
        component.openCreateCourseModal();
        component.newCourseTitle.set('測試新期班');
        component.submitCreateCourse();
        const req = httpMock.expectOne({ method: 'POST', url: `${api}/courses` });
        req.flush(req.request.body);
        await settle();
      } },
      { name: '刪除期班之最後一堂', courses: () => [courseA, courseB], enter: async () => {
        await reload([courseA, courseB], [inB, ...inA]);
        await selectCourse('course-b');
        component.openDeleteSessionModal();
        component.confirmDeleteSession();
        httpMock.expectOne({ method: 'DELETE', url: `${api}/sessions/session-c` }).flush({ success: true, message: '已刪除' });
        flushGets();
        await settle();
      } }
    ];
    for (const user of [ADMIN_USER, TEACHER_USER]) {
      for (const scenario of scenarios) {
        it(`${user.role}：${scenario.name}後顯示空白卡片且不可操作其他期班之課堂，重新載入後亦同`, async () => {
          await signInAs(user);
          await scenario.enter();
          expectEmptyCourse();

          await reload(scenario.courses(), inA);
          expectEmptyCourse();
        });
      }

      it(`${user.role}：期班有課堂但尚未選取時請使用者選擇，選取後恢復名冊`, async () => {
        await signInAs(user);
        await reload([courseA, courseB], [inB, session('session-d', '2026-10-17')]);
        expect(query('.empty-sessions-title').textContent).toBe('請選擇課堂');
        expect(query('.empty-sessions-desc').textContent).toBe('請從上方「課堂堂數」選單選擇要查看的課堂。');
        expect(query('.empty-sessions-card button')).toBeNull();
        expect(query('.session-status-tag').textContent).toContain('未選擇課堂');
        expect(sessionSelect().value).toBe('');
        expect(selectedOption()).toBe('請選擇課堂');
        expect(sessionSelect().selectedOptions[0].disabled).toBeTrue();
        expectInoperable();

        sessionSelect().value = 'session-d';
        sessionSelect().dispatchEvent(new Event('change'));
        flushGets();
        await settle();
        expect(query('.empty-sessions-card')).toBeNull();
        expect(query('.data-table .col-name').textContent).toContain('測試學員甲');
        expect(sessionSelect().value).toBe('session-d');
        expect(Array.from(sessionSelect().options).map(o => o.value)).toEqual(['session-d']);
      });

      it(`${user.role}：可自空白卡片將學員加入所選期班`, async () => {
        await signInAs(user);
        await reload([courseA, courseB], inA);
        await selectCourse('course-b');
        const button = query<HTMLButtonElement>('.empty-sessions-card .btn-enroll-student');
        expect(button.textContent).toContain('加入學員至本期班');
        expect(getComputedStyle(button).backgroundColor).toBe('rgb(142, 91, 105)');
        expect(query('.empty-sessions-card .btn-create-session') !== null).toBe(user === ADMIN_USER);

        press('.empty-sessions-card .btn-enroll-student');
        expect(query('.modal-enroll').textContent).toContain('測試空期班');
        component.toggleStudentSelection('stu-b');
        press('.modal-enroll .btn-primary');
        const req = httpMock.expectOne({ method: 'POST', url: `${api}/courses/course-b/students/batch` });
        expect(req.request.body.studentIds).toEqual(['stu-b']);
        req.flush({
          courseId: 'course-b', enrolledCount: 1, existingCount: 0, skippedStudentIds: [],
          enrollments: [{ id: 'enr-b', courseId: 'course-b', studentId: 'stu-b', enrolledAt: '2026-10-01', status: 'active' }]
        });
        await settle();
        expect(query('.modal-enroll')).toBeNull();
        expect(state.currentCourseEnrollments().map(e => e.studentId)).toEqual(['stu-b']);
      });
    }

    it('沒有任何期班時空白卡片不提供加入學員', async () => {
      await reload([], []);
      expect(card()).toContain('本期班尚未排定任何課堂');
      expect(query('.empty-sessions-card .btn-enroll-student')).toBeNull();
    });

    for (const user of [ADMIN_USER, TEACHER_USER]) {
      const isAdmin = user === ADMIN_USER;

      it(`${user.role}：空白期班之課堂選單與卡片文字依角色顯示，只有管理員頁面出現「排定新課堂」`, async () => {
        await signInAs(user);
        await reload([courseA, courseB], inA);
        await selectCourse('course-b');
        expect(selectedOption()).toBe(isAdmin ? '本期班尚無排定課堂，請點擊「排定新課堂」' : '本期班尚無排定課堂');
        expect(sessionSelect().selectedOptions[0].disabled).toBeTrue();
        expect(query('.empty-sessions-desc').textContent).toBe(
          isAdmin ? '目前此期班尚無已排程或進行中之課堂，請點擊上方「排定新課堂」開始安排。' : '目前此期班尚無已排程或進行中之課堂。'
        );
        const pageText = host().textContent ?? '';
        if (isAdmin) expect(pageText).toContain('排定新課堂');
        else expect(pageText).not.toContain('排定新課堂');
      });

      it(`${user.role}：手機寬度下空白卡片之按鈕最小高度為 44px`, async () => {
        expect(window.matchMedia('(max-width: 767px)').matches).toBeTrue();
        await signInAs(user);
        await reload([courseA, courseB], inA);
        await selectCourse('course-b');
        const buttons = Array.from(host().querySelectorAll<HTMLButtonElement>('.empty-sessions-card button'));
        expect(buttons.length).toBe(isAdmin ? 2 : 1);
        for (const button of buttons) {
          expect(getComputedStyle(button).minHeight).withContext(button.textContent!.trim()).toBe('44px');
        }
      });
    }

    it('教師視圖於沒有目前課堂時僅保留期班層級之數字，選取課堂後顯示日期地點與課堂數字', async () => {
      await signInAs(TEACHER_USER);
      expect(query('.scope-session .guard-sub').textContent).toContain('2026-10-03 14:00 ~ 15:30 ｜ 地點：測試教室');
      expect(kpiLabels()).toEqual(['應出席學員人數', '已簽到出席', '請假學員統計', '課堂開班進度']);

      await reload([courseA, courseB], inA);
      await selectCourse('course-b');
      expect(query('.scope-session .guard-title').textContent).toContain('測試空期班');
      expect(query('.scope-session .guard-sub')).toBeNull();
      expect(kpiLabels()).toEqual(['課堂開班進度']);
      expect(query('.scope-session .course-rate-badge')).not.toBeNull();
    });

    it('首次載入時第一堂未歸屬期班而目前期班有課堂，照常顯示並可變更出勤', async () => {
      await reload([courseA], [single, session('session-d', '2026-10-17')]);
      expect(query('.data-table .col-name').textContent).toContain('測試學員甲');
      component.changeAttendance('stu-a', 'leave_advance');
      httpMock.expectOne({ method: 'PUT', url: `${api}/sessions/session-single/attendance/stu-a` })
        .flush({ ...registered('session-single', 'stu-a', '測試學員甲'), status: 'leave_advance' });
      flushGets();
      await settle();
      expect(pageErrors()).toEqual([]);
    });

    for (const [name, target, expected] of [
      ['期班課堂列出期班名稱', session('session-d', '2026-10-17'), '【測試期班】'],
      ['未歸屬期班者列出課堂名稱', { ...single, date: '2026-10-17' }, '【測試單堂課】'],
      ['未歸屬期班且無名稱者列為未命名課堂', { ...single, title: undefined, date: '2026-10-17' }, '【未命名課堂】']
    ] as const) {
      it(`停課確認文字：${name}，並含日期、星期、時間與退還說明；按取消不送出請求`, async () => {
        await reload([courseA], [target]);
        component.handleSelectSession(target.id);
        flushGets();
        await settle();
        confirmSpy.and.returnValue(false);
        press('.btn-defer-session');
        const text = confirmSpy.calls.mostRecent().args[0] as string;
        for (const part of [expected, '2026-10-17', '週六', '14:00~15:30', '取消', '全數退還學員已扣除之堂數']) {
          expect(text).toContain(part);
        }
        expect(text).not.toContain('undefined');
        httpMock.verify();
      });
    }
  });

  describe('補登本堂學員', () => {
    const openButton = '.btn-makeup-student';
    const dialog = '.makeup-dialog';
    const submit = '.makeup-dialog .btn-submit';
    const url = (studentId: string): string => `${api}/sessions/session-a/attendance/${studentId}`;
    const saved = (studentId: string, status: string, unitPrice: number | null) => ({
      id: `att-${studentId}`, sessionId: 'session-a', studentId, studentName: '測試學員', status,
      deductedCount: status === 'attended' ? 1 : 0, ticketPackId: unitPrice === null ? null : 'pack-a', unitPrice
    });
    const names = (): string[] =>
      Array.from(host().querySelectorAll('.data-table .col-name')).map(el => el.textContent!.trim());
    const removeButton = (): HTMLButtonElement => query<HTMLButtonElement>('.btn-remove-session');
    const optionIds = (): string[] =>
      Array.from(host().querySelectorAll<HTMLOptionElement>('#makeupStudent option')).map(o => o.value).filter(Boolean);
    const open = async (): Promise<void> => {
      press(openButton);
      await settle();
    };
    const pick = async (studentId: string): Promise<void> => {
      const select = query<HTMLSelectElement>('#makeupStudent');
      select.value = studentId;
      select.dispatchEvent(new Event('change'));
      await settle();
    };
    const escape = (): void => {
      document.activeElement!.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
      fixture.detectChanges();
    };
    /** 下課後重新選取 session-a，名冊僅含 records */
    const endSession = async (records: object[] = [], enrolledIds?: string[]): Promise<void> => {
      setClock('2026-10-03T15:30:00+08:00');
      component.handleSelectSession('session-a');
      flushCourseData(records, enrolledIds);
      await settle();
    };

    // 焦點移動需元件位於文件中
    beforeEach(() => document.body.appendChild(host()));
    afterEach(() => host().remove());

    for (const user of [ADMIN_USER, TEACHER_USER]) {
      it(`${user.role} 可見補登入口並開啟彈窗`, async () => {
        if (user !== ADMIN_USER) {
          TestBed.inject(AuthService).currentUser.set(user);
          fixture.detectChanges();
          flushLoad();
        }
        expect(query<HTMLButtonElement>(openButton).disabled).toBeFalse();
        await open();
        expect(query(dialog).textContent).toContain('2026-10-03 (週六) 14:00~15:30');
      });
    }

    it('未結束課堂送出 registered 且不扣堂，僅加入該堂名冊', async () => {
      await open();
      expect(query('#makeupHint').textContent).toContain('簽到後才扣堂');
      expect(optionIds()).toEqual(['stu-b']);
      await pick('stu-b');
      press(submit);
      const req = httpMock.expectOne(url('stu-b'));
      expect(req.request.method).toBe('PUT');
      expect(req.request.body.status).toBe('registered');
      expect(names()).toEqual(['測試學員甲']);

      req.flush(saved('stu-b', 'registered', null));
      httpMock.expectOne(`${api}/students`).flush(roster(3));
      flushCourseData([saved('stu-b', 'registered', null), registered('session-a', 'stu-a', '測試學員甲')]);
      await settle();
      expect(query(dialog)).toBeNull();
      expect(names()).toEqual(['測試學員乙', '測試學員甲']);
      expect(state.getTotalRemainingCount('stu-a')).toBe(3);
      expect(state.currentCourseEnrollments().map(e => e.studentId)).toEqual(['stu-a']);

      component.handleSelectSession('session-b');
      flushCourseData([saved('stu-b', 'registered', null), registered('session-b', 'stu-a', '測試學員甲')]);
      await settle();
      expect(names()).toEqual(['測試學員甲']);
    });

    it('已結束課堂可選已報名但不在名冊者，送出 attended 並計入營收', async () => {
      await endSession();
      expect(names()).toEqual([]);
      await open();
      expect(query('#makeupHint').textContent).toContain('將登記為已出席並扣 1 堂');
      expect(optionIds()).toEqual(['stu-a', 'stu-b']);
      await pick('stu-a');
      press(submit);
      const req = httpMock.expectOne(url('stu-a'));
      expect(req.request.body.status).toBe('attended');
      req.flush({ ...saved('stu-a', 'attended', 500), activePack: pack(2) });
      httpMock.expectOne(`${api}/students`).flush(roster(2));
      flushCourseData([saved('stu-a', 'attended', 500)]);
      await settle();
      expect(names()).toEqual(['測試學員甲']);
      expect(state.currentSessionFinancials().effectiveRevenue).toBe(500);
      expect(state.getTotalRemainingCount('stu-a')).toBe(2);
      expect(removeButton().disabled).toBeFalse();
    });

    it('停留於頁面至下課後才開啟彈窗時，以開啟當下判斷為已結束', async () => {
      setClock('2026-10-03T15:30:00+08:00');
      await open();
      await pick('stu-b');
      press(submit);
      const req = httpMock.expectOne(url('stu-b'));
      expect(req.request.body.status).toBe('attended');
      await reject(req, 400);
    });

    it('未報名期班者之「移出期班」停用', async () => {
      await endSession([saved('stu-b', 'attended', 500)]);
      expect(names()).toEqual(['測試學員乙']);
      expect(removeButton().disabled).toBeTrue();
    });

    it('所選課堂已取消時停用入口', async () => {
      state.sessions.update(list => list.map(s => ({ ...s, status: 'cancelled' as const })));
      await settle();
      expect(query<HTMLButtonElement>(openButton).disabled).toBeTrue();
      component.openMakeupModal();
      await settle();
      expect(query(dialog)).toBeNull();
    });

    it('彈窗開啟期間課堂已變更時顯示說明且不送出', async () => {
      await open();
      await pick('stu-b');
      // stu-b 已在 session-b 名冊，仍須優先說明課堂已變更
      state.setSelectedSession('session-b');
      flushCourseData([{ ...saved('stu-b', 'registered', null), sessionId: 'session-b' }]);
      await settle();
      press(submit);
      expect(query(`${dialog} [role="alert"]`).textContent).toContain('課堂已變更，本次補登未送出');
      httpMock.expectNone(url('stu-b'));
      httpMock.expectNone(`${api}/sessions/session-b/attendance/stu-b`);
      expect(document.activeElement).toBe(query('#makeupStudent'));
    });

    it('未選擇學員時顯示錯誤且不送出', async () => {
      await open();
      press(submit);
      expect(query(`${dialog} [role="alert"]`).textContent).toContain('請選擇要補登的學員');
    });

    for (const status of [400, 500, 0]) {
      it(`送出中不可重複送出或關閉；回應 ${status} 時顯示錯誤、名冊不變，焦點移回選單`, async () => {
        await endSession();
        await open();
        await pick('stu-b');
        press(submit);
        const req = httpMock.expectOne(url('stu-b'));
        expect(query<HTMLButtonElement>(submit).disabled).toBeTrue();
        component.submitMakeup();
        press('.modal-backdrop');
        expect(query(dialog)).not.toBeNull();

        if (status === 400) req.flush({ detail: '該學員已無剩餘堂數' }, { status, statusText: 'Error' });
        else await reject(req, status);
        await settle();
        const message = query(`${dialog} [role="alert"]`).textContent!;
        expect(message).toContain(status === 400 ? '該學員已無剩餘堂數' : status === 500 ? '測試錯誤' : '無法連線至伺服器');
        expect(names()).toEqual([]);
        expect(state.attendance()).toEqual([]);
        expect(query<HTMLButtonElement>(submit).disabled).toBeFalse();
        expect(document.activeElement).toBe(query('#makeupStudent'));
        escape();
        expect(query(dialog)).toBeNull();
      });
    }

    it('彈窗標示為對話框與必填，開啟後焦點在選單，Escape 關閉', async () => {
      await open();
      const el = query(dialog);
      expect(el.getAttribute('role')).toBe('dialog');
      expect(el.getAttribute('aria-modal')).toBe('true');
      expect(query(`#${el.getAttribute('aria-labelledby')}`).textContent).toContain('補登本堂學員');
      const select = query<HTMLSelectElement>('#makeupStudent');
      expect(select.required).toBeTrue();
      expect(select.getAttribute('aria-required')).toBe('true');
      expect(document.activeElement).toBe(select);
      escape();
      expect(query(dialog)).toBeNull();
    });

    it('所有學員皆在名冊時顯示提示，焦點仍在選單', async () => {
      await endSession([saved('stu-a', 'attended', 500), saved('stu-b', 'attended', 500)]);
      await open();
      expect(optionIds()).toEqual([]);
      expect(query('#makeupStudent').textContent).toContain('所有學員皆已在本堂名冊');
      expect(document.activeElement).toBe(query('#makeupStudent'));
    });

    it('手機寬度下名冊標題列之兩個按鈕各佔整列且觸控高度至少 44px', () => {
      expect(window.matchMedia('(max-width: 767px)').matches).toBeTrue();
      const container = query('.table-header-buttons');
      for (const selector of [openButton, '.btn-enroll-student']) {
        const rect = query(selector).getBoundingClientRect();
        expect(rect.width).withContext(selector).toBeCloseTo(container.getBoundingClientRect().width, 0);
        expect(rect.height).withContext(selector).toBeGreaterThanOrEqual(44);
      }
    });
  });

});
