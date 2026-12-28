import { ChangeDetectionStrategy, Component, inject, input } from '@angular/core';
import { Router, RouterLink, RouterLinkActive } from '@angular/router';
import { AuthService } from '@libs/ballet/data-access';

@Component({
  selector: 'app-navbar',
  standalone: true,
  imports: [RouterLink, RouterLinkActive],
  templateUrl: './navbar.component.html',
  styleUrl: './navbar.component.scss',
  changeDetection: ChangeDetectionStrategy.OnPush
})
export class NavbarComponent {
  readonly auth = inject(AuthService);
  private readonly router = inject(Router);

  // Brand mark only: no links, no account block, no mobile bottom tab bar.
  readonly minimal = input<boolean>(false);

  readonly homeRoute = this.auth.defaultHomeRoute;

  handleProfileClick(): void {
    if (this.auth.isAuthenticated()) {
      this.router.navigate(['/member']);
    } else {
      this.router.navigate(['/login']);
    }
  }

  handleLogout(): void {
    this.auth.logout();
    this.router.navigate(['/login']);
  }
}
