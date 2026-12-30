import { AttendanceRecord, ClassSession, SessionBillingContext } from '../types/attendance.type';
import { TicketPack } from '../types/student.type';

const DATE_PATTERN = /^\d{4}-\d{2}-\d{2}$/;
const TIME_PATTERN = /^([01]\d|2[0-3]):[0-5]\d$/;
const FALLBACK_FEE_PER_STUDENT = 600;
/** 除不盡之單價相加後可能略低於 .5，取整前補上之容差 */
const ROUNDING_TOLERANCE = 1e-6;

/**
 * 課堂是否已結束：狀態為 completed，或下課時間（固定 UTC+8）已到。
 * 日期與時間須為補零之 YYYY-MM-DD 與 HH:MM 且實際存在，否則視為未結束。
 */
export function hasSessionEnded(session: Pick<ClassSession, 'status' | 'date' | 'endTime'>, now: number): boolean {
  if (session.status === 'completed') return true;
  if (!isCalendarDate(session.date) || !TIME_PATTERN.test(session.endTime)) return false;
  return Date.parse(`${session.date}T${session.endTime}:00+08:00`) <= now;
}

/** Date.parse 會將 2026-02-30 進位為 3 月，故須比對還原後之日期 */
function isCalendarDate(date: string): boolean {
  if (!DATE_PATTERN.test(date)) return false;
  const parsed = new Date(`${date}T00:00:00Z`);
  return !Number.isNaN(parsed.getTime()) && parsed.toISOString().slice(0, 10) === date;
}

/** 是否可自單一課堂名冊移出：僅限未扣堂之待簽到與提前請假 */
export function isAttendanceRemovable(record: Pick<AttendanceRecord, 'status' | 'deductedCount'>): boolean {
  return (record.status === 'registered' || record.status === 'leave_advance') && record.deductedCount === 0;
}

/** 票卡每堂實付單價（免費票卡為 0）；無實付金額或總堂數時回傳 null */
export function packUnitPrice(pack: Pick<TicketPack, 'pricePaid' | 'totalCount'> | undefined): number | null {
  if (pack?.pricePaid == null || pack.totalCount <= 0) return null;
  return pack.pricePaid / pack.totalCount;
}

/**
 * 單堂計費營收，合計後四捨五入至整數；已取消課堂為 0。
 * 已扣堂者依扣抵票卡之單價，未扣堂之出席、逾期請假與缺席依課堂學費；
 * 待簽到僅於課堂結束前依下一張可用票卡預估，提前請假不計費。
 */
export function sessionRevenue(
  session: ClassSession,
  roster: readonly AttendanceRecord[],
  { packs, now, courseFee }: SessionBillingContext
): number {
  if (session.status === 'cancelled') return 0;
  const fee = session.feePerStudent ?? courseFee ?? FALLBACK_FEE_PER_STUDENT;
  const ended = hasSessionEnded(session, now);

  const total = roster.reduce((sum, record) => {
    switch (record.status) {
      case 'attended':
      case 'leave_late':
      case 'absent':
        return sum + (record.deductedCount > 0 ? deductedUnitPrice(record, packs) ?? fee : fee);
      case 'registered':
        return ended ? sum : sum + (packUnitPrice(nextUsablePack(record.studentId, packs)) ?? fee);
      default:
        return sum;
    }
  }, 0);
  return Math.floor(total + 0.5 + ROUNDING_TOLERANCE);
}

function deductedUnitPrice(record: AttendanceRecord, packs: readonly TicketPack[]): number | null {
  return record.unitPrice ?? packUnitPrice(packs.find(p => p.id === record.ticketPackId));
}

/** 尚有剩餘堂數之票卡中，依到期日、購買日、編號排序之第一張 */
function nextUsablePack(studentId: string, packs: readonly TicketPack[]): TicketPack | undefined {
  const compare = (a: string, b: string): number => (a < b ? -1 : a > b ? 1 : 0);
  return packs
    .filter(p => p.studentId === studentId && p.remainingCount > 0)
    .sort((a, b) =>
      compare(a.expiryDate, b.expiryDate) || compare(a.purchaseDate, b.purchaseDate) || compare(a.id, b.id)
    )[0];
}
