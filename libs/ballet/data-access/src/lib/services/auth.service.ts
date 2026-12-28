import { Injectable, signal, computed, inject, isDevMode } from '@angular/core';
import { HttpClient, HttpHeaders, HttpParams } from '@angular/common/http';
import { Observable, of, tap, catchError, throwError } from 'rxjs';
import {
  User,
  UserRole,
  AuthTokenResponse,
  DevLoginParams,
  LineAuthUrlResponse,
  AuthCallbackParams,
  PasswordLoginParams
} from '../types/user.type';
import { BALLET_API_BASE_URL } from './ballet-api.service';

export const AUTH_TOKEN_STORAGE_KEY = 'tdb_auth_token_v1';
export const AUTH_USER_STORAGE_KEY = 'tdb_auth_user_v1';
/** BalletStateService 之名冊快取；含學員個資，登出時一併移除 */
export const BALLET_STATE_STORAGE_KEY = 'triple_d_ballet_state_v1';

@Injectable({
  providedIn: 'root'
})
export class AuthService {
  private readonly http = inject(HttpClient, { optional: true });
  private readonly baseUrl = inject(BALLET_API_BASE_URL, { optional: true }) || 'http://localhost:8010/api/v1';

  // Signals
  readonly currentUser = signal<User | null>(this.loadStoredUser());
  readonly token = signal<string | null>(this.loadStoredToken());
  /** 登入因過期而被清除；登入頁據此顯示提示，重新登入或登出後重設 */
  readonly sessionExpired = signal<boolean>(false);

  readonly isAuthenticated = computed<boolean>(() => !!this.currentUser());
  readonly currentRole = computed<UserRole | null>(() => this.currentUser()?.role ?? null);
  readonly isLinked = computed<boolean>(() => !!this.currentUser()?.isLinked);
  readonly isAdmin = computed<boolean>(() => this.currentRole() === 'admin');
  readonly isTeacher = computed<boolean>(() => this.currentRole() === 'teacher');
  readonly isStudent = computed<boolean>(() => this.currentRole() === 'student');
  readonly isPendingApproval = computed<boolean>(() => this.isStudent() && !this.isLinked());
  readonly canAccessLinkedFeatures = computed<boolean>(
    () => this.isAdmin() || this.isTeacher() || (this.isStudent() && this.isLinked())
  );

  readonly defaultHomeRoute = computed<string>(() => {
    if (!this.isAuthenticated()) {
      return '/login';
    }
    if (this.isAdmin() || this.isTeacher()) {
      return '/kiosk';
    }
    if (this.isStudent()) {
      return this.isLinked() ? '/member' : '/pending-approval';
    }
    return '/login';
  });

  constructor() {
    this.removeRosterCacheForNonStaff(this.currentUser());
    // 有使用者但無 token 時無法通過任何 API 驗證，視同登入已過期
    if (this.currentUser() && !this.token()) {
      this.expireSession(null);
    }
  }

  /**
   * 非教務身分不應留存名冊快取（舊版本可能已寫入）。無 API 之單機模式沒有伺服器名冊，
   * 其本地資料即為唯一來源，故僅於 HttpClient 可用時移除。
   */
  private removeRosterCacheForNonStaff(user: User | null): void {
    if (!this.http || typeof window === 'undefined' || !window.localStorage) return;
    if (user?.role === 'admin' || user?.role === 'teacher') return;
    localStorage.removeItem(BALLET_STATE_STORAGE_KEY);
  }

  private loadStoredToken(): string | null {
    if (typeof window === 'undefined' || !window.localStorage) return null;
    return localStorage.getItem(AUTH_TOKEN_STORAGE_KEY);
  }

  private loadStoredUser(): User | null {
    if (typeof window === 'undefined' || !window.localStorage) return null;
    const raw = localStorage.getItem(AUTH_USER_STORAGE_KEY);
    if (!raw) return null;
    try {
      return JSON.parse(raw) as User;
    } catch {
      return null;
    }
  }

  private saveSession(token: string, user: User): void {
    this.sessionExpired.set(false);
    this.token.set(token);
    this.currentUser.set(user);
    if (typeof window !== 'undefined' && window.localStorage) {
      localStorage.setItem(AUTH_TOKEN_STORAGE_KEY, token);
      localStorage.setItem(AUTH_USER_STORAGE_KEY, JSON.stringify(user));
    }
    this.removeRosterCacheForNonStaff(user);
  }

  private clearSession(): void {
    this.token.set(null);
    this.currentUser.set(null);
    if (typeof window !== 'undefined' && window.localStorage) {
      localStorage.removeItem(AUTH_TOKEN_STORAGE_KEY);
      localStorage.removeItem(AUTH_USER_STORAGE_KEY);
      // 登出時 BalletStateService 不一定已建立，故於此移除；無 API 之單機模式保留本地資料
      if (this.http) localStorage.removeItem(BALLET_STATE_STORAGE_KEY);
    }
  }

  private getAuthHeaders(): HttpHeaders {
    const currentToken = this.token();
    if (currentToken) {
      return new HttpHeaders({
        Authorization: `Bearer ${currentToken}`
      });
    }
    return new HttpHeaders();
  }

  loginWithLine(redirectUri?: string, state?: string): Observable<LineAuthUrlResponse> {
    if (!this.http) {
      return of({
        authUrl: 'https://access.line.me/oauth2/v2.1/authorize?mock=true',
        state: state || 'mock-state'
      });
    }
    let params = new HttpParams();
    const lineRedirectUri = redirectUri ?? this.defaultLineRedirectUri();
    if (lineRedirectUri) params = params.set('redirect_uri', lineRedirectUri);
    if (state) params = params.set('state', state);

    return this.http.get<LineAuthUrlResponse>(`${this.baseUrl}/auth/line/url`, { params });
  }

  handleCallback(params: AuthCallbackParams): Observable<AuthTokenResponse> {
    if (!this.http) {
      const mockUser: User = {
        id: 'usr-callback-mock',
        displayName: 'LINE User',
        role: 'student',
        isLinked: false
      };
      const mockRes: AuthTokenResponse = {
        accessToken: 'mock-line-jwt',
        tokenType: 'bearer',
        user: mockUser
      };
      this.saveSession(mockRes.accessToken, mockRes.user);
      return of(mockRes);
    }

    const body: AuthCallbackParams = {
      ...params,
      redirectUri: params.redirectUri ?? this.defaultLineRedirectUri()
    };

    return this.http.post<AuthTokenResponse>(`${this.baseUrl}/auth/line/callback`, body).pipe(
      tap(res => {
        this.saveSession(res.accessToken, res.user);
      })
    );
  }

  /**
   * LINE 登入回呼網址：使用目前網站的網址（例如 NAS 上的 http://192.168.68.69:8080），
   * 讓 LINE 授權完成後導回實際部署的站台，而非預設的 localhost。
   * 此網址必須登錄於 LINE Developers Console 的 Callback URL。
   */
  private defaultLineRedirectUri(): string | undefined {
    if (typeof window === 'undefined' || !window.location?.origin) {
      return undefined;
    }
    return `${window.location.origin}/auth/callback`;
  }

  private createMockDevSession(payload: DevLoginParams): AuthTokenResponse {
    const isLinked = payload.isLinked ?? (payload.role !== 'student');
    const mockUser: User = {
      id: payload.userId || `usr-${payload.role}`,
      displayName: payload.displayName || `Dev ${payload.role}`,
      role: payload.role,
      isLinked,
      studentId: payload.studentId
    };
    const mockRes: AuthTokenResponse = {
      accessToken: `mock-dev-token-${payload.role}`,
      tokenType: 'bearer',
      user: mockUser
    };
    this.saveSession(mockRes.accessToken, mockRes.user);
    return mockRes;
  }

  devLogin(params: DevLoginParams | UserRole): Observable<AuthTokenResponse> {
    const payload: DevLoginParams = typeof params === 'string' ? { role: params } : params;
    if (!this.http) {
      return of(this.createMockDevSession(payload));
    }

    return this.http.post<AuthTokenResponse>(`${this.baseUrl}/auth/dev-login`, payload).pipe(
      tap(res => {
        this.saveSession(res.accessToken, res.user);
      }),
      catchError(err => {
        if (isDevMode()) {
          console.warn('[AuthService] dev-login request failed, falling back to local mock session:', err);
          return of(this.createMockDevSession(payload));
        }
        return throwError(() => err);
      })
    );
  }

  /** 帳號密碼登入：失敗時一律將錯誤往上拋，不提供任何 mock 或預設資料回退 */
  loginWithPassword(params: PasswordLoginParams): Observable<AuthTokenResponse> {
    if (!this.http) {
      return throwError(() => new Error('HttpClient is not available'));
    }

    return this.http.post<AuthTokenResponse>(`${this.baseUrl}/auth/login`, params).pipe(
      tap(res => {
        this.saveSession(res.accessToken, res.user);
      })
    );
  }

  logout(): void {
    this.clearSession();
    this.sessionExpired.set(false);
  }

  /**
   * 伺服器拒絕 rejectedToken（未帶 token 時為 null）後清除 session 並標記過期。
   * 該 token 已非目前 token，或本來就未登入時不做任何事並回傳 false。
   */
  expireSession(rejectedToken: string | null): boolean {
    if (rejectedToken !== this.token() || (!rejectedToken && !this.currentUser())) return false;
    this.clearSession();
    this.sessionExpired.set(true);
    return true;
  }

  fetchCurrentUser(): Observable<User> {
    if (!this.http) {
      const current = this.currentUser();
      if (!current) {
        return of({
          id: 'usr-anonymous',
          displayName: '訪客',
          role: 'student',
          isLinked: false
        });
      }
      return of(current);
    }

    const sent = this.token();
    return this.http.get<User>(`${this.baseUrl}/auth/me`, {
      headers: this.getAuthHeaders()
    }).pipe(
      tap(user => {
        // 回應抵達前已登出或換成其他身分時，不覆寫目前之 session
        if (this.token() !== sent) return;
        this.currentUser.set(user);
        if (typeof window !== 'undefined' && window.localStorage) {
          localStorage.setItem(AUTH_USER_STORAGE_KEY, JSON.stringify(user));
        }
      })
    );
  }

  listUsers(filters?: { isLinked?: boolean; role?: string }): Observable<User[]> {
    if (!this.http) return of([]);
    let params = new HttpParams();
    if (filters?.isLinked !== undefined) {
      params = params.set('is_linked', String(filters.isLinked));
    }
    if (filters?.role) {
      params = params.set('role', filters.role);
    }
    return this.http.get<User[]>(`${this.baseUrl}/users`, {
      headers: this.getAuthHeaders(),
      params
    });
  }

  updateRole(userId: string, role: UserRole): Observable<User> {
    if (!this.http) {
      const user: User = {
        id: userId,
        displayName: 'Mock User',
        role,
        isLinked: true
      };
      return of(user);
    }

    return this.http.put<User>(`${this.baseUrl}/users/${userId}/role`, { role }, {
      headers: this.getAuthHeaders()
    }).pipe(
      tap(updated => {
        if (this.currentUser()?.id === userId) {
          this.currentUser.set(updated);
          if (typeof window !== 'undefined' && window.localStorage) {
            localStorage.setItem(AUTH_USER_STORAGE_KEY, JSON.stringify(updated));
          }
        }
      })
    );
  }

  bindStudent(userId: string, studentId: string | null): Observable<User> {
    if (!this.http) {
      const user: User = {
        id: userId,
        displayName: 'Mock User',
        role: 'student',
        isLinked: !!studentId,
        studentId: studentId ?? undefined
      };
      return of(user);
    }

    return this.http.put<User>(`${this.baseUrl}/users/${userId}/bind`, { studentId }, {
      headers: this.getAuthHeaders()
    }).pipe(
      tap(updated => {
        if (this.currentUser()?.id === userId) {
          this.currentUser.set(updated);
          if (typeof window !== 'undefined' && window.localStorage) {
            localStorage.setItem(AUTH_USER_STORAGE_KEY, JSON.stringify(updated));
          }
        }
      })
    );
  }

  unbindStudent(userId: string): Observable<User> {
    if (!this.http) {
      const user: User = {
        id: userId,
        displayName: 'Mock User',
        role: 'student',
        isLinked: false,
        studentId: undefined
      };
      return of(user);
    }

    return this.http.post<User>(`${this.baseUrl}/users/${userId}/unbind-student`, {}, {
      headers: this.getAuthHeaders()
    }).pipe(
      tap(updated => {
        if (this.currentUser()?.id === userId) {
          this.currentUser.set(updated);
          if (typeof window !== 'undefined' && window.localStorage) {
            localStorage.setItem(AUTH_USER_STORAGE_KEY, JSON.stringify(updated));
          }
        }
      })
    );
  }
}
