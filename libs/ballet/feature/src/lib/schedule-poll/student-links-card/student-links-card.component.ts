import {
  ChangeDetectionStrategy,
  Component,
  DestroyRef,
  computed,
  effect,
  inject,
  input,
  signal,
  untracked
} from '@angular/core';
import { DOCUMENT } from '@angular/common';
import { PollStudentLinkItem, PollStudentLinksResponse, PollTimeSlot } from '@libs/ballet/data-access';

interface StudentLinkRow {
  item: PollStudentLinkItem;
  url: string;
  selectedSlots: PollTimeSlot[];
  /** 已回覆且有可顯示之時段或留言時才渲染回覆明細 */
  showDetail: boolean;
}

const COPIED_FEEDBACK_MS = 2500;

/** 教務視角：調查所屬課程每位學員之專屬連結、回覆狀態與作答內容 */
@Component({
  selector: 'lib-poll-student-links-card',
  standalone: true,
  templateUrl: './student-links-card.component.html',
  styleUrl: './student-links-card.component.scss',
  changeDetection: ChangeDetectionStrategy.OnPush
})
export class StudentLinksCardComponent {
  private readonly document = inject(DOCUMENT);

  readonly links = input.required<PollStudentLinksResponse | null>();
  readonly slots = input.required<PollTimeSlot[]>();
  readonly loading = input<boolean>(false);
  readonly error = input<string | null>(null);

  readonly copiedStudentId = signal<string | null>(null);
  readonly copyError = signal<string | null>(null);
  private copiedTimer: ReturnType<typeof setTimeout> | null = null;

  readonly rows = computed<StudentLinkRow[]>(() => {
    const slots = this.slots();
    return (this.links()?.items ?? []).map(item => {
      const chosen = new Set(item.selectedSlotIds ?? []);
      const selectedSlots = slots.filter(slot => chosen.has(slot.id));
      return {
        item,
        url: this.buildPublicPollUrl(item.token),
        selectedSlots,
        showDetail: item.hasResponded && (selectedSlots.length > 0 || !!item.comment)
      };
    });
  });

  /** 清單實際渲染時才提供收合控制：載入錯誤時清單不渲染 */
  readonly hasLinkList = computed<boolean>(() => !this.error() && this.rows().length > 0);

  /** 窄版面清單之展開狀態；桌機版面一律展開，不受此狀態影響 */
  readonly expanded = signal<boolean>(false);

  private readonly linksPollId = computed<string | null>(() => this.links()?.pollId ?? null);

  constructor() {
    inject(DestroyRef).onDestroy(() => this.clearCopiedTimer());

    // 切換至其他調查時清除前一調查之「已複製」與複製錯誤
    effect(() => {
      this.linksPollId();
      untracked(() => {
        this.clearCopiedTimer();
        this.copiedStudentId.set(null);
        this.copyError.set(null);
      });
    });
  }

  toggleExpanded(): void {
    this.expanded.update(expanded => !expanded);
  }

  buildPublicPollUrl(token: string): string {
    const origin = this.document.defaultView?.location.origin ?? '';
    return `${origin}/poll/${encodeURIComponent(token)}`;
  }

  async copyStudentLink(item: PollStudentLinkItem): Promise<void> {
    this.copyError.set(null);
    try {
      const clipboard = this.document.defaultView?.navigator.clipboard;
      if (!clipboard) throw new Error('Clipboard API unavailable');
      await clipboard.writeText(this.buildPublicPollUrl(item.token));
      this.copiedStudentId.set(item.studentId);
      this.clearCopiedTimer();
      this.copiedTimer = setTimeout(() => this.copiedStudentId.set(null), COPIED_FEEDBACK_MS);
    } catch {
      this.copiedStudentId.set(null);
      this.copyError.set(`無法自動複製 ${item.studentName} 的連結，請選取連結文字後手動複製`);
    }
  }

  private clearCopiedTimer(): void {
    if (this.copiedTimer !== null) {
      clearTimeout(this.copiedTimer);
      this.copiedTimer = null;
    }
  }
}
