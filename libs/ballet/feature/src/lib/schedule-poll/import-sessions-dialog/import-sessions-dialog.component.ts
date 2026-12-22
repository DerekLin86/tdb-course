import {
  ChangeDetectionStrategy,
  Component,
  ElementRef,
  OnInit,
  afterNextRender,
  computed,
  input,
  output,
  signal,
  viewChild
} from '@angular/core';
import {
  Course,
  PollImportSessionDraft,
  PollTimeSlot,
  SchedulePoll,
  slotsOverlap,
  toMinutes
} from '@libs/ballet/data-access';

type DraftEditableField = 'date' | 'startTime' | 'endTime' | 'venueName';

const DATE_PATTERN = /^\d{4}-\d{2}-\d{2}$/;
const VENUE_MAX_LENGTH = 120;

/** 已結案調查之課堂匯入確認：每個確認時段一筆草稿，可修改或移除，不可新增 */
@Component({
  selector: 'lib-import-sessions-dialog',
  standalone: true,
  templateUrl: './import-sessions-dialog.component.html',
  styleUrl: './import-sessions-dialog.component.scss',
  changeDetection: ChangeDetectionStrategy.OnPush
})
export class ImportSessionsDialogComponent implements OnInit {
  readonly poll = input.required<SchedulePoll>();
  readonly course = input.required<Course | null>();
  readonly confirmedSlots = input.required<PollTimeSlot[]>();
  readonly importing = input<boolean>(false);
  readonly serverError = input<string | null>(null);

  readonly closed = output<void>();
  readonly submitted = output<PollImportSessionDraft[]>();

  readonly venueMaxLength = VENUE_MAX_LENGTH;
  readonly importDrafts = signal<PollImportSessionDraft[]>([]);
  readonly importLocalError = signal<string | null>(null);
  /** 草稿於伺服器錯誤顯示後已被修改：該錯誤不再適用，直到下次送出 */
  private readonly serverErrorDismissed = signal<boolean>(false);
  readonly visibleError = computed<string | null>(() =>
    this.importLocalError() ?? (this.serverErrorDismissed() ? null : this.serverError())
  );

  private readonly firstImportInput = viewChild<ElementRef<HTMLInputElement>>('importDateInput');
  private readonly importCancelBtn = viewChild<ElementRef<HTMLButtonElement>>('importCancelBtn');

  constructor() {
    // 彈窗渲染後將焦點移至第一個日期輸入框，使 Escape 與鍵盤操作立即作用於彈窗
    afterNextRender(() => {
      (this.firstImportInput()?.nativeElement ?? this.importCancelBtn()?.nativeElement)?.focus();
    });
  }

  ngOnInit(): void {
    const drafts = [...this.confirmedSlots()]
      .sort((a, b) => a.date.localeCompare(b.date) || this.padTime(a.startTime).localeCompare(this.padTime(b.startTime)))
      .map<PollImportSessionDraft>(slot => ({
        sourceSlotId: slot.id,
        date: slot.date,
        startTime: this.padTime(slot.startTime),
        endTime: this.padTime(slot.endTime),
        venueName: slot.venueName ?? ''
      }));
    this.importDrafts.set(drafts);
  }

  updateDraftField(index: number, field: DraftEditableField, value: string): void {
    this.importLocalError.set(null);
    this.serverErrorDismissed.set(true);
    this.importDrafts.update(drafts => drafts.map((draft, i) => (i === index ? { ...draft, [field]: value } : draft)));
  }

  removeDraft(index: number): void {
    if (this.importing()) return;
    this.importLocalError.set(null);
    this.serverErrorDismissed.set(true);
    this.importDrafts.update(drafts => drafts.filter((_, i) => i !== index));
    // 被移除列之按鈕隨列銷毀：將焦點移回彈窗內，Escape 與鍵盤操作方能繼續作用
    this.importCancelBtn()?.nativeElement.focus();
  }

  submitImport(): void {
    if (this.importing()) return;
    const drafts = this.importDrafts().map(draft => ({ ...draft, venueName: draft.venueName.trim() }));
    const problem = this.findDraftProblem(drafts);
    if (problem) {
      this.importLocalError.set(problem);
      return;
    }
    this.importLocalError.set(null);
    this.serverErrorDismissed.set(false);
    this.submitted.emit(drafts);
  }

  private findDraftProblem(drafts: PollImportSessionDraft[]): string | null {
    if (drafts.length === 0) return '請至少保留一筆課堂草稿';
    for (const [index, draft] of drafts.entries()) {
      const label = `第 ${index + 1} 筆課堂`;
      if (!DATE_PATTERN.test(draft.date)) return `${label}請填寫日期`;
      const start = toMinutes(draft.startTime);
      const end = toMinutes(draft.endTime);
      if (start === null || end === null) return `${label}請填寫開始與結束時間`;
      if (start >= end) return `${label}的開始時間必須早於結束時間`;
      if (!draft.venueName) return `${label}請填寫場地`;
      if (draft.venueName.length > VENUE_MAX_LENGTH) return `${label}的場地名稱不可超過 ${VENUE_MAX_LENGTH} 字`;
    }
    for (let i = 0; i < drafts.length; i++) {
      for (let j = i + 1; j < drafts.length; j++) {
        if (slotsOverlap(drafts[i], drafts[j])) {
          return `第 ${i + 1} 筆與第 ${j + 1} 筆課堂時間重疊，請調整後再確認`;
        }
      }
    }
    return null;
  }

  /** 補零為 HH:MM，使 time 輸入框可正確顯示（如 "9:00" 轉為 "09:00"）；格式不符時保留原值 */
  private padTime(value: string): string {
    const minutes = toMinutes(value);
    if (minutes === null) return value ?? '';
    const hh = String(Math.floor(minutes / 60)).padStart(2, '0');
    const mm = String(minutes % 60).padStart(2, '0');
    return `${hh}:${mm}`;
  }
}
