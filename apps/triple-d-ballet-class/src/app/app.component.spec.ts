import { ComponentFixture, TestBed } from '@angular/core/testing';
import { provideRouter, Router, Routes } from '@angular/router';
import { provideHttpClient } from '@angular/common/http';
import { provideHttpClientTesting } from '@angular/common/http/testing';
import { AuthService } from '@libs/ballet/data-access';
import { AppComponent } from './app.component';

describe('AppComponent', () => {
  beforeEach(async () => {
    await TestBed.configureTestingModule({
      imports: [AppComponent],
      providers: [provideRouter([])]
    }).compileComponents();
  });

  it('should create the app', () => {
    const fixture = TestBed.createComponent(AppComponent);
    const app = fixture.componentInstance;
    expect(app).toBeTruthy();
  });

  it(`should have the 'Triple-D 芭蕾舞蹈教室' title`, () => {
    const fixture = TestBed.createComponent(AppComponent);
    const app = fixture.componentInstance;
    expect(app.title).toEqual('Triple-D 芭蕾舞蹈教室');
  });

  it('should render brand title in navbar', () => {
    const fixture = TestBed.createComponent(AppComponent);
    fixture.detectChanges();
    const compiled = fixture.nativeElement as HTMLElement;
    expect(compiled.querySelector('.brand-title')?.textContent).toContain('Triple-D 芭蕾舞蹈教室');
  });

  it('淡入動畫 .tdb-reveal 的 animation 只設定在 prefers-reduced-motion: no-preference 媒體查詢內', () => {
    const isMotionBlock = (rule: CSSRule): rule is CSSMediaRule =>
      rule instanceof CSSMediaRule && rule.conditionText.includes('prefers-reduced-motion: no-preference');
    const topLevelRules = Array.from(document.styleSheets).flatMap(sheet => {
      try {
        return Array.from(sheet.cssRules);
      } catch {
        return [];
      }
    });
    const rulesOutsideMotionBlock = (rules: CSSRule[]): CSSRule[] =>
      rules.flatMap(rule => {
        if (isMotionBlock(rule)) {
          return [];
        }
        return rule instanceof CSSGroupingRule ? rulesOutsideMotionBlock(Array.from(rule.cssRules)) : [rule];
      });
    const revealAnimations = (rules: CSSRule[]): string[] =>
      rules
        .filter((rule): rule is CSSStyleRule => rule instanceof CSSStyleRule && rule.selectorText.includes('tdb-reveal'))
        .filter(rule => rule.style.animationName !== '')
        .map(rule => `${rule.selectorText}: ${rule.style.animationName}`);
    const motionRules = topLevelRules.filter(isMotionBlock).flatMap(rule => Array.from(rule.cssRules));

    expect(revealAnimations(motionRules)).toContain('.tdb-reveal: tdb-reveal');
    expect(revealAnimations(rulesOutsideMotionBlock(topLevelRules))).toEqual([]);
  });

  it('.tdb-arc 弧線畫在宿主後方，不攔截宿主內的點擊', () => {
    const host = document.createElement('div');
    host.className = 'tdb-arc';
    host.innerHTML = '<button type="button" style="display: block; width: 240px; height: 80px">x</button>';
    document.body.prepend(host);
    try {
      const button = host.querySelector('button')!;
      const box = button.getBoundingClientRect();

      expect(getComputedStyle(host, '::before').backgroundImage).toContain('data:image/svg+xml');
      expect(getComputedStyle(host, '::before').height).toBe(`${host.getBoundingClientRect().height}px`);
      expect(getComputedStyle(host, '::before').pointerEvents).toBe('none');
      expect(document.elementFromPoint(box.left + box.width / 2, box.top + box.height / 2)).toBe(button);
    } finally {
      host.remove();
    }
  });
});

describe('AppComponent 精簡外框 (route data shell: minimal)', () => {
  const shellRoutes: Routes = [
    { path: 'survey', data: { shell: 'minimal' }, children: [] },
    { path: 'plain', children: [] },
    {
      path: 'slow-survey',
      data: { shell: 'minimal' },
      loadComponent: () => new Promise<never>(() => undefined)
    },
    {
      path: 'blocked-survey',
      data: { shell: 'minimal' },
      canActivate: [() => false],
      children: []
    },
    {
      path: 'broken-survey',
      data: { shell: 'minimal' },
      loadComponent: () => Promise.reject(new Error('ChunkLoadError'))
    },
    {
      path: 'slow-plain',
      loadComponent: () => new Promise<never>(() => undefined)
    }
  ];

  let fixture: ComponentFixture<AppComponent>;
  let router: Router;
  let authService: AuthService;

  const host = (): HTMLElement => fixture.nativeElement as HTMLElement;
  const navbarControls = (): Element[] =>
    Array.from(host().querySelectorAll('app-navbar a, app-navbar button, app-navbar [routerLink], app-navbar [href]'));
  const main = (): HTMLElement => host().querySelector('main.app-main-content') as HTMLElement;

  const expectMinimalShell = (): void => {
    expect(navbarControls().length).toBe(0);
    expect(host().querySelector('.nav-right')).toBeNull();
    expect(host().querySelector('.mobile-bottom-tabbar')).toBeNull();
    expect(host().querySelector('app-dev-role-switcher')).toBeNull();
    expect(host().querySelector('.brand-logo')?.textContent).toContain('TDB');
  };

  const expectFullShell = (): void => {
    expect(host().querySelector('a.brand-link')).toBeTruthy();
    expect(host().querySelector('.nav-right .btn-profile-guest')).toBeTruthy();
    expect(host().querySelector('.mobile-bottom-tabbar a[routerLink="/login"]')).toBeTruthy();
    expect(host().querySelector('app-dev-role-switcher')).toBeTruthy();
  };

  beforeEach(async () => {
    localStorage.clear();
    await TestBed.configureTestingModule({
      imports: [AppComponent],
      providers: [
        provideRouter(shellRoutes),
        provideHttpClient(),
        provideHttpClientTesting(),
        AuthService
      ]
    }).compileComponents();

    router = TestBed.inject(Router);
    authService = TestBed.inject(AuthService);
    fixture = TestBed.createComponent(AppComponent);
  });

  afterEach(() => {
    localStorage.clear();
  });

  it('導向精簡外框路由後，導覽列無任何連結與按鈕、角色切換器不存在、main 帶 shell-minimal（管理員身分）', async () => {
    authService.currentUser.set({ id: 'u-adm', displayName: 'Admin', role: 'admin', isLinked: true });

    await router.navigateByUrl('/survey');
    fixture.detectChanges();

    expect(router.url).toBe('/survey');
    expectMinimalShell();
    expect(main().classList.contains('shell-minimal')).toBeTrue();
  });

  it('自精簡外框路由導向一般路由後，導覽列、底部分頁列與角色切換器恢復，shell-minimal 移除', async () => {
    await router.navigateByUrl('/survey');
    fixture.detectChanges();
    expectMinimalShell();

    await router.navigateByUrl('/plain');
    fixture.detectChanges();

    expect(router.url).toBe('/plain');
    expectFullShell();
    expect(main().classList.contains('shell-minimal')).toBeFalse();
  });

  it('手機斷點下 main 的 padding-bottom：精簡外框為 0，一般路由保留底部分頁列高度', async () => {
    expect(window.matchMedia('(max-width: 767px)').matches).toBeTrue();

    await router.navigateByUrl('/survey');
    fixture.detectChanges();
    expect(getComputedStyle(main()).paddingBottom).toBe('0px');

    await router.navigateByUrl('/plain');
    fixture.detectChanges();
    expect(parseFloat(getComputedStyle(main()).paddingBottom)).toBeGreaterThanOrEqual(60);
  });

  it('任何導覽發生前，導覽列無任何連結與按鈕，角色切換器不存在', () => {
    fixture.detectChanges();

    expectMinimalShell();
    expect(main().classList.contains('shell-minimal')).toBeTrue();
  });

  it('精簡外框路由的 lazy 元件尚未載入時，導覽列已無任何連結與按鈕', async () => {
    await router.navigateByUrl('/plain');
    fixture.detectChanges();
    expectFullShell();

    void router.navigateByUrl('/slow-survey');
    await new Promise<void>(resolve => setTimeout(resolve));
    fixture.detectChanges();

    expect(router.url).toBe('/plain');
    expectMinimalShell();
    expect(main().classList.contains('shell-minimal')).toBeTrue();
  });

  it('導向精簡外框路由被 guard 擋下時，外框依實際停留的一般路由維持完整導覽列', async () => {
    await router.navigateByUrl('/plain');
    fixture.detectChanges();
    expectFullShell();

    const navigated = await router.navigateByUrl('/blocked-survey');
    fixture.detectChanges();

    expect(navigated).toBeFalse();
    expect(router.url).toBe('/plain');
    expectFullShell();
    expect(main().classList.contains('shell-minimal')).toBeFalse();
  });

  it('首次導覽即為精簡外框路由且 lazy 元件載入失敗時，外框維持精簡，不出現導覽連結與角色切換器', async () => {
    await router.navigateByUrl('/broken-survey').catch(() => undefined);
    fixture.detectChanges();

    expectMinimalShell();
    expect(main().classList.contains('shell-minimal')).toBeTrue();
  });

  it('首次導覽即為精簡外框路由且被 guard 擋下時，外框維持精簡', async () => {
    const navigated = await router.navigateByUrl('/blocked-survey');
    fixture.detectChanges();

    expect(navigated).toBeFalse();
    expectMinimalShell();
    expect(main().classList.contains('shell-minimal')).toBeTrue();
  });

  it('停留一般路由時導向精簡外框路由而 lazy 元件載入失敗，外框依畫面上的一般路由維持完整導覽列', async () => {
    await router.navigateByUrl('/plain');
    fixture.detectChanges();
    expectFullShell();

    await router.navigateByUrl('/broken-survey').catch(() => undefined);
    fixture.detectChanges();

    expect(router.url).toBe('/plain');
    expectFullShell();
    expect(main().classList.contains('shell-minimal')).toBeFalse();
  });

  it('自精簡外框路由導向一般路由，其 lazy 元件尚未載入時，外框仍為精簡', async () => {
    await router.navigateByUrl('/survey');
    fixture.detectChanges();
    expectMinimalShell();

    void router.navigateByUrl('/slow-plain');
    await new Promise<void>(resolve => setTimeout(resolve));
    fixture.detectChanges();

    expect(router.url).toBe('/survey');
    expectMinimalShell();
    expect(main().classList.contains('shell-minimal')).toBeTrue();
  });

  it('首次導覽為一般路由且 lazy 元件尚未載入時，已顯示完整導覽列', async () => {
    void router.navigateByUrl('/slow-plain');
    await new Promise<void>(resolve => setTimeout(resolve));
    fixture.detectChanges();

    expectFullShell();
    expect(main().classList.contains('shell-minimal')).toBeFalse();
  });
});
