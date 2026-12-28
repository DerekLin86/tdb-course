import { ComponentFixture, TestBed } from '@angular/core/testing';
import { SignaturePadComponent } from './signature-pad.component';

describe('SignaturePadComponent', () => {
  let component: SignaturePadComponent;
  let fixture: ComponentFixture<SignaturePadComponent>;

  beforeEach(async () => {
    await TestBed.configureTestingModule({
      imports: [SignaturePadComponent]
    }).compileComponents();

    fixture = TestBed.createComponent(SignaturePadComponent);
    component = fixture.componentInstance;
    fixture.componentRef.setInput('studentName', '陳秀琴');
    fixture.componentRef.setInput('remainingCount', 7);
    fixture.detectChanges();
  });

  it('應正確建立元件並顯示學員大名', () => {
    expect(component).toBeTruthy();
    const el = fixture.nativeElement as HTMLElement;
    expect(el.querySelector('.highlight-name')?.textContent).toContain('陳秀琴');
  });

  it('預設筆觸粗細應為 5.0px 以配合熟齡學員高對比防顫筆觸', () => {
    const canvas = component.canvasRef()?.nativeElement;
    expect(canvas).toBeTruthy();
    if (canvas) {
      const ctx = canvas.getContext('2d');
      expect(ctx?.lineWidth).toBe(5.0);
    }
  });

  it('未在畫布簽名時點擊完成簽到，應提示錯誤訊息', () => {
    component.confirmSignature();
    fixture.detectChanges();

    expect(component.hasSignature()).toBeFalse();
    expect(component.errorMessage()).toContain('請先在框內完成手寫簽名');
  });

  it('筆劃小於 2 筆時點擊完成簽到，應提示錯誤訊息', () => {
    component.hasSignature.set(true);
    component.strokeCount.set(1);

    component.confirmSignature();
    fixture.detectChanges();

    expect(component.errorMessage()).toContain('請先在框內完成手寫簽名');
  });

  it('筆劃達 2 筆以上且有簽名時點擊完成簽到，應正確發出 signed 事件', () => {
    let emittedDataUrl: string | null = null;
    component.signed.subscribe((dataUrl) => {
      emittedDataUrl = dataUrl;
    });

    component.hasSignature.set(true);
    component.strokeCount.set(2);

    component.confirmSignature();
    fixture.detectChanges();

    expect(component.errorMessage()).toBe('');
    expect(emittedDataUrl).toBeTruthy();
    expect(emittedDataUrl).toContain('data:image/png');
  });

  it('清除簽名應重設狀態與清除錯誤訊息', () => {
    component.errorMessage.set('錯誤測試');
    component.hasSignature.set(true);
    component.strokeCount.set(3);

    component.clearSignature();

    expect(component.hasSignature()).toBeFalse();
    expect(component.strokeCount()).toBe(0);
    expect(component.errorMessage()).toBe('');
  });

  it('送出中停用確認按鈕；儲存失敗時以 role="alert" 顯示訊息', () => {
    const el = fixture.nativeElement as HTMLElement;
    fixture.componentRef.setInput('pending', true);
    fixture.detectChanges();
    expect(el.querySelector<HTMLButtonElement>('.btn-confirm')!.disabled).toBeTrue();
    expect(el.querySelector('[role="alert"]')).toBeNull();

    fixture.componentRef.setInput('pending', false);
    fixture.componentRef.setInput('saveError', '簽到失敗：測試錯誤');
    fixture.detectChanges();
    expect(el.querySelector<HTMLButtonElement>('.btn-confirm')!.disabled).toBeFalse();
    expect(el.querySelector('[role="alert"]')!.textContent).toContain('簽到失敗：測試錯誤');
  });
});
