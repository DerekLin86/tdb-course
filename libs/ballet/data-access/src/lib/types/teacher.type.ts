/**
 * Triple Dream Ballet - Teacher Profile Data Types
 */

export interface CareerMilestone {
  year: string;
  title: string;
  organization: string;
  description: string;
}

export interface ClassShowcaseItem {
  id: string;
  title: string;
  level: string;
  schedule: string;
  focusPoints: string[];
}

export interface TeacherPhilosophyPoint {
  title: string;
  description: string;
}

export interface TeacherProfile {
  id: string;
  userId: string;
  name: string;
  englishName: string;
  title: string;
  quote: string;
  bio: string;
  avatarInitials: string;
  yearsOfExperience: number;
  totalStudentsTaught: number;
  credentials: string[];
  specialties: string[];
  philosophyPoints: TeacherPhilosophyPoint[];
  timeline: CareerMilestone[];
  showcaseClasses: ClassShowcaseItem[];
  studioLocation: string;
  contactNote: string;
}

/** PUT /teacher-profiles/{id} 請求本體；name / englishName 僅管理員可帶入 */
export type UpdateTeacherProfilePayload = Omit<TeacherProfile, 'id' | 'userId' | 'name' | 'englishName'> &
  Partial<Pick<TeacherProfile, 'name' | 'englishName'>>;

/** POST /teacher-profiles 請求本體（僅管理員）；後端同時建立教師占位帳號與檔案 */
export interface CreateTeacherProfilePayload {
  name: string;
  englishName?: string;
}
