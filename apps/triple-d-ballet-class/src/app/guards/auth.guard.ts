import { inject } from '@angular/core';
import { CanActivateFn, RedirectFunction, Router, UrlTree } from '@angular/router';
import { AuthService } from '@libs/ballet/data-access';

/**
 * 根據使用者角色與認證狀態取得預設導向路徑：
 * 委派 AuthService.defaultHomeRoute 單一真實來源 (SSOT)
 */
export function getDefaultAuthRedirect(authService: AuthService, router: Router): UrlTree {
  return router.createUrlTree([authService.defaultHomeRoute()]);
}

/**
 * 根路徑與萬用字元動態角色分流重導向
 */
export const roleRedirect: RedirectFunction = (): UrlTree => {
  const authService = inject(AuthService);
  const router = inject(Router);
  return getDefaultAuthRedirect(authService, router);
};

/**
 * 驗證是否已登入：未登入者重導向至 /login
 */
export const authGuard: CanActivateFn = (): boolean | UrlTree => {
  const authService = inject(AuthService);
  const router = inject(Router);

  if (authService.isAuthenticated()) {
    return true;
  }
  return router.createUrlTree(['/login']);
};

/**
 * 管理員權限守衛：僅允許 admin 存取，否則重導向至角色預設路徑
 */
export const adminGuard: CanActivateFn = (): boolean | UrlTree => {
  const authService = inject(AuthService);
  const router = inject(Router);

  if (authService.isAdmin()) {
    return true;
  }
  return getDefaultAuthRedirect(authService, router);
};

/**
 * 教師與管理員權限守衛：允許 teacher 或 admin 存取，否則重導向至角色預設路徑
 */
export const teacherGuard: CanActivateFn = (): boolean | UrlTree => {
  const authService = inject(AuthService);
  const router = inject(Router);

  if (authService.isAdmin() || authService.isTeacher()) {
    return true;
  }
  return getDefaultAuthRedirect(authService, router);
};

/**
 * 學員權限守衛：
 * - Admin 直接通行
 * - 已綁定學員 (isStudent && isLinked) 通行
 * - 未綁定學員 (isStudent && !isLinked) 重導向至 /pending-approval
 * - 其他或未登入透過角色預設路徑分流
 */
export const linkedStudentGuard: CanActivateFn = (): boolean | UrlTree => {
  const authService = inject(AuthService);
  const router = inject(Router);

  if (authService.isAdmin()) {
    return true;
  }

  if (authService.isStudent()) {
    return authService.isLinked() ? true : router.createUrlTree(['/pending-approval']);
  }

  return getDefaultAuthRedirect(authService, router);
};

/**
 * studentGuard 別名
 */
export const studentGuard: CanActivateFn = linkedStudentGuard;

/**
 * 已綁定成員守衛（需 LINE 綁定之功能）：
 * - Admin / Teacher 直接通行
 * - 已綁定學員 (isStudent && isLinked) 通行
 * - 未登入者重導向至 /login
 * - 未綁定學員 (isStudent && !isLinked) 重導向至 /pending-approval
 * - 其他情況透過角色預設路徑分流
 */
export const linkedMemberGuard: CanActivateFn = (): boolean | UrlTree => {
  const authService = inject(AuthService);
  const router = inject(Router);

  if (authService.canAccessLinkedFeatures()) {
    return true;
  }
  if (!authService.isAuthenticated()) {
    return router.createUrlTree(['/login']);
  }
  if (authService.isStudent()) {
    return router.createUrlTree(['/pending-approval']);
  }
  return getDefaultAuthRedirect(authService, router);
};
