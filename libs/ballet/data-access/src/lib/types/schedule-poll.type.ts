export type PollStatus = 'open' | 'closed';

export interface PollTimeSlotInput {
  id?: string;
  date: string;
  dayOfWeek: string;
  startTime: string;
  endTime: string;
  venueName?: string;
}

export interface PollTimeSlot {
  id: string;
  pollId: string;
  date: string;
  dayOfWeek: string;
  startTime: string;
  endTime: string;
  venueName: string;
  voteCount: number;
  voterNames: string[];
  voterStudentIds: string[];
  meetsThreshold: boolean;
}

export interface SchedulePoll {
  id: string;
  title: string;
  description: string;
  startDate: string;
  endDate: string;
  targetCourseType?: string;
  minThreshold: number;
  status: PollStatus;
  selectedSlotId?: string | null;
  createdAt?: string;
  updatedAt?: string;
  closedAt?: string | null;
  slots: PollTimeSlot[];
  totalVoters: number;
}

export interface CreateSchedulePollParams {
  id?: string;
  title: string;
  description?: string;
  startDate: string;
  endDate: string;
  targetCourseType?: string;
  minThreshold?: number;
  slots: PollTimeSlotInput[];
}

export interface SubmitPollVoteParams {
  pollId?: string;
  studentId?: string;
  studentName: string;
  slotIds: string[];
  comment?: string;
}

export interface CloseSchedulePollParams {
  selectedSlotId?: string | null;
}

export interface SchedulePollSummary {
  pollId: string;
  title: string;
  status: PollStatus;
  minThreshold: number;
  selectedSlotId?: string | null;
  totalVoters: number;
  recommendedSlotId?: string | null;
  rankedSlots: PollTimeSlot[];
}
