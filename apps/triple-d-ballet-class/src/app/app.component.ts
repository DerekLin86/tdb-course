import { Component, inject } from '@angular/core';
import { toSignal } from '@angular/core/rxjs-interop';
import {
  ActivatedRouteSnapshot,
  NavigationCancel,
  NavigationEnd,
  NavigationError,
  Router,
  RouterOutlet,
  RoutesRecognized
} from '@angular/router';
import { filter, scan } from 'rxjs';
import { NavbarComponent, DevRoleSwitcherComponent } from '@libs/shared/ui/shell';

function isMinimalShellRoute(root: ActivatedRouteSnapshot): boolean {
  let route = root;
  while (route.firstChild) {
    route = route.firstChild;
  }
  return route.data['shell'] === 'minimal';
}

@Component({
  selector: 'app-root',
  standalone: true,
  imports: [RouterOutlet, NavbarComponent, DevRoleSwitcherComponent],
  templateUrl: './app.component.html',
  styleUrls: ['./app.component.scss']
})
export class AppComponent {
  private readonly router = inject(Router);

  title = 'Triple-D 芭蕾舞蹈教室';

  // The first render happens before the router's initial navigation, so the
  // shell starts brand-only. RoutesRecognized fires before a lazy route's chunk
  // is loaded: a minimal target hides the navigation at once, and any other
  // target shows it unless a minimal page is still on screen. When a navigation
  // ends, is cancelled or fails, the shell follows the page on screen; until a
  // first navigation has succeeded there is no such page and the shell keeps
  // its value.
  readonly minimalShell = toSignal(
    this.router.events.pipe(
      filter(
        event =>
          event instanceof RoutesRecognized ||
          event instanceof NavigationEnd ||
          event instanceof NavigationCancel ||
          event instanceof NavigationError
      ),
      scan((minimal, event) => {
        const pageShown = this.router.lastSuccessfulNavigation !== null;
        const minimalPageOnScreen =
          pageShown && isMinimalShellRoute(this.router.routerState.snapshot.root);
        if (event instanceof RoutesRecognized) {
          return isMinimalShellRoute(event.state.root) || minimalPageOnScreen;
        }
        return pageShown ? minimalPageOnScreen : minimal;
      }, true)
    ),
    { initialValue: true }
  );
}
