import { ComponentFixture, TestBed } from '@angular/core/testing';
import { Course, PollImportSessionDraft, PollTimeSlot, SchedulePoll } from '@libs/ballet/data-access';
import { ImportSessionsDialogComponent } from './import-sessions-dialog.component';

const COURSE: Course = {
  id: 'course-2', title: '成人芭蕾足尖技巧進階班', description: '', totalSessions: 6, defaultVenueCost: 2000,
  defaultTeacherFee: 1200, defaultFeePerStudent: 550, minThreshold: 4, status: 'active'
};

const SLOTS: PollTimeSlot[] = [
  { id: 'slot-b', pollId: 'poll-closed', date: '2026-11-27', dayOfWeek: '週五', startTime: '19:30', endTime: '21:00',
    venueName: 'B 廳', voteCount: 2, voterNames: [], voterStudentIds: [], meetsThreshold: true },
  { id: 'slot-a', pollId: 'poll-closed', date: '2026-11-26', dayOfWeek: '週四', startTime: '9:00', endTime: '10:30',
    venueName: 'B 廳', voteCount: 3, voterNames: [], voterStudentIds: [], meetsThreshold: true }
];

const POLL: SchedulePoll = {
  id: 'poll-closed', courseId: 'course-2', courseTitle: '成人芭蕾足尖技巧進階班', title: '足尖班時段調查',
  description: '', startDate: '2026-11-01', endDate: '2026-11-20', minThreshold: 2, status: 'closed',
  selectedSlotIds: ['slot-a', 'slot-b'], selectedSlotId: 'slot-a', totalVoters: 3, slots: SLOTS
};

describe('ImportSessionsDialogComponent', () => {
  let fixture: ComponentFixture<ImportSessionsDialogComponent>;
  let component: ImportSessionsDialogComponent;
  let submitted: PollImportSessionDraft[][];
  let closedCount: number;

  function render(extra: Record<string, unknown> = {}): HTMLElement {
    fixture.componentRef.setInput('poll', POLL);
    fixture.componentRef.setInput('course', COURSE);
    fixture.componentRef.setInput('confirmedSlots', SLOTS);
    Object.entries(extra).forEach(([name, value]) => fixture.componentRef.setInput(name, value));
    fixture.detectChanges();
    return fixture.nativeElement as HTMLElement;
  }

  function setValue(el: HTMLElement, selector: string, value: string): void {
    const input = el.querySelector<HTMLInputElement>(selector) as HTMLInputElement;
    input.value = value;
    input.dispatchEvent(new Event('input'));
    fixture.detectChanges();
  }

  function confirm(el: HTMLElement): void {
    (el.querySelector('.import-confirm-btn') as HTMLButtonElement).click();
    fixture.detectChanges();
  }

  beforeEach(async () => {
    await TestBed.configureTestingModule({ imports: [ImportSessionsDialogComponent] }).compileComponents();
    fixture = TestBed.createComponent(ImportSessionsDialogComponent);
    component = fixture.componentInstance;
    submitted = [];
    closedCount = 0;
    component.submitted.subscribe(drafts => submitted.push(drafts));
    component.closed.subscribe(() => closedCount++);
  });

  it('每個確認時段產生一筆草稿，依日期與時間排序並將時間補零；顯示課程預設值', () => {
    const el = render();

    expect(component.importDrafts()).toEqual([
      { sourceSlotId: 'slot-a', date: '2026-11-26', startTime: '09:00', endTime: '10:30', venueName: 'B 廳' },
      { sourceSlotId: 'slot-b', date: '2026-11-27', startTime: '19:30', endTime: '21:00', venueName: 'B 廳' }
    ]);
    expect(el.querySelectorAll('.import-draft-row').length).toBe(2);
    expect((el.querySelector('#importStart_slot-a') as HTMLInputElement).value).toBe('09:00');
    const summary = el.querySelector('.course-defaults-summary')?.textContent ?? '';
    expect(summary).toContain('2000');
    expect(summary).toContain('1200');
    expect(summary).toContain('550');
    expect(summary).toContain('4 人');
    expect(el.textContent).toContain('足尖班時段調查');
  });

  it('course 為 null 時不渲染課程預設值區塊', () => {
    const el = render({ course: null });
    expect(el.querySelector('.course-defaults-summary')).toBeNull();
  });

  it('開啟後焦點落於第一個輸入框，按 Escape 觸發 closed', async () => {
    const el = render();
    await fixture.whenStable();

    const dialog = el.querySelector('[role="dialog"]');
    expect(dialog?.getAttribute('aria-modal')).toBe('true');
    expect(dialog?.getAttribute('aria-labelledby')).toBe('importSessionsModalTitle');
    expect(el.querySelector('#importSessionsModalTitle')).not.toBeNull();
    const firstInput = el.querySelector('#importDate_slot-a') as HTMLInputElement;
    expect(document.activeElement).toBe(firstInput);

    firstInput.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
    await fixture.whenStable();
    expect(closedCount).toBe(1);
  });

  it('必填輸入皆具 required 與 aria-required，且各有對應之 label', () => {
    const el = render();
    const inputs = Array.from(el.querySelectorAll<HTMLInputElement>('.import-draft-row input'));

    expect(inputs.length).toBe(8);
    inputs.forEach(input => {
      expect(input.required).withContext(input.id).toBeTrue();
      expect(input.getAttribute('aria-required')).withContext(input.id).toBe('true');
      expect(el.querySelectorAll(`label[for="${input.id}"]`).length).withContext(input.id).toBe(1);
    });
  });

  it('可修改日期、起訖時間與場地，確認後送出修改後之草稿（場地去除前後空白）', () => {
    const el = render();

    setValue(el, '#importDate_slot-a', '2026-11-28');
    setValue(el, '#importStart_slot-a', '10:00');
    setValue(el, '#importEnd_slot-a', '11:30');
    setValue(el, '#importVenue_slot-a', '  C 廳  ');
    confirm(el);

    expect(submitted).toEqual([[
      { sourceSlotId: 'slot-a', date: '2026-11-28', startTime: '10:00', endTime: '11:30', venueName: 'C 廳' },
      { sourceSlotId: 'slot-b', date: '2026-11-27', startTime: '19:30', endTime: '21:00', venueName: 'B 廳' }
    ]]);
    expect(el.querySelector('[role="alert"]')).toBeNull();
  });

  it('可移除單筆草稿，且不提供新增列按鈕', () => {
    const el = render();
    const buttonsBefore = Array.from(el.querySelectorAll('button')).map(b => (b.textContent ?? '').trim());
    expect(buttonsBefore).toEqual(['移除', '移除', '取消', '確認加入課程']);

    (el.querySelectorAll('.remove-draft-btn')[0] as HTMLButtonElement).click();
    fixture.detectChanges();
    expect(el.querySelectorAll('.import-draft-row').length).toBe(1);

    confirm(el);
    expect(submitted).toEqual([[
      { sourceSlotId: 'slot-b', date: '2026-11-27', startTime: '19:30', endTime: '21:00', venueName: 'B 廳' }
    ]]);
  });

  it('移除草稿後焦點留在彈窗內，自目前焦點按 Escape 仍觸發 closed；移除最後一筆亦同', () => {
    const el = render();
    const card = el.querySelector('.import-dialog-card') as HTMLElement;
    const cancelBtn = el.querySelector('.import-cancel-btn') as HTMLButtonElement;
    expect(card.getAttribute('tabindex')).toBe('-1');

    const firstRemove = el.querySelectorAll<HTMLButtonElement>('.remove-draft-btn')[0];
    firstRemove.focus();
    firstRemove.click();
    fixture.detectChanges();

    expect(el.querySelectorAll('.import-draft-row').length).toBe(1);
    expect(document.activeElement).toBe(cancelBtn);
    document.activeElement?.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
    expect(closedCount).toBe(1);

    const lastRemove = el.querySelector('.remove-draft-btn') as HTMLButtonElement;
    lastRemove.focus();
    lastRemove.click();
    fixture.detectChanges();

    expect(el.querySelector('.import-empty-hint')).not.toBeNull();
    expect(card.contains(document.activeElement)).toBeTrue();
    expect(document.activeElement).toBe(cancelBtn);
    document.activeElement?.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
    expect(closedCount).toBe(2);
  });

  it('草稿全數移除時不渲染空清單容器，顯示提示並停用確認按鈕', () => {
    const el = render();
    (el.querySelectorAll('.remove-draft-btn')[0] as HTMLButtonElement).click();
    fixture.detectChanges();
    (el.querySelectorAll('.remove-draft-btn')[0] as HTMLButtonElement).click();
    fixture.detectChanges();

    expect(el.querySelector('.import-draft-list')).toBeNull();
    expect(el.querySelector('.import-empty-hint')).not.toBeNull();
    expect((el.querySelector('.import-confirm-btn') as HTMLButtonElement).disabled).toBeTrue();
    component.submitImport();
    expect(submitted).toEqual([]);
  });

  it('importing 為 true 時停用確認與移除按鈕，且不送出', () => {
    const el = render({ importing: true });

    const confirmBtn = el.querySelector('.import-confirm-btn') as HTMLButtonElement;
    expect(confirmBtn.disabled).toBeTrue();
    expect(confirmBtn.textContent).toContain('加入中');
    el.querySelectorAll<HTMLButtonElement>('.remove-draft-btn').forEach(btn => expect(btn.disabled).toBeTrue());
    component.submitImport();
    component.removeDraft(0);
    expect(submitted).toEqual([]);
    expect(component.importDrafts().length).toBe(2);
  });

  it('serverError 於彈窗內以 role="alert" 呈現', () => {
    const el = render({ serverError: '此調查已匯入課程，不可重複匯入' });
    expect(el.querySelector('.import-error[role="alert"]')?.textContent).toContain('此調查已匯入課程，不可重複匯入');
  });

  it('顯示伺服器錯誤後修改或移除草稿即隱藏該錯誤，本地錯誤修正後不重現，直到下次送出', () => {
    const serverError = '有 1 筆課堂草稿與該課程既有課堂時間重疊，已取消本次匯入';
    const el = render({ serverError });
    expect(el.querySelector('.import-error[role="alert"]')?.textContent).toContain(serverError);

    setValue(el, '#importVenue_slot-a', '   ');
    expect(el.querySelector('[role="alert"]')).toBeNull();

    confirm(el);
    expect(el.querySelector('.import-error[role="alert"]')?.textContent).toContain('第 1 筆課堂請填寫場地');
    setValue(el, '#importVenue_slot-a', 'C 廳');
    expect(el.querySelector('[role="alert"]')).toBeNull();

    confirm(el);
    expect(submitted.length).toBe(1);
    expect(el.querySelector('.import-error[role="alert"]')?.textContent).toContain(serverError);

    (el.querySelectorAll('.remove-draft-btn')[0] as HTMLButtonElement).click();
    fixture.detectChanges();
    expect(el.querySelector('[role="alert"]')).toBeNull();
  });

  it('本地驗證錯誤於彈窗內以 role="alert" 呈現且不送出：場地空白、起訖時間顛倒、草稿彼此重疊', () => {
    const el = render();

    setValue(el, '#importVenue_slot-a', '   ');
    confirm(el);
    expect(el.querySelector('.import-error[role="alert"]')?.textContent).toContain('第 1 筆課堂請填寫場地');

    setValue(el, '#importVenue_slot-a', 'B 廳');
    expect(el.querySelector('[role="alert"]')).toBeNull();
    setValue(el, '#importStart_slot-a', '11:00');
    confirm(el);
    expect(el.querySelector('.import-error[role="alert"]')?.textContent).toContain('開始時間必須早於結束時間');

    setValue(el, '#importDate_slot-a', '2026-11-27');
    setValue(el, '#importStart_slot-a', '20:00');
    setValue(el, '#importEnd_slot-a', '21:30');
    confirm(el);
    expect(el.querySelector('.import-error[role="alert"]')?.textContent).toContain('第 1 筆與第 2 筆課堂時間重疊');

    expect(submitted).toEqual([]);
  });

  it('點擊背景或「取消」觸發 closed，點擊卡片內部不觸發', () => {
    const el = render();

    (el.querySelector('.import-dialog-card') as HTMLElement).click();
    expect(closedCount).toBe(0);
    (el.querySelector('.import-cancel-btn') as HTMLButtonElement).click();
    expect(closedCount).toBe(1);
    (el.querySelector('.import-dialog-backdrop') as HTMLElement).click();
    expect(closedCount).toBe(2);
  });
});
