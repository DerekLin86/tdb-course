import { Component, ChangeDetectionStrategy, inject, computed, effect, untracked } from '@angular/core';
import { CommonModule } from '@angular/common';
import { Router, RouterLink } from '@angular/router';
import {
  AuthService,
  BalletStateService,
  StudentCoursePollOverview,
  StudentWithActivePack,
  isConfirmedSlot
} from '@libs/ballet/data-access';

@Component({
  selector: 'app-student-portal',
  standalone: true,
  imports: [CommonModule, RouterLink],
  templateUrl: './student-portal.component.html',
  styleUrls: ['./student-portal.component.scss'],
  changeDetection: ChangeDetectionStrategy.OnPush
})
export class StudentPortalComponent {
  readonly auth = inject(AuthService);
  readonly state = inject(BalletStateService);
  private readonly router = inject(Router);

  // User & Auth Signals
  readonly currentUser = this.auth.currentUser;
  readonly currentRole = this.auth.currentRole;
  readonly isLinked = this.auth.isLinked;
  readonly isAdmin = this.auth.isAdmin;
  readonly isTeacher = this.auth.isTeacher;
  readonly isStudent = this.auth.isStudent;

  /** 每門已報名課程之最新時段調查（僅已綁定學員） */
  readonly myCoursePolls = this.state.myCoursePolls;
  readonly pollError = this.state.myCoursePollsError;

  /** 僅保留有已截止調查之課程；開放中調查改由專屬連結填寫，不在此顯示 */
  readonly closedCoursePolls = computed<StudentCoursePollOverview[]>(() =>
    this.myCoursePolls().filter(c => !!c.latestClosedPoll)
  );

  /** 範本用：判斷時段是否為已截止調查之正式開課時段（支援多筆與舊資料 selectedSlotId） */
  readonly isConfirmedSlot = isConfirmedSlot;

  constructor() {
    effect(() => {
      const shouldLoad = this.isStudent() && this.isLinked();
      if (shouldLoad) {
        untracked(() => this.state.loadMyCoursePolls());
      }
    });
  }

  /** 頁首副標：依角色與綁定狀態分流（I-1 / I-2） */
  readonly portalSubtitle = computed<string>(() => {
    if (this.isAdmin() || this.isTeacher()) {
      return '檢視帳號資訊並前往教務後台';
    }
    if (this.isStudent() && !this.isLinked()) {
      return '待授課老師完成綁定後即可查看票卡與出勤紀錄';
    }
    return '歡迎回到 Triple-D 芭蕾教室。在此您可以檢視個人帳號狀態、管理常用快捷專區，並查閱票卡剩餘堂數與課堂出勤紀錄。';
  });

  // Student & Attendance Signals
  readonly student = computed<StudentWithActivePack | null>(() => {
    const record = this.state.myStudentRecord();
    return record && record.id === this.currentUser()?.studentId ? record : null;
  });

  readonly recordError = this.state.myRecordError;

  readonly remainingClasses = computed(() => {
    return this.student()?.totalRemainingCount ?? 0;
  });

  readonly attendanceHistory = this.state.myAttendanceHistory;

  /** 累積出勤場次：歷程含尚未上課之預約，不計入 */
  readonly pastAttendanceCount = computed(
    () => this.attendanceHistory().filter(item => item.status !== 'registered').length
  );

  handleLogout(): void {
    this.auth.logout();
    this.router.navigate(['/login']);
  }
}
