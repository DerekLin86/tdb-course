import { ComponentFixture, TestBed } from '@angular/core/testing';
import { HttpErrorResponse } from '@angular/common/http';
import { ActivatedRoute, convertToParamMap } from '@angular/router';
import { of, throwError, Subject } from 'rxjs';
import { BalletApiService, PublicStudentPoll } from '@libs/ballet/data-access';
import { PublicPollComponent } from './public-poll.component';

const TOKEN = 'tok-stu-1';

function publicPoll(patch: Partial<PublicStudentPoll> = {}): PublicStudentPoll {
  return {
    id: 'poll-1', courseId: 'course-1', courseTitle: '成人優雅芭蕾美姿體雕班', title: '冬季新班時段調查',
    description: '請勾選方便出席的時段', startDate: '2026-12-01', endDate: '2026-12-31', minThreshold: 2,
    status: 'open', selectedSlotIds: [], selectedSlotId: null, totalVoters: 3,
    mySlotIds: [], hasResponded: false, myComment: '', studentName: '陳秀琴', totalRemainingCount: 7,
    slots: [
      { id: 'slot-1', pollId: 'poll-1', date: '2026-12-05', dayOfWeek: '週六', startTime: '14:00', endTime: '15:30',
        venueName: 'A 廳', voteCount: 3, meetsThreshold: true },
      { id: 'slot-2', pollId: 'poll-1', date: '2026-12-06', dayOfWeek: '週日', startTime: '10:30', endTime: '12:00',
        venueName: 'A 廳', voteCount: 1, meetsThreshold: false }
    ],
    ...patch
  };
}

function httpError(status: number, detail?: string): HttpErrorResponse {
  return new HttpErrorResponse({ status, statusText: 'Error', error: detail ? { detail } : null });
}

describe('PublicPollComponent', () => {
  let fixture: ComponentFixture<PublicPollComponent>;
  let component: PublicPollComponent;
  let api: jasmine.SpyObj<BalletApiService>;

  function create(): HTMLElement {
    fixture = TestBed.createComponent(PublicPollComponent);
    component = fixture.componentInstance;
    fixture.detectChanges();
    fixture.detectChanges();
    return fixture.nativeElement as HTMLElement;
  }

  function slotCards(el: HTMLElement): HTMLButtonElement[] {
    return Array.from(el.querySelectorAll<HTMLButtonElement>('.slot-card'));
  }

  beforeEach(async () => {
    api = jasmine.createSpyObj<BalletApiService>('BalletApiService', ['getPublicSchedulePoll', 'submitPublicPollVote']);
    api.getPublicSchedulePoll.and.callFake(() => of(publicPoll()));
    const params = convertToParamMap({ token: TOKEN });
    await TestBed.configureTestingModule({
      imports: [PublicPollComponent],
      providers: [
        { provide: BalletApiService, useValue: api },
        { provide: ActivatedRoute, useValue: { paramMap: of(params), snapshot: { paramMap: params } } }
      ]
    }).compileComponents();
  });

  it('未登入以連結 token 載入，顯示學員姓名、調查內容與各時段彙總人數，不含其他投票者身分', () => {
    const leaked = { ...publicPoll() } as PublicStudentPoll & { slots: Array<Record<string, unknown>> };
    leaked.slots = leaked.slots.map(slot => ({ ...slot, voterNames: ['王美玲', '林秋月'] }));
    api.getPublicSchedulePoll.and.returnValue(of(leaked as unknown as PublicStudentPoll));
    const el = create();

    expect(api.getPublicSchedulePoll).toHaveBeenCalledOnceWith(TOKEN);
    expect(el.querySelector('.student-greeting')?.textContent).toContain('陳秀琴');
    expect(el.querySelector('.course-title')?.textContent).toContain('成人優雅芭蕾美姿體雕班');
    expect(el.querySelector('.poll-name')?.textContent).toContain('冬季新班時段調查');
    expect(el.querySelector('.poll-desc')?.textContent).toContain('請勾選方便出席的時段');
    const cards = slotCards(el);
    expect(cards.length).toBe(2);
    expect(cards[0].textContent).toContain('目前 3 人便利出席');
    expect(cards[1].textContent).toContain('目前 1 人便利出席');
    expect(el.textContent).not.toContain('王美玲');
    expect(el.textContent).not.toContain('林秋月');
  });

  it('標頭顯示剩餘可用課堂堂數', () => {
    const el = create();

    const line = el.querySelector('.public-poll-header .remaining-classes');
    expect(line?.textContent?.replace(/\s+/g, ' ').trim()).toBe('剩餘可用課堂 7 堂');
    expect(line?.querySelector('.remaining-count')?.textContent?.trim()).toBe('7');
  });

  it('剩餘堂數為 0 時該行仍顯示 0 堂', () => {
    api.getPublicSchedulePoll.and.returnValue(of(publicPoll({ totalRemainingCount: 0 })));
    const el = create();

    expect(el.querySelector('.remaining-classes')).not.toBeNull();
    expect(el.querySelector('.remaining-count')?.textContent?.trim()).toBe('0');
    expect(el.querySelector('.remaining-classes')?.textContent?.replace(/\s+/g, ' ').trim()).toBe('剩餘可用課堂 0 堂');
  });

  it('勾選時段與留言後送出，僅傳 slotIds 與 comment；之後可重新送出覆蓋', () => {
    api.submitPublicPollVote.and.callFake((_token, payload) =>
      of(publicPoll({ mySlotIds: payload.slotIds, hasResponded: true, myComment: payload.comment ?? '' }))
    );
    const el = create();

    slotCards(el)[0].click();
    const textarea = el.querySelector<HTMLTextAreaElement>('#publicPollComment') as HTMLTextAreaElement;
    expect(textarea.getAttribute('maxlength')).toBe('500');
    textarea.value = '  平日晚上較方便  ';
    textarea.dispatchEvent(new Event('input'));
    fixture.detectChanges();
    expect(el.querySelector('.selection-count')?.textContent).toContain('1');

    el.querySelector<HTMLButtonElement>('.primary-submit-btn')?.click();
    fixture.detectChanges();

    expect(api.submitPublicPollVote).toHaveBeenCalledOnceWith(TOKEN, { slotIds: ['slot-1'], comment: '平日晚上較方便' });
    expect(el.querySelector('.submit-success[role="status"]')?.textContent).toContain('已登記');
    expect(slotCards(el)[0].getAttribute('aria-pressed')).toBe('true');
    expect(el.querySelector('.primary-submit-btn')?.textContent).toContain('更新時段登記');

    slotCards(el)[0].click();
    slotCards(el)[1].click();
    fixture.detectChanges();
    el.querySelector<HTMLButtonElement>('.primary-submit-btn')?.click();
    fixture.detectChanges();

    expect(api.submitPublicPollVote.calls.mostRecent().args).toEqual([TOKEN, { slotIds: ['slot-2'], comment: '平日晚上較方便' }]);
    expect(component.poll()?.mySlotIds).toEqual(['slot-2']);
  });

  it('送出投票後以回應中的剩餘堂數更新顯示', () => {
    api.submitPublicPollVote.and.callFake((_token, payload) =>
      of(publicPoll({ mySlotIds: payload.slotIds, hasResponded: true, totalRemainingCount: 6 }))
    );
    const el = create();
    expect(el.querySelector('.remaining-count')?.textContent?.trim()).toBe('7');

    slotCards(el)[0].click();
    fixture.detectChanges();
    el.querySelector<HTMLButtonElement>('.primary-submit-btn')?.click();
    fixture.detectChanges();

    expect(api.submitPublicPollVote).toHaveBeenCalledTimes(1);
    expect(el.querySelector('.remaining-count')?.textContent?.trim()).toBe('6');
  });

  it('已作答之開放中調查以 mySlotIds 與 myComment 預填', () => {
    api.getPublicSchedulePoll.and.returnValue(of(publicPoll({ mySlotIds: ['slot-2'], hasResponded: true, myComment: '週日可' })));
    const el = create();

    expect(component.isSlotSelected('slot-2')).toBeTrue();
    expect(component.isSlotSelected('slot-1')).toBeFalse();
    expect((el.querySelector('#publicPollComment') as HTMLTextAreaElement).value).toBe('週日可');
  });

  it('未勾選任何時段送出時以 role="alert" 顯示錯誤且不呼叫 API', () => {
    const el = create();

    el.querySelector<HTMLButtonElement>('.primary-submit-btn')?.click();
    fixture.detectChanges();

    expect(api.submitPublicPollVote).not.toHaveBeenCalled();
    expect(el.querySelector('.submit-error[role="alert"]')?.textContent).toContain('請至少勾選一個可出席時段');
  });

  it('無效 token（404）顯示連結失效卡片，不顯示任何調查內容', () => {
    api.getPublicSchedulePoll.and.returnValue(throwError(() => httpError(404, '找不到此意願調查連結，可能連結無效或調查已刪除')));
    const el = create();

    expect(el.querySelector('.link-invalid-card')?.textContent).toContain('找不到此意願調查連結，可能連結無效或調查已刪除');
    expect(el.querySelector('.slot-selection-panel')).toBeNull();
    expect(el.querySelector('.public-poll-header')).toBeNull();
    expect(el.querySelector('.remaining-classes')).toBeNull();
    expect(el.querySelector('.reload-btn')).toBeNull();
  });

  it('無法連線時顯示連線錯誤與「重新載入」，不以任何預設資料替代；重新載入成功後顯示調查', () => {
    api.getPublicSchedulePoll.and.returnValue(throwError(() => httpError(0)));
    const el = create();

    expect(el.querySelector('.load-error-card[role="alert"]')?.textContent).toContain('目前無法連線至伺服器，請稍後再試');
    expect(el.querySelector('.slot-card')).toBeNull();
    expect(component.poll()).toBeNull();

    api.getPublicSchedulePoll.and.returnValue(of(publicPoll()));
    el.querySelector<HTMLButtonElement>('.reload-btn')?.click();
    fixture.detectChanges();
    fixture.detectChanges();

    expect(api.getPublicSchedulePoll).toHaveBeenCalledTimes(2);
    expect(el.querySelector('.load-error-card')).toBeNull();
    expect(slotCards(el).length).toBe(2);
  });

  it('伺服器錯誤（500）顯示載入失敗訊息，不以任何預設資料替代', () => {
    api.getPublicSchedulePoll.and.returnValue(throwError(() => httpError(500)));
    const el = create();

    expect(el.querySelector('.load-error-card[role="alert"]')?.textContent).toContain('調查載入失敗，請稍後再試');
    expect(el.textContent).not.toContain('目前無法連線至伺服器');
    expect(el.querySelector('.slot-card')).toBeNull();
    expect(el.querySelector('.remaining-classes')).toBeNull();
    expect(component.poll()).toBeNull();
  });

  it('已結案為唯讀：顯示「已截止」、本人作答、留言與確認時段，無送出列與留言輸入框', () => {
    api.getPublicSchedulePoll.and.returnValue(of(publicPoll({
      status: 'closed', selectedSlotIds: ['slot-1'], selectedSlotId: 'slot-1',
      mySlotIds: ['slot-2'], hasResponded: true, myComment: '週日可'
    })));
    const el = create();

    expect(el.querySelector('.closed-notice')?.textContent).toContain('已截止');
    expect(el.querySelector('.my-answer-box')?.textContent).toContain('2026-12-06');
    expect(el.querySelector('.my-comment-box')?.textContent).toContain('週日可');
    expect(el.querySelector('.submit-action-bar')).toBeNull();
    expect(el.querySelector('#publicPollComment')).toBeNull();
    expect(el.querySelector('.comment-field')).toBeNull();
    const cards = slotCards(el);
    expect(cards.every(card => card.disabled)).toBeTrue();
    expect(cards[0].classList.contains('confirmed')).toBeTrue();
    expect(cards[0].querySelector('.official-slot-tag')?.textContent).toContain('正式開課時段');
    expect(cards[1].querySelector('.official-slot-tag')).toBeNull();

    component.toggleSlot('slot-1');
    component.submitVote();
    expect(component.isSlotSelected('slot-1')).toBeFalse();
    expect(api.submitPublicPollVote).not.toHaveBeenCalled();
  });

  it('已結案且未作答、無留言、無說明、無課程名稱時，對應區塊不渲染（不留空容器）', () => {
    api.getPublicSchedulePoll.and.returnValue(of(publicPoll({
      status: 'closed', mySlotIds: [], hasResponded: false, myComment: '', description: '', courseTitle: null
    })));
    const el = create();

    expect(el.querySelector('.my-answer-empty')?.textContent).toContain('未作答');
    expect(el.querySelector('.my-answer-chips')).toBeNull();
    expect(el.querySelector('.my-comment-box')).toBeNull();
    expect(el.querySelector('.poll-desc')).toBeNull();
    expect(el.querySelector('.course-title')).toBeNull();
  });

  it('沒有候選時段時不渲染空的時段清單容器', () => {
    api.getPublicSchedulePoll.and.returnValue(of(publicPoll({ slots: [] })));
    const el = create();

    expect(el.querySelector('.slot-cards-grid')).toBeNull();
    expect(el.querySelector('.no-slots-hint')).not.toBeNull();
  });

  it('送出遇 409 以 role="alert" 顯示已截止並重新載入，切換為結案唯讀', () => {
    api.submitPublicPollVote.and.returnValue(throwError(() => httpError(409, '此調查已截止，無法再進行投票')));
    const el = create();
    slotCards(el)[0].click();
    fixture.detectChanges();

    api.getPublicSchedulePoll.and.returnValue(of(publicPoll({ status: 'closed' })));
    el.querySelector<HTMLButtonElement>('.primary-submit-btn')?.click();
    fixture.detectChanges();
    fixture.detectChanges();

    expect(api.getPublicSchedulePoll).toHaveBeenCalledTimes(2);
    expect(el.querySelector('.submit-error[role="alert"]')?.textContent).toContain('此調查已截止，無法再修改');
    expect(component.poll()?.status).toBe('closed');
    expect(el.querySelector('.submit-action-bar')).toBeNull();
    expect(el.querySelector('.closed-notice')).not.toBeNull();
  });

  it('送出遇 404 切換為連結失效頁', () => {
    api.submitPublicPollVote.and.returnValue(throwError(() => httpError(404)));
    const el = create();
    slotCards(el)[0].click();
    fixture.detectChanges();

    el.querySelector<HTMLButtonElement>('.primary-submit-btn')?.click();
    fixture.detectChanges();

    expect(el.querySelector('.link-invalid-card')).not.toBeNull();
    expect(el.querySelector('.slot-selection-panel')).toBeNull();
    expect(el.querySelector('.remaining-classes')).toBeNull();
  });

  it('送出遇其他錯誤（500）以 role="alert" 顯示錯誤，並保留目前勾選與留言', () => {
    api.submitPublicPollVote.and.returnValue(throwError(() => httpError(500)));
    const el = create();
    slotCards(el)[1].click();
    component.onCommentInput('先保留');
    fixture.detectChanges();

    el.querySelector<HTMLButtonElement>('.primary-submit-btn')?.click();
    fixture.detectChanges();

    expect(el.querySelector('.submit-error[role="alert"]')?.textContent).toContain('送出失敗，請稍後再試');
    expect(component.selectedSlotIds()).toEqual(['slot-2']);
    expect(component.comment()).toBe('先保留');
    expect(component.poll()?.hasResponded).toBeFalse();
    expect((el.querySelector('.primary-submit-btn') as HTMLButtonElement).disabled).toBeFalse();
  });

  it('送出中停用送出按鈕且不重複送出', () => {
    const pending = new Subject<PublicStudentPoll>();
    api.submitPublicPollVote.and.returnValue(pending.asObservable());
    const el = create();
    slotCards(el)[0].click();
    fixture.detectChanges();

    const button = el.querySelector('.primary-submit-btn') as HTMLButtonElement;
    button.click();
    fixture.detectChanges();
    expect(button.disabled).toBeTrue();
    expect(button.textContent).toContain('送出中');
    component.submitVote();
    expect(api.submitPublicPollVote).toHaveBeenCalledTimes(1);

    pending.next(publicPoll({ mySlotIds: ['slot-1'], hasResponded: true }));
    pending.complete();
    fixture.detectChanges();
    expect(button.disabled).toBeFalse();
  });

  it('元件銷毀時取消進行中的載入訂閱', () => {
    const pending = new Subject<PublicStudentPoll>();
    api.getPublicSchedulePoll.and.returnValue(pending.asObservable());
    create();
    expect(pending.observed).toBeTrue();

    fixture.destroy();
    expect(pending.observed).toBeFalse();
  });
});
