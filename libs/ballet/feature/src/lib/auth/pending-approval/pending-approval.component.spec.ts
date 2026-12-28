import { ComponentFixture, TestBed } from '@angular/core/testing';
import { provideRouter, Router } from '@angular/router';
import { provideHttpClient } from '@angular/common/http';
import { provideHttpClientTesting } from '@angular/common/http/testing';
import { of, Subject } from 'rxjs';
import { PendingApprovalComponent } from './pending-approval.component';
import { AuthService, User } from '@libs/ballet/data-access';

describe('PendingApprovalComponent', () => {
  let component: PendingApprovalComponent;
  let fixture: ComponentFixture<PendingApprovalComponent>;
  let authService: AuthService;

  beforeEach(async () => {
    localStorage.clear();
    await TestBed.configureTestingModule({
      imports: [PendingApprovalComponent],
      providers: [
        provideRouter([]),
        provideHttpClient(),
        provideHttpClientTesting(),
        AuthService
      ]
    }).compileComponents();

    authService = TestBed.inject(AuthService);
    authService.currentUser.set({
      id: 'usr-pending',
      displayName: 'Pending Student',
      role: 'student',
      isLinked: false
    });

    fixture = TestBed.createComponent(PendingApprovalComponent);
    component = fixture.componentInstance;
    fixture.detectChanges();
  });

  afterEach(() => {
    localStorage.clear();
  });

  it('應正確建立審核中畫面實例', () => {
    expect(component).toBeTruthy();
  });

  it('refreshStatus 當仍未綁定時應設定提示訊息', () => {
    spyOn(authService, 'fetchCurrentUser').and.returnValue(of({
      id: 'usr-pending',
      displayName: 'Pending Student',
      role: 'student',
      isLinked: false
    }));

    component.refreshStatus();
    expect(component.message()).toContain('目前尚未完成綁定');
  });

  it('refreshStatus 當已完成綁定時應導向 /member', () => {
    const router = TestBed.inject(Router);
    const navigateSpy = spyOn(router, 'navigate');
    spyOn(authService, 'fetchCurrentUser').and.returnValue(of({
      id: 'usr-pending',
      displayName: 'Pending Student',
      role: 'student',
      isLinked: true
    }));

    component.refreshStatus();
    expect(navigateSpy).toHaveBeenCalledWith(['/member']);
  });

  it('送出後已登出，回應抵達時不導向 /member 且不顯示提示', () => {
    const router = TestBed.inject(Router);
    const navigateSpy = spyOn(router, 'navigate');
    authService.token.set('jwt-pending');
    const response = new Subject<User>();
    spyOn(authService, 'fetchCurrentUser').and.returnValue(response.asObservable());

    component.refreshStatus();
    authService.logout();
    response.next({ id: 'usr-pending', displayName: 'Pending Student', role: 'student', isLinked: true });

    expect(navigateSpy).not.toHaveBeenCalled();
    expect(component.message()).toBeNull();
  });

  it('送出後已有其他使用者登入，回應抵達時不導向 /member', () => {
    const router = TestBed.inject(Router);
    const navigateSpy = spyOn(router, 'navigate');
    authService.token.set('jwt-pending');
    const response = new Subject<User>();
    spyOn(authService, 'fetchCurrentUser').and.returnValue(response.asObservable());

    component.refreshStatus();
    authService.token.set('jwt-other');
    response.next({ id: 'usr-pending', displayName: 'Pending Student', role: 'student', isLinked: true });

    expect(navigateSpy).not.toHaveBeenCalled();
  });

  it('元件銷毀後抵達的回應不導向 /member', () => {
    const router = TestBed.inject(Router);
    const navigateSpy = spyOn(router, 'navigate');
    const response = new Subject<User>();
    spyOn(authService, 'fetchCurrentUser').and.returnValue(response.asObservable());

    component.refreshStatus();
    fixture.destroy();
    response.next({ id: 'usr-pending', displayName: 'Pending Student', role: 'student', isLinked: true });

    expect(navigateSpy).not.toHaveBeenCalled();
  });
});
