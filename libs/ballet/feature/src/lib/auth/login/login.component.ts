import { ChangeDetectionStrategy, Component, inject, signal } from '@angular/core';
import { Router } from '@angular/router';
import { AuthService, UserRole } from '@libs/ballet/data-access';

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

  readonly isLoggingIn = signal<boolean>(false);
  readonly errorMessage = signal<string | null>(null);

  navigateToExternalUrl(url: string): void {
    if (typeof window !== 'undefined') {
      window.location.href = url;
    }
  }

  handleLineLogin(): void {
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
    this.errorMessage.set(null);
    this.auth.devLogin({ role, isLinked }).subscribe({
      next: () => {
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

  handleLogout(): void {
    this.auth.logout();
  }

  goToProfile(): void {
    this.router.navigate(['/member']);
  }

  goToKiosk(): void {
    this.router.navigate(['/kiosk']);
  }
}
