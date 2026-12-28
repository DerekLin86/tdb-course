export type TicketPackType = '5_class' | '10_class' | 'single' | 'trial';

export interface TicketPack {
  id: string;
  studentId: string;
  type: TicketPackType;
  totalCount: number;
  remainingCount: number;
  purchaseDate: string; // YYYY-MM-DD
  expiryDate: string; // YYYY-MM-DD
  status: 'active' | 'expired' | 'depleted';
  pricePaid?: number;
}

export interface Student {
  id: string;
  name: string;
  phone?: string;
  emergencyContact?: string;
  lineUserId?: string;
  avatarUrl?: string;
  notes?: string;
  registeredAt: string;
}

export interface StudentWithActivePack extends Student {
  activePack?: TicketPack;
  ticketPacks?: TicketPack[];
  totalRemainingCount?: number;
  daysUntilExpiry?: number;
  isNearExpiry?: boolean; // <= 14 days
}

export interface CreateStudentParams {
  name: string;
  phone?: string;
  emergencyContact?: string;
  notes?: string;
  initialPackType?: 'none' | '5_class' | '10_class' | 'trial';
}

export interface UpdateStudentParams {
  name: string;
  phone?: string | null;
  emergencyContact?: string | null;
  notes?: string | null;
}

export interface PurchaseTicketPackParams {
  id?: string;
  studentId: string;
  type: TicketPackType;
  totalCount?: number;
  validityDays?: number;
  pricePaid?: number;
}

export interface ExtendTicketPackParams {
  extraDays?: number;
}

/** 儲值確認彈窗內容；packId 於彈窗開啟期間固定，重試時沿用同一張票卡 */
export interface TicketPackPurchaseDraft {
  packId: string;
  studentId: string;
  studentName: string;
  type: '5_class' | '10_class' | 'trial';
  count: number;
  validityDays: number;
}
