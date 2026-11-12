import { TestBed } from '@angular/core/testing';
import { HttpClient, HttpHeaders, provideHttpClient, withInterceptors } from '@angular/common/http';
import { HttpTestingController, provideHttpClientTesting } from '@angular/common/http/testing';
import { authTokenInterceptor } from './auth-token.interceptor';
import { AuthService } from './auth.service';
import { BALLET_API_BASE_URL } from './ballet-api.service';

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
