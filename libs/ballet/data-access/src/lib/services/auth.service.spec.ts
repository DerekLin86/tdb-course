import { TestBed } from '@angular/core/testing';
import { provideHttpClient } from '@angular/common/http';
import { provideHttpClientTesting, HttpTestingController } from '@angular/common/http/testing';
import { AuthService, AUTH_TOKEN_STORAGE_KEY, AUTH_USER_STORAGE_KEY, BALLET_STATE_STORAGE_KEY } from './auth.service';
import { BALLET_API_BASE_URL } from './ballet-api.service';
import { User, AuthTokenResponse, LineAuthUrlResponse } from '../types/user.type';

describe('AuthService', () => {
  let service: AuthService;
  let httpMock: HttpTestingController;
  const baseUrl = 'http://localhost:8010/api/v1';

  beforeEach(() => {
    localStorage.clear();
    TestBed.configureTestingModule({
      providers: [
        provideHttpClient(),
        provideHttpClientTesting(),
        { provide: BALLET_API_BASE_URL, useValue: baseUrl },
        AuthService
      ]
    });
    service = TestBed.inject(AuthService);
    httpMock = TestBed.inject(HttpTestingController);
  });

  afterEach(() => {
    httpMock.verify();
    localStorage.clear();
  });

  it('初始狀態應為未登入狀態 (currentUser=null, token=null)', () => {
    expect(service.currentUser()).toBeNull();
    expect(service.token()).toBeNull();
    expect(service.isAuthenticated()).toBeFalse();
    expect(service.currentRole()).toBeNull();
    expect(service.isAdmin()).toBeFalse();
    expect(service.isTeacher()).toBeFalse();
    expect(service.isStudent()).toBeFalse();
    expect(service.isLinked()).toBeFalse();
    expect(service.isPendingApproval()).toBeFalse();
    expect(service.defaultHomeRoute()).toBe('/login');
  });

  describe('defaultHomeRoute', () => {
    it('未登入時應回傳 /login', () => {
      expect(service.defaultHomeRoute()).toBe('/login');
    });

    it('管理員角色應回傳 /kiosk', () => {
      service.currentUser.set({ id: 'u1', displayName: 'Admin', role: 'admin', isLinked: true });
      expect(service.defaultHomeRoute()).toBe('/kiosk');
    });

    it('教師角色應回傳 /kiosk', () => {
      service.currentUser.set({ id: 'u2', displayName: 'Teacher', role: 'teacher', isLinked: true });
      expect(service.defaultHomeRoute()).toBe('/kiosk');
    });

    it('已綁定學員角色應回傳 /member', () => {
      service.currentUser.set({ id: 'u3', displayName: 'Student', role: 'student', isLinked: true });
      expect(service.defaultHomeRoute()).toBe('/member');
    });

    it('未綁定學員角色應回傳 /pending-approval', () => {
      service.currentUser.set({ id: 'u4', displayName: 'Unlinked Student', role: 'student', isLinked: false });
      expect(service.defaultHomeRoute()).toBe('/pending-approval');
    });
  });

  describe('canAccessLinkedFeatures', () => {
    it('未登入時應為 false', () => {
      expect(service.canAccessLinkedFeatures()).toBeFalse();
    });

    it('管理員應為 true', () => {
      service.currentUser.set({ id: 'u1', displayName: 'Admin', role: 'admin', isLinked: true });
      expect(service.canAccessLinkedFeatures()).toBeTrue();
    });

    it('教師應為 true', () => {
      service.currentUser.set({ id: 'u2', displayName: 'Teacher', role: 'teacher', isLinked: true });
      expect(service.canAccessLinkedFeatures()).toBeTrue();
    });

    it('已綁定學員應為 true', () => {
      service.currentUser.set({ id: 'u3', displayName: 'Student', role: 'student', isLinked: true });
      expect(service.canAccessLinkedFeatures()).toBeTrue();
    });

    it('未綁定學員應為 false', () => {
      service.currentUser.set({ id: 'u4', displayName: 'Unlinked Student', role: 'student', isLinked: false });
      expect(service.canAccessLinkedFeatures()).toBeFalse();
    });
  });

  describe('LINE OAuth Flow', () => {
    it('loginWithLine 應發送 GET 請求獲取授權 URL', () => {
      const mockRes: LineAuthUrlResponse = {
        authUrl: 'https://access.line.me/oauth2/v2.1/authorize?client_id=123',
        state: 'csrf-123'
      };

      service.loginWithLine('http://localhost:4200/callback', 'csrf-123').subscribe(res => {
        expect(res).toEqual(mockRes);
      });

      const req = httpMock.expectOne(req =>
        req.url === `${baseUrl}/auth/line/url` &&
        req.params.get('redirect_uri') === 'http://localhost:4200/callback' &&
        req.params.get('state') === 'csrf-123'
      );
      expect(req.request.method).toBe('GET');
      req.flush(mockRes);
    });

    it('loginWithLine 未指定 redirect_uri 時應使用目前網站的 /auth/callback', () => {
      service.loginWithLine().subscribe();

      const req = httpMock.expectOne(req =>
        req.url === `${baseUrl}/auth/line/url` &&
        req.params.get('redirect_uri') === `${window.location.origin}/auth/callback`
      );
      req.flush({ authUrl: 'https://access.line.me/oauth2/v2.1/authorize', state: 's' });
    });

    it('handleCallback 未指定 redirectUri 時應帶入目前網站的 /auth/callback', () => {
      service.handleCallback({ code: 'auth-code', state: 'csrf-123' }).subscribe();

      const req = httpMock.expectOne(`${baseUrl}/auth/line/callback`);
      expect(req.request.body).toEqual({
        code: 'auth-code',
        state: 'csrf-123',
        redirectUri: `${window.location.origin}/auth/callback`
      });
      req.flush({
        accessToken: 'jwt',
        tokenType: 'bearer',
        user: { id: 'u', displayName: 'U', role: 'student', isLinked: false }
      });
    });

    it('handleCallback 應發送 POST 並在成功時寫入 session 與 signals', () => {
      const mockUser: User = {
        id: 'usr-line-1',
        lineUserId: 'U_123',
        displayName: 'LINE Alice',
        role: 'student',
        isLinked: false
      };
      const mockRes: AuthTokenResponse = {
        accessToken: 'jwt-line-token',
        tokenType: 'bearer',
        user: mockUser
      };

      service.handleCallback({ code: 'auth-code', state: 'csrf-123', redirectUri: 'http://localhost:4200/callback' })
        .subscribe(res => {
          expect(res).toEqual(mockRes);
        });

      const req = httpMock.expectOne(`${baseUrl}/auth/line/callback`);
      expect(req.request.method).toBe('POST');
      expect(req.request.body).toEqual({
        code: 'auth-code',
        state: 'csrf-123',
        redirectUri: 'http://localhost:4200/callback'
      });
      req.flush(mockRes);

      expect(service.token()).toBe('jwt-line-token');
      expect(service.currentUser()).toEqual(mockUser);
      expect(service.isAuthenticated()).toBeTrue();
      expect(service.isStudent()).toBeTrue();
      expect(service.isLinked()).toBeFalse();
      expect(service.isPendingApproval()).toBeTrue();
      expect(localStorage.getItem(AUTH_TOKEN_STORAGE_KEY)).toBe('jwt-line-token');
    });
  });

  describe('Dev Login & Role Signals', () => {
    it('devLogin 傳入 role=admin 應正確更新 signals 與 LocalStorage', () => {
      const adminUser: User = {
        id: 'usr-admin',
        displayName: 'Admin User',
        role: 'admin',
        isLinked: true
      };
      const mockRes: AuthTokenResponse = {
        accessToken: 'jwt-admin-token',
        tokenType: 'bearer',
        user: adminUser
      };

      service.devLogin('admin').subscribe(res => {
        expect(res.user.role).toBe('admin');
      });

      const req = httpMock.expectOne(`${baseUrl}/auth/dev-login`);
      expect(req.request.method).toBe('POST');
      expect(req.request.body).toEqual({ role: 'admin' });
      req.flush(mockRes);

      expect(service.isAdmin()).toBeTrue();
      expect(service.isTeacher()).toBeFalse();
      expect(service.isStudent()).toBeFalse();
      expect(service.isLinked()).toBeTrue();
      expect(service.isPendingApproval()).toBeFalse();
    });

    it('devLogin 傳入 role=teacher 應正確更新 isTeacher', () => {
      const teacherUser: User = {
        id: 'usr-teacher',
        displayName: 'Teacher User',
        role: 'teacher',
        isLinked: true
      };
      const mockRes: AuthTokenResponse = {
        accessToken: 'jwt-teacher-token',
        tokenType: 'bearer',
        user: teacherUser
      };

      service.devLogin({ role: 'teacher' }).subscribe();

      const req = httpMock.expectOne(`${baseUrl}/auth/dev-login`);
      req.flush(mockRes);

      expect(service.isAdmin()).toBeFalse();
      expect(service.isTeacher()).toBeTrue();
      expect(service.isStudent()).toBeFalse();
    });

    it('devLogin 傳入 role=student 且 isLinked=true 應標記 isStudent=true, isPendingApproval=false', () => {
      const linkedStudent: User = {
        id: 'usr-student-linked',
        displayName: 'Linked Student',
        role: 'student',
        isLinked: true,
        studentId: 'stu-1'
      };
      const mockRes: AuthTokenResponse = {
        accessToken: 'jwt-student-token',
        tokenType: 'bearer',
        user: linkedStudent
      };

      service.devLogin({ role: 'student', isLinked: true }).subscribe();

      const req = httpMock.expectOne(`${baseUrl}/auth/dev-login`);
      req.flush(mockRes);

      expect(service.isStudent()).toBeTrue();
      expect(service.isLinked()).toBeTrue();
      expect(service.isPendingApproval()).toBeFalse();
    });

    it('devLogin 在 HTTP 請求失敗且處於 isDevMode 時應降級使用本地 Mock session 並記錄警告', () => {
      spyOn(console, 'warn');
      let response: AuthTokenResponse | undefined;

      service.devLogin('admin').subscribe(res => {
        response = res;
      });

      const req = httpMock.expectOne(`${baseUrl}/auth/dev-login`);
      req.error(new ProgressEvent('Network error'));

      expect(console.warn).toHaveBeenCalled();
      expect(response).toBeDefined();
      expect(response?.user.role).toBe('admin');
      expect(service.isAdmin()).toBeTrue();
      expect(service.token()).toBe('mock-dev-token-admin');
    });
  });

  describe('Password Login', () => {
    it('loginWithPassword 應 POST /auth/login 並在成功時寫入 session signals 與 LocalStorage', () => {
      const adminUser: User = {
        id: 'usr-admin-pw',
        displayName: '系統管理員',
        role: 'admin',
        isLinked: true
      };
      const mockRes: AuthTokenResponse = {
        accessToken: 'jwt-password-token',
        tokenType: 'bearer',
        user: adminUser
      };
      let response: AuthTokenResponse | undefined;

      service.loginWithPassword({ username: 'test-admin', password: 'not-a-real-password' }).subscribe(res => {
        response = res;
      });

      const req = httpMock.expectOne(`${baseUrl}/auth/login`);
      expect(req.request.method).toBe('POST');
      expect(req.request.body).toEqual({ username: 'test-admin', password: 'not-a-real-password' });
      req.flush(mockRes);

      expect(response).toEqual(mockRes);
      expect(service.token()).toBe('jwt-password-token');
      expect(service.currentUser()).toEqual(adminUser);
      expect(service.isAuthenticated()).toBeTrue();
      expect(service.isAdmin()).toBeTrue();
      expect(localStorage.getItem(AUTH_TOKEN_STORAGE_KEY)).toBe('jwt-password-token');
      expect(JSON.parse(localStorage.getItem(AUTH_USER_STORAGE_KEY) ?? 'null')).toEqual(adminUser);
    });

    it('loginWithPassword 收到 401 時應拋出錯誤且不建立 session（無 mock 回退）', () => {
      let response: AuthTokenResponse | undefined;
      let errorStatus: number | undefined;

      service.loginWithPassword({ username: 'test-admin', password: 'wrong-test-password' }).subscribe({
        next: res => {
          response = res;
        },
        error: err => {
          errorStatus = err.status;
        }
      });

      const req = httpMock.expectOne(`${baseUrl}/auth/login`);
      req.flush({ detail: '帳號或密碼錯誤' }, { status: 401, statusText: 'Unauthorized' });

      expect(response).toBeUndefined();
      expect(errorStatus).toBe(401);
      expect(service.isAuthenticated()).toBeFalse();
      expect(service.token()).toBeNull();
      expect(service.currentUser()).toBeNull();
      expect(localStorage.getItem(AUTH_TOKEN_STORAGE_KEY)).toBeNull();
      expect(localStorage.getItem(AUTH_USER_STORAGE_KEY)).toBeNull();
    });
  });

  describe('Session Management & Logout', () => {
    it('logout 應清空 session signals 與 LocalStorage', () => {
      // Setup logged-in state
      service.devLogin('admin').subscribe();
      const loginReq = httpMock.expectOne(`${baseUrl}/auth/dev-login`);
      loginReq.flush({
        accessToken: 'token-123',
        tokenType: 'bearer',
        user: { id: 'usr-1', displayName: 'Admin', role: 'admin', isLinked: true }
      });

      expect(service.isAuthenticated()).toBeTrue();

      service.logout();

      expect(service.token()).toBeNull();
      expect(service.currentUser()).toBeNull();
      expect(service.isAuthenticated()).toBeFalse();
      expect(localStorage.getItem(AUTH_TOKEN_STORAGE_KEY)).toBeNull();
      expect(localStorage.getItem(AUTH_USER_STORAGE_KEY)).toBeNull();
    });
  });

  describe('登入過期', () => {
    const user: User = { id: 'usr-spec', displayName: '測試老師', role: 'teacher', isLinked: true };

    it('儲存之使用者沒有 token 時視為過期：清除 session 並標記 sessionExpired', () => {
      localStorage.setItem(AUTH_USER_STORAGE_KEY, JSON.stringify(user));
      TestBed.resetTestingModule();
      TestBed.configureTestingModule({ providers: [provideHttpClient(), provideHttpClientTesting()] });

      const restored = TestBed.inject(AuthService);

      expect(restored.currentUser()).toBeNull();
      expect(restored.isAuthenticated()).toBeFalse();
      expect(restored.sessionExpired()).toBeTrue();
      expect(localStorage.getItem(AUTH_USER_STORAGE_KEY)).toBeNull();
    });

    it('expireSession() 僅於遭拒之 token 為目前 token 時生效，且只生效一次', () => {
      service.token.set('jwt-current');
      service.currentUser.set(user);

      expect(service.expireSession('jwt-older')).toBeFalse();
      expect(service.currentUser()).toEqual(user);
      expect(service.sessionExpired()).toBeFalse();

      expect(service.expireSession('jwt-current')).toBeTrue();
      expect(service.currentUser()).toBeNull();
      expect(service.sessionExpired()).toBeTrue();
      expect(service.expireSession('jwt-current')).toBeFalse();
    });

    it('未登入時 expireSession(null) 不標記過期', () => {
      expect(service.expireSession(null)).toBeFalse();
      expect(service.sessionExpired()).toBeFalse();
    });

    it('重新登入後清除 sessionExpired', () => {
      service.sessionExpired.set(true);
      service.loginWithPassword({ username: 'test-admin', password: 'not-a-real-password' }).subscribe();
      httpMock.expectOne(`${baseUrl}/auth/login`).flush({ accessToken: 'jwt-new', tokenType: 'bearer', user });

      expect(service.sessionExpired()).toBeFalse();
    });

    it('logout 移除名冊快取，且不標記為過期', () => {
      service.token.set('jwt-current');
      service.currentUser.set(user);
      localStorage.setItem(BALLET_STATE_STORAGE_KEY, '{"students":[]}');

      service.logout();

      expect(localStorage.getItem(BALLET_STATE_STORAGE_KEY)).toBeNull();
      expect(service.sessionExpired()).toBeFalse();
    });
  });

  describe('User Operations & Management', () => {
    beforeEach(() => {
      // Simulate admin logged in
      service.devLogin('admin').subscribe();
      const req = httpMock.expectOne(`${baseUrl}/auth/dev-login`);
      req.flush({
        accessToken: 'admin-token',
        tokenType: 'bearer',
        user: { id: 'usr-admin', displayName: 'Admin', role: 'admin', isLinked: true }
      });
    });

    it('fetchCurrentUser 應發送 GET /auth/me 並攜帶 Authorization Bearer', () => {
      const refreshedUser: User = {
        id: 'usr-admin',
        displayName: 'Admin Refreshed',
        role: 'admin',
        isLinked: true
      };

      service.fetchCurrentUser().subscribe(user => {
        expect(user.displayName).toBe('Admin Refreshed');
      });

      const req = httpMock.expectOne(`${baseUrl}/auth/me`);
      expect(req.request.method).toBe('GET');
      expect(req.request.headers.get('Authorization')).toBe('Bearer admin-token');
      req.flush(refreshedUser);

      expect(service.currentUser()?.displayName).toBe('Admin Refreshed');
    });

    it('listUsers 應支援過濾參數發送 GET /users', () => {
      const mockUsers: User[] = [
        { id: 'usr-1', displayName: 'Pending User', role: 'student', isLinked: false }
      ];

      service.listUsers({ isLinked: false, role: 'student' }).subscribe(users => {
        expect(users.length).toBe(1);
      });

      const req = httpMock.expectOne(req =>
        req.url === `${baseUrl}/users` &&
        req.params.get('is_linked') === 'false' &&
        req.params.get('role') === 'student'
      );
      expect(req.request.method).toBe('GET');
      expect(req.request.headers.get('Authorization')).toBe('Bearer admin-token');
      req.flush(mockUsers);
    });

    it('updateRole 應發送 PUT /users/{id}/role', () => {
      const updatedUser: User = {
        id: 'usr-2',
        displayName: 'Target User',
        role: 'teacher',
        isLinked: true
      };

      service.updateRole('usr-2', 'teacher').subscribe(user => {
        expect(user.role).toBe('teacher');
      });

      const req = httpMock.expectOne(`${baseUrl}/users/usr-2/role`);
      expect(req.request.method).toBe('PUT');
      expect(req.request.body).toEqual({ role: 'teacher' });
      req.flush(updatedUser);
    });

    it('bindStudent 應發送 PUT /users/{id}/bind', () => {
      const boundUser: User = {
        id: 'usr-2',
        displayName: 'Student User',
        role: 'student',
        isLinked: true,
        studentId: 'stu-99'
      };

      service.bindStudent('usr-2', 'stu-99').subscribe(user => {
        expect(user.studentId).toBe('stu-99');
        expect(user.isLinked).toBeTrue();
      });

      const req = httpMock.expectOne(`${baseUrl}/users/usr-2/bind`);
      expect(req.request.method).toBe('PUT');
      expect(req.request.body).toEqual({ studentId: 'stu-99' });
      req.flush(boundUser);
    });

    it('unbindStudent 應發送 POST /users/{id}/unbind-student', () => {
      const unboundUser: User = {
        id: 'usr-2',
        displayName: 'Student User',
        role: 'student',
        isLinked: false,
        studentId: undefined
      };

      service.unbindStudent('usr-2').subscribe(user => {
        expect(user.isLinked).toBeFalse();
      });

      const req = httpMock.expectOne(`${baseUrl}/users/usr-2/unbind-student`);
      expect(req.request.method).toBe('POST');
      req.flush(unboundUser);
    });
  });

  describe('fetchCurrentUser 回應競態', () => {
    const userA: User = { id: 'usr-a', displayName: '甲', role: 'student', isLinked: true, studentId: 'stu-a' };
    const userB: User = { id: 'usr-b', displayName: '乙', role: 'student', isLinked: true, studentId: 'stu-b' };

    function signIn(user: User, token: string): void {
      service.loginWithPassword({ username: 'test-user', password: 'not-a-real-password' }).subscribe();
      httpMock.expectOne(`${baseUrl}/auth/login`).flush({ accessToken: token, tokenType: 'bearer', user });
    }

    it('回應抵達前已登出：不寫入使用者、token 與 localStorage', () => {
      signIn(userA, 'jwt-a');
      service.fetchCurrentUser().subscribe();
      const req = httpMock.expectOne(`${baseUrl}/auth/me`);

      service.logout();
      req.flush({ ...userA, displayName: '甲（更新）' });

      expect(service.currentUser()).toBeNull();
      expect(service.token()).toBeNull();
      expect(localStorage.getItem(AUTH_USER_STORAGE_KEY)).toBeNull();
      expect(localStorage.getItem(AUTH_TOKEN_STORAGE_KEY)).toBeNull();
    });

    it('回應抵達前已有其他使用者登入：保留新登入之使用者', () => {
      signIn(userA, 'jwt-a');
      service.fetchCurrentUser().subscribe();
      const req = httpMock.expectOne(`${baseUrl}/auth/me`);

      signIn(userB, 'jwt-b');
      req.flush({ ...userA, displayName: '甲（更新）' });

      expect(service.currentUser()?.id).toBe('usr-b');
      expect(service.token()).toBe('jwt-b');
      expect(JSON.parse(localStorage.getItem(AUTH_USER_STORAGE_KEY)!).id).toBe('usr-b');
    });

    it('同一 token 之回應正常更新使用者與 localStorage', () => {
      signIn(userA, 'jwt-a');
      service.fetchCurrentUser().subscribe();
      httpMock.expectOne(`${baseUrl}/auth/me`).flush({ ...userA, displayName: '甲（更新）' });

      expect(service.currentUser()?.displayName).toBe('甲（更新）');
      expect(JSON.parse(localStorage.getItem(AUTH_USER_STORAGE_KEY)!).displayName).toBe('甲（更新）');
    });
  });

  describe('名冊快取（舊版本遺留）', () => {
    const staff: User = { id: 'usr-staff', displayName: '王老師', role: 'teacher', isLinked: true };
    const linkedStudent: User = { id: 'usr-stu', displayName: '陳同學', role: 'student', isLinked: true, studentId: 'stu-1' };
    const unlinkedStudent: User = { id: 'usr-new', displayName: '新同學', role: 'student', isLinked: false };
    const cache = '{"students":[{"id":"stu-1"}]}';

    function restart(withApi: boolean): AuthService {
      TestBed.resetTestingModule();
      TestBed.configureTestingModule({
        providers: withApi ? [provideHttpClient(), provideHttpClientTesting()] : []
      });
      return TestBed.inject(AuthService);
    }

    function seedSession(user: User | null): void {
      if (user) {
        localStorage.setItem(AUTH_TOKEN_STORAGE_KEY, 'jwt-seed');
        localStorage.setItem(AUTH_USER_STORAGE_KEY, JSON.stringify(user));
      }
      localStorage.setItem(BALLET_STATE_STORAGE_KEY, cache);
    }

    it('API 模式未登入啟動：移除名冊快取', () => {
      seedSession(null);
      restart(true);
      expect(localStorage.getItem(BALLET_STATE_STORAGE_KEY)).toBeNull();
    });

    it('API 模式未綁定學員啟動：移除名冊快取', () => {
      seedSession(unlinkedStudent);
      restart(true);
      expect(localStorage.getItem(BALLET_STATE_STORAGE_KEY)).toBeNull();
    });

    it('API 模式學員登入：移除名冊快取', () => {
      restart(true);
      localStorage.setItem(BALLET_STATE_STORAGE_KEY, cache);
      const freshService = TestBed.inject(AuthService);
      freshService.loginWithPassword({ username: 'test-user', password: 'not-a-real-password' }).subscribe();
      TestBed.inject(HttpTestingController).expectOne(`${baseUrl}/auth/login`).flush({
        accessToken: 'jwt-student', tokenType: 'bearer', user: linkedStudent
      });
      expect(localStorage.getItem(BALLET_STATE_STORAGE_KEY)).toBeNull();
    });

    it('API 模式教務啟動：保留名冊快取', () => {
      seedSession(staff);
      restart(true);
      expect(localStorage.getItem(BALLET_STATE_STORAGE_KEY)).toBe(cache);
    });

    it('無 API 模式（單機）啟動：保留本地資料', () => {
      seedSession(linkedStudent);
      restart(false);
      expect(localStorage.getItem(BALLET_STATE_STORAGE_KEY)).toBe(cache);
    });
  });
});
