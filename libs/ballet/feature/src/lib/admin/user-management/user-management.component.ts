import { Component, ChangeDetectionStrategy, inject, signal, computed, OnInit } from '@angular/core';
import { CommonModule } from '@angular/common';
import { FormsModule } from '@angular/forms';
import { AuthService, BalletStateService, User, UserRole } from '@libs/ballet/data-access';
import { DismissibleAlertComponent } from '@libs/shared/ui';

@Component({
  selector: 'app-user-management',
  standalone: true,
  imports: [CommonModule, FormsModule, DismissibleAlertComponent],
  templateUrl: './user-management.component.html',
  styleUrls: ['./user-management.component.scss'],
  changeDetection: ChangeDetectionStrategy.OnPush
})
export class UserManagementComponent implements OnInit {
  readonly auth = inject(AuthService);
  readonly state = inject(BalletStateService);

  readonly users = signal<User[]>([]);
  readonly loading = signal<boolean>(false);
  readonly activeFilter = signal<'all' | 'pending' | 'linked'>('all');
  readonly searchKeyword = signal<string>('');

  readonly students = this.state.students;

  // Binding Modal Signals
  readonly showBindModal = signal<boolean>(false);
  readonly selectedUser = signal<User | null>(null);
  readonly selectedStudentId = signal<string>('');

  // Unbind Confirmation Modal Signals
  readonly showUnbindModal = signal<boolean>(false);
  readonly unbindingUser = signal<User | null>(null);

  readonly filteredUsers = computed(() => {
    const list = this.users();
    const filter = this.activeFilter();
    const kw = this.searchKeyword().trim().toLowerCase();

    return list.filter(u => {
      if (filter === 'pending' && u.isLinked) return false;
      if (filter === 'linked' && !u.isLinked) return false;
      if (kw) {
        const matchName = u.displayName.toLowerCase().includes(kw);
        const matchLine = u.lineUserId?.toLowerCase().includes(kw);
        const matchStudent = u.studentName?.toLowerCase().includes(kw);
        return matchName || matchLine || matchStudent;
      }
      return true;
    });
  });

  readonly pendingCount = computed(() => {
    return this.users().filter(u => !u.isLinked).length;
  });

  ngOnInit(): void {
    this.loadUsers();
  }

  loadUsers(): void {
    this.loading.set(true);
    this.auth.listUsers().subscribe({
      next: users => {
        this.users.set(users);
        this.loading.set(false);
      },
      error: () => {
        this.loading.set(false);
      }
    });
  }

  openBindModal(user: User): void {
    this.selectedUser.set(user);
    this.selectedStudentId.set(user.studentId || '');
    this.showBindModal.set(true);
  }

  closeBindModal(): void {
    this.showBindModal.set(false);
    this.selectedUser.set(null);
    this.selectedStudentId.set('');
  }

  confirmBind(): void {
    const user = this.selectedUser();
    const studentId = this.selectedStudentId();
    if (!user || !studentId) return;

    this.auth.bindStudent(user.id, studentId).subscribe({
      next: updatedUser => {
        this.users.update(list => list.map(u => u.id === updatedUser.id ? updatedUser : u));
        this.closeBindModal();
      }
    });
  }

  openUnbindModal(user: User): void {
    this.unbindingUser.set(user);
    this.showUnbindModal.set(true);
  }

  closeUnbindModal(): void {
    this.showUnbindModal.set(false);
    this.unbindingUser.set(null);
  }

  confirmUnbind(): void {
    const user = this.unbindingUser();
    if (!user) return;

    this.auth.unbindStudent(user.id).subscribe({
      next: updatedUser => {
        this.users.update(list => list.map(u => u.id === updatedUser.id ? updatedUser : u));
        this.closeUnbindModal();
      }
    });
  }

  changeRole(user: User, newRole: UserRole): void {
    this.auth.updateRole(user.id, newRole).subscribe({
      next: updatedUser => {
        this.users.update(list => list.map(u => u.id === updatedUser.id ? updatedUser : u));
      }
    });
  }
}
