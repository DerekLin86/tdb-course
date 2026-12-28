import { Routes } from '@angular/router';
import {
  authGuard,
  adminGuard,
  teacherGuard,
  roleRedirect
} from './guards/auth.guard';

export const routes: Routes = [
  {
    path: '',
    redirectTo: roleRedirect,
    pathMatch: 'full'
  },
  {
    path: 'kiosk',
    loadComponent: () =>
      import('@libs/ballet/feature').then(m => m.KioskCheckinComponent),
    canActivate: [teacherGuard],
    title: '教室 iPad 簽到台 (模式 A) | Triple-D 芭蕾'
  },
  {
    path: 'admin',
    redirectTo: 'admin/sessions',
    pathMatch: 'full'
  },
  {
    path: 'admin/sessions',
    loadComponent: () =>
      import('@libs/ballet/feature').then(m => m.SessionManagementComponent),
    canActivate: [teacherGuard],
    title: '課堂管理與場租防護 | Triple-D 芭蕾'
  },
  {
    path: 'admin/students',
    loadComponent: () =>
      import('@libs/ballet/feature').then(m => m.StudentManagementComponent),
    canActivate: [teacherGuard],
    title: '學員票卡與歷程管理 | Triple-D 芭蕾'
  },
  {
    path: 'admin/users',
    loadComponent: () =>
      import('@libs/ballet/feature').then(m => m.UserManagementComponent),
    canActivate: [adminGuard],
    title: 'LINE 帳號綁定與權限管理 | Triple-D 芭蕾'
  },
  {
    path: 'member',
    loadComponent: () =>
      import('@libs/ballet/feature').then(m => m.StudentPortalComponent),
    canActivate: [authGuard],
    title: '會員專區 | Triple-D 芭蕾'
  },
  {
    path: 'login',
    loadComponent: () =>
      import('@libs/ballet/feature').then(m => m.LoginComponent),
    title: '會員登入 | Triple-D 芭蕾'
  },
  {
    path: 'profile',
    redirectTo: 'member',
    pathMatch: 'full'
  },
  {
    path: 'pending-approval',
    loadComponent: () =>
      import('@libs/ballet/feature').then(m => m.PendingApprovalComponent),
    canActivate: [authGuard],
    title: '帳號審核中 | Triple-D 芭蕾'
  },
  {
    path: 'auth/callback',
    loadComponent: () =>
      import('@libs/ballet/feature').then(m => m.AuthCallbackComponent),
    title: '登入驗證中 | Triple-D 芭蕾'
  },
  {
    path: 'teacher',
    loadComponent: () =>
      import('@libs/ballet/feature').then(m => m.TeacherProfileComponent),
    title: '師資介紹 | Triple-D 芭蕾'
  },
  {
    path: 'schedule-poll',
    loadComponent: () =>
      import('@libs/ballet/feature').then(m => m.SchedulePollComponent),
    canActivate: [teacherGuard],
    title: '時段意願調查 | Triple-D 芭蕾'
  },
  {
    path: 'poll/:token',
    loadComponent: () =>
      import('@libs/ballet/feature').then(m => m.PublicPollComponent),
    title: '時段意願調查填寫 | Triple-D 芭蕾',
    data: { shell: 'minimal' }
  },
  {
    path: 'student',
    redirectTo: 'member',
    pathMatch: 'full'
  },
  {
    path: '**',
    redirectTo: roleRedirect
  }
];
