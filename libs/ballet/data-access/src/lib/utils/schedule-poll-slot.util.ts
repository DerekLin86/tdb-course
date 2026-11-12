import { PollConfirmedSlotSource, PollSlotTimeRange } from '../types/schedule-poll.type';

const HHMM_PATTERN = /^(\d{1,2}):(\d{2})$/;

/**
 * 取得調查之正式開課時段 ID 清單（依原順序去重）。
 * selectedSlotIds 為陣列時（含空陣列）即為權威值，與後端 get_selected_slot_ids 一致（空陣列代表未選定）；
 * 僅當 selectedSlotIds 為 null/undefined 之舊資料時回退為 [selectedSlotId]。
 */
export function getConfirmedSlotIds(poll: PollConfirmedSlotSource | null | undefined): string[] {
  if (!poll) return [];
  if (Array.isArray(poll.selectedSlotIds)) {
    return Array.from(new Set(poll.selectedSlotIds.filter(id => typeof id === 'string' && id.length > 0)));
  }
  return poll.selectedSlotId ? [poll.selectedSlotId] : [];
}

/** 判斷時段是否為調查之正式開課時段（含舊資料 selectedSlotId 回退） */
export function isConfirmedSlot(poll: PollConfirmedSlotSource | null | undefined, slotId: string): boolean {
  return getConfirmedSlotIds(poll).includes(slotId);
}

/** 將 "HH:MM"（允許未補零，如 "9:00"）轉為當日分鐘數；格式不符回傳 null */
export function toMinutes(hhmm: string): number | null {
  const match = HHMM_PATTERN.exec((hhmm ?? '').trim());
  if (!match) return null;
  const hours = Number(match[1]);
  const minutes = Number(match[2]);
  if (hours > 23 || minutes > 59) return null;
  return hours * 60 + minutes;
}

/**
 * 兩時段是否衝突：同日且 startA < endB 且 startB < endA。
 * 不考慮場地；端點相接（如 10:00-11:00 與 11:00-12:00）不視為衝突。
 */
export function slotsOverlap(a: PollSlotTimeRange, b: PollSlotTimeRange): boolean {
  if (!a.date || !b.date || a.date !== b.date) return false;
  const startA = toMinutes(a.startTime);
  const endA = toMinutes(a.endTime);
  const startB = toMinutes(b.startTime);
  const endB = toMinutes(b.endTime);
  if (startA === null || endA === null || startB === null || endB === null) return false;
  return startA < endB && startB < endA;
}
