import { TestBed } from '@angular/core/testing';
import { HttpClient, HttpHeaders, provideHttpClient, withInterceptors } from '@angular/common/http';
import { HttpTestingController, provideHttpClientTesting } from '@angular/common/http/testing';
import { provideRouter, Router } from '@angular/router';
import { authTokenInterceptor } from './auth-token.interceptor';
import { AuthService } from './auth.service';
import { BALLET_API_BASE_URL } from './ballet-api.service';
import { User } from '../types/user.type';

describe('authTokenInterceptor', () => {
  const baseUrl = 'http://localhost:8010/api/v1';
  let http: HttpClient;
  let httpMock: HttpTestingController;
  let auth: AuthService;

  beforeEach(() => {
    localStorage.clear();
    TestBed.configureTestingModule({
      providers: [provideHttpClient(withInterceptors([authTokenInterceptor])), provideHttpClientTesting()]
    });
    http = TestBed.inject(HttpClient);
    httpMock = TestBed.inject(HttpTestingController);
    auth = TestBed.inject(AuthService);
  });

  afterEach(() => {
    httpMock.verify();
    localStorage.clear();
  });

  it('登入後對 API 請求附加 Bearer token', () => {
    auth.token.set('jwt-abc');
    http.get(`${baseUrl}/schedule-polls`).subscribe();
    const req = httpMock.expectOne(`${baseUrl}/schedule-polls`);
    expect(req.request.headers.get('Authorization')).toBe('Bearer jwt-abc');
    req.flush([]);
  });

  it('無 token 或非 API 網域時不附加', () => {
    http.get(`${baseUrl}/courses`).subscribe();
    const r1 = httpMock.expectOne(`${baseUrl}/courses`);
    expect(r1.request.headers.has('Authorization')).toBeFalse();
    r1.flush([]);

    auth.token.set('jwt-abc');
    http.get('https://example.com/x').subscribe();
    const r2 = httpMock.expectOne('https://example.com/x');
    expect(r2.request.headers.has('Authorization')).toBeFalse();
    r2.flush({});
  });

  it('既有 Authorization 標頭不被覆寫', () => {
    auth.token.set('jwt-abc');
    http.get(`${baseUrl}/auth/me`, { headers: new HttpHeaders({ Authorization: 'Bearer other' }) }).subscribe();
    const req = httpMock.expectOne(`${baseUrl}/auth/me`);
    expect(req.request.headers.get('Authorization')).toBe('Bearer other');
    req.flush({});
  });

  it('僅前綴相同但非 API 路徑（`${baseUrl}foo`）不附加', () => {
    auth.token.set('jwt-abc');
    http.get(`${baseUrl}foo`).subscribe();
    const req = httpMock.expectOne(`${baseUrl}foo`);
    expect(req.request.headers.has('Authorization')).toBeFalse();
    req.flush({});
  });
});

describe('authTokenInterceptor（baseUrl 結尾含斜線）', () => {
  const baseUrl = 'http://localhost:8010/api/v1';
  let http: HttpClient;
  let httpMock: HttpTestingController;

  beforeEach(() => {
    localStorage.clear();
    TestBed.configureTestingModule({
      providers: [
        provideHttpClient(withInterceptors([authTokenInterceptor])),
        provideHttpClientTesting(),
        { provide: BALLET_API_BASE_URL, useValue: `${baseUrl}/` }
      ]
    });
    http = TestBed.inject(HttpClient);
    httpMock = TestBed.inject(HttpTestingController);
    TestBed.inject(AuthService).token.set('jwt-abc');
  });

  afterEach(() => {
    httpMock.verify();
    localStorage.clear();
  });

  it('仍對 API 路徑附加 Bearer token', () => {
    http.get(`${baseUrl}/schedule-polls`).subscribe();
    const req = httpMock.expectOne(`${baseUrl}/schedule-polls`);
    expect(req.request.headers.get('Authorization')).toBe('Bearer jwt-abc');
    req.flush([]);
  });
});

describe('authTokenInterceptor（401 登入過期）', () => {
  const baseUrl = 'http://localhost:8010/api/v1';
  const unauthorized = { status: 401, statusText: 'Unauthorized' };
  const user: User = { id: 'usr-spec', displayName: '測試老師', role: 'teacher', isLinked: true };
  let http: HttpClient;
  let httpMock: HttpTestingController;
  let auth: AuthService;
  let router: Router;
  let navigateSpy: jasmine.Spy;

  const send = (url: string): { status: number | null } => {
    const result: { status: number | null } = { status: null };
    http.get(url).subscribe({ error: err => (result.status = err.status) });
    return result;
  };

  beforeEach(() => {
    localStorage.clear();
    TestBed.configureTestingModule({
      providers: [
        provideRouter([]),
        provideHttpClient(withInterceptors([authTokenInterceptor])),
        provideHttpClientTesting()
      ]
    });
    http = TestBed.inject(HttpClient);
    httpMock = TestBed.inject(HttpTestingController);
    auth = TestBed.inject(AuthService);
    router = TestBed.inject(Router);
    navigateSpy = spyOn(router, 'navigate').and.resolveTo(true);
    auth.token.set('jwt-current');
    auth.currentUser.set(user);
  });

  afterEach(() => {
    httpMock.verify();
    localStorage.clear();
  });

  it('目前 token 收到 401 時清除 session、標記過期並導向 /login，錯誤仍傳給呼叫端', () => {
    const result = send(`${baseUrl}/students`);
    httpMock.expectOne(`${baseUrl}/students`).flush(null, unauthorized);

    expect(result.status).toBe(401);
    expect(auth.token()).toBeNull();
    expect(auth.currentUser()).toBeNull();
    expect(auth.sessionExpired()).toBeTrue();
    expect(navigateSpy).toHaveBeenCalledOnceWith(['/login']);
  });

  it('自帶 Authorization 之 /auth/me 收到 401 時同樣視為過期', () => {
    auth.fetchCurrentUser().subscribe({ error: () => undefined });
    httpMock.expectOne(`${baseUrl}/auth/me`).flush(null, unauthorized);

    expect(auth.currentUser()).toBeNull();
    expect(navigateSpy).toHaveBeenCalledOnceWith(['/login']);
  });

  it('自帶 Authorization 之 /users 收到 401 時同樣視為過期', () => {
    auth.listUsers().subscribe({ error: () => undefined });
    httpMock.expectOne(`${baseUrl}/users`).flush(null, unauthorized);

    expect(auth.currentUser()).toBeNull();
    expect(navigateSpy).toHaveBeenCalledOnceWith(['/login']);
  });

  it('並行請求皆收到 401 時只導向一次', () => {
    const first = send(`${baseUrl}/students`);
    const second = send(`${baseUrl}/sessions`);
    httpMock.expectOne(`${baseUrl}/students`).flush(null, unauthorized);
    httpMock.expectOne(`${baseUrl}/sessions`).flush(null, unauthorized);

    expect([first.status, second.status]).toEqual([401, 401]);
    expect(navigateSpy).toHaveBeenCalledTimes(1);
  });

  it('較舊 token 之 401 晚到時不影響新的 session', () => {
    send(`${baseUrl}/students`);
    const late = httpMock.expectOne(`${baseUrl}/students`);
    auth.token.set('jwt-new');
    late.flush(null, unauthorized);

    expect(auth.token()).toBe('jwt-new');
    expect(auth.currentUser()).toEqual(user);
    expect(auth.sessionExpired()).toBeFalse();
    expect(navigateSpy).not.toHaveBeenCalled();
  });

  it('登入與 LINE 回呼之 401 不清除既有 session', () => {
    auth.loginWithPassword({ username: 'test-user', password: 'not-a-real-password' }).subscribe({ error: () => undefined });
    httpMock.expectOne(`${baseUrl}/auth/login`).flush(null, unauthorized);
    auth.handleCallback({ code: 'code-spec', state: 'state-spec' }).subscribe({ error: () => undefined });
    httpMock.expectOne(`${baseUrl}/auth/line/callback`).flush(null, unauthorized);

    expect(auth.token()).toBe('jwt-current');
    expect(navigateSpy).not.toHaveBeenCalled();
  });

  ['/poll/tok-spec', '/poll/tok-spec?from=line', '/teacher'].forEach(url => {
    it(`位於 ${url} 時僅清除 session，不離開頁面`, () => {
      spyOnProperty(router, 'url', 'get').and.returnValue(url);
      send(`${baseUrl}/teacher-profiles`);
      httpMock.expectOne(`${baseUrl}/teacher-profiles`).flush(null, unauthorized);

      expect(auth.currentUser()).toBeNull();
      expect(auth.sessionExpired()).toBeTrue();
      expect(navigateSpy).not.toHaveBeenCalled();
    });
  });

  it('有使用者但無 token 之請求收到 401 時視為過期', () => {
    auth.token.set(null);
    send(`${baseUrl}/students`);
    httpMock.expectOne(`${baseUrl}/students`).flush(null, unauthorized);

    expect(auth.currentUser()).toBeNull();
    expect(navigateSpy).toHaveBeenCalledOnceWith(['/login']);
  });

  it('未登入之 401、非 API 網域之 401，以及 403 / 500 皆不觸發過期', () => {
    send('https://example.com/x');
    httpMock.expectOne('https://example.com/x').flush(null, unauthorized);
    [403, 500].forEach(status => {
      send(`${baseUrl}/students`);
      httpMock.expectOne(`${baseUrl}/students`).flush(null, { status, statusText: 'Error' });
    });
    expect(auth.currentUser()).toEqual(user);

    auth.logout();
    send(`${baseUrl}/students`);
    httpMock.expectOne(`${baseUrl}/students`).flush(null, unauthorized);
    expect(auth.sessionExpired()).toBeFalse();
    expect(navigateSpy).not.toHaveBeenCalled();
  });
});
