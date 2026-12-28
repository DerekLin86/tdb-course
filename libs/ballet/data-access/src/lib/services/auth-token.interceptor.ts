import { HttpErrorResponse, HttpInterceptorFn } from '@angular/common/http';
import { Injector, inject } from '@angular/core';
import { Router } from '@angular/router';
import { tap } from 'rxjs';
import { AuthService } from './auth.service';
import { BALLET_API_BASE_URL } from './ballet-api.service';

/** 登入與回呼端點：其 401 代表本次登入失敗，與既有 session 無關 */
const SIGN_IN_PATHS = ['/auth/login', '/auth/dev-login', '/auth/line/'];

/** 免登入頁面（/teacher、/poll/:token）：登入過期時僅清除 session，不離開頁面 */
const PUBLIC_PAGE_PATTERN = /^\/(?:teacher|poll\/[^/?#]+)\/?(?:[?#]|$)/;

/**
 * 對 Ballet API 請求自動附加 Bearer token（已有 Authorization 者不覆寫），
 * 並於目前 token 遭 401 拒絕時清除 session、導向登入頁；錯誤仍會傳給呼叫端。
 */
export const authTokenInterceptor: HttpInterceptorFn = (req, next) => {
  const auth = inject(AuthService);
  const injector = inject(Injector);
  const configured = inject(BALLET_API_BASE_URL);
  const base = configured.endsWith('/') ? configured.slice(0, -1) : configured;
  if (req.url !== base && !req.url.startsWith(`${base}/`)) {
    return next(req);
  }

  const token = auth.token();
  const outgoing = token && !req.headers.has('Authorization')
    ? req.clone({ setHeaders: { Authorization: `Bearer ${token}` } })
    : req;

  const path = req.url.slice(base.length);
  if (SIGN_IN_PATHS.some(prefix => path.startsWith(prefix))) {
    return next(outgoing);
  }

  const sentToken = outgoing.headers.get('Authorization')?.replace(/^Bearer /, '') ?? null;
  return next(outgoing).pipe(
    tap({
      error: (err: unknown) => {
        if (!(err instanceof HttpErrorResponse) || err.status !== 401) return;
        // 並行請求僅第一個 401 會清除 session，因此只導向一次
        if (!auth.expireSession(sentToken)) return;
        // 需要時才取得 Router，避免啟動階段之請求提前建立路由
        const router = injector.get(Router);
        if (!PUBLIC_PAGE_PATTERN.test(router.url)) {
          void router.navigate(['/login']);
        }
      }
    })
  );
};
