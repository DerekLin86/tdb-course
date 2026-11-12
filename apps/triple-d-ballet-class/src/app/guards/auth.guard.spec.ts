import { TestBed } from '@angular/core/testing';
import { provideRouter, Router, ActivatedRouteSnapshot, RouterStateSnapshot, UrlTree } from '@angular/router';
import { signal, computed } from '@angular/core';
import { AuthService, User } from '@libs/ballet/data-access';
import {
  authGuard,
  adminGuard,
  teacherGuard,
  linkedStudentGuard,
  studentGuard,
  linkedMemberGuard,
  roleRedirect
} from './auth.guard';

describe('Auth Route Guards', () => {
  let router: Router;
  const mockCurrentUser = signal<User | null>(null);

  const mockAuthService = {
    currentUser: mockCurrentUser,
    isAuthenticated: () => !!mockCurrentUser(),
    currentRole: () => mockCurrentUser()?.role ?? null,
    isLinked: () => !!mockCurrentUser()?.isLinked,
    isAdmin: () => mockCurrentUser()?.role === 'admin',
    isTeacher: () => mockCurrentUser()?.role === 'teacher',
    isStudent: () => mockCurrentUser()?.role === 'student',
    isPendingApproval: () => mockCurrentUser()?.role === 'student' && !mockCurrentUser()?.isLinked,
    canAccessLinkedFeatures: () =>
      mockCurrentUser()?.role === 'admin' ||
      mockCurrentUser()?.role === 'teacher' ||
      (mockCurrentUser()?.role === 'student' && !!mockCurrentUser()?.isLinked),
    defaultHomeRoute: computed<string>(() => {
      if (!mockCurrentUser()) return '/login';
      if (mockCurrentUser()?.role === 'admin' || mockCurrentUser()?.role === 'teacher') return '/kiosk';
      if (mockCurrentUser()?.role === 'student') return mockCurrentUser()?.isLinked ? '/member' : '/pending-approval';
      return '/login';
    }),
  };

  const dummyRoute = {} as ActivatedRouteSnapshot;
  const dummyState = {} as RouterStateSnapshot;

  beforeEach(() => {
    mockCurrentUser.set(null);
    TestBed.configureTestingModule({
      providers: [
        provideRouter([]),
        { provide: AuthService, useValue: mockAuthService }
      ]
    });
    router = TestBed.inject(Router);
  });

  describe('authGuard', () => {
    it('已登入使用者應允許通過', () => {
      mockCurrentUser.set({ id: 'u1', displayName: 'User', role: 'student', isLinked: true });
      const result = TestBed.runInInjectionContext(() => authGuard(dummyRoute, dummyState));
      expect(result).toBeTrue();
    });

    it('未登入使用者應重導向至 /login', () => {
      mockCurrentUser.set(null);
      const result = TestBed.runInInjectionContext(() => authGuard(dummyRoute, dummyState));
      expect(result instanceof UrlTree).toBeTrue();
      expect((result as UrlTree).toString()).toBe('/login');
    });
  });

  describe('adminGuard', () => {
    it('管理員角色應允許通過', () => {
      mockCurrentUser.set({ id: 'u-admin', displayName: 'Admin', role: 'admin', isLinked: true });
      const result = TestBed.runInInjectionContext(() => adminGuard(dummyRoute, dummyState));
      expect(result).toBeTrue();
    });

    it('教師角色應被拒絕並重導向至 /kiosk', () => {
      mockCurrentUser.set({ id: 'u-teacher', displayName: 'Teacher', role: 'teacher', isLinked: true });
      const result = TestBed.runInInjectionContext(() => adminGuard(dummyRoute, dummyState));
      expect(result instanceof UrlTree).toBeTrue();
      expect((result as UrlTree).toString()).toBe('/kiosk');
    });

    it('已綁定學員角色應被拒絕並重導向至 /member', () => {
      mockCurrentUser.set({ id: 'u-student', displayName: 'Student', role: 'student', isLinked: true });
      const result = TestBed.runInInjectionContext(() => adminGuard(dummyRoute, dummyState));
      expect(result instanceof UrlTree).toBeTrue();
      expect((result as UrlTree).toString()).toBe('/member');
    });

    it('未審核/未綁定學員角色應被拒絕並重導向至 /pending-approval', () => {
      mockCurrentUser.set({ id: 'u-pending', displayName: 'Pending Student', role: 'student', isLinked: false });
      const result = TestBed.runInInjectionContext(() => adminGuard(dummyRoute, dummyState));
      expect(result instanceof UrlTree).toBeTrue();
      expect((result as UrlTree).toString()).toBe('/pending-approval');
    });

    it('未登入應被拒絕並重導向至 /login', () => {
      mockCurrentUser.set(null);
      const result = TestBed.runInInjectionContext(() => adminGuard(dummyRoute, dummyState));
      expect(result instanceof UrlTree).toBeTrue();
      expect((result as UrlTree).toString()).toBe('/login');
    });
  });

  describe('teacherGuard', () => {
    it('教師角色應允許通過', () => {
      mockCurrentUser.set({ id: 'u-teacher', displayName: 'Teacher', role: 'teacher', isLinked: true });
      const result = TestBed.runInInjectionContext(() => teacherGuard(dummyRoute, dummyState));
      expect(result).toBeTrue();
    });

    it('管理員角色亦應允許通過', () => {
      mockCurrentUser.set({ id: 'u-admin', displayName: 'Admin', role: 'admin', isLinked: true });
      const result = TestBed.runInInjectionContext(() => teacherGuard(dummyRoute, dummyState));
      expect(result).toBeTrue();
    });

    it('已綁定學員角色應被拒絕並重導向至 /member', () => {
      mockCurrentUser.set({ id: 'u-student', displayName: 'Student', role: 'student', isLinked: true });
      const result = TestBed.runInInjectionContext(() => teacherGuard(dummyRoute, dummyState));
      expect(result instanceof UrlTree).toBeTrue();
      expect((result as UrlTree).toString()).toBe('/member');
    });

    it('未審核/未綁定學員角色應被拒絕並重導向至 /pending-approval', () => {
      mockCurrentUser.set({ id: 'u-pending', displayName: 'Pending Student', role: 'student', isLinked: false });
      const result = TestBed.runInInjectionContext(() => teacherGuard(dummyRoute, dummyState));
      expect(result instanceof UrlTree).toBeTrue();
      expect((result as UrlTree).toString()).toBe('/pending-approval');
    });

    it('未登入應被拒絕並重導向至 /login', () => {
      mockCurrentUser.set(null);
      const result = TestBed.runInInjectionContext(() => teacherGuard(dummyRoute, dummyState));
      expect(result instanceof UrlTree).toBeTrue();
      expect((result as UrlTree).toString()).toBe('/login');
    });
  });

  describe('linkedStudentGuard & studentGuard', () => {
    it('已綁定之學員應允許通過', () => {
      mockCurrentUser.set({ id: 'u-student', displayName: 'Student', role: 'student', isLinked: true, studentId: 'stu-1' });
      const result = TestBed.runInInjectionContext(() => linkedStudentGuard(dummyRoute, dummyState));
      expect(result).toBeTrue();
    });

    it('未綁定之學員應重導向至 /pending-approval', () => {
      mockCurrentUser.set({ id: 'u-pending', displayName: 'Pending Student', role: 'student', isLinked: false });
      const result = TestBed.runInInjectionContext(() => linkedStudentGuard(dummyRoute, dummyState));
      expect(result instanceof UrlTree).toBeTrue();
      expect((result as UrlTree).toString()).toBe('/pending-approval');
    });

    it('管理員應允許通過學員守衛 (方便管理)', () => {
      mockCurrentUser.set({ id: 'u-admin', displayName: 'Admin', role: 'admin', isLinked: true });
      const result = TestBed.runInInjectionContext(() => linkedStudentGuard(dummyRoute, dummyState));
      expect(result).toBeTrue();
    });

    it('教師角色應被拒絕並重導向至 /kiosk', () => {
      mockCurrentUser.set({ id: 'u-teacher', displayName: 'Teacher', role: 'teacher', isLinked: true });
      const result = TestBed.runInInjectionContext(() => linkedStudentGuard(dummyRoute, dummyState));
      expect(result instanceof UrlTree).toBeTrue();
      expect((result as UrlTree).toString()).toBe('/kiosk');
    });

    it('未登入應被拒絕並重導向至 /login', () => {
      mockCurrentUser.set(null);
      const result = TestBed.runInInjectionContext(() => linkedStudentGuard(dummyRoute, dummyState));
      expect(result instanceof UrlTree).toBeTrue();
      expect((result as UrlTree).toString()).toBe('/login');
    });

    it('studentGuard 別名功能應與 linkedStudentGuard 完全相同', () => {
      mockCurrentUser.set({ id: 'u-student', displayName: 'Student', role: 'student', isLinked: true });
      const result = TestBed.runInInjectionContext(() => studentGuard(dummyRoute, dummyState));
      expect(result).toBeTrue();
    });
  });

  describe('linkedMemberGuard', () => {
    it('管理員應允許通過', () => {
      mockCurrentUser.set({ id: 'u-admin', displayName: 'Admin', role: 'admin', isLinked: true });
      const result = TestBed.runInInjectionContext(() => linkedMemberGuard(dummyRoute, dummyState));
      expect(result).toBeTrue();
    });

    it('教師應允許通過', () => {
      mockCurrentUser.set({ id: 'u-teacher', displayName: 'Teacher', role: 'teacher', isLinked: true });
      const result = TestBed.runInInjectionContext(() => linkedMemberGuard(dummyRoute, dummyState));
      expect(result).toBeTrue();
    });

    it('已綁定學員應允許通過', () => {
      mockCurrentUser.set({ id: 'u-student', displayName: 'Student', role: 'student', isLinked: true, studentId: 'stu-1' });
      const result = TestBed.runInInjectionContext(() => linkedMemberGuard(dummyRoute, dummyState));
      expect(result).toBeTrue();
    });

    it('未綁定學員應重導向至 /pending-approval', () => {
      mockCurrentUser.set({ id: 'u-pending', displayName: 'Pending Student', role: 'student', isLinked: false });
      const result = TestBed.runInInjectionContext(() => linkedMemberGuard(dummyRoute, dummyState));
      expect(result instanceof UrlTree).toBeTrue();
      expect((result as UrlTree).toString()).toBe('/pending-approval');
    });

    it('未登入應重導向至 /login', () => {
      mockCurrentUser.set(null);
      const result = TestBed.runInInjectionContext(() => linkedMemberGuard(dummyRoute, dummyState));
      expect(result instanceof UrlTree).toBeTrue();
      expect((result as UrlTree).toString()).toBe('/login');
    });
  });

  describe('roleRedirect', () => {
    const dummyRedirectData = dummyRoute as Parameters<typeof roleRedirect>[0];

    it('未登入訪客應重導向至 /login', () => {
      mockCurrentUser.set(null);
      const result = TestBed.runInInjectionContext(() => roleRedirect(dummyRedirectData));
      expect(result instanceof UrlTree).toBeTrue();
      expect((result as UrlTree).toString()).toBe('/login');
    });

    it('管理員角色應重導向至 /kiosk', () => {
      mockCurrentUser.set({ id: 'u-admin', displayName: 'Admin', role: 'admin', isLinked: true });
      const result = TestBed.runInInjectionContext(() => roleRedirect(dummyRedirectData));
      expect(result instanceof UrlTree).toBeTrue();
      expect((result as UrlTree).toString()).toBe('/kiosk');
    });

    it('教師角色應重導向至 /kiosk', () => {
      mockCurrentUser.set({ id: 'u-teacher', displayName: 'Teacher', role: 'teacher', isLinked: true });
      const result = TestBed.runInInjectionContext(() => roleRedirect(dummyRedirectData));
      expect(result instanceof UrlTree).toBeTrue();
      expect((result as UrlTree).toString()).toBe('/kiosk');
    });

    it('已綁定學員應重導向至 /member', () => {
      mockCurrentUser.set({ id: 'u-student', displayName: 'Student', role: 'student', isLinked: true });
      const result = TestBed.runInInjectionContext(() => roleRedirect(dummyRedirectData));
      expect(result instanceof UrlTree).toBeTrue();
      expect((result as UrlTree).toString()).toBe('/member');
    });

    it('未審核/未綁定學員應重導向至 /pending-approval', () => {
      mockCurrentUser.set({ id: 'u-pending', displayName: 'Pending Student', role: 'student', isLinked: false });
      const result = TestBed.runInInjectionContext(() => roleRedirect(dummyRedirectData));
      expect(result instanceof UrlTree).toBeTrue();
      expect((result as UrlTree).toString()).toBe('/pending-approval');
    });
  });
});
