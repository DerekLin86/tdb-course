import { Injectable, signal, computed, effect, inject, PLATFORM_ID } from '@angular/core';
import { isPlatformBrowser, DOCUMENT } from '@angular/common';

export type FontSizeScale = 'normal' | 'large' | 'xlarge';

export const FONT_SCALE_STORAGE_KEY = 'tdb_font_scale';

@Injectable({
  providedIn: 'root'
})
export class AccessibilityService {
  private readonly platformId = inject(PLATFORM_ID);
  private readonly document = inject(DOCUMENT);

  private readonly isBrowser = isPlatformBrowser(this.platformId);

  readonly currentScale = signal<FontSizeScale>(this.loadInitialScale());

  readonly isNormal = computed(() => this.currentScale() === 'normal');
  readonly isLarge = computed(() => this.currentScale() === 'large');
  readonly isXLarge = computed(() => this.currentScale() === 'xlarge');

  constructor() {
    effect(() => {
      const scale = this.currentScale();
      this.applyScale(scale);
    });
  }

  setFontScale(scale: FontSizeScale): void {
    if (['normal', 'large', 'xlarge'].includes(scale)) {
      this.currentScale.set(scale);
    }
  }

  toggleNextScale(): void {
    const order: FontSizeScale[] = ['normal', 'large', 'xlarge'];
    const nextIdx = (order.indexOf(this.currentScale()) + 1) % order.length;
    this.setFontScale(order[nextIdx]);
  }

  private loadInitialScale(): FontSizeScale {
    if (!this.isBrowser) {
      return 'normal';
    }
    try {
      const saved = localStorage.getItem(FONT_SCALE_STORAGE_KEY) as FontSizeScale;
      if (saved && ['normal', 'large', 'xlarge'].includes(saved)) {
        return saved;
      }
    } catch {
      // Ignore localStorage error (e.g. security sandbox)
    }
    return 'normal';
  }

  private applyScale(scale: FontSizeScale): void {
    if (!this.isBrowser || !this.document) return;

    try {
      localStorage.setItem(FONT_SCALE_STORAGE_KEY, scale);
    } catch {
      // Ignore localStorage error
    }

    const root = this.document.documentElement;
    const body = this.document.body;

    if (root) {
      root.setAttribute('data-font-scale', scale);
    }

    if (body) {
      body.classList.remove('font-scale-normal', 'font-scale-large', 'font-scale-xlarge');
      body.classList.add(`font-scale-${scale}`);
    }
  }
}
