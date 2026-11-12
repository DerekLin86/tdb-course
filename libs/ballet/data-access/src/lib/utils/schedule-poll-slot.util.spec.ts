import { getConfirmedSlotIds, isConfirmedSlot, slotsOverlap, toMinutes } from './schedule-poll-slot.util';

describe('schedule-poll-slot.util', () => {
  describe('toMinutes', () => {
    it('應解析補零與未補零之 HH:MM', () => {
      expect(toMinutes('09:00')).toBe(540);
      expect(toMinutes('9:00')).toBe(540);
      expect(toMinutes('23:59')).toBe(23 * 60 + 59);
      expect(toMinutes(' 14:30 ')).toBe(870);
    });

    it('格式不符或超出範圍時回傳 null', () => {
      expect(toMinutes('')).toBeNull();
      expect(toMinutes('9')).toBeNull();
      expect(toMinutes('24:00')).toBeNull();
      expect(toMinutes('10:60')).toBeNull();
      expect(toMinutes('ab:cd')).toBeNull();
    });
  });

  describe('slotsOverlap', () => {
    const slot = (date: string, startTime: string, endTime: string) => ({ date, startTime, endTime });

    it('同日時間交疊視為衝突（含未補零時間）', () => {
      expect(slotsOverlap(slot('2026-12-05', '9:00', '10:30'), slot('2026-12-05', '10:00', '11:00'))).toBeTrue();
      expect(slotsOverlap(slot('2026-12-05', '14:00', '15:30'), slot('2026-12-05', '14:00', '15:30'))).toBeTrue();
    });

    it('端點相接不視為衝突', () => {
      expect(slotsOverlap(slot('2026-12-05', '10:00', '11:00'), slot('2026-12-05', '11:00', '12:00'))).toBeFalse();
      expect(slotsOverlap(slot('2026-12-05', '11:00', '12:00'), slot('2026-12-05', '10:00', '11:00'))).toBeFalse();
    });

    it('不同日期不視為衝突', () => {
      expect(slotsOverlap(slot('2026-12-05', '10:00', '11:00'), slot('2026-12-06', '10:00', '11:00'))).toBeFalse();
    });

    it('忽略場地：不同教室同時段仍為衝突', () => {
      const a = { date: '2026-12-05', startTime: '10:00', endTime: '11:00', venueName: 'A 廳' };
      const b = { date: '2026-12-05', startTime: '10:30', endTime: '11:30', venueName: 'B 廳' };
      expect(slotsOverlap(a, b)).toBeTrue();
    });

    it('時間格式無效時不視為衝突', () => {
      expect(slotsOverlap(slot('2026-12-05', '', '11:00'), slot('2026-12-05', '10:00', '11:00'))).toBeFalse();
    });
  });

  describe('getConfirmedSlotIds / isConfirmedSlot', () => {
    it('多筆 selectedSlotIds 依原順序去重回傳', () => {
      const poll = { selectedSlotIds: ['s-2', 's-1', 's-2', ''], selectedSlotId: 's-2' };
      expect(getConfirmedSlotIds(poll)).toEqual(['s-2', 's-1']);
      expect(isConfirmedSlot(poll, 's-1')).toBeTrue();
      expect(isConfirmedSlot(poll, 's-3')).toBeFalse();
    });

    it('selectedSlotIds 為空陣列且無舊欄位時代表未選定任何時段', () => {
      expect(getConfirmedSlotIds({ selectedSlotIds: [], selectedSlotId: null })).toEqual([]);
    });

    it('selectedSlotIds 為空陣列時視為權威值，不回退舊欄位 selectedSlotId', () => {
      expect(getConfirmedSlotIds({ selectedSlotIds: [], selectedSlotId: 's-legacy' })).toEqual([]);
      expect(getConfirmedSlotIds({ selectedSlotIds: [''], selectedSlotId: 's-legacy' })).toEqual([]);
      expect(isConfirmedSlot({ selectedSlotIds: [], selectedSlotId: 's-legacy' }, 's-legacy')).toBeFalse();
    });

    it('舊資料僅有 selectedSlotId 時回退為單筆清單', () => {
      expect(getConfirmedSlotIds({ selectedSlotId: 's-legacy' })).toEqual(['s-legacy']);
      expect(getConfirmedSlotIds({ selectedSlotIds: undefined, selectedSlotId: 's-legacy' })).toEqual(['s-legacy']);
      expect(getConfirmedSlotIds({ selectedSlotIds: null, selectedSlotId: 's-legacy' })).toEqual(['s-legacy']);
      expect(isConfirmedSlot({ selectedSlotId: 's-legacy' }, 's-legacy')).toBeTrue();
    });

    it('無調查或無任何確認欄位時回傳空陣列', () => {
      expect(getConfirmedSlotIds(null)).toEqual([]);
      expect(getConfirmedSlotIds(undefined)).toEqual([]);
      expect(getConfirmedSlotIds({})).toEqual([]);
      expect(isConfirmedSlot(null, 's-1')).toBeFalse();
    });
  });
});
