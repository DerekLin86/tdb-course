import { Component, ChangeDetectionStrategy, DestroyRef, inject, signal } from '@angular/core';
import { CommonModule } from '@angular/common';
import { Router } from '@angular/router';
import { takeUntilDestroyed } from '@angular/core/rxjs-interop';
import { AuthService } from '@libs/ballet/data-access';

@Component({
  selector: 'app-pending-approval',
  standalone: true,
  imports: [CommonModule],
  templateUrl: './pending-approval.component.html',
  styleUrls: ['./pending-approval.component.scss'],
  changeDetection: ChangeDetectionStrategy.OnPush
})
export class PendingApprovalComponent {
  readonly auth = inject(AuthService);
  readonly router = inject(Router);
  private readonly destroyRef = inject(DestroyRef);

  readonly currentUser = this.auth.currentUser;
  readonly checking = signal<boolean>(false);
  readonly message = signal<string | null>(null);

  refreshStatus(): void {
    const sent = this.auth.token();
    this.checking.set(true);
    this.message.set(null);
    this.auth.fetchCurrentUser().pipe(takeUntilDestroyed(this.destroyRef)).subscribe({
      next: user => {
        this.checking.set(false);
        // 送出後已登出或換成其他身分時，回應不導向、不顯示提示
        if (this.auth.token() !== sent) return;
        if (user.isLinked) {
          this.router.navigate(['/member']);
        } else {
          this.message.set('目前尚未完成綁定，請聯絡教室老師或管理員於後台審核開通。');
        }
      },
      error: () => {
        this.checking.set(false);
        if (this.auth.token() !== sent) return;
        this.message.set('重新整理失敗，請稍後再試。');
      }
    });
  }

  logout(): void {
    this.auth.logout();
    this.router.navigate(['/kiosk']);
  }
}
