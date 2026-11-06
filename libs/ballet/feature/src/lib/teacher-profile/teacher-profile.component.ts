import { Component, ChangeDetectionStrategy, inject, signal } from '@angular/core';
import { CommonModule } from '@angular/common';
import { FormsModule } from '@angular/forms';
import { RouterModule } from '@angular/router';
import { BalletStateService } from '@libs/ballet/data-access';

@Component({
  selector: 'app-teacher-profile',
  standalone: true,
  imports: [CommonModule, FormsModule, RouterModule],
  templateUrl: './teacher-profile.component.html',
  styleUrls: ['./teacher-profile.component.scss'],
  changeDetection: ChangeDetectionStrategy.OnPush
})
export class TeacherProfileComponent {
  protected readonly state = inject(BalletStateService);

  readonly teacher = this.state.teacherProfile;

  // 編輯模式狀態 Signal
  readonly isEditing = signal(false);

  // 編輯草稿 Signals
  readonly draftQuote = signal('');
  readonly draftBio = signal('');
  readonly draftContactNote = signal('');

  // 儲存狀態通知
  readonly saveSuccessMessage = signal<string | null>(null);

  startEditing(): void {
    const current = this.teacher();
    this.draftQuote.set(current.quote);
    this.draftBio.set(current.bio);
    this.draftContactNote.set(current.contactNote);
    this.saveSuccessMessage.set(null);
    this.isEditing.set(true);
  }

  cancelEditing(): void {
    this.isEditing.set(false);
    this.saveSuccessMessage.set(null);
  }

  saveProfile(): void {
    this.state.updateTeacherProfile({
      quote: this.draftQuote().trim(),
      bio: this.draftBio().trim(),
      contactNote: this.draftContactNote().trim()
    });
    this.isEditing.set(false);
    this.saveSuccessMessage.set('師資資料已成功更新並完成儲存');
  }
}
