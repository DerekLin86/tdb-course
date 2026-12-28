import { ComponentFixture, TestBed } from '@angular/core/testing';
import { provideRouter, Router } from '@angular/router';
import { provideHttpClient } from '@angular/common/http';
import { provideHttpClientTesting } from '@angular/common/http/testing';
import { NavbarComponent } from './navbar.component';
import { AuthService, User } from '@libs/ballet/data-access';

describe('NavbarComponent', () => {
  let component: NavbarComponent;
  let fixture: ComponentFixture<NavbarComponent>;
  let authService: AuthService;
  let router: Router;

  beforeEach(async () => {
    localStorage.clear();
    await TestBed.configureTestingModule({
      imports: [NavbarComponent],
      providers: [
        provideRouter([]),
        provideHttpClient(),
        provideHttpClientTesting(),
        AuthService
      ]
    }).compileComponents();

    fixture = TestBed.createComponent(NavbarComponent);
    component = fixture.componentInstance;
    authService = TestBed.inject(AuthService);
    router = TestBed.inject(Router);
    fixture.detectChanges();
  });

  afterEach(() => {
    localStorage.clear();
  });

  it('應正確建立 Navbar 元件', () => {
    expect(component).toBeTruthy();
  });

  it('未登入狀態應顯示個人資訊按鈕，且點擊應導向 /login', () => {
    const navigateSpy = spyOn(router, 'navigate');
    const el = fixture.nativeElement as HTMLElement;
    const profileBtn = el.querySelector('.btn-profile-guest') as HTMLElement;
    expect(profileBtn).toBeTruthy();
    expect(profileBtn.textContent).toContain('個人專區');

    profileBtn.click();
    expect(navigateSpy).toHaveBeenCalledWith(['/login']);
  });

  it('登入後應呈現個人資訊（使用者名稱、角色標籤）與登出按鈕', () => {
    authService.currentUser.set({
      id: 'u-1',
      displayName: 'Alice Test',
      role: 'admin',
      isLinked: true
    });
    fixture.detectChanges();

    const el = fixture.nativeElement as HTMLElement;
    expect(el.querySelector('.user-name')?.textContent).toContain('Alice Test');
    expect(el.querySelector('.user-role-tag')?.textContent).toContain('admin');
    expect(el.querySelector('.btn-logout')).toBeTruthy();
  });

  it('登入狀態點擊個人資訊按鈕應導向 /member', () => {
    authService.currentUser.set({
      id: 'u-1',
      displayName: 'Alice Test',
      role: 'teacher',
      isLinked: true
    });
    fixture.detectChanges();

    const navigateSpy = spyOn(router, 'navigate');
    const el = fixture.nativeElement as HTMLElement;
    const trigger = el.querySelector('.user-info-trigger') as HTMLElement;
    expect(trigger).toBeTruthy();

    trigger.click();
    expect(navigateSpy).toHaveBeenCalledWith(['/member']);
  });

  it('點擊登出應呼叫 auth.logout 並重導向至 /login', () => {
    authService.currentUser.set({
      id: 'u-1',
      displayName: 'Alice Test',
      role: 'student',
      isLinked: true
    });
    fixture.detectChanges();

    const navigateSpy = spyOn(router, 'navigate');
    const logoutSpy = spyOn(authService, 'logout').and.callThrough();

    const el = fixture.nativeElement as HTMLElement;
    const logoutBtn = el.querySelector('.btn-logout') as HTMLElement;
    expect(logoutBtn).toBeTruthy();
    logoutBtn.click();

    expect(logoutSpy).toHaveBeenCalled();
    expect(navigateSpy).toHaveBeenCalledWith(['/login']);
  });

  it('Logo 導向連結應隨使用者角色切換 (admin/teacher -> /kiosk, student -> /member, guest -> /login)', () => {
    // 訪客
    expect(component.homeRoute()).toBe('/login');

    // 學員 (已綁定)
    authService.currentUser.set({
      id: 'u-stu',
      displayName: 'Student',
      role: 'student',
      isLinked: true
    });
    expect(component.homeRoute()).toBe('/member');

    // 學員 (未審核/未綁定)
    authService.currentUser.set({
      id: 'u-pending',
      displayName: 'Pending Student',
      role: 'student',
      isLinked: false
    });
    expect(component.homeRoute()).toBe('/pending-approval');

    // 教師
    authService.currentUser.set({
      id: 'u-tea',
      displayName: 'Teacher',
      role: 'teacher',
      isLinked: true
    });
    expect(component.homeRoute()).toBe('/kiosk');

    // 管理員
    authService.currentUser.set({
      id: 'u-adm',
      displayName: 'Admin',
      role: 'admin',
      isLinked: true
    });
    expect(component.homeRoute()).toBe('/kiosk');
  });

  it('Kiosk 簽到連結僅對 admin/teacher 顯示，學生與訪客不應看見', () => {
    const el = fixture.nativeElement as HTMLElement;

    // 1. 訪客 (Guest) 不應看到 Kiosk 簽到桌面連結與手機簽到 Tab
    expect(el.querySelector('.nav-links a[routerLink="/kiosk"]')).toBeNull();
    expect(el.querySelector('.mobile-bottom-tabbar a[routerLink="/kiosk"]')).toBeNull();

    // 2. 學員 (Student) 不應看到
    authService.currentUser.set({
      id: 'u-stu',
      displayName: 'Student',
      role: 'student',
      isLinked: true
    });
    fixture.detectChanges();
    expect(el.querySelector('.nav-links a[routerLink="/kiosk"]')).toBeNull();
    expect(el.querySelector('.mobile-bottom-tabbar a[routerLink="/kiosk"]')).toBeNull();

    // 3. 教師 (Teacher) 應可看見
    authService.currentUser.set({
      id: 'u-tea',
      displayName: 'Teacher',
      role: 'teacher',
      isLinked: true
    });
    fixture.detectChanges();
    expect(el.querySelector('.nav-links a[routerLink="/kiosk"]')).toBeTruthy();
    expect(el.querySelector('.mobile-bottom-tabbar a[routerLink="/kiosk"]')).toBeTruthy();

    // 4. 管理員 (Admin) 應可看見
    authService.currentUser.set({
      id: 'u-adm',
      displayName: 'Admin',
      role: 'admin',
      isLinked: true
    });
    fixture.detectChanges();
    expect(el.querySelector('.nav-links a[routerLink="/kiosk"]')).toBeTruthy();
    expect(el.querySelector('.mobile-bottom-tabbar a[routerLink="/kiosk"]')).toBeTruthy();
  });

  it('不應再包含字體縮放切換控制項 (font-scale-control)', () => {
    const el = fixture.nativeElement as HTMLElement;
    expect(el.querySelector('.font-scale-control')).toBeNull();
  });

  it('桌面導覽列不應顯示獨立的「學員專區」nav-link，由 user-info-trigger 作為唯一前往 /member 的入口', () => {
    authService.currentUser.set({
      id: 'u-stu',
      displayName: 'Student',
      role: 'student',
      isLinked: true
    });
    fixture.detectChanges();

    const el = fixture.nativeElement as HTMLElement;
    expect(el.querySelector('.nav-links a[routerLink="/member"]')).toBeNull();
    expect(el.querySelector('.user-info-trigger')).toBeTruthy();

    const mobileStudentTabs = el.querySelectorAll('.mobile-bottom-tabbar a[routerLink="/member"]');
    expect(mobileStudentTabs.length).toBe(1);
  });

  it('管理員的手機底部導覽列應依序呈現 7 個分頁及其路由', () => {
    authService.currentUser.set({ id: 'u-adm', displayName: 'Admin', role: 'admin', isLinked: true });
    fixture.detectChanges();

    const tabs = Array.from(
      (fixture.nativeElement as HTMLElement).querySelectorAll('.mobile-bottom-tabbar .tab-item')
    );
    expect(tabs.map((tab) => tab.getAttribute('routerLink'))).toEqual([
      '/kiosk',
      '/admin/sessions',
      '/admin/students',
      '/admin/users',
      '/teacher',
      '/schedule-poll',
      '/member'
    ]);
  });

  describe('時段意願調查入口僅教務可見', () => {
    const desktopLink = (): HTMLElement | null =>
      (fixture.nativeElement as HTMLElement).querySelector('.nav-links a[routerLink="/schedule-poll"]');
    const mobileTab = (): HTMLElement | null =>
      (fixture.nativeElement as HTMLElement).querySelector('.mobile-bottom-tabbar a[routerLink="/schedule-poll"]');

    const expectEntryHidden = (): void => {
      expect(desktopLink()).toBeNull();
      expect(mobileTab()).toBeNull();
      const el = fixture.nativeElement as HTMLElement;
      expect(el.querySelector('.nav-links a[routerLink="/teacher"]')).toBeTruthy();
      expect(el.querySelector('.mobile-bottom-tabbar a[routerLink="/teacher"]')).toBeTruthy();
    };

    const expectHintHidden = (): void => {
      expect(desktopLink()).toBeTruthy();
      expect(mobileTab()).toBeTruthy();
      expect(desktopLink()?.querySelector('.link-hint')).toBeNull();
      expect(mobileTab()?.querySelector('.tab-hint-dot')).toBeNull();
      expect(desktopLink()?.getAttribute('aria-label')).toBeNull();
      expect(mobileTab()?.getAttribute('aria-label')).toBeNull();
    };

    it('訪客不應看見入口（桌面與手機皆無）', () => {
      expectEntryHidden();
    });

    it('未綁定學員不應看見入口', () => {
      authService.currentUser.set({ id: 'u-pending', displayName: 'Pending Student', role: 'student', isLinked: false });
      fixture.detectChanges();
      expectEntryHidden();
    });

    it('已綁定學員不應看見入口', () => {
      authService.currentUser.set({ id: 'u-stu', displayName: 'Student', role: 'student', isLinked: true });
      fixture.detectChanges();
      expectEntryHidden();
    });

    it('教師應看見入口且無綁定提示', () => {
      authService.currentUser.set({ id: 'u-tea', displayName: 'Teacher', role: 'teacher', isLinked: true });
      fixture.detectChanges();
      expectHintHidden();
    });

    it('管理員應看見入口且無綁定提示', () => {
      authService.currentUser.set({ id: 'u-adm', displayName: 'Admin', role: 'admin', isLinked: true });
      fixture.detectChanges();
      expectHintHidden();
    });
  });

  describe('minimal 精簡模式', () => {
    const host = (): HTMLElement => fixture.nativeElement as HTMLElement;

    const identities: { label: string; user: User | null }[] = [
      { label: '未登入', user: null },
      { label: '未綁定學生', user: { id: 'u-pending', displayName: 'Pending Student', role: 'student', isLinked: false } },
      { label: '已綁定學生', user: { id: 'u-stu', displayName: 'Student', role: 'student', isLinked: true } },
      { label: '老師', user: { id: 'u-tea', displayName: 'Teacher', role: 'teacher', isLinked: true } },
      { label: '管理員', user: { id: 'u-adm', displayName: 'Admin', role: 'admin', isLinked: true } }
    ];

    it('minimal 為真時，五種身分下皆無連結、routerLink 與按鈕，也沒有底部分頁列、nav-right 與使用者區塊', () => {
      fixture.componentRef.setInput('minimal', true);

      for (const identity of identities) {
        authService.currentUser.set(identity.user);
        fixture.detectChanges();

        expect(host().querySelectorAll('a[href]').length).withContext(identity.label).toBe(0);
        expect(host().querySelectorAll('a').length).withContext(identity.label).toBe(0);
        expect(host().querySelectorAll('[routerLink]').length).withContext(identity.label).toBe(0);
        expect(host().querySelectorAll('button').length).withContext(identity.label).toBe(0);
        expect(host().querySelector('.mobile-bottom-tabbar')).withContext(identity.label).toBeNull();
        expect(host().querySelector('.nav-right')).withContext(identity.label).toBeNull();
        expect(host().querySelector('.user-auth-section')).withContext(identity.label).toBeNull();
      }
    });

    it('minimal 為真時，品牌標誌與標題仍存在且不在任何連結內', () => {
      fixture.componentRef.setInput('minimal', true);
      fixture.detectChanges();

      const logo = host().querySelector('.app-navbar .brand-logo');
      const title = host().querySelector('.app-navbar .brand-title');
      expect(logo?.textContent).toContain('TDB');
      expect(title?.textContent).toContain('Triple-D 芭蕾舞蹈教室');
      expect(title?.classList.contains('sr-only')).toBeTrue();
      expect(logo?.closest('a')).toBeNull();
      expect(title?.closest('a')).toBeNull();
      expect(logo?.parentElement?.tagName.toLowerCase()).toBe('span');
      expect(logo?.parentElement?.classList.contains('brand-link')).toBeTrue();
    });

    it('minimal 由真切回假後，訪客的個人專區按鈕與底部分頁列重新出現', () => {
      fixture.componentRef.setInput('minimal', true);
      fixture.detectChanges();
      expect(host().querySelector('.btn-profile-guest')).toBeNull();
      expect(host().querySelector('.mobile-bottom-tabbar')).toBeNull();

      fixture.componentRef.setInput('minimal', false);
      fixture.detectChanges();

      expect(host().querySelector('.btn-profile-guest')).toBeTruthy();
      expect(host().querySelector('.mobile-bottom-tabbar a[routerLink="/login"]')).toBeTruthy();
      expect(host().querySelector('a.brand-link')).toBeTruthy();
    });
  });
});
