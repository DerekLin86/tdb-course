import {
  ChangeDetectionStrategy,
  Component,
  DestroyRef,
  computed,
  effect,
  inject,
  signal,
  untracked
} from '@angular/core';
import { takeUntilDestroyed, toSignal } from '@angular/core/rxjs-interop';
import { HttpErrorResponse } from '@angular/common/http';
import { ActivatedRoute } from '@angular/router';
import { Subscription, map } from 'rxjs';
import {
  BalletApiService,
  PublicStudentPoll,
  SCHEDULE_POLL_CLOSED_MESSAGE,
  StudentPollTimeSlot,
  isConfirmedSlot
} from '@libs/ballet/data-access';

type PublicPollLoadState = 'loading' | 'ready' | 'not-found' | 'error';

const OFFLINE_MESSAGE = '目前無法連線至伺服器，請稍後再試';
const UNREACHABLE_STATUSES = [0, 502, 503, 504];

/** 專屬連結填寫頁：免登入，以網址中的 token 讀取與提交該學員之時段意願 */
@Component({
  selector: 'lib-public-poll',
  standalone: true,
  templateUrl: './public-poll.component.html',
  styleUrl: './public-poll.component.scss',
  changeDetection: ChangeDetectionStrategy.OnPush
})
export class PublicPollComponent {
  private readonly api = inject(BalletApiService);
  private readonly route = inject(ActivatedRoute);
  private readonly destroyRef = inject(DestroyRef);

  readonly commentMaxLength = 500;

  private readonly token = toSignal(
    this.route.paramMap.pipe(map(params => params.get('token') ?? '')),
    { initialValue: this.route.snapshot.paramMap.get('token') ?? '' }
  );
  private readonly reloadTick = signal<number>(0);
  private loadedToken: string | null = null;

  readonly loadState = signal<PublicPollLoadState>('loading');
  readonly loadError = signal<string | null>(null);
  readonly poll = signal<PublicStudentPoll | null>(null);
  readonly selectedSlotIds = signal<string[]>([]);
  readonly comment = signal<string>('');
  readonly submitting = signal<boolean>(false);
  readonly submitError = signal<string | null>(null);
  readonly submitSuccess = signal<string | null>(null);

  /** 範本用：判斷時段是否為調查之正式開課時段 */
  readonly isConfirmedSlot = isConfirmedSlot;

  /** 本人已送出之時段（截止後唯讀顯示） */
  readonly myAnsweredSlots = computed<StudentPollTimeSlot[]>(() => {
    const poll = this.poll();
    if (!poll) return [];
    const mine = new Set(poll.mySlotIds);
    return poll.slots.filter(slot => mine.has(slot.id));
  });

  constructor() {
    effect(onCleanup => {
      const token = this.token();
      this.reloadTick();
      const sub = untracked(() => this.fetchPoll(token));
      onCleanup(() => sub?.unsubscribe());
    });
  }

  reload(): void {
    this.reloadTick.update(tick => tick + 1);
  }

  isSlotSelected(slotId: string): boolean {
    return this.selectedSlotIds().includes(slotId);
  }

  toggleSlot(slotId: string): void {
    const poll = this.poll();
    if (!poll || poll.status !== 'open' || this.submitting()) return;
    this.submitError.set(null);
    this.submitSuccess.set(null);
    this.selectedSlotIds.update(ids => (ids.includes(slotId) ? ids.filter(id => id !== slotId) : [...ids, slotId]));
  }

  onCommentInput(value: string): void {
    this.comment.set(value);
    this.submitSuccess.set(null);
  }

  submitVote(): void {
    const poll = this.poll();
    const token = this.token();
    if (!poll || poll.status !== 'open' || this.submitting()) return;

    this.submitSuccess.set(null);
    const slotIds = this.selectedSlotIds();
    if (slotIds.length === 0) {
      this.submitError.set('請至少勾選一個可出席時段');
      return;
    }

    this.submitError.set(null);
    this.submitting.set(true);
    this.api.submitPublicPollVote(token, { slotIds, comment: this.comment().trim() })
      .pipe(takeUntilDestroyed(this.destroyRef))
      .subscribe({
        next: updated => {
          this.submitting.set(false);
          this.applyPoll(updated);
          this.submitSuccess.set('感謝填寫，您的時段意願已登記。調查截止前可隨時回到此連結修改。');
        },
        error: err => {
          this.submitting.set(false);
          this.handleSubmitError(err);
        }
      });
  }

  private fetchPoll(token: string): Subscription | null {
    if (token !== this.loadedToken) {
      this.loadedToken = token;
      this.poll.set(null);
      this.selectedSlotIds.set([]);
      this.comment.set('');
      this.submitError.set(null);
      this.submitSuccess.set(null);
    }
    if (!token) {
      this.poll.set(null);
      this.loadState.set('not-found');
      return null;
    }
    // 已有內容時（如送出遇 409 後重新載入）保留畫面與提示，不閃回載入狀態
    const hadPoll = this.poll() !== null;
    if (!hadPoll) {
      this.loadState.set('loading');
      this.loadError.set(null);
    }
    return this.api.getPublicSchedulePoll(token).subscribe({
      next: poll => {
        this.applyPoll(poll);
        this.loadState.set('ready');
      },
      error: err => {
        if (err instanceof HttpErrorResponse && err.status === 404) {
          this.poll.set(null);
          this.loadState.set('not-found');
          return;
        }
        if (hadPoll) return;
        this.loadError.set(this.isUnreachable(err) ? OFFLINE_MESSAGE : '調查載入失敗，請稍後再試');
        this.loadState.set('error');
      }
    });
  }

  private applyPoll(poll: PublicStudentPoll): void {
    this.poll.set(poll);
    this.selectedSlotIds.set([...(poll.mySlotIds ?? [])]);
    this.comment.set(poll.myComment ?? '');
  }

  /** 失敗時保留目前勾選與留言；409 重新載入以切換為截止唯讀，404 切換為連結失效 */
  private handleSubmitError(err: unknown): void {
    if (err instanceof HttpErrorResponse) {
      if (err.status === 404) {
        this.poll.set(null);
        this.loadState.set('not-found');
        return;
      }
      if (err.status === 409) {
        this.submitError.set(SCHEDULE_POLL_CLOSED_MESSAGE);
        this.reload();
        return;
      }
      if (!this.isUnreachable(err)) {
        const detail = (err.error as { detail?: unknown } | null)?.detail;
        this.submitError.set(typeof detail === 'string' && detail ? detail : '送出失敗，請稍後再試');
        return;
      }
    }
    this.submitError.set(OFFLINE_MESSAGE);
  }

  private isUnreachable(err: unknown): boolean {
    return !(err instanceof HttpErrorResponse) || UNREACHABLE_STATUSES.includes(err.status);
  }
}
