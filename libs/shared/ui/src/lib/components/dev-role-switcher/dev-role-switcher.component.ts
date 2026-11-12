import { Component, ChangeDetectionStrategy, inject, signal, isDevMode } from '@angular/core';
import { CommonModule } from '@angular/common';
import { AuthService, UserRole } from '@libs/ballet/data-access';

@Component({
  selector: 'app-dev-role-switcher',
  standalone: true,
  imports: [CommonModule],
  templateUrl: './dev-role-switcher.component.html',
  styleUrls: ['./dev-role-switcher.component.scss'],
  changeDetection: ChangeDetectionStrategy.OnPush
})
export class DevRoleSwitcherComponent {
  readonly isDev = isDevMode();
  readonly auth = inject(AuthService);
  readonly isExpanded = signal<boolean>(false);
  readonly errorMessage = signal<string | null>(null);

  readonly currentRole = this.auth.currentRole;
  readonly isLinked = this.auth.isLinked;
  readonly isAuthenticated = this.auth.isAuthenticated;

  toggleExpand(): void {
    this.isExpanded.update(v => !v);
  }

  switchToRole(role: UserRole, isLinked?: boolean): void {
    this.errorMessage.set(null);
    this.auth.devLogin({ role, isLinked }).subscribe({
      next: () => {
        this.errorMessage.set(null);
      },
      error: (err: unknown) => {
        const msg = err instanceof Error ? err.message : '切換角色失敗，請確認後端連線';
        this.errorMessage.set(msg);
      }
    });
  }

  logout(): void {
    this.errorMessage.set(null);
    this.auth.logout();
  }
}
