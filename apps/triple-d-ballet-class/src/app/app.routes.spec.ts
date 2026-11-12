import { TestBed } from '@angular/core/testing';
import { provideRouter, Router } from '@angular/router';
import { RouterTestingHarness } from '@angular/router/testing';
import { provideHttpClient } from '@angular/common/http';
import { provideHttpClientTesting } from '@angular/common/http/testing';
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
