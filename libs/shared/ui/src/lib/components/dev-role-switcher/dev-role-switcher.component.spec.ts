import { ComponentFixture, TestBed } from '@angular/core/testing';
import { provideHttpClient } from '@angular/common/http';
import { provideHttpClientTesting } from '@angular/common/http/testing';
import { of, throwError } from 'rxjs';
import { DevRoleSwitcherComponent } from './dev-role-switcher.component';
import { AuthService } from '@libs/ballet/data-access';

describe('DevRoleSwitcherComponent', () => {
  let component: DevRoleSwitcherComponent;
  let fixture: ComponentFixture<DevRoleSwitcherComponent>;
  let authService: AuthService;

  beforeEach(async () => {
    localStorage.clear();
    await TestBed.configureTestingModule({
      imports: [DevRoleSwitcherComponent],
      providers: [
        provideHttpClient(),
        provideHttpClientTesting(),
        AuthService
      ]
    }).compileComponents();

    fixture = TestBed.createComponent(DevRoleSwitcherComponent);
    component = fixture.componentInstance;
    authService = TestBed.inject(AuthService);
    fixture.detectChanges();
  });

  afterEach(() => {
    localStorage.clear();
  });

  it('應正確建立元件實例', () => {
    expect(component).toBeTruthy();
  });

  it('toggleExpand 應切換 isExpanded 狀態', () => {
    expect(component.isExpanded()).toBeFalse();
    component.toggleExpand();
    expect(component.isExpanded()).toBeTrue();
    component.toggleExpand();
    expect(component.isExpanded()).toBeFalse();
  });

  it('點擊登出應呼叫 authService.logout()', () => {
    spyOn(authService, 'logout');
    component.logout();
    expect(authService.logout).toHaveBeenCalled();
  });

  it('switchToRole 成功時應清空 errorMessage', () => {
    spyOn(authService, 'devLogin').and.returnValue(of({
      accessToken: 'token',
      tokenType: 'bearer',
      user: { id: 'u1', displayName: 'Admin', role: 'admin', isLinked: true }
    }));
    component.switchToRole('admin');
    expect(component.errorMessage()).toBeNull();
  });

  it('switchToRole 失敗時應設定 errorMessage 並呈現在畫面上', () => {
    spyOn(authService, 'devLogin').and.returnValue(throwError(() => new Error('連線失敗')));
    component.toggleExpand();
    component.switchToRole('admin');
    fixture.detectChanges();

    expect(component.errorMessage()).toBe('連線失敗');
    const errorEl = fixture.nativeElement.querySelector('.switcher-error-banner');
    expect(errorEl?.textContent).toContain('連線失敗');
  });
});
