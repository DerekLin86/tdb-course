import {
  ChangeDetectionStrategy,
  Component,
  DestroyRef,
  ElementRef,
  computed,
  inject,
  isDevMode,
  signal,
  viewChild
} from '@angular/core';
import { HttpErrorResponse } from '@angular/common/http';
import { takeUntilDestroyed } from '@angular/core/rxjs-interop';
import { Router } from '@angular/router';
import { AuthService, UserRole } from '@libs/ballet/data-access';

const PASSWORD_LOGIN_GENERIC_ERROR = '登入失敗，請稍後再試。';
const PASSWORD_LOGIN_CONNECTION_ERROR = '無法連線至伺服器，請確認網路連線後再試一次。';
const PASSWORD_LOGIN_REQUIRED_ERROR = '請輸入帳號與密碼。';
const SESSION_EXPIRED_MESSAGE = '登入已過期，請重新登入。';

@Component({
  selector: 'app-login',
  standalone: true,
  imports: [],
  templateUrl: './login.component.html',
  styleUrl: './login.component.scss',
  changeDetection: ChangeDetectionStrategy.OnPush
})
export class LoginComponent {
  readonly auth = inject(AuthService);
  private readonly router = inject(Router);
  private readonly destroyRef = inject(DestroyRef);

  readonly isLoggingIn = signal<boolean>(false);
  readonly errorMessage = signal<string | null>(null);
  /** 本次登入錯誤優先；否則於登入過期時顯示重新登入提示 */
  readonly alertMessage = computed<string | null>(
    () => this.errorMessage() ?? (this.auth.sessionExpired() ? SESSION_EXPIRED_MESSAGE : null)
  );

  readonly username = signal<string>('');
  readonly password = signal<string>('');
  readonly isPasswordLoggingIn = signal<boolean>(false);
  readonly canSubmitPassword = computed<boolean>(
    () => !this.isPasswordLoggingIn() && this.username().trim().length > 0 && this.password().length > 0
  );
  readonly showDevLogin = signal<boolean>(isDevMode());

  private readonly usernameInput = viewChild<ElementRef<HTMLInputElement>>('usernameInput');
  private readonly passwordInput = viewChild<ElementRef<HTMLInputElement>>('passwordInput');

  navigateToExternalUrl(url: string): void {
    if (typeof window !== 'undefined') {
      window.location.href = url;
    }
  }

  handleLineLogin(): void {
    this.auth.sessionExpired.set(false);
    this.errorMessage.set(null);
    this.isLoggingIn.set(true);

    this.auth.loginWithLine().subscribe({
      next: res => {
        this.isLoggingIn.set(false);
        this.navigateToExternalUrl(res.authUrl);
      },
      error: err => {
        this.isLoggingIn.set(false);
        this.errorMessage.set(err?.error?.detail || '取得 LINE 授權網址失敗，請稍候重試。');
      }
    });
  }

  handleDevLogin(role: UserRole, isLinked = true): void {
    this.auth.sessionExpired.set(false);
    this.errorMessage.set(null);
    this.auth.devLogin({ role, isLinked }).subscribe({
      next: () => {
        this.password.set('');
        if (role === 'admin' || role === 'teacher') {
          this.router.navigate(['/admin/sessions']);
        } else if (isLinked) {
          this.router.navigate(['/member']);
        } else {
          this.router.navigate(['/pending-approval']);
        }
      },
      error: err => {
        this.errorMessage.set(err?.error?.detail || '開發登入失敗');
      }
    });
  }

  onUsernameInput(event: Event): void {
    this.username.set((event.target as HTMLInputElement).value);
  }

  onPasswordInput(event: Event): void {
    this.password.set((event.target as HTMLInputElement).value);
  }

  handlePasswordLogin(event?: Event): void {
    event?.preventDefault();
    if (this.isPasswordLoggingIn()) {
      return;
    }
    this.auth.sessionExpired.set(false);

    // 瀏覽器自動填入或密碼管理員可能不觸發 input 事件：送出前以輸入框目前的值同步 signals
    const usernameEl = this.usernameInput()?.nativeElement;
    const passwordEl = this.passwordInput()?.nativeElement;
    if (usernameEl) {
      this.username.set(usernameEl.value);
    }
    if (passwordEl) {
      this.password.set(passwordEl.value);
    }

    if (!this.canSubmitPassword()) {
      this.errorMessage.set(PASSWORD_LOGIN_REQUIRED_ERROR);
      return;
    }

    this.errorMessage.set(null);
    this.isPasswordLoggingIn.set(true);

    this.auth
      .loginWithPassword({ username: this.username().trim(), password: this.password() })
      .pipe(takeUntilDestroyed(this.destroyRef))
      .subscribe({
        next: res => {
          this.isPasswordLoggingIn.set(false);
          this.password.set('');
          const user = res.user;
          if (user.role === 'admin' || user.role === 'teacher') {
            this.router.navigate(['/admin/sessions']);
          } else if (user.isLinked) {
            this.router.navigate(['/member']);
          } else {
            this.router.navigate(['/pending-approval']);
          }
        },
        error: (err: unknown) => {
          this.isPasswordLoggingIn.set(false);
          this.errorMessage.set(this.resolvePasswordLoginError(err));
        }
      });
  }

  private resolvePasswordLoginError(err: unknown): string {
    if (!(err instanceof HttpErrorResponse) || [0, 502, 503, 504].includes(err.status)) {
      return PASSWORD_LOGIN_CONNECTION_ERROR;
    }
    const detail: unknown = (err.error as { detail?: unknown } | null | undefined)?.detail;
    if (err.status === 401 && typeof detail === 'string' && detail.trim().length > 0) {
      return detail;
    }
    return PASSWORD_LOGIN_GENERIC_ERROR;
  }

  handleLogout(): void {
    this.password.set('');
    this.auth.logout();
  }

  goToProfile(): void {
    this.router.navigate(['/member']);
  }

  goToKiosk(): void {
    this.router.navigate(['/kiosk']);
  }
}
