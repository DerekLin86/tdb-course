import { TestBed } from '@angular/core/testing';
import { BALLET_API_BASE_URL } from '@libs/ballet/data-access';
import { appConfig, balletApiBaseUrlFactory } from './app.config';

describe('appConfig & balletApiBaseUrlFactory', () => {
  it('appConfig 應提供 BALLET_API_BASE_URL', () => {
    TestBed.configureTestingModule({
      providers: appConfig.providers
    });
    const baseUrl = TestBed.inject(BALLET_API_BASE_URL);
    expect(baseUrl).toBe('http://localhost:8010/api/v1');
  });

  it('balletApiBaseUrlFactory 在 devMode 或 4200/4300 埠號時應回傳 localhost:8010', () => {
    expect(balletApiBaseUrlFactory()).toBe('http://localhost:8010/api/v1');
  });
});
