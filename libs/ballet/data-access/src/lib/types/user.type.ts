export type UserRole = 'admin' | 'teacher' | 'student';

export interface User {
  id: string;
  lineUserId?: string;
  displayName: string;
  avatarUrl?: string;
  role: UserRole;
  isLinked: boolean;
  studentId?: string;
  studentName?: string;
  createdAt?: string;
  updatedAt?: string;
}

export interface AuthTokenResponse {
  accessToken: string;
  tokenType: string;
  user: User;
}

export interface BindStudentParams {
  studentId?: string | null;
}

export interface UpdateUserRoleParams {
  role: UserRole;
}

export interface DevLoginParams {
  role: UserRole;
  isLinked?: boolean;
  userId?: string;
  studentId?: string;
  displayName?: string;
}

export interface LineAuthUrlResponse {
  authUrl: string;
  state: string;
}

export interface AuthCallbackParams {
  code: string;
  state: string;
  redirectUri?: string;
}

export interface PasswordLoginParams {
  username: string;
  password: string;
}
