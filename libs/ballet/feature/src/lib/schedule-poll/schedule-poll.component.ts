import {
  Component,
  ChangeDetectionStrategy,
  inject,
  signal,
  computed
} from '@angular/core';
import { CommonModule } from '@angular/common';
import { FormsModule } from '@angular/forms';
import { RouterModule } from '@angular/router';
import {
  BalletStateService,
  PollTimeSlotInput
} from '@libs/ballet/data-access';

@Component({
  selector: 'lib-schedule-poll',
  standalone: true,
  imports: [CommonModule, FormsModule, RouterModule],
  templateUrl: './schedule-poll.component.html',
  styleUrl: './schedule-poll.component.scss',
  changeDetection: ChangeDetectionStrategy.OnPush
})
export class SchedulePollComponent {
  readonly stateService = inject(BalletStateService);

  readonly schedulePolls = this.stateService.schedulePolls;
  readonly selectedPollId = this.stateService.selectedPollId;
  readonly currentPoll = this.stateService.currentPoll;
  readonly currentPollSummary = this.stateService.currentPollSummary;
  readonly students = this.stateService.students;

  readonly viewMode = signal<'student' | 'teacher'>('student');
  readonly selectedStudentId = signal<string>('stu-1');
  readonly customStudentName = signal<string>('');
  readonly voteComment = signal<string>('');
  readonly selectedSlotIds = signal<string[]>([]);
  readonly actionFeedback = signal<{ type: 'success' | 'error'; message: string } | null>(null);

  // Teacher Create Poll Modal state
  readonly isCreateModalOpen = signal<boolean>(false);
  readonly newPollTitle = signal<string>('');
  readonly newPollDesc = signal<string>('');
  readonly newPollStartDate = signal<string>('2026-12-01');
  readonly newPollEndDate = signal<string>('2026-12-31');
  readonly newPollThreshold = signal<number>(4);
  readonly newPollSlots = signal<PollTimeSlotInput[]>([
    { date: '2026-12-12', dayOfWeek: '週六', startTime: '14:00', endTime: '15:30', venueName: '敦南日光舞蹈排練室 A 廳' },
    { date: '2026-12-13', dayOfWeek: '週日', startTime: '10:30', endTime: '12:00', venueName: '敦南日光舞蹈排練室 A 廳' }
  ]);

  readonly activeStudentName = computed(() => {
    const id = this.selectedStudentId();
    if (id === 'custom') {
      return this.customStudentName().trim() || '新進學員';
    }
    const student = this.students().find(s => s.id === id);
    return student ? student.name : '學員';
  });

  constructor() {
    this.syncStudentSelections();
  }

  switchViewMode(mode: 'student' | 'teacher'): void {
    this.viewMode.set(mode);
    this.actionFeedback.set(null);
  }

  onPollChange(pollId: string): void {
    this.stateService.selectPoll(pollId);
    this.actionFeedback.set(null);
    this.syncStudentSelections();
  }

  onStudentChange(studentId: string): void {
    this.selectedStudentId.set(studentId);
    this.actionFeedback.set(null);
    this.syncStudentSelections();
  }

  syncStudentSelections(): void {
    const poll = this.currentPoll();
    const studentId = this.selectedStudentId();
    if (!poll) return;

    const preselected: string[] = [];
    poll.slots.forEach(slot => {
      if (slot.voterStudentIds.includes(studentId)) {
        preselected.push(slot.id);
      }
    });
    this.selectedSlotIds.set(preselected);
  }

  toggleSlotSelection(slotId: string): void {
    const poll = this.currentPoll();
    if (!poll || poll.status === 'closed') return;

    const current = [...this.selectedSlotIds()];
    const idx = current.indexOf(slotId);
    if (idx !== -1) {
      current.splice(idx, 1);
    } else {
      current.push(slotId);
    }
    this.selectedSlotIds.set(current);
  }

  isSlotSelected(slotId: string): boolean {
    return this.selectedSlotIds().includes(slotId);
  }

  submitVote(): void {
    const poll = this.currentPoll();
    if (!poll) return;

    const studentId = this.selectedStudentId() === 'custom' ? undefined : this.selectedStudentId();
    const studentName = this.activeStudentName();

    const result = this.stateService.submitPollVote(poll.id, {
      pollId: poll.id,
      studentId,
      studentName,
      slotIds: this.selectedSlotIds(),
      comment: this.voteComment()
    });

    this.actionFeedback.set({
      type: result.success ? 'success' : 'error',
      message: result.message
    });
  }

  confirmSlotAndClose(slotId: string): void {
    const poll = this.currentPoll();
    if (!poll) return;

    const result = this.stateService.closeSchedulePoll(poll.id, slotId);
    this.actionFeedback.set({
      type: result.success ? 'success' : 'error',
      message: result.message
    });
  }

  openCreateModal(): void {
    this.newPollTitle.set('2027 春季古典芭蕾變奏專班時段調查');
    this.newPollDesc.set('調查學員便利出席時段，單一時段滿 4 人即正式開班。');
    this.newPollThreshold.set(4);
    this.isCreateModalOpen.set(true);
  }

  closeCreateModal(): void {
    this.isCreateModalOpen.set(false);
  }

  addSlotRow(): void {
    this.newPollSlots.update(slots => [
      ...slots,
      { date: '2026-12-19', dayOfWeek: '週六', startTime: '14:00', endTime: '15:30', venueName: '敦南日光舞蹈排練室 A 廳' }
    ]);
  }

  removeSlotRow(index: number): void {
    this.newPollSlots.update(slots => slots.filter((_, i) => i !== index));
  }

  updateSlotField(index: number, field: keyof PollTimeSlotInput, value: string): void {
    this.newPollSlots.update(slots => {
      const copy = [...slots];
      copy[index] = { ...copy[index], [field]: value };
      return copy;
    });
  }

  submitCreatePoll(): void {
    const title = this.newPollTitle().trim();
    if (!title) {
      this.actionFeedback.set({ type: 'error', message: '請填寫調查主題' });
      return;
    }

    const created = this.stateService.createSchedulePoll({
      title,
      description: this.newPollDesc().trim(),
      startDate: this.newPollStartDate(),
      endDate: this.newPollEndDate(),
      minThreshold: this.newPollThreshold(),
      slots: this.newPollSlots()
    });

    this.isCreateModalOpen.set(false);
    this.actionFeedback.set({
      type: 'success',
      message: `已成功發起「${created.title}」時段意願調查！`
    });
    this.syncStudentSelections();
  }
}
