import { ComponentFixture, TestBed } from '@angular/core/testing';
import { DismissibleAlertComponent } from './dismissible-alert.component';

describe('DismissibleAlertComponent', () => {
  let component: DismissibleAlertComponent;
  let fixture: ComponentFixture<DismissibleAlertComponent>;

  const el = (): HTMLElement => fixture.nativeElement as HTMLElement;
  const dismissButton = (): HTMLButtonElement =>
    el().querySelector<HTMLButtonElement>('.dismissible-alert-dismiss')!;

  beforeEach(async () => {
    await TestBed.configureTestingModule({
      imports: [DismissibleAlertComponent]
    }).compileComponents();

    fixture = TestBed.createComponent(DismissibleAlertComponent);
    component = fixture.componentInstance;
    fixture.componentRef.setInput('message', '新增學員【王小美】失敗：電話號碼或學員 ID 已存在');
    fixture.detectChanges();
  });

  it('應以 role="alert" 顯示訊息文字', () => {
    const alertEl = el().querySelector('[role="alert"]');

    expect(alertEl).toBeTruthy();
    expect(alertEl!.textContent).toContain('新增學員【王小美】失敗：電話號碼或學員 ID 已存在');
  });

  it('訊息更新時應顯示新的文字', () => {
    fixture.componentRef.setInput('message', '無法連線伺服器，學員【王小美】尚未同步');
    fixture.detectChanges();

    expect(el().querySelector('[role="alert"]')!.textContent).toContain('無法連線伺服器，學員【王小美】尚未同步');
  });

  it('關閉按鈕應為 type="button"、顯示「關閉」文字，且不在 role="alert" 元素內', () => {
    expect(dismissButton().type).toBe('button');
    expect(dismissButton().textContent!.trim()).toBe('關閉');
    expect(dismissButton().closest('[role="alert"]')).toBeNull();
  });

  it('關閉按鈕 aria-label 預設為「關閉訊息」，並可由 dismissLabel 覆寫', () => {
    expect(dismissButton().getAttribute('aria-label')).toBe('關閉訊息');

    fixture.componentRef.setInput('dismissLabel', '關閉新增學員錯誤訊息');
    fixture.detectChanges();

    expect(dismissButton().getAttribute('aria-label')).toBe('關閉新增學員錯誤訊息');
  });

  it('點擊關閉按鈕應發出 dismissed 事件一次', () => {
    let emitted = 0;
    component.dismissed.subscribe(() => emitted++);

    dismissButton().click();

    expect(emitted).toBe(1);
  });
});
