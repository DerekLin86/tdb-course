import { ComponentFixture, TestBed } from '@angular/core/testing';
import { PollStudentLinkItem, PollStudentLinksResponse, PollTimeSlot } from '@libs/ballet/data-access';
import { StudentLinksCardComponent } from './student-links-card.component';

const SLOTS: PollTimeSlot[] = [
  { id: 'slot-1', pollId: 'poll-1', date: '2026-12-05', dayOfWeek: '週六', startTime: '14:00', endTime: '15:30',
    venueName: 'A 廳', voteCount: 1, voterNames: ['陳秀琴'], voterStudentIds: ['stu-1'], meetsThreshold: false },
  { id: 'slot-2', pollId: 'poll-1', date: '2026-12-06', dayOfWeek: '週日', startTime: '10:30', endTime: '12:00',
    venueName: 'A 廳', voteCount: 1, voterNames: ['陳秀琴'], voterStudentIds: ['stu-1'], meetsThreshold: false }
];

function item(patch: Partial<PollStudentLinkItem>): PollStudentLinkItem {
  return {
    studentId: 'stu-1', studentName: '陳秀琴', phone: null, token: 'tok-1', hasResponded: false,
    selectedSlotIds: [], comment: '', votedAt: null, ...patch
  };
}

function links(items: PollStudentLinkItem[]): PollStudentLinksResponse {
  return {
    pollId: 'poll-1', courseId: 'course-1', totalStudents: items.length,
    respondedCount: items.filter(i => i.hasResponded).length, items
  };
}

describe('StudentLinksCardComponent', () => {
  let fixture: ComponentFixture<StudentLinksCardComponent>;
  let component: StudentLinksCardComponent;

  function render(data: PollStudentLinksResponse | null, extra: Record<string, unknown> = {}): HTMLElement {
    fixture.componentRef.setInput('links', data);
    fixture.componentRef.setInput('slots', SLOTS);
    Object.entries(extra).forEach(([name, value]) => fixture.componentRef.setInput(name, value));
    fixture.detectChanges();
    return fixture.nativeElement as HTMLElement;
  }

  beforeEach(async () => {
    await TestBed.configureTestingModule({ imports: [StudentLinksCardComponent] }).compileComponents();
    fixture = TestBed.createComponent(StudentLinksCardComponent);
    component = fixture.componentInstance;
  });

  it('顯示每位學員之專屬連結、電話與回覆狀態', () => {
    const el = render(links([
      item({ hasResponded: true, selectedSlotIds: ['slot-1'] }),
      item({ studentId: 'stu-2', studentName: '王美玲', phone: '0912000222', token: 'tok-2' })
    ]));

    const rows = el.querySelectorAll('.student-link-row');
    expect(rows.length).toBe(2);
    expect(rows[0].querySelector('.student-name')?.textContent).toContain('陳秀琴');
    expect(rows[0].querySelector('.response-status-tag')?.textContent).toContain('已回覆');
    expect(rows[0].querySelector('.student-phone')).toBeNull();
    expect(rows[0].querySelector('.student-link-url')?.textContent).toBe(`${window.location.origin}/poll/tok-1`);
    expect(rows[1].querySelector('.response-status-tag')?.textContent).toContain('未回覆');
    expect(rows[1].querySelector('.student-phone')?.textContent).toContain('0912000222');
    expect(rows[1].querySelector('.student-link-url')?.textContent).toBe(`${window.location.origin}/poll/tok-2`);
    expect(el.querySelector('.links-count-chip')?.textContent).toContain('已回覆 1 / 2 位');
  });

  it('點擊「複製連結」將該學員之連結寫入剪貼簿並顯示「已複製」', async () => {
    const writeText = spyOn(navigator.clipboard, 'writeText').and.returnValue(Promise.resolve());
    const el = render(links([item({}), item({ studentId: 'stu-2', studentName: '王美玲', token: 'tok-2' })]));

    const buttons = el.querySelectorAll<HTMLButtonElement>('.copy-link-btn');
    expect(buttons[1].getAttribute('aria-label')).toBe('複製 王美玲 的專屬連結');
    buttons[1].click();
    // 等待剪貼簿 Promise 之後續處理完成
    await new Promise<void>(resolve => setTimeout(resolve));
    fixture.detectChanges();

    expect(writeText).toHaveBeenCalledOnceWith(`${window.location.origin}/poll/tok-2`);
    expect(component.copiedStudentId()).toBe('stu-2');
    expect(buttons[1].textContent).toContain('已複製');
    expect(buttons[0].textContent).toContain('複製連結');
    expect(el.querySelector('[role="alert"]')).toBeNull();
  });

  it('剪貼簿寫入失敗時以 role="alert" 顯示錯誤，不呼叫 window.alert', async () => {
    spyOn(navigator.clipboard, 'writeText').and.returnValue(Promise.reject(new Error('denied')));
    const alertSpy = spyOn(window, 'alert');
    const el = render(links([item({})]));

    await component.copyStudentLink(component.rows()[0].item);
    fixture.detectChanges();

    expect(el.querySelector('.copy-error[role="alert"]')?.textContent).toContain('無法自動複製 陳秀琴 的連結');
    expect(component.copiedStudentId()).toBeNull();
    expect(alertSpy).not.toHaveBeenCalled();
  });

  it('瀏覽器不提供剪貼簿 API 時以 role="alert" 顯示錯誤', async () => {
    spyOnProperty(navigator, 'clipboard', 'get').and.returnValue(undefined as unknown as Clipboard);
    const el = render(links([item({})]));

    await component.copyStudentLink(component.rows()[0].item);
    fixture.detectChanges();

    expect(el.querySelector('.copy-error[role="alert"]')?.textContent).toContain('無法自動複製 陳秀琴 的連結');
    expect(component.copiedStudentId()).toBeNull();
  });

  it('切換至其他調查之連結時清除「已複製」與複製錯誤；同一調查重新載入時保留', async () => {
    const writeText = spyOn(navigator.clipboard, 'writeText').and.returnValue(Promise.resolve());
    let el = render(links([item({})]));
    await component.copyStudentLink(component.rows()[0].item);
    fixture.detectChanges();
    expect(el.querySelector('.copy-link-btn')?.textContent).toContain('已複製');

    el = render(links([item({ hasResponded: true, selectedSlotIds: ['slot-1'] })]));
    expect(el.querySelector('.copy-link-btn')?.textContent).toContain('已複製');

    el = render({ ...links([item({ token: 'tok-b' })]), pollId: 'poll-2' });
    expect(component.copiedStudentId()).toBeNull();
    expect(el.querySelector('.copy-link-btn')?.textContent).toContain('複製連結');

    writeText.and.returnValue(Promise.reject(new Error('denied')));
    await component.copyStudentLink(component.rows()[0].item);
    fixture.detectChanges();
    expect(el.querySelector('.copy-error[role="alert"]')).not.toBeNull();

    el = render(links([item({})]));
    expect(component.copyError()).toBeNull();
    expect(el.querySelector('.copy-error')).toBeNull();
  });

  it('已回覆學員顯示所選時段（依候選時段順序）與留言', () => {
    const el = render(links([
      item({ hasResponded: true, selectedSlotIds: ['slot-2', 'slot-1'], comment: '週末皆可' })
    ]));

    const detail = el.querySelector('.student-response-detail');
    expect(detail).not.toBeNull();
    const chips = Array.from(detail?.querySelectorAll('.response-slot-chip') ?? []).map(c => c.textContent ?? '');
    expect(chips.length).toBe(2);
    expect(chips[0]).toContain('2026-12-05');
    expect(chips[1]).toContain('2026-12-06');
    expect(detail?.querySelector('.response-comment-text')?.textContent).toContain('週末皆可');
  });

  it('已回覆但無留言時不渲染留言區塊；所選時段無法對應且無留言時不渲染回覆容器', () => {
    const el = render(links([
      item({ hasResponded: true, selectedSlotIds: ['slot-1'], comment: '' }),
      item({ studentId: 'stu-2', studentName: '王美玲', token: 'tok-2', hasResponded: true, selectedSlotIds: ['slot-gone'], comment: '' })
    ]));

    const rows = el.querySelectorAll('.student-link-row');
    expect(rows[0].querySelector('.response-slots')).not.toBeNull();
    expect(rows[0].querySelector('.response-comment')).toBeNull();
    expect(rows[1].querySelector('.student-response-detail')).toBeNull();
  });

  it('全部學員皆未回覆時不留任何回覆容器', () => {
    const el = render(links([
      item({}),
      item({ studentId: 'stu-2', studentName: '王美玲', token: 'tok-2' })
    ]));

    expect(el.querySelectorAll('.student-link-row').length).toBe(2);
    expect(el.querySelectorAll('.student-response-detail').length).toBe(0);
    expect(el.querySelector('.response-slots')).toBeNull();
    expect(el.querySelector('.response-comment')).toBeNull();
  });

  it('無學員連結時不渲染空清單容器，改顯示空狀態文字；links 為 null 亦同', () => {
    let el = render(links([]));
    expect(el.querySelector('.student-links-list')).toBeNull();
    expect(el.querySelector('.links-count-chip')).toBeNull();
    expect(el.querySelector('.links-empty-hint')?.textContent).toContain('此調查沒有學員專屬連結');

    el = render(null);
    expect(el.querySelector('.student-links-list')).toBeNull();
    expect(el.querySelector('.links-empty-hint')).not.toBeNull();
  });

  it('載入中且尚無資料時顯示載入提示；載入錯誤時以 role="alert" 顯示且不渲染清單', () => {
    let el = render(null, { loading: true });
    expect(el.querySelector('.links-hint[role="status"]')?.textContent).toContain('載入中');
    expect(el.querySelector('.links-empty-hint')).toBeNull();

    el = render(null, { loading: false, error: '學員專屬連結載入失敗，請稍後再試' });
    expect(el.querySelector('.load-error[role="alert"]')?.textContent).toContain('學員專屬連結載入失敗，請稍後再試');
    expect(el.querySelector('.student-links-list')).toBeNull();
    expect(el.querySelector('.links-empty-hint')).toBeNull();
  });

  it('清單切換鈕預設收合，點擊後 aria-expanded 轉為 true，學員列始終保留於 DOM', () => {
    const el = render(links([
      item({}),
      item({ studentId: 'stu-2', studentName: '王美玲', token: 'tok-2' })
    ]));

    const toggle = el.querySelector<HTMLButtonElement>('.links-header .collapse-toggle')!;
    const list = el.querySelector<HTMLElement>('.student-links-list')!;
    expect(toggle.type).toBe('button');
    expect(toggle.textContent).toContain('學員連結（2 位）');
    expect(toggle.getAttribute('aria-expanded')).toBe('false');
    expect(list.id).toBe('studentLinksList');
    expect(toggle.getAttribute('aria-controls')).toBe(list.id);
    expect(list.classList.contains('is-collapsed')).toBeTrue();
    expect(list.querySelectorAll('.student-link-row').length).toBe(2);

    toggle.click();
    fixture.detectChanges();
    expect(toggle.getAttribute('aria-expanded')).toBe('true');
    expect(list.classList.contains('is-collapsed')).toBeFalse();
    expect(list.querySelectorAll('.student-link-row').length).toBe(2);
  });

  it('無清單可顯示時不渲染切換鈕與空清單容器，提示與錯誤訊息仍顯示', () => {
    const expectNoCollapsible = (el: HTMLElement, context: string): void => {
      expect(el.querySelector('.collapse-toggle')).withContext(context).toBeNull();
      expect(el.querySelector('.student-links-list')).withContext(context).toBeNull();
      expect(el.querySelector('#studentLinksList')).withContext(context).toBeNull();
    };

    let el = render(links([]));
    expectNoCollapsible(el, '空清單');
    expect(el.querySelector('.links-empty-hint')).not.toBeNull();

    el = render(null);
    expectNoCollapsible(el, 'links 為 null');
    expect(el.querySelector('.links-empty-hint')).not.toBeNull();

    el = render(null, { loading: true });
    expectNoCollapsible(el, '載入中');
    expect(el.querySelector('.links-hint[role="status"]')).not.toBeNull();

    el = render(null, { loading: false, error: '學員專屬連結載入失敗，請稍後再試' });
    expectNoCollapsible(el, '載入錯誤');
    expect(el.querySelector('.load-error[role="alert"]')).not.toBeNull();

    el = render(links([item({})]), { error: '學員專屬連結載入失敗，請稍後再試' });
    expectNoCollapsible(el, '載入錯誤且保有先前資料');
    expect(el.querySelector('.load-error[role="alert"]')).not.toBeNull();
  });
});
