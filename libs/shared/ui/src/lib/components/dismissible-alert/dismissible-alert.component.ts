import { ChangeDetectionStrategy, Component, input, output } from '@angular/core';

@Component({
  selector: 'app-dismissible-alert',
  standalone: true,
  templateUrl: './dismissible-alert.component.html',
  styleUrl: './dismissible-alert.component.scss',
  changeDetection: ChangeDetectionStrategy.OnPush
})
export class DismissibleAlertComponent {
  readonly message = input.required<string>();
  readonly dismissLabel = input<string>('關閉訊息');
  readonly dismissed = output<void>();
}
