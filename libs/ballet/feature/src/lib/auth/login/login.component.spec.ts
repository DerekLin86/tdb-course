import { ComponentFixture, TestBed } from '@angular/core/testing';
import { provideRouter, Router } from '@angular/router';
import { provideHttpClient } from '@angular/common/http';
import { provideHttpClientTesting } from '@angular/common/http/testing';
import { of, throwError } from 'rxjs';
import { LoginComponent } from './login.component';
import { AuthService, UserRole, DevLoginParams } from '@libs/ballet/data-access';

describe('LoginComponent', () => {
  let component: LoginComponent;
  let fixture: ComponentFixture<LoginComponent>;
  let authService: AuthService;
  let router: Router;

  beforeEach(async () => {
    localStorage.clear();
    await TestBed.configureTestingModule({
      imports: [LoginComponent],
      providers: [
        provideRouter([]),
        provideHttpClient(),
        provideHttpClientTesting(),
        AuthService
      ]
    }).compileComponents();

    fixture = TestBed.createComponent(LoginComponent);
    component = fixture.componentInstance;
    authService = TestBed.inject(AuthService);
    router = TestBed.inject(Router);
    fixture.detectChanges();
  });

  afterEach(() => {
    localStorage.clear();
  });

  it('應正確建立登入頁面元件', () => {
    expect(component).toBeTruthy();
  });

  it('未登入狀態應顯示 LINE 帳號登入按鈕與專屬功能說明', () => {
    const el = fixture.nativeElement as HTMLElement;
    const lineBtn = el.querySelector('.btn-line-login');
    expect(lineBtn).toBeTruthy();
    expect(lineBtn?.textContent).toContain('使用 LINE 帳號登入');
    expect(el.querySelector('.benefits-section')).toBeTruthy();
  });

  it('點擊 LINE 登入按鈕應呼叫 auth.loginWithLine 並處理授權跳轉', () => {
    spyOn(authService, 'loginWithLine').and.returnValue(
      of({ authUrl: 'https://access.line.me/mock-url', state: 'mock-state' })
    );
    const navSpy = spyOn(component, 'navigateToExternalUrl');

    component.handleLineLogin();
    expect(authService.loginWithLine).toHaveBeenCalled();
    expect(navSpy).toHaveBeenCalledWith('https://access.line.me/mock-url');
  });

  it('LINE 登入失敗時應顯示錯誤訊息', () => {
    spyOn(authService, 'loginWithLine').and.returnValue(
      throwError(() => ({ error: { detail: '連線逾時' } }))
    );

    component.handleLineLogin();
    fixture.detectChanges();

    const el = fixture.nativeElement as HTMLElement;
    expect(component.errorMessage()).toBe('連線逾時');
    expect(el.querySelector('.alert-error')?.textContent).toContain('連線逾時');
  });

  it('已登入狀態應顯示使用者資訊與快捷導覽操作', () => {
    authService.currentUser.set({
      id: 'usr-student-1',
      displayName: '王美玲',
      role: 'student',
      isLinked: true
    });
    fixture.detectChanges();

    const el = fixture.nativeElement as HTMLElement;
    expect(el.querySelector('.already-logged-in')).toBeTruthy();
    expect(el.querySelector('.login-title')?.textContent).toContain('王美玲');
    expect(el.querySelector('.btn-primary-action')?.textContent).toContain('檢視個人專區');
  });

  it('點擊檢視個人專區應導向 /member', () => {
    const navigateSpy = spyOn(router, 'navigate');
    component.goToProfile();
    expect(navigateSpy).toHaveBeenCalledWith(['/member']);
  });

  it('點擊前往 iPad 簽到台應導向 /kiosk', () => {
    const navigateSpy = spyOn(router, 'navigate');
    component.goToKiosk();
    expect(navigateSpy).toHaveBeenCalledWith(['/kiosk']);
  });

  it('開發快速登入應能成功設定身分並導向對應頁面', () => {
    spyOn(authService, 'devLogin').and.callFake((params: DevLoginParams) => {
      const role: UserRole = typeof params === 'string' ? params : params.role;
      authService.currentUser.set({ id: 'u1', displayName: 'Dev', role, isLinked: true });
      return of({ accessToken: 'tok', tokenType: 'bearer', user: authService.currentUser()! });
    });

    const navigateSpy = spyOn(router, 'navigate');
    component.handleDevLogin('admin');
    expect(authService.isAdmin()).toBeTrue();
    expect(navigateSpy).toHaveBeenCalledWith(['/admin/sessions']);
  });
});
