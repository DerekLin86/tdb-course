import { HttpInterceptorFn } from '@angular/common/http';
import { inject } from '@angular/core';
import { AuthService } from './auth.service';
import { BALLET_API_BASE_URL } from './ballet-api.service';

/** 對 Ballet API 請求自動附加 Bearer token（已有 Authorization 者不覆寫） */
export const authTokenInterceptor: HttpInterceptorFn = (req, next) => {
  const token = inject(AuthService).token();
  const configured = inject(BALLET_API_BASE_URL);
  const base = configured.endsWith('/') ? configured.slice(0, -1) : configured;
  const isApiRequest = req.url === base || req.url.startsWith(`${base}/`);
  if (!token || req.headers.has('Authorization') || !isApiRequest) {
    return next(req);
  }
  return next(req.clone({ setHeaders: { Authorization: `Bearer ${token}` } }));
};
