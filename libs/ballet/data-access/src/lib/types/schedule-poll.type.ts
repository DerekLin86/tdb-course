import { ClassSession } from './attendance.type';

export type PollStatus = 'open' | 'closed';

export interface PollTimeSlotInput {
  id?: string;
  date: string;
  dayOfWeek: string;
  startTime: string;
  endTime: string;
  venueName?: string;
}

/** 學員視角時段：僅含彙總人數，不含任何投票者身分 */
export interface StudentPollTimeSlot {
  id: string;
  pollId: string;
  date: string;
  dayOfWeek: string;
  startTime: string;
  endTime: string;
  venueName: string;
  voteCount: number;
  meetsThreshold: boolean;
}

/** 教務視角時段：額外包含登記名冊 */
export interface PollTimeSlot extends StudentPollTimeSlot {
  voterNames: string[];
  voterStudentIds: string[];
}

/** 教務（admin / teacher）視角調查 */
export interface SchedulePoll {
  id: string;
  courseId: string | null;
  courseTitle: string | null;
  title: string;
  description: string;
  startDate: string;
  endDate: string;
  minThreshold?: number;
  status: PollStatus;
  /** 正式開課時段 ID 清單（可多筆） */
  selectedSlotIds?: string[];
  /** @deprecated 相容欄位：等同 selectedSlotIds[0]，新程式請改用 selectedSlotIds */
  selectedSlotId?: string | null;
  createdAt?: string;
  updatedAt?: string;
  closedAt?: string | null;
  slots: PollTimeSlot[];
  totalVoters: number;
  /** 課堂已匯入所屬課程之時間；未匯入為 null */
  importedAt?: string | null;
}

/** 學員視角調查：含本人作答，不含其他學員資料 */
export interface StudentSchedulePoll {
  id: string;
  courseId: string | null;
  courseTitle: string | null;
  title: string;
  description: string;
  startDate: string;
  endDate: string;
  minThreshold?: number;
  status: PollStatus;
  /** 正式開課時段 ID 清單（可多筆） */
  selectedSlotIds?: string[];
  /** @deprecated 相容欄位：等同 selectedSlotIds[0]，新程式請改用 selectedSlotIds */
  selectedSlotId?: string | null;
  createdAt?: string;
  updatedAt?: string;
  slots: StudentPollTimeSlot[];
  totalVoters: number;
  mySlotIds: string[];
  hasResponded: boolean;
  myComment: string;
}

/** GET /schedule-polls/me/latest 每門課程一筆 */
export interface StudentCoursePollOverview {
  courseId: string;
  courseTitle: string;
  openPoll: StudentSchedulePoll | null;
  latestClosedPoll: StudentSchedulePoll | null;
}

export interface CreateSchedulePollParams {
  id?: string;
  courseId: string;
  title: string;
  description?: string;
  startDate: string;
  endDate: string;
  minThreshold?: number;
  slots: PollTimeSlotInput[];
}

export interface CloseSchedulePollParams {
  /** 結案時確認之開課時段 ID 清單（允許空陣列：不選定任何時段直接結案） */
  selectedSlotIds?: string[];
  /** @deprecated 相容欄位，新程式請改用 selectedSlotIds */
  selectedSlotId?: string | null;
}

export interface SchedulePollSummary {
  pollId: string;
  title: string;
  status: PollStatus;
  minThreshold?: number;
  selectedSlotIds?: string[];
  /** @deprecated 相容欄位：等同 selectedSlotIds[0] */
  selectedSlotId?: string | null;
  totalVoters: number;
  recommendedSlotId?: string | null;
  rankedSlots: PollTimeSlot[];
}

/** 可判斷正式開課時段之調查結構（教務 / 學員視角皆適用） */
export interface PollConfirmedSlotSource {
  selectedSlotIds?: string[] | null;
  selectedSlotId?: string | null;
}

/** 時段重疊判定所需之日期與起訖時間 */
export interface PollSlotTimeRange {
  date: string;
  startTime: string;
  endTime: string;
}

/** 已結案調查之正式開課時段（前端衝突預檢用） */
export interface ClosedPollConfirmedSlot {
  pollId: string;
  pollTitle: string;
  courseTitle: string | null;
  slot: PollTimeSlot;
}

/** 教務視角：單一學員之專屬連結與作答內容 */
export interface PollStudentLinkItem {
  studentId: string;
  studentName: string;
  phone?: string | null;
  token: string;
  hasResponded: boolean;
  selectedSlotIds: string[];
  comment: string;
  votedAt?: string | null;
}

/** GET /schedule-polls/{id}/links：調查所屬課程在籍學員之專屬連結與回覆統計 */
export interface PollStudentLinksResponse {
  pollId: string;
  courseId: string | null;
  totalStudents: number;
  respondedCount: number;
  items: PollStudentLinkItem[];
}

/** 專屬連結（免登入）視角調查：學員視角加上連結所屬學員姓名與所有票卡剩餘堂數加總 */
export interface PublicStudentPoll extends StudentSchedulePoll {
  studentName: string;
  totalRemainingCount: number;
}

/** 專屬連結投票內容：不含學員身分，一律記於連結所屬學員 */
export interface PublicPollVoteParams {
  slotIds: string[];
  comment?: string;
}

/** 由已確認時段產生之課堂草稿（可修改日期、起訖時間與場地） */
export interface PollImportSessionDraft {
  sourceSlotId: string;
  date: string;
  startTime: string;
  endTime: string;
  venueName: string;
}

export interface PollImportSessionsParams {
  sessions: PollImportSessionDraft[];
}

export interface PollImportSessionsResponse {
  poll: SchedulePoll;
  createdSessions: ClassSession[];
}

export type SchedulePollAction = 'create' | 'vote' | 'close' | 'delete' | 'import';

/** state 對 create / vote / close / delete / import 之非同步結果回報 */
export interface SchedulePollActionResult {
  action: SchedulePollAction;
  type: 'success' | 'error';
  message: string;
  pollId?: string;
}
