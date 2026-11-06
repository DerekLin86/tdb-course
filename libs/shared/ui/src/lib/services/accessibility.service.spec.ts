import { TestBed } from '@angular/core/testing';
import { AccessibilityService, FONT_SCALE_STORAGE_KEY } from './accessibility.service';

describe('AccessibilityService', () => {
  let service: AccessibilityService;

  beforeEach(() => {
    localStorage.removeItem(FONT_SCALE_STORAGE_KEY);
    document.documentElement.removeAttribute('data-font-scale');
    document.body.classList.remove('font-scale-normal', 'font-scale-large', 'font-scale-xlarge');

    TestBed.configureTestingModule({
      providers: [AccessibilityService]
    });
    service = TestBed.inject(AccessibilityService);
  });

  afterEach(() => {
    localStorage.removeItem(FONT_SCALE_STORAGE_KEY);
    document.documentElement.removeAttribute('data-font-scale');
    document.body.classList.remove('font-scale-normal', 'font-scale-large', 'font-scale-xlarge');
  });

  it('應正確建立服務並預設為 normal 縮放比例', () => {
    expect(service).toBeTruthy();
    expect(service.currentScale()).toBe('normal');
    expect(service.isNormal()).toBeTrue();
    expect(service.isLarge()).toBeFalse();
    expect(service.isXLarge()).toBeFalse();
  });

  it('調用 setFontScale 應正確切換縮放狀態並更新 computed signals', () => {
    service.setFontScale('large');
    expect(service.currentScale()).toBe('large');
    expect(service.isLarge()).toBeTrue();
    expect(service.isNormal()).toBeFalse();

    service.setFontScale('xlarge');
    expect(service.currentScale()).toBe('xlarge');
    expect(service.isXLarge()).toBeTrue();
    expect(service.isLarge()).toBeFalse();
  });

  it('調用 setFontScale 傳入無效值時應忽略', () => {
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    service.setFontScale('invalid' as any);
    expect(service.currentScale()).toBe('normal');
  });

  it('調用 toggleNextScale 應依序循序切換 (normal -> large -> xlarge -> normal)', () => {
    expect(service.currentScale()).toBe('normal');

    service.toggleNextScale();
    expect(service.currentScale()).toBe('large');

    service.toggleNextScale();
    expect(service.currentScale()).toBe('xlarge');

    service.toggleNextScale();
    expect(service.currentScale()).toBe('normal');
  });

  it('切換縮放比例時應同步更新 DOM 屬性與 localStorage', () => {
    service.setFontScale('large');
    TestBed.flushEffects();

    expect(document.documentElement.getAttribute('data-font-scale')).toBe('large');
    expect(document.body.classList.contains('font-scale-large')).toBeTrue();
    expect(localStorage.getItem(FONT_SCALE_STORAGE_KEY)).toBe('large');
  });
});
