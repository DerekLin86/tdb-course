import { ApplicationConfig, provideZoneChangeDetection, isDevMode } from '@angular/core';
import { provideRouter } from '@angular/router';
import { provideHttpClient, withFetch, withInterceptors } from '@angular/common/http';
import { provideAnimationsAsync } from '@angular/platform-browser/animations/async';
import { provideNativeDateAdapter, MAT_DATE_LOCALE } from '@angular/material/core';
import { BALLET_API_BASE_URL, authTokenInterceptor } from '@libs/ballet/data-access';

import { routes } from './app.routes';

export function balletApiBaseUrlFactory(): string {
  const isDevPort =
    typeof window !== 'undefined' &&
    (window.location.port === '4200' || window.location.port === '4300');
  if (isDevMode() || isDevPort) {
    return 'http://localhost:8010/api/v1';
  }
  return '/api/v1';
}

export const appConfig: ApplicationConfig = {
  providers: [
    provideZoneChangeDetection({ eventCoalescing: true }),
    provideRouter(routes),
    provideHttpClient(withFetch(), withInterceptors([authTokenInterceptor])),
    provideAnimationsAsync(),
    provideNativeDateAdapter(),
    { provide: MAT_DATE_LOCALE, useValue: 'zh-TW' },
    {
      provide: BALLET_API_BASE_URL,
      useFactory: balletApiBaseUrlFactory
    }
  ]
};

