import { ChangeDetectionStrategy, Component, computed, DestroyRef, inject, signal } from '@angular/core';
import { CommonModule } from '@angular/common';
import { takeUntilDestroyed } from '@angular/core/rxjs-interop';
import { finalize } from 'rxjs';
import { AttendanceRecord, BalletStateService, Student, TicketPack } from '@libs/ballet/data-access';
import { DismissibleAlertComponent, SignaturePadComponent } from '@libs/shared/ui';

export interface KioskAttendanceItem extends AttendanceRecord {
  student: Student;
  activePack?: TicketPack;
}

@Component({
  selector: 'app-kiosk-checkin',
  standalone: true,
  imports: [CommonModule, SignaturePadComponent, DismissibleAlertComponent],
  templateUrl: './kiosk-checkin.component.html',
  styleUrls: ['./kiosk-checkin.component.scss'],
  changeDetection: ChangeDetectionStrategy.OnPush
})
export class KioskCheckinComponent {
  readonly state = inject(BalletStateService);
  private readonly destroyRef = inject(DestroyRef);

  readonly courses = this.state.courses;
  readonly currentCourse = this.state.currentCourse;
  readonly session = this.state.currentSession;
  readonly attendanceList = this.state.currentSessionAttendance;
  readonly financials = this.state.currentSessionFinancials;
  readonly courseProgressList = this.state.currentCourseStudentProgress;

  // 可供簽到的課堂列表（依目前選取期班過濾，排除已取消課堂，並依日期與時間升冪排序）
  readonly availableSessions = computed(() => {
    const courseId = this.currentCourse()?.id;
    return this.state
      .sessions()
      .filter((s) => s.status !== 'cancelled' && (!courseId || s.courseId === courseId))
      .slice()
      .sort((a, b) => a.date.localeCompare(b.date) || a.startTime.localeCompare(b.startTime));
  });

  // 目前可簽到之課堂；目前課堂不在可選清單（期班無課堂、課堂已取消或屬其他期班）時為 null
  readonly checkInSession = computed(() => {
    const currentId = this.session()?.id;
    return this.availableSessions().find((s) => s.id === currentId) ?? null;
  });

  // 簽名彈窗控制 Signal；sessionId 為開啟彈窗當下之課堂
  readonly activeStudentForSigning = signal<{
    student: Student;
    remainingCount: number;
    sessionId: string;
  } | null>(null);

  // 簽到成功祝賀 Toast
  readonly toastMessage = signal<string | null>(null);

  // 簽到送出中與未成功訊息（顯示於簽名彈窗）
  readonly checkInPending = signal<boolean>(false);
  readonly checkInError = signal<string | null>(null);

  // 切換選取的期班課程
  onCourseChange(event: Event): void {
    const select = event.target as HTMLSelectElement | null;
    if (!select || !select.value) return;
    this.closeSignModal();
    this.state.setSelectedCourse(select.value);
  }

  // 切換選取的課堂
  onSessionChange(event: Event): void {
    const select = event.target as HTMLSelectElement | null;
    if (!select || !select.value) return;

    // 若正開啟簽名視窗，切換課堂時重設，避免誤簽到舊課堂上下文
    this.closeSignModal();
    this.state.setSelectedSession(select.value);
  }

  // 取得特定學員在該期班的累積進度
  getStudentProgress(studentId: string) {
    return this.courseProgressList().find(p => p.studentId === studentId);
  }

  // 點擊學員卡片
  openSignModal(item: KioskAttendanceItem): void {
    const session = this.checkInSession();
    if (!session) return;

    if (item.status === 'attended') {
      // 已經簽到了，不重複觸發
      return;
    }
    if (item.status === 'leave_advance' || item.status === 'leave_late') {
      alert(`${item.student.name} 今日已登記請假囉！如需改為補課出席，請由老師於後台協助變更。`);
      return;
    }

    const remaining = item.activePack?.remainingCount ?? 0;
    if (remaining <= 0) {
      alert(`${item.student.name} 的票卡堂數已用完，請先洽老師加購票卡！`);
      return;
    }

    this.checkInError.set(null);
    this.activeStudentForSigning.set({
      student: item.student,
      remainingCount: remaining,
      sessionId: session.id
    });
  }

  // 送出中不可關閉，避免回應套用到下一位學員之彈窗
  closeSignModal(): void {
    if (this.checkInPending()) return;
    this.activeStudentForSigning.set(null);
  }

  handleSignatureSaved(dataUrl: string): void {
    const signingStudent = this.activeStudentForSigning();
    if (!signingStudent || this.checkInPending()) return;

    // 簽到送往目前課堂，故僅在其仍為學員簽名時所見之課堂時送出
    if (this.checkInSession()?.id !== signingStudent.sessionId) {
      this.checkInError.set('課堂已變更或無法簽到，本次簽名未送出；請關閉視窗，確認課堂後重新簽名');
      return;
    }

    this.checkInPending.set(true);
    this.checkInError.set(null);
    this.state.checkInWithSignature(signingStudent.student.id, dataUrl).pipe(
      finalize(() => this.checkInPending.set(false)),
      takeUntilDestroyed(this.destroyRef)
    ).subscribe(res => {
      this.checkInPending.set(false);
      if (res.success) {
        this.closeSignModal();
        this.showToast(res.message);
      } else {
        this.checkInError.set(res.message);
      }
    });
  }

  private showToast(msg: string): void {
    this.toastMessage.set(msg);
    setTimeout(() => {
      this.toastMessage.set(null);
    }, 4000);
  }
}
