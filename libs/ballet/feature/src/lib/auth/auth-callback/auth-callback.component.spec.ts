import { ComponentFixture, TestBed } from '@angular/core/testing';
import { provideRouter, ActivatedRoute, Router } from '@angular/router';
import { provideHttpClient } from '@angular/common/http';
import { provideHttpClientTesting } from '@angular/common/http/testing';
import { of } from 'rxjs';
import { AuthCallbackComponent } from './auth-callback.component';
import { AuthService } from '@libs/ballet/data-access';

describe('AuthCallbackComponent', () => {
  let component: AuthCallbackComponent;
  let fixture: ComponentFixture<AuthCallbackComponent>;
  let authService: AuthService;

  beforeEach(async () => {
    localStorage.clear();
    await TestBed.configureTestingModule({
      imports: [AuthCallbackComponent],
      providers: [
        provideRouter([]),
        provideHttpClient(),
        provideHttpClientTesting(),
        AuthService,
        {
          provide: ActivatedRoute,
          useValue: {
            snapshot: {
              queryParams: { code: 'test-code', state: 'test-state' }
            }
          }
        }
      ]
    }).compileComponents();

    authService = TestBed.inject(AuthService);
    spyOn(authService, 'handleCallback').and.returnValue(of({
      accessToken: 'test-token',
      tokenType: 'bearer',
      user: { id: 'u1', displayName: 'Test', role: 'admin', isLinked: true }
    }));

    fixture = TestBed.createComponent(AuthCallbackComponent);
    component = fixture.componentInstance;
    fixture.detectChanges();
  });

  afterEach(() => {
    localStorage.clear();
  });

  it('應正確建立回呼元件實例並呼叫 handleCallback', () => {
    expect(component).toBeTruthy();
    expect(authService.handleCallback).toHaveBeenCalledWith({
      code: 'test-code',
      state: 'test-state'
    });
  });

  it('已綁定學員登入後應導向 /member', () => {
    const router = TestBed.inject(Router);
    const navigateSpy = spyOn(router, 'navigate');
    authService.currentUser.set({
      id: 'usr-student-linked',
      displayName: 'Alice Student',
      role: 'student',
      isLinked: true,
      studentId: 'stu-1',
      studentName: 'Alice Student'
    });
    (authService.handleCallback as jasmine.Spy).and.returnValue(of({
      accessToken: 'test-token',
      tokenType: 'bearer',
      user: { id: 'usr-student-linked', displayName: 'Alice Student', role: 'student', isLinked: true }
    }));

    const linkedFixture = TestBed.createComponent(AuthCallbackComponent);
    linkedFixture.detectChanges();

    expect(navigateSpy).toHaveBeenCalledWith(['/member']);
  });
});
