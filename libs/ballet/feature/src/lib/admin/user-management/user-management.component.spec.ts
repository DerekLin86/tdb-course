import { ComponentFixture, TestBed } from '@angular/core/testing';
import { provideHttpClient } from '@angular/common/http';
import { provideHttpClientTesting } from '@angular/common/http/testing';
import { of } from 'rxjs';
import { UserManagementComponent } from './user-management.component';
import { AuthService, BalletStateService, User } from '@libs/ballet/data-access';

describe('UserManagementComponent', () => {
  let component: UserManagementComponent;
  let fixture: ComponentFixture<UserManagementComponent>;
  let authService: AuthService;

  const mockUsers: User[] = [
    { id: 'usr-1', displayName: 'Admin User', role: 'admin', isLinked: true },
    { id: 'usr-2', displayName: 'Pending Alice', role: 'student', isLinked: false }
  ];

  beforeEach(async () => {
    localStorage.clear();
    await TestBed.configureTestingModule({
      imports: [UserManagementComponent],
      providers: [
        provideHttpClient(),
        provideHttpClientTesting(),
        AuthService,
        BalletStateService
      ]
    }).compileComponents();

    authService = TestBed.inject(AuthService);
    spyOn(authService, 'listUsers').and.returnValue(of(mockUsers));

    fixture = TestBed.createComponent(UserManagementComponent);
    component = fixture.componentInstance;
    fixture.detectChanges();
  });

  afterEach(() => {
    localStorage.clear();
  });

  it('應正確建立元件實例並載入使用者列表', () => {
    expect(component).toBeTruthy();
    expect(component.users().length).toBe(2);
    expect(component.pendingCount()).toBe(1);
  });

  it('名冊載入失敗時以 role="alert" 顯示錯誤', () => {
    const host = fixture.nativeElement as HTMLElement;
    expect(host.querySelector('app-dismissible-alert')).toBeNull();

    TestBed.inject(BalletStateService).rosterLoadError.set('名冊與課堂資料載入失敗，請稍後再試');
    fixture.detectChanges();

    expect(host.querySelector('app-dismissible-alert [role="alert"]')?.textContent).toContain('名冊與課堂資料載入失敗');

    TestBed.inject(BalletStateService).rosterLoadError.set(null);
    TestBed.inject(BalletStateService).unseenSaveError.set('【測試學員甲】簽到失敗：測試錯誤');
    fixture.detectChanges();

    expect(host.querySelector('app-dismissible-alert [role="alert"]')?.textContent).toContain('簽到失敗');
  });

  it('activeFilter 切換為 pending 應僅列出未綁定帳號', () => {
    component.activeFilter.set('pending');
    expect(component.filteredUsers().length).toBe(1);
    expect(component.filteredUsers()[0].displayName).toBe('Pending Alice');
  });

  it('openBindModal 與 closeBindModal 應切換彈窗狀態', () => {
    expect(component.showBindModal()).toBeFalse();
    component.openBindModal(mockUsers[1]);
    expect(component.showBindModal()).toBeTrue();
    expect(component.selectedUser()?.id).toBe('usr-2');

    component.closeBindModal();
    expect(component.showBindModal()).toBeFalse();
  });

  it('openUnbindModal 與 confirmUnbind 應透過 Signal 彈窗處理解除綁定', () => {
    spyOn(authService, 'unbindStudent').and.returnValue(of({
      ...mockUsers[0],
      isLinked: false,
      studentId: undefined
    }));

    component.openUnbindModal(mockUsers[0]);
    expect(component.showUnbindModal()).toBeTrue();
    expect(component.unbindingUser()?.id).toBe('usr-1');

    component.confirmUnbind();
    expect(authService.unbindStudent).toHaveBeenCalledWith('usr-1');
    expect(component.showUnbindModal()).toBeFalse();
  });
});

