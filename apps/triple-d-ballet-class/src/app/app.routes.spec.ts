import { TestBed } from '@angular/core/testing';
import { provideRouter, Router } from '@angular/router';
import { RouterTestingHarness } from '@angular/router/testing';
import { provideHttpClient } from '@angular/common/http';
import { HttpTestingController, provideHttpClientTesting } from '@angular/common/http/testing';
import { AuthService } from '@libs/ballet/data-access';
import { routes } from './app.routes';

describe('App routes: /member 會員專區與舊路徑重導向', () => {
  let router: Router;
  let authService: AuthService;

  const seedLinkedStudent = (): void => {
    authService.currentUser.set({
      id: 'usr-route-student',
      displayName: 'Route Student',
      role: 'student',
      isLinked: true,
      studentId: 'stu-1'
    });
  };

  beforeEach(() => {
    localStorage.clear();
    TestBed.configureTestingModule({
      providers: [
        provideRouter(routes),
        provideHttpClient(),
        provideHttpClientTesting()
      ]
    });
    router = TestBed.inject(Router);
    authService = TestBed.inject(AuthService);
    authService.currentUser.set(null);
  });

  afterEach(() => {
    localStorage.clear();
  });

  it('已綁定學員造訪舊路徑 /student 應重導向至 /member 並渲染會員專區元件', async () => {
    seedLinkedStudent();
    const harness = await RouterTestingHarness.create();

    await harness.navigateByUrl('/student');

    expect(router.url).toBe('/member');
    expect(harness.routeNativeElement?.tagName.toLowerCase()).toBe('app-student-portal');
  });

  it('已綁定學員造訪 /profile 應重導向至 /member', async () => {
    seedLinkedStudent();
    const harness = await RouterTestingHarness.create();

    await harness.navigateByUrl('/profile');

    expect(router.url).toBe('/member');
    expect(harness.routeNativeElement?.tagName.toLowerCase()).toBe('app-student-portal');
  });

  it('未登入造訪 /member 應被 authGuard 導向 /login', async () => {
    const harness = await RouterTestingHarness.create();

    await harness.navigateByUrl('/member');

    expect(router.url).toBe('/login');
  });

  it('未登入造訪舊路徑 /student 應經 /member 最終導向 /login', async () => {
    const harness = await RouterTestingHarness.create();

    await harness.navigateByUrl('/student');

    expect(router.url).toBe('/login');
  });
});

describe('App routes: /schedule-poll 僅教務可進入', () => {
  let router: Router;
  let authService: AuthService;

  beforeEach(() => {
    localStorage.clear();
    TestBed.configureTestingModule({
      providers: [
        provideRouter(routes),
        provideHttpClient(),
        provideHttpClientTesting()
      ]
    });
    router = TestBed.inject(Router);
    authService = TestBed.inject(AuthService);
    authService.currentUser.set(null);
  });

  afterEach(() => {
    localStorage.clear();
  });

  it('已綁定學員造訪 /schedule-poll 應被 teacherGuard 導離至 /member', async () => {
    authService.currentUser.set({
      id: 'usr-route-student', displayName: 'Route Student', role: 'student', isLinked: true, studentId: 'stu-1'
    });
    const harness = await RouterTestingHarness.create();

    await harness.navigateByUrl('/schedule-poll');

    expect(router.url).toBe('/member');
    expect(harness.routeNativeElement?.tagName.toLowerCase()).toBe('app-student-portal');
  });

  it('未綁定學員造訪 /schedule-poll 應被導離至 /pending-approval', async () => {
    authService.currentUser.set({ id: 'usr-route-pending', displayName: 'Pending', role: 'student', isLinked: false });
    const harness = await RouterTestingHarness.create();

    await harness.navigateByUrl('/schedule-poll');

    expect(router.url).toBe('/pending-approval');
  });

  it('未登入造訪 /schedule-poll 應被導向 /login', async () => {
    const harness = await RouterTestingHarness.create();

    await harness.navigateByUrl('/schedule-poll');

    expect(router.url).toBe('/login');
  });

  it('教師與管理員可進入 /schedule-poll', async () => {
    authService.currentUser.set({ id: 'usr-route-teacher', displayName: 'Teacher', role: 'teacher', isLinked: true });
    const harness = await RouterTestingHarness.create();

    await harness.navigateByUrl('/schedule-poll');
    expect(router.url).toBe('/schedule-poll');
    expect(harness.routeNativeElement?.tagName.toLowerCase()).toBe('lib-schedule-poll');

    authService.currentUser.set({ id: 'usr-route-admin', displayName: 'Admin', role: 'admin', isLinked: true });
    await harness.navigateByUrl('/teacher');
    await harness.navigateByUrl('/schedule-poll');
    expect(router.url).toBe('/schedule-poll');
  });
});

describe('App routes: /poll/:token 免登入公開填寫頁', () => {
  let router: Router;
  let httpMock: HttpTestingController;

  beforeEach(() => {
    localStorage.clear();
    TestBed.configureTestingModule({
      providers: [
        provideRouter(routes),
        provideHttpClient(),
        provideHttpClientTesting()
      ]
    });
    router = TestBed.inject(Router);
    httpMock = TestBed.inject(HttpTestingController);
    TestBed.inject(AuthService).currentUser.set(null);
  });

  afterEach(() => {
    httpMock.verify();
    localStorage.clear();
  });

  it('未登入造訪 /poll/:token 應渲染公開填寫頁並以 token 讀取調查，不被導向 /login', async () => {
    const harness = await RouterTestingHarness.create();

    await harness.navigateByUrl('/poll/tok-route-1');

    expect(router.url).toBe('/poll/tok-route-1');
    expect(harness.routeNativeElement?.tagName.toLowerCase()).toBe('lib-public-poll');
    const req = httpMock.expectOne('http://localhost:8010/api/v1/public/schedule-polls/tok-route-1');
    expect(req.request.method).toBe('GET');
    req.flush(null, { status: 404, statusText: 'Not Found' });
  });

  it('只有 poll/:token 路由設定 data.shell，且值為 minimal', () => {
    const pollRoute = routes.find(route => route.path === 'poll/:token');
    expect(pollRoute?.data?.['shell']).toBe('minimal');

    const routesWithShell = routes.filter(route => route.data?.['shell'] !== undefined);
    expect(routesWithShell.map(route => route.path)).toEqual(['poll/:token']);
  });
});
