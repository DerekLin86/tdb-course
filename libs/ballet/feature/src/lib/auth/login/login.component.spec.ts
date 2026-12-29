import { ComponentFixture, TestBed } from '@angular/core/testing';
import { provideRouter, Router } from '@angular/router';
import { provideHttpClient } from '@angular/common/http';
import { provideHttpClientTesting, HttpTestingController } from '@angular/common/http/testing';
import { of, throwError } from 'rxjs';
import { LoginComponent } from './login.component';
import { AuthService, UserRole, DevLoginParams, User } from '@libs/ballet/data-access';

describe('LoginComponent', () => {
  let component: LoginComponent;
  let fixture: ComponentFixture<LoginComponent>;
  let authService: AuthService;
  let router: Router;
  let httpMock: HttpTestingController;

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
    httpMock = TestBed.inject(HttpTestingController);
    fixture.detectChanges();
  });

  afterEach(() => {
    httpMock.verify();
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

  it('未登入頁首以眉標顯示品牌名稱', () => {
    const eyebrow = (fixture.nativeElement as HTMLElement).querySelector('.card-header .tdb-eyebrow');
    expect(eyebrow?.textContent).toContain('TRIPLE DREAM BALLET');
    expect(eyebrow?.parentElement?.classList.contains('tdb-arc')).toBeTrue();
  });

  it('登入卡片在白底上疊一層 --bg-knit-card 針織底紋', () => {
    document.documentElement.style.setProperty('--bg-knit-card', 'url("data:image/svg+xml,knit")');
    try {
      const card = (fixture.nativeElement as HTMLElement).querySelector('.login-card')!;
      expect(getComputedStyle(card).backgroundImage).toContain('data:image/svg+xml,knit');
      expect(getComputedStyle(card).backgroundColor).toBe('rgb(255, 255, 255)');
    } finally {
      document.documentElement.style.removeProperty('--bg-knit-card');
    }
  });

  it('未登入頁的專屬功能說明不提及票卡到期警示', () => {
    const benefits = (fixture.nativeElement as HTMLElement).querySelector('.benefits-section')!;

    expect(benefits.textContent).toContain('即時查閱剩餘堂數與票卡紀錄。');
    expect(benefits.textContent).not.toContain('到期');
    expect(benefits.textContent).not.toContain('14 天');
    expect(benefits.textContent).not.toContain('效期');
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
    expect(el.querySelector('.already-logged-in .card-header')?.classList.contains('tdb-arc')).toBeTrue();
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

  describe('登入過期提示', () => {
    const expiredMessage = '登入已過期，請重新登入。';
    const alertText = (): string | undefined =>
      (fixture.nativeElement as HTMLElement).querySelector('[role="alert"]')?.textContent?.trim();

    beforeEach(() => {
      authService.sessionExpired.set(true);
      fixture.detectChanges();
    });

    it('sessionExpired 為 true 時以 role="alert" 顯示重新登入提示', () => {
      expect(alertText()).toBe(expiredMessage);
    });

    it('送出帳密登入後提示消失，改顯示本次錯誤', () => {
      component.handlePasswordLogin();
      fixture.detectChanges();

      expect(authService.sessionExpired()).toBeFalse();
      expect(alertText()).toBe('請輸入帳號與密碼。');
    });

    it('使用 LINE 登入時提示消失', () => {
      spyOn(authService, 'loginWithLine').and.returnValue(of({ authUrl: 'https://access.line.me/mock-url', state: 's' }));
      spyOn(component, 'navigateToExternalUrl');
      component.handleLineLogin();
      fixture.detectChanges();

      expect(alertText()).toBeUndefined();
    });

    it('使用開發快速登入時提示消失', () => {
      spyOn(authService, 'devLogin').and.returnValue(throwError(() => ({ error: { detail: '開發登入停用' } })));
      component.handleDevLogin('teacher');
      fixture.detectChanges();

      expect(alertText()).toBe('開發登入停用');
    });
  });

  describe('帳號密碼登入', () => {
    const loginUrl = 'http://localhost:8010/api/v1/auth/login';
    const genericMessage = '登入失敗，請稍後再試。';
    const connectionMessage = '無法連線至伺服器，請確認網路連線後再試一次。';
    const requiredMessage = '請輸入帳號與密碼。';
    const adminUser: User = { id: 'usr-admin-pw', displayName: '系統管理員', role: 'admin', isLinked: true };

    function root(): HTMLElement {
      return fixture.nativeElement as HTMLElement;
    }

    function typeInto(selector: string, value: string): void {
      const input = root().querySelector(selector) as HTMLInputElement;
      input.value = value;
      input.dispatchEvent(new Event('input'));
      fixture.detectChanges();
    }

    function fillCredentials(username = 'test-admin', password = 'not-a-real-password'): void {
      typeInto('#login-username', username);
      typeInto('#login-password', password);
    }

    function submitForm(): Event {
      const form = root().querySelector('.password-login-section form') as HTMLFormElement;
      const event = new Event('submit', { cancelable: true });
      form.dispatchEvent(event);
      fixture.detectChanges();
      return event;
    }

    function submitButton(): HTMLButtonElement {
      return root().querySelector('.btn-password-login') as HTMLButtonElement;
    }

    function alertText(): string {
      return root().querySelector('[role="alert"]')?.textContent ?? '';
    }

    it('應渲染帳號密碼表單，兩個輸入框皆為必填並具備標籤與 autocomplete', () => {
      const username = root().querySelector('#login-username') as HTMLInputElement;
      const password = root().querySelector('#login-password') as HTMLInputElement;

      expect(root().querySelector('.password-login-section form')).toBeTruthy();
      expect(username.required).toBeTrue();
      expect(username.getAttribute('aria-required')).toBe('true');
      expect(username.getAttribute('autocomplete')).toBe('username');
      expect(password.required).toBeTrue();
      expect(password.getAttribute('aria-required')).toBe('true');
      expect(password.getAttribute('autocomplete')).toBe('current-password');
      expect(password.type).toBe('password');
      expect(root().querySelector('label[for="login-username"]')?.textContent).toContain('帳號');
      expect(root().querySelector('label[for="login-password"]')?.textContent).toContain('密碼');
    });

    it('送出表單應 POST /auth/login（帳號去除前後空白），管理員登入後導向 /admin/sessions', () => {
      const navigateSpy = spyOn(router, 'navigate');
      fillCredentials('  test-admin  ', 'not-a-real-password');

      const event = submitForm();
      expect(event.defaultPrevented).toBeTrue();

      const req = httpMock.expectOne(loginUrl);
      expect(req.request.method).toBe('POST');
      expect(req.request.body).toEqual({ username: 'test-admin', password: 'not-a-real-password' });
      req.flush({ accessToken: 'jwt-password-token', tokenType: 'bearer', user: adminUser });
      fixture.detectChanges();

      expect(authService.isAdmin()).toBeTrue();
      expect(navigateSpy).toHaveBeenCalledOnceWith(['/admin/sessions']);
      expect(component.password()).toBe('');
      expect(component.errorMessage()).toBeNull();
    });

    it('教師登入後導向 /admin/sessions', () => {
      const navigateSpy = spyOn(router, 'navigate');
      fillCredentials();
      submitForm();

      httpMock.expectOne(loginUrl).flush({
        accessToken: 'jwt-teacher-token',
        tokenType: 'bearer',
        user: { id: 'usr-teacher-pw', displayName: 'Teacher', role: 'teacher', isLinked: true }
      });

      expect(navigateSpy).toHaveBeenCalledOnceWith(['/admin/sessions']);
    });

    it('已綁定學員登入後導向 /member，未綁定學員導向 /pending-approval', () => {
      const navigateSpy = spyOn(router, 'navigate');
      fillCredentials();
      submitForm();
      httpMock.expectOne(loginUrl).flush({
        accessToken: 'jwt-student-token',
        tokenType: 'bearer',
        user: { id: 'usr-student-pw', displayName: 'Student', role: 'student', isLinked: true }
      });
      expect(navigateSpy).toHaveBeenCalledOnceWith(['/member']);

      navigateSpy.calls.reset();
      authService.logout();
      fixture.detectChanges();
      fillCredentials();
      submitForm();
      httpMock.expectOne(loginUrl).flush({
        accessToken: 'jwt-pending-token',
        tokenType: 'bearer',
        user: { id: 'usr-pending-pw', displayName: 'Pending', role: 'student', isLinked: false }
      });
      expect(navigateSpy).toHaveBeenCalledOnceWith(['/pending-approval']);
    });

    it('401 應在 role="alert" 區塊顯示伺服器回傳的 detail，且不建立 session、不導頁', () => {
      const navigateSpy = spyOn(router, 'navigate');
      fillCredentials('test-admin', 'wrong-test-password');
      submitForm();

      httpMock
        .expectOne(loginUrl)
        .flush({ detail: '帳號或密碼錯誤' }, { status: 401, statusText: 'Unauthorized' });
      fixture.detectChanges();

      expect(alertText()).toContain('帳號或密碼錯誤');
      expect(authService.isAuthenticated()).toBeFalse();
      expect(navigateSpy).not.toHaveBeenCalled();
      expect(root().querySelector('.password-login-section')).toBeTruthy();
    });

    it('422（detail 為陣列）應顯示通用錯誤訊息，而非 [object Object]', () => {
      fillCredentials();
      submitForm();

      httpMock.expectOne(loginUrl).flush(
        { detail: [{ type: 'string_too_long', loc: ['body', 'username'], msg: 'too long' }] },
        { status: 422, statusText: 'Unprocessable Entity' }
      );
      fixture.detectChanges();

      expect(alertText()).toContain(genericMessage);
      expect(alertText()).not.toContain('[object Object]');
      expect(authService.isAuthenticated()).toBeFalse();
    });

    it('500 應顯示通用錯誤訊息，不顯示伺服器內部訊息，也不以預設資料登入', () => {
      fillCredentials();
      submitForm();

      httpMock
        .expectOne(loginUrl)
        .flush({ detail: 'internal failure trace' }, { status: 500, statusText: 'Internal Server Error' });
      fixture.detectChanges();

      expect(alertText()).toContain(genericMessage);
      expect(alertText()).not.toContain('internal failure trace');
      expect(authService.isAuthenticated()).toBeFalse();
    });

    it('status 0（無法連線）應顯示連線錯誤訊息，且不以 mock 資料登入', () => {
      fillCredentials();
      submitForm();

      httpMock.expectOne(loginUrl).error(new ProgressEvent('error'));
      fixture.detectChanges();

      expect(alertText()).toContain(connectionMessage);
      expect(alertText()).not.toContain(genericMessage);
      expect(authService.isAuthenticated()).toBeFalse();
      expect(authService.token()).toBeNull();
    });

    it('503 應視為無法連線並顯示連線錯誤訊息', () => {
      fillCredentials();
      submitForm();

      httpMock.expectOne(loginUrl).flush('', { status: 503, statusText: 'Service Unavailable' });
      fixture.detectChanges();

      expect(alertText()).toContain(connectionMessage);
    });

    it('任一欄位為空（帳號僅空白亦同）時送出表單不發出請求並提示必填，按鈕不因欄位為空而停用', () => {
      expect(submitButton().disabled).toBeFalse();

      submitForm();
      httpMock.expectNone(loginUrl);
      expect(alertText()).toContain(requiredMessage);

      typeInto('#login-username', 'test-admin');
      submitForm();
      httpMock.expectNone(loginUrl);
      expect(alertText()).toContain(requiredMessage);

      typeInto('#login-username', '   ');
      typeInto('#login-password', 'not-a-real-password');
      submitForm();
      httpMock.expectNone(loginUrl);
      expect(alertText()).toContain(requiredMessage);
      expect(submitButton().disabled).toBeFalse();
      expect(authService.isAuthenticated()).toBeFalse();
    });

    it('自動填入（未觸發 input 事件）時按鈕仍可用，送出時以輸入框目前的值發出一次 POST', () => {
      const username = root().querySelector('#login-username') as HTMLInputElement;
      const password = root().querySelector('#login-password') as HTMLInputElement;
      username.value = 'autofill-admin';
      password.value = 'autofill-not-a-real-password';
      fixture.detectChanges();

      expect(component.username()).toBe('');
      expect(component.password()).toBe('');
      expect(submitButton().disabled).toBeFalse();

      submitForm();

      const req = httpMock.expectOne(loginUrl);
      expect(req.request.body).toEqual({ username: 'autofill-admin', password: 'autofill-not-a-real-password' });
      expect(component.username()).toBe('autofill-admin');
      req.flush({ detail: '帳號或密碼錯誤' }, { status: 401, statusText: 'Unauthorized' });
    });

    it('change 事件亦應同步輸入值至 signals', () => {
      const username = root().querySelector('#login-username') as HTMLInputElement;
      const password = root().querySelector('#login-password') as HTMLInputElement;
      username.value = 'change-admin';
      username.dispatchEvent(new Event('change'));
      password.value = 'change-not-a-real-password';
      password.dispatchEvent(new Event('change'));

      expect(component.username()).toBe('change-admin');
      expect(component.password()).toBe('change-not-a-real-password');
    });

    it('403 即使帶有字串 detail 也應顯示通用錯誤訊息，不顯示該 detail', () => {
      fillCredentials();
      submitForm();

      httpMock
        .expectOne(loginUrl)
        .flush({ detail: 'forbidden detail text' }, { status: 403, statusText: 'Forbidden' });
      fixture.detectChanges();

      expect(alertText()).toContain(genericMessage);
      expect(alertText()).not.toContain('forbidden detail text');
      expect(authService.isAuthenticated()).toBeFalse();
    });

    it('重新送出時應清除先前的錯誤訊息，請求進行中不顯示舊的 alert', () => {
      fillCredentials('test-admin', 'wrong-test-password');
      submitForm();
      httpMock
        .expectOne(loginUrl)
        .flush({ detail: '帳號或密碼錯誤' }, { status: 401, statusText: 'Unauthorized' });
      fixture.detectChanges();
      expect(alertText()).toContain('帳號或密碼錯誤');

      submitForm();

      expect(root().querySelector('[role="alert"]')).toBeNull();
      expect(component.errorMessage()).toBeNull();
      httpMock.expectOne(loginUrl).flush('', { status: 503, statusText: 'Service Unavailable' });
    });

    it('登出時應清除已輸入的密碼', () => {
      fillCredentials();
      expect(component.password()).toBe('not-a-real-password');

      component.handleLogout();
      fixture.detectChanges();

      expect(component.password()).toBe('');
      expect((root().querySelector('#login-password') as HTMLInputElement).value).toBe('');
    });

    it('開發快速登入成功後應清除已輸入的密碼', () => {
      spyOn(router, 'navigate');
      spyOn(authService, 'devLogin').and.returnValue(
        of({ accessToken: 'tok', tokenType: 'bearer', user: adminUser })
      );
      fillCredentials();

      component.handleDevLogin('admin');

      expect(component.password()).toBe('');
    });

    it('請求進行中送出按鈕應停用且不重複送出，失敗後恢復可用', () => {
      fillCredentials();
      expect(submitButton().disabled).toBeFalse();

      submitForm();
      expect(submitButton().disabled).toBeTrue();
      expect(submitButton().textContent).toContain('登入中');

      submitForm();
      const req = httpMock.expectOne(loginUrl);
      req.flush({ detail: '帳號或密碼錯誤' }, { status: 401, statusText: 'Unauthorized' });
      fixture.detectChanges();

      expect(submitButton().disabled).toBeFalse();
      expect(submitButton().textContent).not.toContain('登入中');
    });

    it('元件銷毀時應取消進行中的登入請求（takeUntilDestroyed）', () => {
      fillCredentials();
      submitForm();

      const req = httpMock.expectOne(loginUrl);
      fixture.destroy();

      expect(req.cancelled).toBeTrue();
    });
  });

  describe('開發快速登入區塊顯示', () => {
    it('預設（開發模式）應顯示 dev-login-section', () => {
      const el = fixture.nativeElement as HTMLElement;
      expect(component.showDevLogin()).toBeTrue();
      expect(el.querySelector('.dev-login-section')).toBeTruthy();
      expect(el.querySelectorAll('.btn-dev').length).toBe(4);
    });

    it('showDevLogin 為 false 時不應渲染 dev-login-section 容器，帳密表單仍在', () => {
      component.showDevLogin.set(false);
      fixture.detectChanges();

      const el = fixture.nativeElement as HTMLElement;
      expect(el.querySelector('.dev-login-section')).toBeNull();
      expect(el.querySelector('.dev-divider')).toBeNull();
      expect(el.querySelector('.btn-dev')).toBeNull();
      expect(el.querySelector('.password-login-section')).toBeTruthy();
    });
  });
});
