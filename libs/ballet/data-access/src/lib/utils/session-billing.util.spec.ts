import { AttendanceRecord, AttendanceStatus, ClassSession } from '../types/attendance.type';
import { TicketPack } from '../types/student.type';
import { hasSessionEnded, isAttendanceRemovable, packUnitPrice, sessionRevenue } from './session-billing.util';

describe('session-billing.util', () => {
  const session: ClassSession = {
    id: 'session-a', courseId: 'course-a', date: '2026-10-03', dayOfWeek: '週六', startTime: '14:00', endTime: '15:30',
    venueName: '測試教室', venueCost: 1000, feePerStudent: 600, maxCapacity: 10, minThreshold: 4, status: 'scheduled'
  };
  const end = Date.UTC(2026, 9, 3, 7, 30); // 15:30 UTC+8
  const record = (status: AttendanceStatus, extra: Partial<AttendanceRecord> = {}): AttendanceRecord => ({
    id: 'att-a', sessionId: 'session-a', studentId: 'stu-a', studentName: '測試學員甲', status,
    deductedCount: ['attended', 'leave_late', 'absent'].includes(status) ? 1 : 0, ...extra
  });
  const pack = (id: string, extra: Partial<TicketPack> = {}): TicketPack => ({
    id, studentId: 'stu-a', type: '10_class', totalCount: 10, remainingCount: 5, purchaseDate: '2026-09-01',
    expiryDate: '2026-12-31', status: 'active', pricePaid: 5000, ...extra
  });
  const revenue = (roster: AttendanceRecord[], packs: TicketPack[] = [], now = end - 1, target = session): number =>
    sessionRevenue(target, roster, { packs, now });

  describe('hasSessionEnded', () => {
    it('以 UTC+8 之下課時間為界，下課當下即為已結束', () => {
      expect(hasSessionEnded(session, end - 60_000)).toBeFalse();
      expect(hasSessionEnded(session, end - 1)).toBeFalse();
      expect(hasSessionEnded(session, end)).toBeTrue();
    });

    it('閏年之 2 月 29 日為有效日期', () => {
      expect(hasSessionEnded({ ...session, date: '2028-02-29' }, Date.UTC(2028, 1, 29, 7, 30))).toBeTrue();
    });

    it('狀態為 completed 時不論時間皆為已結束', () => {
      expect(hasSessionEnded({ ...session, status: 'completed' }, 0)).toBeTrue();
    });

    it('日期或時間未補零、格式不符或不存在時視為未結束', () => {
      const invalidValues = [
        { endTime: '' }, { endTime: '9:00' }, { endTime: '15:30 ' }, { endTime: '15:30:00' }, { endTime: '24:00' }, { endTime: '15:60' },
        { date: '' }, { date: '2026/10/03' }, { date: '2026-1-03' }, { date: '2026-10-03 ' }, { date: '2026-13-01' },
        { date: '2026-02-30' }, { date: '2026-02-29' }
      ];
      for (const invalid of invalidValues) {
        expect(hasSessionEnded({ ...session, ...invalid }, Number.MAX_SAFE_INTEGER)).withContext(JSON.stringify(invalid)).toBeFalse();
      }
    });
  });

  it('isAttendanceRemovable 僅於未扣堂之待簽到與提前請假為 true', () => {
    const statuses: AttendanceStatus[] = ['registered', 'leave_advance', 'attended', 'leave_late', 'absent'];
    expect(statuses.filter(status => isAttendanceRemovable(record(status, { deductedCount: 0 })))).toEqual(['registered', 'leave_advance']);
    expect(statuses.filter(status => isAttendanceRemovable(record(status, { deductedCount: 1 })))).toEqual([]);
  });

  describe('packUnitPrice', () => {
    it('為實付金額除以總堂數；免費票卡為 0', () => {
      expect(packUnitPrice(pack('p'))).toBe(500);
      expect(packUnitPrice(pack('p', { pricePaid: 0 }))).toBe(0);
    });

    it('無票卡、無實付金額或總堂數不為正時為 null', () => {
      expect(packUnitPrice(undefined)).toBeNull();
      expect(packUnitPrice(pack('p', { pricePaid: undefined }))).toBeNull();
      expect(packUnitPrice(pack('p', { totalCount: 0 }))).toBeNull();
    });
  });

  describe('sessionRevenue', () => {
    it('出席、逾期請假與缺席一律計費，提前請假不計費，待簽到僅於結束前計費', () => {
      const roster = (['attended', 'leave_late', 'absent', 'leave_advance', 'registered'] as const).map(status => record(status));
      expect(revenue(roster, [], end - 1)).toBe(2400);
      expect(revenue(roster, [], end)).toBe(1800);
    });

    it('已扣堂者依序採用紀錄單價、扣抵票卡單價與課堂學費；單價 0 為有效值', () => {
      const packs = [pack('pack-a')];
      expect(revenue([record('attended', { unitPrice: 450, ticketPackId: 'pack-a' })], packs)).toBe(450);
      expect(revenue([record('attended', { unitPrice: 0, ticketPackId: 'pack-a' })], packs)).toBe(0);
      expect(revenue([record('attended', { unitPrice: null, ticketPackId: 'pack-a' })], packs)).toBe(500);
      expect(revenue([record('attended', { ticketPackId: 'pack-missing' })], packs)).toBe(600);
    });

    it('已計費但未扣堂者依課堂學費，忽略票卡欄位', () => {
      expect(revenue([record('attended', { deductedCount: 0, unitPrice: 0, ticketPackId: 'pack-a' })], [pack('pack-a')])).toBe(600);
    });

    it('待簽到依到期日、購買日、編號取第一張尚有堂數之票卡', () => {
      const packs = [
        pack('pack-d', { pricePaid: 4000 }),
        pack('pack-c', { pricePaid: 3000 }),
        pack('pack-b', { pricePaid: 2000, purchaseDate: '2026-08-01' }),
        pack('pack-used', { pricePaid: 1000, expiryDate: '2026-10-31', remainingCount: 0 }),
        pack('pack-other', { pricePaid: 100, expiryDate: '2026-10-01', studentId: 'stu-b' })
      ];
      expect(revenue([record('registered')], packs)).toBe(200);
      expect(revenue([record('registered')], packs.filter(p => p.id !== 'pack-b'))).toBe(300);
      expect(revenue([record('registered')], [pack('pack-free', { pricePaid: 0 })])).toBe(0);
      expect(revenue([record('registered')], [pack('pack-unpriced', { pricePaid: undefined })])).toBe(600);
    });

    it('每堂合計後才四捨五入', () => {
      const third = record('attended', { unitPrice: 1000 / 3 });
      expect(revenue([third])).toBe(333);
      expect(revenue([third, third])).toBe(667);
      expect(revenue([third, third, third])).toBe(1000);
      expect(revenue([record('attended', { unitPrice: 0.5 })])).toBe(1);
    });

    it('課堂未設定學費時依序採用期班學費與 600', () => {
      const unpriced = { ...session, feePerStudent: undefined } as unknown as ClassSession;
      expect(sessionRevenue(unpriced, [record('attended')], { packs: [], now: end, courseFee: 700 })).toBe(700);
      expect(sessionRevenue(unpriced, [record('attended')], { packs: [], now: end })).toBe(600);
    });

    it('已取消課堂為 0', () => {
      expect(revenue([record('attended'), record('registered')], [], end - 1, { ...session, status: 'cancelled' })).toBe(0);
    });
  });
});
