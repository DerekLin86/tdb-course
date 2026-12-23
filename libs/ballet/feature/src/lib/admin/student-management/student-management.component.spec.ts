import { ComponentFixture, TestBed } from '@angular/core/testing';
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

    it('元件建立前殘留的 studentCreateError 不應顯示', () => {
      state.studentCreateError.set('新增學員【舊學員】失敗：伺服器發生錯誤');

      render(ADMIN_USER);

      expect(state.studentCreateError()).toBeNull();
      expect(el().querySelector('app-dismissible-alert')).toBeNull();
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

    it('建立中學員之編輯、移除、備註、加購、展延與逐堂微調按鈕皆應 disabled', () => {
      render(ADMIN_USER);
      state.pendingStudentCreateIds.set(new Set(['stu-1']));
      fixture.detectChanges();

      const buttons = detailButtons();
      expect(el().querySelector('.btn-profile-edit')).toBeTruthy();
      expect(el().querySelector('.btn-profile-delete')).toBeTruthy();
      expect(el().querySelector('.btn-save-notes')).toBeTruthy();
      expect(el().querySelectorAll('.btn-quick-pack').length).toBe(4);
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
      expect(el().querySelector<HTMLButtonElement>('.btn-quick-extend')!.disabled).toBeFalse();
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

    it('handleAdjustPack / handleAddPack / handleExtendExpiry 對非管理員應直接返回', () => {
      const confirmSpy = spyOn(window, 'confirm').and.returnValue(true);
      const adjustSpy = spyOn(state, 'adjustTicketPackCount');
      const addPackSpy = spyOn(state, 'addTicketPack');
      const extendSpy = spyOn(state, 'extendPackExpiry');
      const stu = component.selectedStudentForHistory()!;
      const active = state.ticketPacks().find(p => p.id === 'pack-spec-active')!;

      component.handleAdjustPack(stu, active, 1);
      component.handleAddPack(stu, '10_class');
      component.handleExtendExpiry(stu);

      expect(confirmSpy).not.toHaveBeenCalled();
      expect(adjustSpy).not.toHaveBeenCalled();
      expect(addPackSpy).not.toHaveBeenCalled();
      expect(extendSpy).not.toHaveBeenCalled();
    });
  });
});
