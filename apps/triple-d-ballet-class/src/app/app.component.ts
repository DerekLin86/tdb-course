import { Component } from '@angular/core';
import { RouterOutlet } from '@angular/router';
import { NavbarComponent, DevRoleSwitcherComponent } from '@libs/shared/ui/shell';

@Component({
  selector: 'app-root',
  standalone: true,
  imports: [RouterOutlet, NavbarComponent, DevRoleSwitcherComponent],
  templateUrl: './app.component.html',
  styleUrls: ['./app.component.scss']
})
export class AppComponent {
  title = 'Triple-D 芭蕾舞蹈教室';
}
