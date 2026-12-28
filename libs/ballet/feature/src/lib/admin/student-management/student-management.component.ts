import {
  Component,
  ChangeDetectionStrategy,
  ElementRef,
  Injector,
  afterNextRender,
  inject,
  signal,
  computed,
  effect,
  viewChild,
  DestroyRef
} from '@angular/core';
import { CommonModule, DOCUMENT } from '@angular/common';
import { FormsModule } from '@angular/forms';
import { takeUntilDestroyed } from '@angular/core/rxjs-interop';
import { finalize } from 'rxjs';
import {
  AuthService,
  BalletStateService,
  StudentWithActivePack,
  TicketPack,
  TicketPackAdjustDelta,
  StudentAttendanceHistoryItem,
  TicketPackPurchaseDraft,
  TICKET_PACK_PLANS
} from '@libs/ballet/data-access';
import { DismissibleAlertComponent } from '@libs/shared/ui';

@Component({
  selector: 'app-student-management',
  standalone: true,
  imports: [CommonModule, FormsModule, DismissibleAlertComponent],
  templateUrl: './student-management.component.html',
  styleUrls: ['./student-management.component.scss'],
  changeDetection: ChangeDetectionStrategy.OnPush
})
export class StudentManagementComponent {
  readonly state = inject(BalletStateService);
  readonly auth = inject(AuthService);
  private readonly document = inject(DOCUMENT);
  private readonly injector = inject(Injector);
  private readonly destroyRef = inject(DestroyRef);

  // 票卡新增 / 逐堂微調僅限管理員
  readonly isAdmin = this.auth.isAdmin;

  readonly studentsWithPacks = this.state.studentsWithPacks;


  // 簽名放大查看彈窗
  readonly viewingSignature = signal<{
    name: string;
    time: string;
    imgUrl: string;
  } | null>(null);

  // 學員檔案與歷程 Signals
  readonly selectedStudentIdForHistory = signal<string>('');
  readonly studentSearchKeyword = signal<string>('');
  readonly editingDetailNotes = signal<string>('');
  readonly notesSaveMessage = signal<string | null>(null);

  // 手機版學員選擇器展開狀態（768px 以上選擇器恆為展開的側欄，不讀取此狀態）
  readonly isStudentPickerOpen = signal<boolean>(false);
  readonly detailPanel = viewChild<ElementRef<HTMLElement>>('studentDetailPanel');

  // 儲值確認彈窗
  readonly packPurchase = signal<TicketPackPurchaseDraft | null>(null);
  readonly packPurchasePending = signal<boolean>(false);
  readonly packPurchaseError = signal<string | null>(null);
  readonly packPurchaseMessage = signal<string | null>(null);
  /** 本次彈窗曾有無法確認之儲值，關閉時須重新載入餘額 */
  private packPurchaseUnconfirmed = false;
  private readonly packPurchaseConfirm = viewChild<ElementRef<HTMLButtonElement>>('packPurchaseConfirm');

  // 模糊過濾學員清單
  readonly filteredStudentsForHistory = computed(() => {
    const list = this.studentsWithPacks();
    const kw = this.studentSearchKeyword().trim().toLowerCase();
    if (!kw) return list;
    return list.filter(s =>
      s.name.toLowerCase().includes(kw) ||
      (s.phone && s.phone.includes(kw)) ||
      (s.emergencyContact && s.emergencyContact.toLowerCase().includes(kw)) ||
      (s.notes && s.notes.toLowerCase().includes(kw))
    );
  });

  // 當前選取查看的學員檔案（若未手動選取則預設選取過濾清單或全體學員的第一位）
  readonly selectedStudentForHistory = computed<StudentWithActivePack | null>(() => {
    const id = this.selectedStudentIdForHistory();
    const filtered = this.filteredStudentsForHistory();
    const all = this.studentsWithPacks();

    if (id) {
      const found = all.find(s => s.id === id);
      if (found) return found;
    }

    if (filtered.length > 0) return filtered[0];
    if (all.length > 0) return all[0];
    return null;
  });

  // 當前選取學員的完整上課歷程（依時間降冪）
  readonly selectedStudentAttendanceHistory = computed<StudentAttendanceHistoryItem[]>(() => {
    const stu = this.selectedStudentForHistory();
    if (!stu) return [];
    return this.state.getStudentAttendanceHistory(stu.id);
  });

  // 當前選取學員的所有票卡歷史（依購買日期降冪）
  readonly selectedStudentPacksHistory = computed<TicketPack[]>(() => {
    const stu = this.selectedStudentForHistory();
    if (!stu) return [];
    return this.state.getStudentTicketPacks(stu.id);
  });

  // 當前選取學員的出席與票卡統計
  readonly selectedStudentStats = computed(() => {
    const history = this.selectedStudentAttendanceHistory();
    const stu = this.selectedStudentForHistory();
    let attended = 0;
    let advanceLeave = 0;
    let lateLeave = 0;
    let absent = 0;

    for (const item of history) {
      switch (item.record.status) {
        case 'attended':
          attended++;
          break;
        case 'leave_advance':
          advanceLeave++;
          break;
        case 'leave_late':
          lateLeave++;
          break;
        case 'absent':
          absent++;
          break;
      }
    }

    return {
      totalAttended: attended,
      totalAdvanceLeave: advanceLeave,
      totalLateLeave: lateLeave,
      totalAbsent: absent,
      totalSessionsEnrolled: history.length,
      remainingCount: stu?.totalRemainingCount ?? stu?.activePack?.remainingCount ?? 0,
      activePackType: stu?.activePack?.type
    };
  });

  // 僅追蹤選取學員 id（票卡異動或回滾不會觸發，避免誤清除剛設定之微調錯誤提示）
  private readonly selectedHistoryStudentId = computed<string | null>(
    () => this.selectedStudentForHistory()?.id ?? null
  );

  constructor() {
    // 離開頁面時清除已顯示之訊息；離開後才抵達者保留至下次進入頁面
    this.destroyRef.onDestroy(() => this.state.studentCreateError.set(null));

    // 監聽選取學員變動，同步載入該學員最新備註
    effect(() => {
      const stu = this.selectedStudentForHistory();
      this.editingDetailNotes.set(stu?.notes || '');
      this.notesSaveMessage.set(null);
    }, { allowSignalWrites: true });

    // 切換學員時清除上一位學員之票卡微調錯誤提示
    effect(() => {
      this.selectedHistoryStudentId();
      this.state.packAdjustError.set(null);
      this.packPurchaseMessage.set(null);
    }, { allowSignalWrites: true });
  }

  // 新增學員彈窗 Signals
  readonly showAddStudentModal = signal<boolean>(false);
  readonly newStudentName = signal<string>('');
  readonly newStudentPhone = signal<string>('');
  readonly newStudentEmergencyContact = signal<string>('');
  readonly newStudentNotes = signal<string>('');
  readonly newStudentPackType = signal<'none' | '5_class' | '10_class' | 'trial'>('10_class');
  readonly addStudentError = signal<string | null>(null);

  // 編輯學員彈窗 Signals
  readonly showEditStudentModal = signal<boolean>(false);
  readonly editingStudentId = signal<string | null>(null);
  readonly editStudentName = signal<string>('');
  readonly editStudentPhone = signal<string>('');
  readonly editStudentEmergencyContact = signal<string>('');
  readonly editStudentNotes = signal<string>('');
  readonly editStudentError = signal<string | null>(null);

  // 開啟新增學員彈窗
  openAddStudentModal(): void {
    this.addStudentError.set(null);
    this.newStudentName.set('');
    this.newStudentPhone.set('');
    this.newStudentEmergencyContact.set('');
    this.newStudentNotes.set('');
    this.newStudentPackType.set(this.isAdmin() ? '10_class' : 'none');
    this.showAddStudentModal.set(true);
  }

  closeAddStudentModal(): void {
    this.showAddStudentModal.set(false);
    this.addStudentError.set(null);
  }

  submitAddStudent(): void {
    const name = this.newStudentName().trim();
    const phone = this.newStudentPhone().trim();
    const emergencyContact = this.newStudentEmergencyContact().trim();
    const notes = this.newStudentNotes().trim();
    const packType = this.newStudentPackType();

    if (!name) {
      this.addStudentError.set('請輸入學員姓名');
      return;
    }

    // 若填寫電話，檢查是否已被其他學員註冊
    if (phone) {
      const existing = this.state.students().find(s => s.phone && s.phone === phone);
      if (existing) {
        this.addStudentError.set(`此電話已被學員【${existing.name}】使用`);
        return;
      }
    }

    this.state.addStudent({
      name,
      phone: phone || undefined,
      emergencyContact: emergencyContact || undefined,
      notes: notes || undefined,
      initialPackType: this.isAdmin() ? packType : 'none'
    });

    this.closeAddStudentModal();
  }

  // 開啟編輯學員彈窗
  openEditStudentModal(student: StudentWithActivePack): void {
    this.editStudentError.set(null);
    this.editingStudentId.set(student.id);
    this.editStudentName.set(student.name);
    this.editStudentPhone.set(student.phone || '');
    this.editStudentEmergencyContact.set(student.emergencyContact || '');
    this.editStudentNotes.set(student.notes || '');
    this.showEditStudentModal.set(true);
  }

  closeEditStudentModal(): void {
    this.showEditStudentModal.set(false);
    this.editingStudentId.set(null);
    this.editStudentError.set(null);
  }

  submitEditStudent(): void {
    const studentId = this.editingStudentId();
    if (!studentId) return;

    const name = this.editStudentName().trim();
    const phone = this.editStudentPhone().trim();
    const emergencyContact = this.editStudentEmergencyContact().trim();
    const notes = this.editStudentNotes().trim();

    if (!name) {
      this.editStudentError.set('學員姓名不能為空');
      return;
    }

    // 若填寫電話，檢查是否與其他學員衝突
    if (phone) {
      const conflict = this.state.students().find(s => s.phone && s.phone === phone && s.id !== studentId);
      if (conflict) {
        this.editStudentError.set(`電話號碼已被其他學員【${conflict.name}】使用`);
        return;
      }
    }

    this.state.updateStudent(studentId, {
      name,
      phone: phone || null,
      emergencyContact: emergencyContact || null,
      notes: notes || null
    });

    this.closeEditStudentModal();
    alert(`✅ 已更新學員【${name}】的資料！`);
  }

  // 刪除 / 減少學員
  handleDeleteStudent(student: StudentWithActivePack): void {
    if (
      confirm(
        `⚠️ 確定要從班級名單中移除【${student.name}】嗎？\n\n該學員的所有票卡與出勤預約記錄亦將同步清除。`
      )
    ) {
      this.state.deleteStudent(student.id);
      alert(`已成功將【${student.name}】自班級名單中移除。`);
    }
  }

  // 開啟儲值確認彈窗
  handleAddPack(student: StudentWithActivePack, type: '5_class' | '10_class' | 'trial'): void {
    if (!this.isAdmin()) return;
    if (type === 'trial' && this.state.hasPurchasedTrial(student.id)) {
      alert(`【${student.name}】已曾購買過體驗課，每位學員終身限購 1 次！請選購 5 堂或 10 堂常規方案。`);
      return;
    }
    this.packPurchaseError.set(null);
    this.packPurchaseMessage.set(null);
    this.packPurchase.set({
      packId: this.state.newTicketPackId(), studentId: student.id, studentName: student.name, type, ...TICKET_PACK_PLANS[type]
    });
    this.focusPackPurchaseConfirm();
  }

  closePackPurchase(): void {
    if (this.packPurchasePending()) return;
    this.packPurchase.set(null);
    if (this.packPurchaseUnconfirmed) {
      this.packPurchaseUnconfirmed = false;
      this.state.reloadStudents();
    }
  }

  submitPackPurchase(): void {
    const draft = this.packPurchase();
    if (!draft || this.packPurchasePending()) return;

    this.packPurchasePending.set(true);
    this.packPurchaseError.set(null);
    this.state.addTicketPack(
      draft.studentId, draft.type, draft.count, draft.validityDays, undefined, draft.packId
    ).pipe(
      finalize(() => this.packPurchasePending.set(false)),
      takeUntilDestroyed(this.destroyRef)
    ).subscribe(result => {
      this.packPurchasePending.set(false);
      if (result.success) {
        this.packPurchaseUnconfirmed = false;
        this.closePackPurchase();
        this.packPurchaseMessage.set(result.message);
      } else {
        if (result.unconfirmed) this.packPurchaseUnconfirmed = true;
        this.packPurchaseError.set(result.message);
        this.focusPackPurchaseConfirm();
      }
    });
  }

  /** 送出時停用按鈕會失去焦點，失敗後須移回，Escape 才能關閉彈窗 */
  private focusPackPurchaseConfirm(): void {
    afterNextRender(() => this.packPurchaseConfirm()?.nativeElement.focus(), { injector: this.injector });
  }

  // 票卡方案顯示名稱
  packPlanLabel(pack: TicketPack): string {
    return pack.type === 'trial' ? '單堂體驗課方案' : `${pack.totalCount} 堂常規方案`;
  }

  // 逐堂微調按鈕無障礙標籤：以可見文字開頭並標示所屬票卡
  packAdjustLabel(pack: TicketPack, delta: TicketPackAdjustDelta): string {
    const action = delta === 1 ? '+1 增加 1 堂' : '-1 扣減 1 堂';
    return `${action}：${this.packPlanLabel(pack)}（購於 ${pack.purchaseDate}）`;
  }

  // 管理員逐堂微調單張票卡剩餘堂數 (+1 / -1)
  handleAdjustPack(student: StudentWithActivePack, pack: TicketPack, delta: TicketPackAdjustDelta): void {
    if (!this.isAdmin()) return;
    if (delta === -1 && pack.remainingCount <= 0) return;

    const nextRemaining = pack.remainingCount + delta;
    const planLabel = this.packPlanLabel(pack);
    const directionLabel = delta === 1 ? '+1 堂' : '-1 堂';
    if (!confirm(`確定為【${student.name}】的「${planLabel}」調整 ${directionLabel} 嗎？\n調整後剩餘 ${nextRemaining} 堂。`)) {
      return;
    }

    const res = this.state.adjustTicketPackCount(pack.id, delta);
    if (!res.success) {
      alert(res.message);
    }
  }

  // 手機版學員選擇器展開 / 收合
  toggleStudentPicker(): void {
    this.isStudentPickerOpen.update(open => !open);
  }

  // 切換選取的學員檢視
  selectStudentForHistory(studentId: string): void {
    this.isStudentPickerOpen.set(false);
    this.selectedStudentIdForHistory.set(studentId);
    const stu = this.studentsWithPacks().find(s => s.id === studentId);
    this.editingDetailNotes.set(stu?.notes || '');
    this.notesSaveMessage.set(null);
    this.state.packAdjustError.set(null);

    // 手機上選擇器收合後版面高度改變，待重新渲染後再捲動至明細頂端
    if (this.document.defaultView?.matchMedia?.('(max-width: 767px)').matches) {
      afterNextRender(() => this.scrollDetailIntoView(), { injector: this.injector });
    }
  }

  private scrollDetailIntoView(): void {
    this.detailPanel()?.nativeElement.scrollIntoView({ behavior: 'smooth', block: 'start' });
  }

  // 儲存學員備註
  saveStudentNotes(): void {
    const stu = this.selectedStudentForHistory();
    if (!stu) return;

    this.state.updateStudentNotes(stu.id, this.editingDetailNotes());
    this.notesSaveMessage.set('✅ 備註已成功儲存！');
    setTimeout(() => {
      this.notesSaveMessage.set(null);
    }, 2500);
  }

  // 檢視放大簽名
  openSignatureModal(name: string, time: string, imgUrl?: string): void {
    if (!imgUrl) return;
    this.viewingSignature.set({ name, time, imgUrl });
  }

  closeSignatureModal(): void {
    this.viewingSignature.set(null);
  }
}
