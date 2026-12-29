import { ComponentFixture, TestBed, fakeAsync, tick } from '@angular/core/testing';
import { provideHttpClient } from '@angular/common/http';
import { HttpTestingController, provideHttpClientTesting, TestRequest } from '@angular/common/http/testing';
import { StudentManagementComponent } from './student-management.component';
import { AuthService, BalletStateService, TicketPack, User } from '@libs/ballet/data-access';

const ADMIN_USER: User = { id: 'usr-admin', displayName: '管理員', role: 'admin', isLinked: true };
const TEACHER_USER: User = { id: 'usr-teacher', displayName: '授課老師', role: 'teacher', isLinked: true };

// 以遠期日期固定票卡，避免測試隨系統日期漂移
const specPacks = (): TicketPack[] => [
  { id: 'pack-spec-active', studentId: 'stu-1', type: '10_class', totalCount: 10, remainingCount: 3, purchaseDate: '2099-02-01', expiryDate: '2099-12-31', status: 'active', pricePaid: 5000 },
  { id: 'pack-spec-depleted', studentId: 'stu-1', type: '5_class', totalCount: 5, remainingCount: 0, purchaseDate: '2099-01-01', expiryDate: '2099-12-31', status: 'depleted', pricePaid: 2500 }
];

describe('StudentManagementComponent (票卡管理員權限與逐堂微調)', () => {
  let fixture: ComponentFixture<StudentManagementComponent>;
  let component: StudentManagementComponent;
  let state: BalletStateService;
  let auth: AuthService;

  const el = (): HTMLElement => fixture.nativeElement as HTMLElement;
  const packRows = (): HTMLTableRowElement[] =>
    Array.from(el().querySelectorAll<HTMLTableRowElement>('.packs-table tbody tr'));

  const render = (user: User): void => {
    auth.currentUser.set(user);
    fixture = TestBed.createComponent(StudentManagementComponent);
    component = fixture.componentInstance;
    component.selectStudentForHistory('stu-1');
    fixture.detectChanges();
  };

  beforeEach(async () => {
    localStorage.clear();
    await TestBed.configureTestingModule({
      imports: [StudentManagementComponent]
    }).compileComponents();

    state = TestBed.inject(BalletStateService);
    state.resetMockData();
    state.ticketPacks.set(specPacks());
    auth = TestBed.inject(AuthService);
  });

  afterEach(() => {
    localStorage.clear();
  });

  describe('管理員 (admin)', () => {
    beforeEach(() => render(ADMIN_USER));

    it('應渲染快速加購 .quick-recharge-group 與每列 .pack-adjust-controls', () => {
      expect(el().querySelector('.quick-recharge-group')).toBeTruthy();
      expect(packRows().length).toBe(2);
      expect(el().querySelectorAll('.pack-adjust-controls').length).toBe(2);
    });

    it('remainingCount 為 0 的票卡 -1 按鈕應為 disabled，其餘可點擊', () => {
      const [activeRow, depletedRow] = packRows();
      const activeDec = activeRow.querySelector<HTMLButtonElement>('.btn-pack-decrease')!;
      const depletedDec = depletedRow.querySelector<HTMLButtonElement>('.btn-pack-decrease')!;
      const depletedInc = depletedRow.querySelector<HTMLButtonElement>('.btn-pack-increase')!;

      expect(activeDec.disabled).toBeFalse();
      expect(depletedDec.disabled).toBeTrue();
      expect(depletedInc.disabled).toBeFalse();
    });

    it('點擊 +1 經確認後應呼叫 state.adjustTicketPackCount 並即時更新剩餘堂數與統計', () => {
      spyOn(window, 'confirm').and.returnValue(true);
      spyOn(window, 'alert');
      const adjustSpy = spyOn(state, 'adjustTicketPackCount').and.callThrough();

      packRows()[0].querySelector<HTMLButtonElement>('.btn-pack-increase')!.click();
      fixture.detectChanges();

      expect(adjustSpy).toHaveBeenCalledWith('pack-spec-active', 1);
      expect(packRows()[0].querySelector('.pack-remaining-value')!.textContent).toContain('4 堂');
      expect(el().querySelector('.highlight-remaining')!.textContent).toContain('4 堂');
    });

    it('點擊 -1 經確認後應扣減 1 堂', () => {
      spyOn(window, 'confirm').and.returnValue(true);
      spyOn(window, 'alert');
      const adjustSpy = spyOn(state, 'adjustTicketPackCount').and.callThrough();

      packRows()[0].querySelector<HTMLButtonElement>('.btn-pack-decrease')!.click();
      fixture.detectChanges();

      expect(adjustSpy).toHaveBeenCalledWith('pack-spec-active', -1);
      expect(packRows()[0].querySelector('.pack-remaining-value')!.textContent).toContain('2 堂');
    });

    it('取消確認對話框時不應調整堂數', () => {
      spyOn(window, 'confirm').and.returnValue(false);
      const adjustSpy = spyOn(state, 'adjustTicketPackCount');

      packRows()[0].querySelector<HTMLButtonElement>('.btn-pack-increase')!.click();
      fixture.detectChanges();

      expect(adjustSpy).not.toHaveBeenCalled();
      expect(packRows()[0].querySelector('.pack-remaining-value')!.textContent).toContain('3 堂');
    });

    it('remainingCount 為 0 時直接呼叫 handleAdjustPack(-1) 不應跳出確認或調整', () => {
      const confirmSpy = spyOn(window, 'confirm').and.returnValue(true);
      const adjustSpy = spyOn(state, 'adjustTicketPackCount');
      const stu = component.selectedStudentForHistory()!;
      const depleted = state.ticketPacks().find(p => p.id === 'pack-spec-depleted')!;

      component.handleAdjustPack(stu, depleted, -1);

      expect(confirmSpy).not.toHaveBeenCalled();
      expect(adjustSpy).not.toHaveBeenCalled();
    });

    it('packAdjustError 有值時應於票卡卡片顯示 .pack-adjust-error 提示', () => {
      expect(el().querySelector('.pack-adjust-error')).toBeNull();

      state.packAdjustError.set('票卡剩餘堂數已為 0，無法再扣減');
      fixture.detectChanges();

      const alertEl = el().querySelector('.packs-history-card .pack-adjust-error');
      expect(alertEl).toBeTruthy();
      expect(alertEl!.getAttribute('role')).toBe('alert');
      expect(alertEl!.textContent).toContain('票卡剩餘堂數已為 0，無法再扣減');
    });

    it('票卡同步中時該列 +1 / -1 按鈕皆應 disabled，其他票卡不受影響', () => {
      state.pendingPackAdjustIds.set(new Set(['pack-spec-active']));
      fixture.detectChanges();

      const [activeRow, depletedRow] = packRows();
      expect(activeRow.querySelector<HTMLButtonElement>('.btn-pack-decrease')!.disabled).toBeTrue();
      expect(activeRow.querySelector<HTMLButtonElement>('.btn-pack-increase')!.disabled).toBeTrue();
      expect(depletedRow.querySelector<HTMLButtonElement>('.btn-pack-increase')!.disabled).toBeFalse();
    });

    it('+1 / -1 按鈕 aria-label 應以可見文字開頭並標示票卡方案與購買日', () => {
      const activeRow = packRows()[0];
      const decLabel = activeRow.querySelector('.btn-pack-decrease')!.getAttribute('aria-label')!;
      const incLabel = activeRow.querySelector('.btn-pack-increase')!.getAttribute('aria-label')!;

      expect(decLabel.startsWith('-1')).toBeTrue();
      expect(decLabel).toContain('10 堂常規方案');
      expect(decLabel).toContain('2099-02-01');
      expect(incLabel.startsWith('+1')).toBeTrue();
      expect(incLabel).toContain('2099-02-01');
    });

    it('切換至其他學員時應清除 packAdjustError 並移除 .pack-adjust-error', () => {
      state.packAdjustError.set('票卡剩餘堂數已為 0，無法再扣減');
      fixture.detectChanges();
      expect(el().querySelector('.pack-adjust-error')).toBeTruthy();

      component.selectStudentForHistory('stu-2');
      fixture.detectChanges();

      expect(el().querySelector('.pack-adjust-error')).toBeNull();
      expect(state.packAdjustError()).toBeNull();
    });

    it('同一學員之票卡異動（如回滾）不應清除 packAdjustError', () => {
      state.packAdjustError.set('票卡堂數調整失敗，已還原');
      fixture.detectChanges();

      state.ticketPacks.set(state.ticketPacks().map(p => (p.id === 'pack-spec-active' ? { ...p, remainingCount: 2 } : p)));
      fixture.detectChanges();

      expect(state.packAdjustError()).toBe('票卡堂數調整失敗，已還原');
      expect(el().querySelector('.pack-adjust-error')).toBeTruthy();
    });

    it('膠囊步進器應依序呈現 減號按鈕 / 剩餘堂數 / 加號按鈕，且按鈕為 SVG 圖示而非 -1 / +1 文字', () => {
      const controls = packRows()[0].querySelector('.pack-adjust-controls')!;
      const children = Array.from(controls.children);

      expect(children.length).toBe(3);
      expect(children[0].classList.contains('btn-pack-decrease')).toBeTrue();
      expect(children[1].classList.contains('pack-remaining-value')).toBeTrue();
      expect(children[1].textContent).toContain('3 堂');
      expect(children[2].classList.contains('btn-pack-increase')).toBeTrue();

      for (const btn of [children[0], children[2]]) {
        expect(btn.querySelector('svg')).toBeTruthy();
        expect(btn.querySelector('svg')!.getAttribute('aria-hidden')).toBe('true');
        expect(btn.textContent).not.toContain('-1');
        expect(btn.textContent).not.toContain('+1');
      }
    });

    it('新增學員彈窗應渲染初始票卡設定並預設 10_class', () => {
      component.openAddStudentModal();
      fixture.detectChanges();

      expect(el().querySelector('#newStudentPack')).toBeTruthy();
      expect(el().querySelectorAll('.form-card-body .form-section').length).toBe(2);
      expect(component.newStudentPackType()).toBe('10_class');
    });
  });

  describe('新增學員同步失敗提示與建立中停用操作', () => {
    const detailButtons = (): HTMLButtonElement[] =>
      Array.from(
        el().querySelectorAll<HTMLButtonElement>(
          '.btn-profile-edit, .btn-profile-delete, .btn-save-notes, .btn-quick-pack, .btn-pack-adjust'
        )
      );

    it('studentCreateError 為 null 時不應渲染 app-dismissible-alert', () => {
      render(ADMIN_USER);

      expect(el().querySelector('app-dismissible-alert')).toBeNull();
    });

    it('studentCreateError 有值時應以 role="alert" 顯示訊息', () => {
      render(ADMIN_USER);

      state.studentCreateError.set('新增學員【王小美】失敗：電話號碼或學員 ID 已存在');
      fixture.detectChanges();

      const alertEl = el().querySelector('app-dismissible-alert [role="alert"]');
      expect(alertEl).toBeTruthy();
      expect(alertEl!.textContent).toContain('新增學員【王小美】失敗：電話號碼或學員 ID 已存在');
    });

    it('點擊關閉按鈕應清除 studentCreateError 並移除提示', () => {
      render(ADMIN_USER);
      state.studentCreateError.set('無法連線伺服器，學員【王小美】尚未同步');
      fixture.detectChanges();

      const dismiss = el().querySelector<HTMLButtonElement>('app-dismissible-alert button')!;
      expect(dismiss.getAttribute('aria-label')).toBe('關閉新增學員錯誤訊息');
      dismiss.click();
      fixture.detectChanges();

      expect(state.studentCreateError()).toBeNull();
      expect(el().querySelector('app-dismissible-alert')).toBeNull();
    });

    it('離開頁面時清除已顯示之 studentCreateError；離開後才抵達者於下次進入時顯示', () => {
      render(ADMIN_USER);
      state.studentCreateError.set('新增學員【測試學員甲】失敗：伺服器發生錯誤');
      fixture.destroy();
      expect(state.studentCreateError()).toBeNull();

      state.studentCreateError.set('新增學員【測試學員乙】失敗：伺服器發生錯誤');
      render(ADMIN_USER);
      expect(el().querySelector('app-dismissible-alert [role="alert"]')!.textContent).toContain('測試學員乙');
    });

    it('submitAddStudent 不應在伺服器回應前跳出成功 alert', () => {
      render(ADMIN_USER);
      const alertSpy = spyOn(window, 'alert');

      component.openAddStudentModal();
      component.newStudentName.set('待同步學員');
      component.submitAddStudent();
      fixture.detectChanges();

      expect(alertSpy).not.toHaveBeenCalled();
      expect(component.showAddStudentModal()).toBeFalse();
      expect(state.students().some(s => s.name === '待同步學員')).toBeTrue();
    });

    it('建立中學員之編輯、移除、備註、加購與逐堂微調按鈕皆應 disabled', () => {
      render(ADMIN_USER);
      state.pendingStudentCreateIds.set(new Set(['stu-1']));
      fixture.detectChanges();

      const buttons = detailButtons();
      expect(el().querySelector('.btn-profile-edit')).toBeTruthy();
      expect(el().querySelector('.btn-profile-delete')).toBeTruthy();
      expect(el().querySelector('.btn-save-notes')).toBeTruthy();
      expect(el().querySelectorAll('.btn-quick-pack').length).toBe(3);
      expect(el().querySelector('.btn-quick-extend')).toBeNull();
      expect(el().querySelectorAll('.btn-pack-adjust').length).toBe(4);
      expect(buttons.every(b => b.disabled)).toBeTrue();
    });

    it('其他學員建立中時，目前學員之操作按鈕不受影響', () => {
      render(ADMIN_USER);
      state.pendingStudentCreateIds.set(new Set(['stu-other']));
      fixture.detectChanges();

      expect(el().querySelector<HTMLButtonElement>('.btn-profile-edit')!.disabled).toBeFalse();
      expect(el().querySelector<HTMLButtonElement>('.btn-profile-delete')!.disabled).toBeFalse();
      expect(el().querySelector<HTMLButtonElement>('.btn-save-notes')!.disabled).toBeFalse();
      expect(el().querySelector<HTMLButtonElement>('.btn-quick-5')!.disabled).toBeFalse();
      expect(el().querySelector<HTMLButtonElement>('.btn-quick-10')!.disabled).toBeFalse();
      expect(el().querySelector('.btn-quick-extend')).toBeNull();
      const [activeRow] = packRows();
      expect(activeRow.querySelector<HTMLButtonElement>('.btn-pack-decrease')!.disabled).toBeFalse();
      expect(activeRow.querySelector<HTMLButtonElement>('.btn-pack-increase')!.disabled).toBeFalse();
    });

    it('授課老師檢視建立中學員時，編輯、移除與備註按鈕亦應 disabled', () => {
      render(TEACHER_USER);
      state.pendingStudentCreateIds.set(new Set(['stu-1']));
      fixture.detectChanges();

      expect(el().querySelector<HTMLButtonElement>('.btn-profile-edit')!.disabled).toBeTrue();
      expect(el().querySelector<HTMLButtonElement>('.btn-profile-delete')!.disabled).toBeTrue();
      expect(el().querySelector<HTMLButtonElement>('.btn-save-notes')!.disabled).toBeTrue();
    });
  });

  describe('授課老師 (teacher)', () => {
    beforeEach(() => render(TEACHER_USER));

    it('不應渲染 .quick-recharge-group 與 .pack-adjust-controls，但保留標題與剩餘堂數文字', () => {
      expect(el().querySelector('.quick-recharge-group')).toBeNull();
      expect(el().querySelector('.pack-adjust-controls')).toBeNull();
      expect(el().querySelector('.btn-pack-adjust')).toBeNull();
      expect(el().querySelector('.packs-history-card .section-title-group')).toBeTruthy();
      expect(packRows()[0].querySelector('.pack-remaining-value')!.textContent).toContain('3 堂');
    });

    it('新增學員彈窗不應渲染初始票卡設定 .form-section，且預設 none', () => {
      component.openAddStudentModal();
      fixture.detectChanges();

      expect(el().querySelector('#newStudentPack')).toBeNull();
      expect(el().textContent).not.toContain('初始票卡設定');
      expect(el().querySelectorAll('.form-card-body .form-section').length).toBe(1);
      expect(component.newStudentPackType()).toBe('none');
    });

    it('submitAddStudent 即使 newStudentPackType 為 10_class 仍送出 initialPackType: none 且不建立票卡', () => {
      spyOn(window, 'alert');
      const addSpy = spyOn(state, 'addStudent').and.callThrough();

      component.openAddStudentModal();
      component.newStudentName.set('老師新增學員');
      component.newStudentPackType.set('10_class');
      component.submitAddStudent();

      expect(addSpy).toHaveBeenCalledWith(jasmine.objectContaining({ name: '老師新增學員', initialPackType: 'none' }));
      const created = state.students().find(s => s.name === '老師新增學員')!;
      expect(created).toBeTruthy();
      expect(state.ticketPacks().some(p => p.studentId === created.id)).toBeFalse();
    });

    it('同一元件由 teacher 切換為 admin 後，detectChanges 應顯示 .pack-adjust-controls', () => {
      expect(el().querySelector('.pack-adjust-controls')).toBeNull();

      auth.currentUser.set(ADMIN_USER);
      fixture.detectChanges();

      expect(el().querySelectorAll('.pack-adjust-controls').length).toBe(2);
      expect(el().querySelector('.quick-recharge-group')).toBeTruthy();
    });

    it('handleAdjustPack / handleAddPack 對非管理員應直接返回', () => {
      const confirmSpy = spyOn(window, 'confirm').and.returnValue(true);
      const adjustSpy = spyOn(state, 'adjustTicketPackCount');
      const addPackSpy = spyOn(state, 'addTicketPack');
      const stu = component.selectedStudentForHistory()!;
      const active = state.ticketPacks().find(p => p.id === 'pack-spec-active')!;

      component.handleAdjustPack(stu, active, 1);
      component.handleAddPack(stu, '10_class');

      expect(confirmSpy).not.toHaveBeenCalled();
      expect(adjustSpy).not.toHaveBeenCalled();
      expect(addPackSpy).not.toHaveBeenCalled();
    });
  });

  describe('票卡不顯示期效資訊', () => {
    const VALIDITY_TERMS = ['到期', '過期', '已逾期', '效期', '展延'];
    const PAST_EXPIRY = '2020-03-01';
    const nearExpiry = (): string => new Date(Date.now() + 3 * 24 * 60 * 60 * 1000).toISOString().slice(0, 10);
    const validityPacks = (nearExpiryDate: string = nearExpiry()): TicketPack[] => [
      { id: 'pack-spec-past', studentId: 'stu-1', type: '5_class', totalCount: 5, remainingCount: 2, purchaseDate: '2020-01-01', expiryDate: PAST_EXPIRY, status: 'expired', pricePaid: 2500 },
      { id: 'pack-spec-near', studentId: 'stu-1', type: '10_class', totalCount: 10, remainingCount: 4, purchaseDate: '2026-10-01', expiryDate: nearExpiryDate, status: 'active', pricePaid: 5000 },
      { id: 'pack-spec-used', studentId: 'stu-1', type: '5_class', totalCount: 5, remainingCount: 0, purchaseDate: '2019-01-01', expiryDate: '2019-03-01', status: 'expired', pricePaid: 2500 }
    ];
    const headerTexts = (): string[] =>
      Array.from(el().querySelectorAll('.packs-table thead th')).map(th => th.textContent!.trim());
    const selectedItemBadge = (): HTMLElement =>
      el().querySelector<HTMLElement>('.student-list-item.active .student-item-pack-badge')!;
    const remainingStatDesc = (): string =>
      el().querySelector('.highlight-remaining')!.parentElement!.querySelector('.stat-desc')!.textContent!.trim();
    const expectNoValidityText = (text: string): void => {
      for (const term of VALIDITY_TERMS) {
        expect(text).not.toContain(term);
      }
    };
    const mobileGridTable = (): HTMLElement => {
      const table = el().querySelector<HTMLElement>('.packs-table')!;
      expect(getComputedStyle(table).display).withContext('票卡表應處於手機寬度的 grid 版面').toBe('grid');
      return table;
    };
    const visibleHeaderCells = (): HTMLElement[] =>
      Array.from(el().querySelectorAll<HTMLElement>('.packs-table thead th')).filter(
        th => getComputedStyle(th).display !== 'none'
      );
    const expectFiveColumnHeaderRow = (table: HTMLElement): void => {
      expect(getComputedStyle(table).gridTemplateColumns.split(' ').length).toBe(5);
      const headers = visibleHeaderCells();
      expect(headers.map(th => th.textContent!.trim())).toEqual(['方案名稱', '總堂數', '購買日期', '實付金額', '票卡狀態']);
      const rects = headers.map(th => th.getBoundingClientRect());
      for (let i = 1; i < rects.length; i++) {
        expect(Math.abs(rects[i].top - rects[0].top)).toBeLessThanOrEqual(1);
        expect(rects[i].left).toBeGreaterThanOrEqual(rects[i - 1].right - 1);
      }
    };

    it('到期日已過或接近今日的票卡：整頁不出現期效字樣、到期日與展延按鈕', () => {
      const nearExpiryDate = nearExpiry();
      state.ticketPacks.set(validityPacks(nearExpiryDate));
      render(ADMIN_USER);

      expectNoValidityText(el().textContent!);
      expect(el().textContent).not.toContain(PAST_EXPIRY);
      expect(el().textContent).not.toContain(nearExpiryDate);
      expect(el().querySelector('.btn-quick-extend')).toBeNull();
      expect(el().querySelector('.status-expired')).toBeNull();
      expect(el().querySelector('.badge-danger')).toBeNull();
      expect(el().querySelectorAll('.quick-recharge-group .btn-quick-pack').length).toBe(3);
      for (const btn of Array.from(el().querySelectorAll<HTMLButtonElement>('.btn-quick-pack'))) {
        expectNoValidityText(btn.title);
        expect(btn.title).not.toContain('天');
      }
    });

    it('票卡表為 6 欄且不含到期日欄，每列儲存格數與表頭一致', () => {
      state.ticketPacks.set(validityPacks());
      render(ADMIN_USER);

      expect(headerTexts()).toEqual(['方案名稱', '總堂數', '剩餘堂數', '購買日期', '實付金額', '票卡狀態']);
      expect(packRows().length).toBe(3);
      for (const row of packRows()) {
        expect(row.cells.length).toBe(6);
      }
    });

    it('票卡狀態依剩餘堂數顯示「使用中」或「已用畢」，不留空標籤', () => {
      state.ticketPacks.set(validityPacks());
      render(ADMIN_USER);

      const pillByPack = new Map(
        packRows().map(row => [
          row.querySelector('.pack-adjust-controls')!.getAttribute('aria-label')!,
          row.querySelector<HTMLElement>('.status-pill')!
        ])
      );
      const pillFor = (purchaseDate: string): HTMLElement =>
        Array.from(pillByPack.entries()).find(([label]) => label.includes(purchaseDate))![1];

      expect(pillFor('2020-01-01').textContent!.trim()).toBe('使用中');
      expect(pillFor('2020-01-01').classList.contains('status-active')).toBeTrue();
      expect(pillFor('2026-10-01').textContent!.trim()).toBe('使用中');
      expect(pillFor('2019-01-01').textContent!.trim()).toBe('已用畢');
      expect(pillFor('2019-01-01').classList.contains('status-depleted')).toBeTrue();
    });

    it('側欄徽章與「當前剩餘」統計卡以所有票卡剩餘堂數加總顯示', () => {
      state.ticketPacks.set(validityPacks());
      render(ADMIN_USER);

      expect(selectedItemBadge().textContent!.trim()).toBe('剩 6 堂');
      expect(el().querySelector('.highlight-remaining')!.textContent).toContain('6 堂');
      expect(remainingStatDesc()).toBe('所有可用票卡合計');
    });

    it('學員沒有任何票卡時：空列橫跨 6 欄，徽章與統計說明仍有文字', () => {
      state.ticketPacks.set([]);
      render(ADMIN_USER);

      const emptyCell = el().querySelector<HTMLTableCellElement>('.packs-table .empty-table-cell')!;
      expect(emptyCell.colSpan).toBe(6);
      expect(emptyCell.textContent!.trim()).toBe('尚無票卡購買記錄');
      expect(selectedItemBadge().textContent!.trim()).toBe('無有效票');
      expect(remainingStatDesc()).toBe('尚無可用票卡');
    });

    it('所有票卡皆已用畢時統計說明為「尚無可用票卡」', () => {
      state.ticketPacks.set(validityPacks().filter(p => p.remainingCount === 0));
      render(ADMIN_USER);

      expect(el().querySelector('.highlight-remaining')!.textContent).toContain('0 堂');
      expect(remainingStatDesc()).toBe('尚無可用票卡');
      expect(selectedItemBadge().textContent!.trim()).toBe('無有效票');
    });

    it('每個側欄徽章與統計說明皆有文字', () => {
      state.ticketPacks.set(validityPacks());
      render(ADMIN_USER);

      const badges = Array.from(el().querySelectorAll('.student-item-pack-badge'));
      const descs = Array.from(el().querySelectorAll('.stat-mini-card .stat-desc'));
      expect(badges.length).toBe(state.students().length);
      expect(badges.every(b => b.textContent!.trim().length > 0)).toBeTrue();
      expect(descs.length).toBeGreaterThan(0);
      expect(descs.every(d => d.textContent!.trim().length > 0)).toBeTrue();
    });

    it('授課老師檢視時同樣不出現期效字樣與到期日', () => {
      state.ticketPacks.set(validityPacks());
      render(TEACHER_USER);

      expectNoValidityText(el().textContent!);
      expect(el().textContent).not.toContain(PAST_EXPIRY);
      expect(headerTexts().length).toBe(6);
      expect(el().querySelector('.quick-recharge-group')).toBeNull();
    });

    it('新增學員彈窗的初始方案選項不含天數與效期', () => {
      render(ADMIN_USER);
      component.openAddStudentModal();
      fixture.detectChanges();

      const options = Array.from(el().querySelectorAll<HTMLOptionElement>('#newStudentPack option'));
      expect(options.map(o => o.textContent!.trim())).toEqual([
        '暫不儲值（僅建立名冊）',
        '單堂體驗課優惠方案（1 堂 / NT$ 400）',
        '＋ 5 堂課票卡（NT$ 3,000）',
        '＋ 10 堂課票卡（NT$ 6,000）'
      ]);
    });

    it('儲值確認訊息不含效期天數，仍以原天數建立票卡', () => {
      render(ADMIN_USER);
      const addPackSpy = spyOn(state, 'addTicketPack').and.callThrough();
      const stu = component.selectedStudentForHistory()!;

      for (const type of ['5_class', 'trial'] as const) {
        component.handleAddPack(stu, type);
        fixture.detectChanges();
        const dialog = el().querySelector('.pack-purchase-dialog')!;
        expectNoValidityText(dialog.textContent!);
        expect(dialog.textContent).not.toContain('天');
        dialog.querySelector<HTMLButtonElement>('.btn-submit')!.click();
        fixture.detectChanges();
        expect(el().querySelector('.pack-purchase-dialog')).toBeNull();
      }
      const packId = jasmine.stringMatching(/^pack-/) as unknown as string;
      expect(addPackSpy).toHaveBeenCalledWith('stu-1', '5_class', 5, 60, undefined, packId);
      expect(addPackSpy).toHaveBeenCalledWith('stu-1', 'trial', 1, 14, undefined, packId);
      const created = state.ticketPacks().find(p => p.type === 'trial')!;
      expect(created.pricePaid).toBe(400);
      expect(created.expiryDate).toMatch(/^\d{4}-\d{2}-\d{2}$/);
      expect(created.status).toBe('active');
    });

    it('手機寬度下票卡表為 5 欄 grid，其餘欄位回填在方案名稱同一列', () => {
      state.ticketPacks.set(validityPacks());
      render(ADMIN_USER);

      const table = mobileGridTable();

      expect(getComputedStyle(table).gridTemplateColumns.split(' ').length).toBe(5);
      const typeLefts = packRows().map(row => Math.round(row.cells[0].getBoundingClientRect().left));
      expect(new Set(typeLefts).size).toBe(1);
      for (const row of packRows()) {
        const typeTop = row.cells[0].getBoundingClientRect().top;
        for (const index of [1, 3, 4, 5]) {
          expect(Math.abs(row.cells[index].getBoundingClientRect().top - typeTop)).toBeLessThanOrEqual(1);
        }
        expect(row.cells[2].getBoundingClientRect().top).toBeGreaterThanOrEqual(row.cells[0].getBoundingClientRect().bottom - 1);
      }
    });

    it('手機寬度下沒有任何票卡時：表頭維持單列 5 欄，空列訊息橫跨整列並位於表頭下方', () => {
      state.ticketPacks.set([]);
      render(ADMIN_USER);

      const table = mobileGridTable();
      expectFiveColumnHeaderRow(table);

      const emptyCell = table.querySelector<HTMLElement>('td.empty-table-cell')!;
      expect(getComputedStyle(emptyCell).gridColumnStart).toBe('1');
      expect(getComputedStyle(emptyCell).gridColumnEnd).toBe('-1');

      const headerRects = visibleHeaderCells().map(th => th.getBoundingClientRect());
      const cellRect = emptyCell.getBoundingClientRect();
      expect(cellRect.top).toBeGreaterThanOrEqual(Math.max(...headerRects.map(rect => rect.bottom)) - 1);
      expect(Math.abs(cellRect.left - headerRects[0].left)).toBeLessThanOrEqual(1);
      expect(cellRect.right).toBeGreaterThan(headerRects[1].left);
    });

    it('授課老師於手機寬度下票卡表同為 5 欄 grid，每列 6 個儲存格，其餘欄位回填在方案名稱同一列', () => {
      state.ticketPacks.set(validityPacks());
      render(TEACHER_USER);

      const table = mobileGridTable();
      expectFiveColumnHeaderRow(table);

      expect(el().querySelector('.pack-adjust-controls')).toBeNull();
      expect(packRows().length).toBe(3);
      const typeLefts = packRows().map(row => Math.round(row.cells[0].getBoundingClientRect().left));
      expect(new Set(typeLefts).size).toBe(1);
      for (const row of packRows()) {
        expect(row.cells.length).toBe(6);
        const typeTop = row.cells[0].getBoundingClientRect().top;
        for (const index of [1, 3, 4, 5]) {
          expect(Math.abs(row.cells[index].getBoundingClientRect().top - typeTop)).toBeLessThanOrEqual(1);
        }
        expect(row.cells[2].getBoundingClientRect().top).toBeGreaterThanOrEqual(row.cells[0].getBoundingClientRect().bottom - 1);
      }
    });
  });
});

describe('StudentManagementComponent (手機版學員選擇器)', () => {
  let fixture: ComponentFixture<StudentManagementComponent>;
  let state: BalletStateService;
  let matchMediaSpy: jasmine.Spy;

  const el = (): HTMLElement => fixture.nativeElement as HTMLElement;
  const toggle = (): HTMLButtonElement | null => el().querySelector<HTMLButtonElement>('.student-picker-toggle');
  const panel = (): HTMLElement | null => el().querySelector<HTMLElement>('#students-picker-panel');
  const listItems = (): HTMLElement[] => Array.from(el().querySelectorAll<HTMLElement>('.student-list-item'));
  const emptyStateText = (): string => el().querySelector('.empty-student-selection')?.textContent?.trim() ?? '';
  const NO_STUDENTS_TEXT = '目前尚無學員，請點擊上方「新增學員」開始建立名單';

  const render = (): void => {
    fixture = TestBed.createComponent(StudentManagementComponent);
    fixture.detectChanges();
  };

  const setPhoneViewport = (isPhone: boolean): void => {
    matchMediaSpy.and.callFake(
      (query: string) => ({ matches: isPhone && query === '(max-width: 767px)', media: query }) as MediaQueryList
    );
  };

  beforeEach(async () => {
    localStorage.clear();
    await TestBed.configureTestingModule({
      imports: [StudentManagementComponent]
    }).compileComponents();

    state = TestBed.inject(BalletStateService);
    state.resetMockData();
    TestBed.inject(AuthService).currentUser.set(ADMIN_USER);
    matchMediaSpy = spyOn(window, 'matchMedia');
    setPhoneViewport(false);
  });

  afterEach(() => {
    localStorage.clear();
  });

  it('有學員時應渲染收合的選擇器並顯示目前學員姓名', () => {
    render();

    expect(el().querySelector('.students-sidebar')).toBeTruthy();
    expect(toggle()!.getAttribute('aria-expanded')).toBe('false');
    expect(toggle()!.getAttribute('aria-controls')).toBe('students-picker-panel');
    expect(toggle()!.querySelector('.picker-current-name')!.textContent!.trim()).toBe(state.studentsWithPacks()[0].name);
    expect(panel()!.classList.contains('is-open')).toBeFalse();
  });

  it('點擊切換鈕應展開清單，再次點擊應收合', () => {
    render();

    toggle()!.click();
    fixture.detectChanges();
    expect(toggle()!.getAttribute('aria-expanded')).toBe('true');
    expect(panel()!.classList.contains('is-open')).toBeTrue();

    toggle()!.click();
    fixture.detectChanges();
    expect(toggle()!.getAttribute('aria-expanded')).toBe('false');
    expect(panel()!.classList.contains('is-open')).toBeFalse();
  });

  it('手機視區選取另一位學員後應收合選擇器並將明細捲入視區', async () => {
    setPhoneViewport(true);
    render();
    // 將 fixture 視圖納入 ApplicationRef.tick：點擊後的 zone tick 先重新渲染再執行 afterNextRender
    fixture.autoDetectChanges();
    const target = state.studentsWithPacks()[1];
    const scrollSpy = spyOn(el().querySelector<HTMLElement>('.student-detail-panel')!, 'scrollIntoView');

    toggle()!.click();
    await fixture.whenStable();
    expect(toggle()!.getAttribute('aria-expanded')).toBe('true');
    expect(scrollSpy).not.toHaveBeenCalled();

    listItems()[1].click();
    await fixture.whenStable();

    expect(toggle()!.getAttribute('aria-expanded')).toBe('false');
    expect(panel()!.classList.contains('is-open')).toBeFalse();
    expect(toggle()!.querySelector('.picker-current-name')!.textContent!.trim()).toBe(target.name);
    expect(el().querySelector('.profile-name')!.textContent!.trim()).toBe(target.name);
    expect(scrollSpy).toHaveBeenCalledTimes(1);
  });

  it('768px 以上選取另一位學員後應收合選擇器但不捲動明細', async () => {
    render();
    fixture.autoDetectChanges();
    const target = state.studentsWithPacks()[1];
    const scrollSpy = spyOn(el().querySelector<HTMLElement>('.student-detail-panel')!, 'scrollIntoView');

    toggle()!.click();
    await fixture.whenStable();
    listItems()[1].click();
    await fixture.whenStable();

    expect(toggle()!.getAttribute('aria-expanded')).toBe('false');
    expect(el().querySelector('.profile-name')!.textContent!.trim()).toBe(target.name);
    expect(matchMediaSpy).toHaveBeenCalledWith('(max-width: 767px)');
    expect(scrollSpy).not.toHaveBeenCalled();
  });

  it('沒有任何學員時不應渲染側欄、切換鈕與清單面板，並顯示不指向清單的尚無學員提示', () => {
    state.students.set([]);
    render();

    expect(el().querySelector('.students-sidebar')).toBeNull();
    expect(toggle()).toBeNull();
    expect(panel()).toBeNull();
    expect(el().querySelector('.students-master-detail')!.classList.contains('has-students')).toBeFalse();
    expect(el().querySelector('.empty-student-selection')).toBeTruthy();
    expect(emptyStateText()).toBe(NO_STUDENTS_TEXT);
    expect(emptyStateText()).not.toContain('左側清單');
  });

  it('授課老師在沒有任何學員時應看到相同提示，且提示所指的新增學員按鈕存在', () => {
    TestBed.inject(AuthService).currentUser.set(TEACHER_USER);
    state.students.set([]);
    render();

    expect(emptyStateText()).toBe(NO_STUDENTS_TEXT);
    expect(el().querySelector('.btn-add-student')!.textContent).toContain('新增學員');
  });

  it('有學員時不應顯示尚無學員提示', () => {
    render();

    expect(el().querySelector('.empty-student-selection')).toBeNull();
  });

  it('學員全數移除後應一併移除已渲染的側欄', () => {
    render();
    expect(el().querySelector('.students-sidebar')).toBeTruthy();

    state.students.set([]);
    fixture.detectChanges();

    expect(el().querySelector('.students-sidebar')).toBeNull();
    expect(toggle()).toBeNull();
    expect(el().querySelector('.empty-student-selection')).toBeTruthy();
    expect(emptyStateText()).toBe(NO_STUDENTS_TEXT);
    expect(emptyStateText()).not.toContain('左側清單');
  });
});

describe('StudentManagementComponent (後端名冊載入失敗)', () => {
  const apiUrl = 'http://localhost:8010/api/v1';
  let httpMock: HttpTestingController;

  beforeEach(async () => {
    localStorage.clear();
    await TestBed.configureTestingModule({
      imports: [StudentManagementComponent],
      providers: [provideHttpClient(), provideHttpClientTesting()]
    }).compileComponents();
    httpMock = TestBed.inject(HttpTestingController);
  });

  afterEach(() => {
    httpMock.verify();
    localStorage.clear();
  });

  it('教務登入後名冊回應 500 時頁面顯示錯誤，且不顯示示範學員', () => {
    TestBed.inject(AuthService).currentUser.set(ADMIN_USER);
    const fixture = TestBed.createComponent(StudentManagementComponent);
    fixture.detectChanges();
    httpMock.expectOne(`${apiUrl}/courses`).flush([]);
    httpMock.expectOne(`${apiUrl}/students`).flush(null, { status: 500, statusText: 'Internal Server Error' });
    httpMock.expectOne(`${apiUrl}/sessions`).flush([]);
    fixture.detectChanges();

    const host = fixture.nativeElement as HTMLElement;
    expect(host.querySelector('app-dismissible-alert [role="alert"]')?.textContent).toContain('名冊與課堂資料載入失敗');
    expect(host.querySelectorAll('.student-list-item').length).toBe(0);
    expect(TestBed.inject(BalletStateService).students()).toEqual([]);
  });
});

describe('StudentManagementComponent (儲值須經伺服器確認)', () => {
  const api = 'http://localhost:8010/api/v1';
  let fixture: ComponentFixture<StudentManagementComponent>;
  let httpMock: HttpTestingController;

  const host = (): HTMLElement => fixture.nativeElement as HTMLElement;
  const dialog = (): HTMLElement | null => host().querySelector<HTMLElement>('.pack-purchase-dialog');
  const submitButton = (): HTMLButtonElement => dialog()!.querySelector<HTMLButtonElement>('.btn-submit')!;
  const packRows = (): number => host().querySelectorAll('.packs-table .pack-type-tag').length;
  const openDialog = (): void => {
    host().querySelector<HTMLButtonElement>('.btn-quick-5')!.click();
    fixture.detectChanges();
  };
  const submit = (): TestRequest => {
    submitButton().click();
    fixture.detectChanges();
    return httpMock.expectOne(`${api}/ticket-packs`);
  };
  const flushStudents = (ticketPacks: object[] = []): void => {
    httpMock.expectOne(`${api}/students`).flush([{ id: 'stu-a', name: '測試學員甲', registeredAt: '2026-10-01', ticketPacks }]);
    fixture.detectChanges();
  };

  beforeEach(async () => {
    localStorage.clear();
    await TestBed.configureTestingModule({
      imports: [StudentManagementComponent],
      providers: [provideHttpClient(), provideHttpClientTesting()]
    }).compileComponents();
    httpMock = TestBed.inject(HttpTestingController);
    TestBed.inject(AuthService).currentUser.set(ADMIN_USER);
    fixture = TestBed.createComponent(StudentManagementComponent);
    fixture.detectChanges();
    httpMock.expectOne(`${api}/courses`).flush([]);
    httpMock.expectOne(`${api}/students`).flush([{ id: 'stu-a', name: '測試學員甲', registeredAt: '2026-10-01', ticketPacks: [] }]);
    httpMock.expectOne(`${api}/sessions`).flush([]);
    fixture.detectChanges();
  });

  afterEach(() => {
    httpMock.verify();
    localStorage.clear();
  });

  for (const status of [400, 401, 500, 0]) {
    it(`儲值回應 ${status} 時顯示錯誤、保留彈窗，不顯示成功且票卡不變`, () => {
      openDialog();
      const req = submit();
      expect(submitButton().disabled).toBeTrue();
      expect(packRows()).toBe(0);

      if (status === 0) {
        req.error(new ProgressEvent('error'));
        flushStudents();
      } else {
        req.flush({ detail: '測試錯誤' }, { status, statusText: 'Error' });
      }
      fixture.detectChanges();

      const message = dialog()!.querySelector('[role="alert"]')!.textContent!;
      expect(message.trim()).not.toBe('');
      if (status === 0) expect(message).toContain('無法確認票卡是否已儲值');
      expect(host().querySelector('.pack-purchase-status')).toBeNull();
      expect(packRows()).toBe(0);
      expect(submitButton().disabled).toBeFalse();
    });
  }

  it('同一彈窗重試沿用票卡編號，接受後才顯示票卡與成功訊息；重新開啟則使用新編號', () => {
    openDialog();
    const first = submit();
    first.error(new ProgressEvent('error'));
    flushStudents();
    const retry = submit();
    expect(retry.request.body.id).toBe(first.request.body.id);

    retry.flush({
      ...retry.request.body, remainingCount: 5, purchaseDate: '2026-10-01', expiryDate: '2099-12-31', status: 'active'
    });
    fixture.detectChanges();
    expect(dialog()).toBeNull();
    expect(packRows()).toBe(1);
    expect(host().querySelector('.pack-purchase-status[role="status"]')!.textContent).toContain('已成功為學員儲值 5 堂課');

    spyOn(Math, 'random').and.returnValue(0.123456);
    spyOn(Date, 'now').and.returnValue(1);
    openDialog();
    const next = submit();
    expect(next.request.body.id).not.toBe(first.request.body.id);
    next.flush(null, { status: 500, statusText: 'Error' });
  });

  it('無法確認之儲值於關閉彈窗時再次載入餘額；明確失敗則不載入', () => {
    const cancel = (): void => {
      dialog()!.querySelector<HTMLButtonElement>('.btn-cancel')!.click();
      fixture.detectChanges();
    };
    openDialog();
    submit().flush(null, { status: 500, statusText: 'Error' });
    fixture.detectChanges();
    cancel();
    httpMock.expectNone(`${api}/students`);

    openDialog();
    const req = submit();
    req.error(new ProgressEvent('error'));
    flushStudents();
    expect(packRows()).toBe(0);
    cancel();
    flushStudents([{
      ...req.request.body, remainingCount: 5, purchaseDate: '2026-10-01', expiryDate: '2099-12-31', status: 'active'
    }]);
    expect(dialog()).toBeNull();
    expect(packRows()).toBe(1);
  });

  it('離開頁面後儲值才失敗時，於下次進入頁面顯示，關閉後移除', () => {
    openDialog();
    const req = submit();
    fixture.destroy();
    req.flush({ detail: '測試錯誤' }, { status: 500, statusText: 'Error' });

    fixture = TestBed.createComponent(StudentManagementComponent);
    fixture.detectChanges();
    expect(host().querySelector('app-dismissible-alert [role="alert"]')!.textContent)
      .toContain('【測試學員甲】票卡儲值失敗：測試錯誤');
    host().querySelector<HTMLButtonElement>('app-dismissible-alert button')!.click();
    fixture.detectChanges();
    expect(host().querySelector('app-dismissible-alert')).toBeNull();
  });

  it('開啟後焦點在確認按鈕，Escape 關閉彈窗', async () => {
    fixture.autoDetectChanges();
    host().querySelector<HTMLButtonElement>('.btn-quick-5')!.click();
    await fixture.whenStable();
    expect(document.activeElement).toBe(submitButton());

    submitButton().dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
    await fixture.whenStable();
    expect(dialog()).toBeNull();
  });
});

describe('StudentManagementComponent (學員資料、移除與備註須經伺服器確認)', () => {
  const api = 'http://localhost:8010/api/v1';
  const STUDENT_A = {
    id: 'stu-a', name: '測試學員甲', phone: '0900-000-001', emergencyContact: '測試聯絡人',
    notes: '甲的原備註', registeredAt: '2026-10-01', ticketPacks: []
  };
  const STUDENT_B = {
    id: 'stu-b', name: '測試學員乙', phone: '0900-000-002', emergencyContact: null,
    notes: '乙的原備註', registeredAt: '2026-10-01', ticketPacks: []
  };
  const FORM = '.session-form-card';
  let fixture: ComponentFixture<StudentManagementComponent>;
  let httpMock: HttpTestingController;
  let state: BalletStateService;
  let alertSpy: jasmine.Spy;
  let confirmSpy: jasmine.Spy;

  const host = (): HTMLElement => fixture.nativeElement as HTMLElement;
  // ngModel 以 microtask 寫入 value 與 disabled，須於渲染後再推進
  const settle = (ms = 0): void => {
    fixture.detectChanges();
    tick(ms);
    fixture.detectChanges();
  };
  const button = (selector: string): HTMLButtonElement => host().querySelector<HTMLButtonElement>(selector)!;
  const click = (selector: string): void => {
    host().querySelector<HTMLElement>(selector)!.click();
    settle();
  };
  const type = (selector: string, value: string): void => {
    const field = host().querySelector<HTMLInputElement | HTMLTextAreaElement>(selector)!;
    field.value = value;
    field.dispatchEvent(new Event('input'));
    settle();
  };
  const selectStudent = (index: number): void => {
    host().querySelectorAll<HTMLElement>('.student-list-item')[index].click();
    settle();
  };
  const textOf = (selector: string): string | null => host().querySelector(selector)?.textContent?.trim() ?? null;
  const pageErrors = (): string[] =>
    Array.from(host().querySelectorAll('app-dismissible-alert [role="alert"]')).map(e => e.textContent!.trim());
  const notesField = (): HTMLTextAreaElement => host().querySelector<HTMLTextAreaElement>('#detailStudentNotes')!;
  const expectRequest = (method: 'PUT' | 'DELETE', id = 'stu-a'): TestRequest =>
    httpMock.expectOne({ method, url: `${api}/students/${id}` });
  const accept = (req: TestRequest): void => {
    req.flush({ ...STUDENT_A, ...req.request.body });
    settle();
  };
  const reject = (req: TestRequest, status: number): void => {
    if (status === 0) req.error(new ProgressEvent('error'));
    else req.flush({ detail: '測試錯誤' }, { status, statusText: 'Error' });
    settle();
  };
  const reloadStudents = (students: object[] = [STUDENT_A, STUDENT_B]): void => {
    state.reloadStudents();
    httpMock.expectOne(`${api}/students`).flush(students);
    settle();
  };
  const saveNotes = (text: string): TestRequest => {
    type('#detailStudentNotes', text);
    click('.btn-save-notes');
    return expectRequest('PUT');
  };
  const flushInitialLoad = (): void => {
    httpMock.expectOne(`${api}/courses`).flush([]);
    httpMock.expectOne(`${api}/students`).flush([STUDENT_A, STUDENT_B]);
    httpMock.expectOne(`${api}/sessions`).flush([]);
    fixture.detectChanges();
  };

  beforeEach(async () => {
    localStorage.clear();
    await TestBed.configureTestingModule({
      imports: [StudentManagementComponent],
      providers: [provideHttpClient(), provideHttpClientTesting()]
    }).compileComponents();
    alertSpy = spyOn(window, 'alert');
    confirmSpy = spyOn(window, 'confirm').and.returnValue(true);
    httpMock = TestBed.inject(HttpTestingController);
    state = TestBed.inject(BalletStateService);
    TestBed.inject(AuthService).currentUser.set(ADMIN_USER);
    fixture = TestBed.createComponent(StudentManagementComponent);
    fixture.detectChanges();
    flushInitialLoad();
  });

  afterEach(() => {
    httpMock.verify();
    localStorage.clear();
  });

  describe('編輯學員資料', () => {
    const openForm = (): void => {
      settle();
      click('.btn-profile-edit');
    };

    for (const status of [400, 500, 0]) {
      it(`回應 ${status} 時表單保留輸入並顯示錯誤，不顯示成功；重試成功後才關閉`, fakeAsync(() => {
        openForm();
        type('#editStudentName', '測試學員甲改名');
        type('#editStudentPhone', '0900-000-009');
        click(`${FORM} .btn-submit`);
        reject(expectRequest('PUT'), status);

        expect(textOf(`${FORM} [role="alert"]`)).toContain(status === 0 ? '無法確認更新學員資料是否完成' : '測試錯誤');
        expect(host().querySelector<HTMLInputElement>('#editStudentName')!.value).toBe('測試學員甲改名');
        expect(host().querySelector<HTMLInputElement>('#editStudentPhone')!.value).toBe('0900-000-009');
        expect(textOf('.profile-name')).toBe('測試學員甲');
        expect(alertSpy).not.toHaveBeenCalled();
        expect(button(`${FORM} .btn-submit`).disabled).toBeFalse();
        expect(button(`${FORM} .btn-cancel`).disabled).toBeFalse();

        click(`${FORM} .btn-submit`);
        expect(host().querySelector(`${FORM} [role="alert"]`)).toBeNull();
        accept(expectRequest('PUT'));
        expect(host().querySelector(FORM)).toBeNull();
        expect(textOf('.profile-name')).toBe('測試學員甲改名');
      }));
    }

    it('等待回應時無法重複送出、取消或關閉；接受後才關閉表單並提示成功', fakeAsync(() => {
      openForm();
      type('#editStudentName', '測試學員甲改名');
      const submit = button(`${FORM} .btn-submit`);
      submit.click();
      submit.click();
      settle();
      const req = expectRequest('PUT');

      expect(req.request.body).toEqual({
        name: '測試學員甲改名', phone: '0900-000-001', emergencyContact: '測試聯絡人', notes: '甲的原備註'
      });
      for (const selector of ['.btn-submit', '.btn-cancel', '.close-btn']) {
        expect(button(`${FORM} ${selector}`).disabled).withContext(selector).toBeTrue();
      }
      expect(host().querySelector(`${FORM} .form-card-body`)!.hasAttribute('inert')).toBeTrue();
      click('.modal-backdrop');
      expect(host().querySelector(FORM)).toBeTruthy();
      expect(textOf('.profile-name')).toBe('測試學員甲');
      expect(alertSpy).not.toHaveBeenCalled();

      accept(req);
      expect(host().querySelector(FORM)).toBeNull();
      expect(textOf('.profile-name')).toBe('測試學員甲改名');
      expect(alertSpy).toHaveBeenCalledOnceWith('已更新學員【測試學員甲改名】的資料！');
    }));

    it('無法確認是否儲存時，關閉表單後重新載入學員資料並顯示伺服器內容', fakeAsync(() => {
      openForm();
      type('#editStudentName', '測試學員甲改名');
      click(`${FORM} .btn-submit`);
      reject(expectRequest('PUT'), 0);
      expect(host().querySelector(`${FORM} .form-card-body`)!.hasAttribute('inert')).toBeFalse();

      click(`${FORM} .btn-cancel`);
      httpMock.expectOne(`${api}/students`).flush([{ ...STUDENT_A, name: '測試學員甲改名' }, STUDENT_B]);
      settle();
      expect(textOf('.profile-name')).toBe('測試學員甲改名');
    }));

    it('儲存遭拒後關閉表單不重新載入', fakeAsync(() => {
      openForm();
      click(`${FORM} .btn-submit`);
      reject(expectRequest('PUT'), 400);
      click(`${FORM} .btn-cancel`);
      expect(host().querySelector(FORM)).toBeNull();
      httpMock.expectNone(`${api}/students`);
    }));

    it('登入身分於回應前改變時不顯示成功，並恢復按鈕', fakeAsync(() => {
      openForm();
      click(`${FORM} .btn-submit`);
      const req = expectRequest('PUT');
      TestBed.inject(AuthService).currentUser.set({ ...ADMIN_USER, id: 'usr-admin-2' });
      accept(req);
      flushInitialLoad();
      settle();

      expect(alertSpy).not.toHaveBeenCalled();
      expect(button(`${FORM} .btn-submit`).disabled).toBeFalse();
      expect(button(`${FORM} .btn-cancel`).disabled).toBeFalse();
    }));
  });

  describe('移除學員', () => {
    for (const status of [409, 500, 0]) {
      it(`回應 ${status} 時保留學員並於頁面顯示其姓名與錯誤，可關閉`, fakeAsync(() => {
        settle();
        click('.btn-profile-delete');
        reject(expectRequest('DELETE'), status);

        expect(pageErrors().length).toBe(1);
        expect(pageErrors()[0]).toContain('【測試學員甲】');
        expect(pageErrors()[0]).toContain(status === 0 ? '無法確認刪除學員是否完成' : '測試錯誤');
        expect(host().querySelectorAll('.student-list-item').length).toBe(2);
        expect(alertSpy).not.toHaveBeenCalled();
        expect(button('.btn-profile-delete').disabled).toBeFalse();

        click('app-dismissible-alert button');
        expect(pageErrors()).toEqual([]);
      }));
    }

    it('等待回應時停用移除按鈕且只送出一次；接受後才移除並提示成功', fakeAsync(() => {
      settle();
      const remove = button('.btn-profile-delete');
      remove.click();
      remove.click();
      settle();
      const req = expectRequest('DELETE');

      expect(confirmSpy).toHaveBeenCalledTimes(1);
      expect(button('.btn-profile-delete').disabled).toBeTrue();
      expect(host().querySelectorAll('.student-list-item').length).toBe(2);
      expect(alertSpy).not.toHaveBeenCalled();

      req.flush({ success: true, message: '' });
      settle();
      expect(host().querySelectorAll('.student-list-item').length).toBe(1);
      expect(textOf('.profile-name')).toBe('測試學員乙');
      expect(alertSpy).toHaveBeenCalledOnceWith('已成功將【測試學員甲】自班級名單中移除。');
    }));

    it('取消確認時不送出請求', fakeAsync(() => {
      confirmSpy.and.returnValue(false);
      settle();
      click('.btn-profile-delete');

      httpMock.expectNone(`${api}/students/stu-a`);
      expect(button('.btn-profile-delete').disabled).toBeFalse();
    }));

    it('兩位學員皆失敗時各自顯示錯誤；其中一位重試成功不會清除另一位之錯誤', fakeAsync(() => {
      settle();
      click('.btn-profile-delete');
      const first = expectRequest('DELETE');
      selectStudent(1);
      click('.btn-profile-delete');
      reject(expectRequest('DELETE', 'stu-b'), 500);
      reject(first, 500);
      expect(pageErrors().length).toBe(2);

      click('.btn-profile-delete');
      expectRequest('DELETE', 'stu-b').flush({ success: true, message: '' });
      settle();
      expect(pageErrors().length).toBe(1);
      expect(pageErrors()[0]).toContain('【測試學員甲】');
    }));
  });

  describe('學員備註', () => {
    it('等待回應時停用輸入框與按鈕且不顯示已儲存；接受後訊息於渲染後顯示 2.5 秒', fakeAsync(() => {
      settle();
      const req = saveNotes('甲的新備註');
      expect(notesField().disabled).toBeTrue();
      expect(button('.btn-save-notes').disabled).toBeTrue();
      expect(host().querySelector('.notes-saved-alert')).toBeNull();

      accept(req);
      expect(textOf('.notes-saved-alert')).toBe('備註已成功儲存！');
      expect(notesField().value).toBe('甲的新備註');
      expect(notesField().disabled).toBeFalse();
      settle(2499);
      expect(host().querySelector('.notes-saved-alert')).toBeTruthy();
      settle(1);
      expect(host().querySelector('.notes-saved-alert')).toBeNull();
    }));

    for (const status of [400, 500, 0]) {
      it(`回應 ${status} 時顯示錯誤，學員重新載入後錯誤與輸入文字仍保留`, fakeAsync(() => {
        settle();
        reject(saveNotes('尚未儲存的備註'), status);
        reloadStudents();
        settle(3000);

        expect(textOf('.student-notes-section [role="alert"]')).toContain(status === 0 ? '無法確認儲存備註是否完成' : '測試錯誤');
        expect(notesField().value).toBe('尚未儲存的備註');
        expect(host().querySelector('.notes-saved-alert')).toBeNull();
        expect(button('.btn-save-notes').disabled).toBeFalse();
        expect(pageErrors()).toEqual([]);
      }));
    }

    it('清空備註時送出 null，接受後輸入框維持空白', fakeAsync(() => {
      settle();
      const req = saveNotes('');
      expect(req.request.body.notes).toBeNull();

      accept(req);
      expect(notesField().value).toBe('');
      expect(textOf('.notes-saved-alert')).toBe('備註已成功儲存！');
      reloadStudents([{ ...STUDENT_A, notes: null }, STUDENT_B]);
      expect(notesField().value).toBe('');
    }));

    it('回應前切換學員且儲存失敗時，錯誤於頁面顯示原學員姓名，新學員之文字與訊息不受影響', fakeAsync(() => {
      settle();
      const req = saveNotes('甲的新備註');
      selectStudent(1);
      expect(notesField().value).toBe('乙的原備註');
      expect(notesField().disabled).toBeFalse();
      type('#detailStudentNotes', '乙輸入中的備註');
      reject(req, 500);

      expect(pageErrors().length).toBe(1);
      expect(pageErrors()[0]).toContain('【測試學員甲】');
      expect(notesField().value).toBe('乙輸入中的備註');
      expect(host().querySelector('.student-notes-section [role="alert"]')).toBeNull();
    }));

    it('回應前切換至其他學員再切回，儲存失敗時仍保留送出之文字，可直接重試', fakeAsync(() => {
      settle();
      const req = saveNotes('甲的新備註');
      selectStudent(1);
      selectStudent(0);
      expect(notesField().value).toBe('甲的新備註');
      expect(notesField().disabled).toBeTrue();
      reject(req, 500);

      expect(notesField().value).toBe('甲的新備註');
      expect(textOf('.student-notes-section [role="alert"]')).toContain('測試錯誤');
      click('.btn-save-notes');
      const retry = expectRequest('PUT');
      expect(retry.request.body.notes).toBe('甲的新備註');
      accept(retry);
      expect(textOf('.notes-saved-alert')).toBe('備註已成功儲存！');
    }));

    it('儲存於切換學員後失敗時，切回原學員可見未儲存之文字與錯誤；儲存成功後切換不再顯示錯誤', fakeAsync(() => {
      settle();
      const req = saveNotes('甲的新備註');
      selectStudent(1);
      reject(req, 500);
      selectStudent(0);
      expect(notesField().value).toBe('甲的新備註');
      expect(textOf('.student-notes-section [role="alert"]')).toContain('測試錯誤');

      accept(saveNotes('甲的最終備註'));
      selectStudent(1);
      expect(notesField().value).toBe('乙的原備註');
      selectStudent(0);
      expect(notesField().value).toBe('甲的最終備註');
      expect(host().querySelector('.student-notes-section [role="alert"]')).toBeNull();
    }));

    it('備註儲存失敗後僅修改電話時，未儲存之文字與錯誤仍保留', fakeAsync(() => {
      settle();
      reject(saveNotes('甲的新備註'), 500);
      click('.btn-profile-edit');
      type('#editStudentPhone', '0900-000-009');
      click(`${FORM} .btn-submit`);
      accept(expectRequest('PUT'));
      selectStudent(1);
      selectStudent(0);

      expect(notesField().value).toBe('甲的新備註');
      expect(textOf('.student-notes-section [role="alert"]')).toContain('測試錯誤');
    }));

    it('備註儲存失敗後於編輯表單改存備註時，顯示新備註且不再顯示錯誤', fakeAsync(() => {
      settle();
      reject(saveNotes('甲的新備註'), 500);
      click('.btn-profile-edit');
      type('#editStudentNotes', '表單中的備註');
      click(`${FORM} .btn-submit`);
      accept(expectRequest('PUT'));

      expect(notesField().value).toBe('表單中的備註');
      expect(host().querySelector('.student-notes-section [role="alert"]')).toBeNull();
      selectStudent(1);
      selectStudent(0);
      expect(notesField().value).toBe('表單中的備註');
    }));

    it('登入身分於回應前改變時，再次選取該學員顯示伺服器之備註', fakeAsync(() => {
      settle();
      const req = saveNotes('甲的新備註');
      TestBed.inject(AuthService).currentUser.set({ ...ADMIN_USER, id: 'usr-admin-2' });
      accept(req);
      flushInitialLoad();
      settle();
      selectStudent(1);
      selectStudent(0);
      expect(notesField().value).toBe('甲的原備註');
    }));

    it('回應前切換學員且儲存成功時，新學員不顯示已儲存；切回原學員可見新備註', fakeAsync(() => {
      settle();
      const req = saveNotes('甲的新備註');
      selectStudent(1);
      type('#detailStudentNotes', '乙輸入中的備註');
      accept(req);

      expect(notesField().value).toBe('乙輸入中的備註');
      expect(host().querySelector('.notes-saved-alert')).toBeNull();
      expect(pageErrors()).toEqual([]);
      selectStudent(0);
      expect(notesField().value).toBe('甲的新備註');
    }));

    it('前次成功訊息之計時不會清除之後的成功或錯誤訊息', fakeAsync(() => {
      settle();
      accept(saveNotes('第一次'));
      settle(2000);
      accept(saveNotes('第二次'));
      settle(1000);
      expect(textOf('.notes-saved-alert')).toBe('備註已成功儲存！');

      reject(saveNotes('第三次'), 500);
      settle(3000);
      expect(host().querySelector('.notes-saved-alert')).toBeNull();
      expect(textOf('.student-notes-section [role="alert"]')).toContain('測試錯誤');
    }));

    it('再次點選同一學員時保留輸入文字與錯誤；切換學員時清除錯誤', fakeAsync(() => {
      settle();
      reject(saveNotes('尚未儲存的備註'), 500);
      selectStudent(0);
      expect(notesField().value).toBe('尚未儲存的備註');
      expect(host().querySelector('.student-notes-section [role="alert"]')).toBeTruthy();

      selectStudent(1);
      expect(notesField().value).toBe('乙的原備註');
      expect(host().querySelector('.student-notes-section [role="alert"]')).toBeNull();
    }));

    it('伺服器備註已改變時，重新載入後輸入框顯示新內容', fakeAsync(() => {
      settle();
      reloadStudents([{ ...STUDENT_A, notes: '他處更新的備註' }, STUDENT_B]);
      expect(notesField().value).toBe('他處更新的備註');
    }));

    it('離開頁面後儲存才失敗時，於下次進入頁面顯示原學員姓名', fakeAsync(() => {
      settle();
      const req = saveNotes('甲的新備註');
      fixture.destroy();
      req.flush({ detail: '測試錯誤' }, { status: 500, statusText: 'Error' });

      fixture = TestBed.createComponent(StudentManagementComponent);
      settle();
      expect(pageErrors().length).toBe(1);
      expect(pageErrors()[0]).toContain('【測試學員甲】');
    }));
  });

  describe('同一學員之資料與備註逐筆儲存', () => {
    it('備註儲存中無法開啟編輯表單或移除；完成後表單帶入新備註', fakeAsync(() => {
      settle();
      const req = saveNotes('甲的新備註');
      expect(button('.btn-profile-edit').disabled).toBeTrue();
      expect(button('.btn-profile-delete').disabled).toBeTrue();

      accept(req);
      click('.btn-profile-edit');
      click(`${FORM} .btn-submit`);
      const edit = expectRequest('PUT');
      expect(edit.request.body.notes).toBe('甲的新備註');
      accept(edit);
    }));

    it('編輯表單開啟時停用備註；完成後備註以新的學員資料送出，並保留未儲存之輸入', fakeAsync(() => {
      settle();
      type('#detailStudentNotes', '輸入中的備註');
      click('.btn-profile-edit');
      expect(notesField().disabled).toBeTrue();
      expect(button('.btn-save-notes').disabled).toBeTrue();
      type('#editStudentPhone', '0900-000-009');
      click(`${FORM} .btn-submit`);
      accept(expectRequest('PUT'));

      expect(notesField().value).toBe('輸入中的備註');
      expect(notesField().disabled).toBeFalse();
      click('.btn-save-notes');
      const notes = expectRequest('PUT');
      expect(notes.request.body.phone).toBe('0900-000-009');
      expect(notes.request.body.notes).toBe('輸入中的備註');
      accept(notes);
    }));
  });
});
