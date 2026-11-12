import { Component, ChangeDetectionStrategy, inject, OnInit, signal } from '@angular/core';
import { CommonModule } from '@angular/common';
import { ActivatedRoute, Router } from '@angular/router';
import { AuthService } from '@libs/ballet/data-access';

@Component({
  selector: 'app-auth-callback',
  standalone: true,
  imports: [CommonModule],
  templateUrl: './auth-callback.component.html',
  styleUrls: ['./auth-callback.component.scss'],
  changeDetection: ChangeDetectionStrategy.OnPush
})
export class AuthCallbackComponent implements OnInit {
  private readonly route = inject(ActivatedRoute);
  private readonly router = inject(Router);
  readonly auth = inject(AuthService);

  readonly status = signal<'loading' | 'success' | 'error'>('loading');
  readonly errorMessage = signal<string>('');

  ngOnInit(): void {
    const params = this.route.snapshot.queryParams;
    const code = params['code'];
    const state = params['state'];

    if (!code || !state) {
      this.status.set('error');
      this.errorMessage.set('授權回傳參數不完整，缺少 code 或 state。');
      return;
    }

    this.auth.handleCallback({ code, state }).subscribe({
      next: () => {
        this.status.set('success');
        if (this.auth.isAdmin() || this.auth.isTeacher()) {
          this.router.navigate(['/admin/sessions']);
        } else if (this.auth.isLinked()) {
          this.router.navigate(['/member']);
        } else {
          this.router.navigate(['/pending-approval']);
        }
      },
      error: err => {
        this.status.set('error');
        this.errorMessage.set(err?.error?.detail || 'LINE 登入驗證失敗，請重新嘗試。');
      }
    });
  }

  retryLogin(): void {
    this.auth.loginWithLine().subscribe({
      next: res => {
        if (typeof window !== 'undefined') {
          window.location.href = res.authUrl;
        }
      }
    });
  }

  goToKiosk(): void {
    this.router.navigate(['/kiosk']);
  }
}
