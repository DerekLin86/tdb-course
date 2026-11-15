import {
  ChangeDetectionStrategy,
  Component,
  DestroyRef,
  ElementRef,
  Injector,
  afterNextRender,
  computed,
  effect,
  inject,
  signal,
  untracked,
  viewChild
} from '@angular/core';
import { takeUntilDestroyed } from '@angular/core/rxjs-interop';
import { CommonModule, DOCUMENT } from '@angular/common';
import { FormsModule } from '@angular/forms';
import { RouterModule } from '@angular/router';
import {
  AuthService,
  BalletStateService,
  CareerMilestone,
  ClassShowcaseItem,
  CreateTeacherProfilePayload,
  TeacherPhilosophyPoint,
  TeacherProfile,
  UpdateTeacherProfilePayload
} from '@libs/ballet/data-access';

const SAVE_SUCCESS_MESSAGE = '師資資料已成功更新並完成儲存';
const SAVE_FAILED_MESSAGE = '儲存師資資料失敗，請稍後再試';
const NAME_REQUIRED_MESSAGE = '請輸入教師姓名';
const CREATE_FAILED_MESSAGE = '新增師資失敗，請稍後再試';

function replaceAt<T>(list: readonly T[], index: number, value: T): T[] {
  return list.map((item, i) => (i === index ? value : item));
}

function removeAt<T>(list: readonly T[], index: number): T[] {
  return list.filter((_, i) => i !== index);
}

function trimList(list: readonly string[]): string[] {
  return list.map(v => v.trim()).filter(v => v.length > 0);
}

function toNonNegativeInt(value: unknown): number {
  return Math.max(0, Math.floor(Number(value) || 0));
}

function toSaveErrorMessage(err: unknown): string {
  const detail = (err as { error?: { detail?: unknown } } | null)?.error?.detail;
  return typeof detail === 'string' && detail.trim() ? detail : SAVE_FAILED_MESSAGE;
}

/** 新增師資錯誤訊息：字串 detail 原樣顯示；Pydantic 422 陣列 detail 或其他錯誤一律顯示中文預設訊息 */
function toCreateErrorMessage(err: unknown): string {
  const detail = (err as { error?: { detail?: unknown } } | null)?.error?.detail;
  return typeof detail === 'string' && detail.trim() ? detail.trim() : CREATE_FAILED_MESSAGE;
}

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
  protected readonly auth = inject(AuthService);
  private readonly destroyRef = inject(DestroyRef);
  private readonly document = inject(DOCUMENT);
  private readonly injector = inject(Injector);

  readonly profiles = this.state.teacherProfiles;
  readonly teacher = this.state.teacherProfile;

  readonly isLoading = computed<boolean>(() => !this.state.teacherProfilesReady());
  readonly hasProfile = computed<boolean>(() => this.profiles().length > 0);
  readonly hasMultipleTeachers = computed<boolean>(() => this.profiles().length > 1);

  // 師資名單：多位老師時供切換；管理員一律顯示（承載新增師資）
  readonly rosterQuery = signal('');
  /** 窄螢幕名單展開狀態 */
  readonly isRosterOpen = signal(false);
  readonly showRoster = computed<boolean>(
    () => !this.isLoading() && (this.hasMultipleTeachers() || this.auth.isAdmin())
  );
  /** 依姓名或英文姓名篩選（去空白、不分大小寫）；空查詢或不足兩位老師（無搜尋框）時回傳全部 */
  readonly filteredProfiles = computed<TeacherProfile[]>(() => {
    const list = this.profiles();
    const query = this.rosterQuery().trim().toLowerCase();
    if (!query || list.length < 2) return list;
    return list.filter(
      p => p.name.toLowerCase().includes(query) || p.englishName.toLowerCase().includes(query)
    );
  });

  readonly isOwnProfile = computed<boolean>(() => {
    const user = this.auth.currentUser();
    return !!user && this.auth.isTeacher() && this.teacher().userId === user.id;
  });

  // 管理員可編輯任一檔案；教師僅能編輯本人檔案；學員與訪客唯讀
  readonly canEdit = computed<boolean>(
    () => !this.isLoading() && this.hasProfile() && (this.auth.isAdmin() || this.isOwnProfile())
  );

  // 僅管理員可編輯姓名與英文姓名
  readonly canEditName = computed<boolean>(() => this.auth.isAdmin());

  readonly isEditing = signal(false);
  readonly isSaving = signal(false);
  /** 編輯模式下之分頁：表單編輯或即時預覽 */
  readonly editTab = signal<'edit' | 'preview'>('edit');
  private editingProfileId = '';
  /** 新增代表課程之本地序號，確保草稿內 id 唯一 */
  private showcaseSeq = 0;

  // 純量草稿 Signals（保留既有 draftQuote / draftBio / draftContactNote 名稱）
  readonly draftName = signal('');
  readonly draftEnglishName = signal('');
  readonly draftTitle = signal('');
  readonly draftQuote = signal('');
  readonly draftBio = signal('');
  readonly draftAvatarInitials = signal('');
  readonly draftYearsOfExperience = signal<number>(0);
  readonly draftTotalStudentsTaught = signal<number>(0);
  readonly draftStudioLocation = signal('');
  readonly draftContactNote = signal('');

  // 清單草稿 Signals
  readonly draftCredentials = signal<string[]>([]);
  readonly draftSpecialties = signal<string[]>([]);
  readonly draftPhilosophyPoints = signal<TeacherPhilosophyPoint[]>([]);
  readonly draftTimeline = signal<CareerMilestone[]>([]);
  readonly draftShowcaseClasses = signal<ClassShowcaseItem[]>([]);

  // 儲存狀態通知
  readonly saveSuccessMessage = signal<string | null>(null);
  readonly saveErrorMessage = signal<string | null>(null);

  // 新增師資彈窗（僅管理員）
  readonly isCreateModalOpen = signal(false);
  readonly isSubmittingCreate = signal(false);
  readonly newTeacherName = signal('');
  readonly newTeacherEnglishName = signal('');
  readonly createErrorMessage = signal<string | null>(null);
  private readonly newTeacherNameInput = viewChild<ElementRef<HTMLInputElement>>('newTeacherNameInput');

  /** 草稿正規化結果（不含 name / englishName），儲存與預覽共用 */
  readonly draftPayload = computed<UpdateTeacherProfilePayload>(() => ({
    title: this.draftTitle().trim(),
    quote: this.draftQuote().trim(),
    bio: this.draftBio().trim(),
    avatarInitials: this.draftAvatarInitials().trim(),
    yearsOfExperience: toNonNegativeInt(this.draftYearsOfExperience()),
    totalStudentsTaught: toNonNegativeInt(this.draftTotalStudentsTaught()),
    credentials: trimList(this.draftCredentials()),
    specialties: trimList(this.draftSpecialties()),
    philosophyPoints: this.draftPhilosophyPoints()
      .map(p => ({ title: p.title.trim(), description: p.description.trim() }))
      .filter(p => p.title.length > 0 || p.description.length > 0),
    timeline: this.draftTimeline()
      .map(m => ({
        year: m.year.trim(),
        title: m.title.trim(),
        organization: m.organization.trim(),
        description: m.description.trim()
      }))
      .filter(m => m.year.length > 0 || m.title.length > 0 || m.organization.length > 0 || m.description.length > 0),
    showcaseClasses: this.draftShowcaseClasses()
      .map((c, idx) => ({
        id: c.id.trim() || `showcase-${idx + 1}`,
        title: c.title.trim(),
        level: c.level.trim(),
        schedule: c.schedule.trim(),
        focusPoints: trimList(c.focusPoints)
      }))
      .filter(c => c.title.length > 0 || c.level.length > 0 || c.schedule.length > 0 || c.focusPoints.length > 0),
    studioLocation: this.draftStudioLocation().trim(),
    contactNote: this.draftContactNote().trim()
  }));

  /** 以草稿覆寫目前檔案之預覽；僅管理員之姓名取自草稿，空白姓名回退原值 */
  readonly draftPreview = computed<TeacherProfile>(() => {
    const current = this.teacher();
    const preview: TeacherProfile = { ...current, ...this.draftPayload() };
    if (this.canEditName()) {
      preview.name = this.draftName().trim() || current.name;
      preview.englishName = this.draftEnglishName().trim();
    }
    return preview;
  });

  /** 卡片區塊顯示來源：編輯中為草稿預覽，否則為已儲存資料 */
  readonly profileView = computed<TeacherProfile>(() =>
    this.canEdit() && this.isEditing() ? this.draftPreview() : this.teacher()
  );

  /** 僅以登入身分（id + role）作為載入觸發鍵；同身分之 currentUser 物件更新不重新載入 */
  private readonly userKey = computed<string>(() => {
    const user = this.auth.currentUser();
    return user ? `${user.id}:${user.role}` : '';
  });

  constructor() {
    // 單一載入點：僅追蹤登入身分，其餘讀寫 untracked，開關編輯不會重發請求
    // 登入身分變更或元件銷毀時取消前一次載入訂閱
    effect(onCleanup => {
      this.userKey();
      const sub = untracked(() => {
        this.isEditing.set(false);
        return this.state.loadTeacherProfiles(this.auth.currentUser()).subscribe();
      });
      onCleanup(() => sub.unsubscribe());
    });
  }

  selectTeacher(profileId: string): void {
    // 編輯中禁止切換，避免靜默捨棄草稿
    if (this.isEditing()) return;
    this.isRosterOpen.set(false);
    this.clearMessages();
    this.state.selectTeacherProfile(profileId);
  }

  /** 窄螢幕名單展開 / 收合 */
  toggleRoster(): void {
    this.isRosterOpen.update(open => !open);
  }

  startEditing(): void {
    if (!this.canEdit()) return;
    const current = this.teacher();
    this.editingProfileId = current.id;
    this.draftName.set(current.name);
    this.draftEnglishName.set(current.englishName);
    this.draftTitle.set(current.title);
    this.draftQuote.set(current.quote);
    this.draftBio.set(current.bio);
    this.draftAvatarInitials.set(current.avatarInitials);
    this.draftYearsOfExperience.set(current.yearsOfExperience);
    this.draftTotalStudentsTaught.set(current.totalStudentsTaught);
    this.draftStudioLocation.set(current.studioLocation);
    this.draftContactNote.set(current.contactNote);
    this.draftCredentials.set([...current.credentials]);
    this.draftSpecialties.set([...current.specialties]);
    this.draftPhilosophyPoints.set(current.philosophyPoints.map(p => ({ ...p })));
    this.draftTimeline.set(current.timeline.map(m => ({ ...m })));
    this.draftShowcaseClasses.set(current.showcaseClasses.map(c => ({ ...c, focusPoints: [...c.focusPoints] })));
    this.clearMessages();
    this.editTab.set('edit');
    this.isRosterOpen.set(false);
    this.isEditing.set(true);
  }

  cancelEditing(): void {
    this.isEditing.set(false);
    this.clearMessages();
  }

  selectEditTab(tab: 'edit' | 'preview'): void {
    this.editTab.set(tab);
  }

  /** 預覽頁「返回編輯」：回到編輯分頁並保留草稿 */
  returnToEditTab(): void {
    this.focusEditTab();
  }

  /** 回到編輯分頁並將焦點移至編輯分頁按鈕，避免焦點落至 body */
  private focusEditTab(): void {
    this.editTab.set('edit');
    this.document.getElementById('teacher-edit-tab-edit')?.focus();
  }

  /** 分頁列鍵盤操作：左右方向鍵切換分頁並將焦點移至新分頁 */
  onEditTabKeydown(event: KeyboardEvent): void {
    if (event.key !== 'ArrowLeft' && event.key !== 'ArrowRight') return;
    event.preventDefault();
    const next = this.editTab() === 'edit' ? 'preview' : 'edit';
    this.editTab.set(next);
    const tablist = event.currentTarget as HTMLElement | null;
    tablist?.querySelector<HTMLElement>(`#teacher-edit-tab-${next}`)?.focus();
  }

  saveProfile(): void {
    if (!this.canEdit() || !this.isEditing() || this.isSaving()) return;

    // 複製 computed 結果，避免後續寫入 name / englishName 汙染快取
    const payload: UpdateTeacherProfilePayload = { ...this.draftPayload() };

    // 教師 payload 不帶 name / englishName；管理員須填寫姓名
    if (this.canEditName()) {
      const name = this.draftName().trim();
      if (!name) {
        this.saveSuccessMessage.set(null);
        this.saveErrorMessage.set(NAME_REQUIRED_MESSAGE);
        this.focusEditTab();
        return;
      }
      payload.name = name;
      payload.englishName = this.draftEnglishName().trim();
    }

    this.isSaving.set(true);
    this.clearMessages();
    this.state.saveTeacherProfile(this.editingProfileId, payload).pipe(takeUntilDestroyed(this.destroyRef)).subscribe({
      next: () => {
        this.isSaving.set(false);
        this.isEditing.set(false);
        this.saveSuccessMessage.set(SAVE_SUCCESS_MESSAGE);
      },
      error: (err: unknown) => {
        this.isSaving.set(false);
        this.saveErrorMessage.set(toSaveErrorMessage(err));
      }
    });
  }

  openCreateModal(): void {
    if (!this.auth.isAdmin() || this.isEditing() || this.isSubmittingCreate()) return;
    this.resetCreateForm();
    this.isCreateModalOpen.set(true);
    // 彈窗渲染後將焦點移入姓名欄位，使 Escape 與鍵盤操作立即作用於彈窗
    afterNextRender(() => this.newTeacherNameInput()?.nativeElement.focus(), { injector: this.injector });
  }

  closeCreateModal(): void {
    if (this.isSubmittingCreate()) return;
    this.isCreateModalOpen.set(false);
    this.resetCreateForm();
  }

  /** 送出新增師資：成功後關閉彈窗，新檔案已由 state 設為選取，直接進入編輯模式 */
  submitCreateTeacher(): void {
    if (this.isSubmittingCreate()) return;
    const name = this.newTeacherName().trim();
    if (!name) {
      this.createErrorMessage.set(NAME_REQUIRED_MESSAGE);
      return;
    }
    const payload: CreateTeacherProfilePayload = { name, englishName: this.newTeacherEnglishName().trim() };

    this.isSubmittingCreate.set(true);
    this.createErrorMessage.set(null);
    this.state.createTeacherProfile(payload).pipe(takeUntilDestroyed(this.destroyRef)).subscribe({
      next: () => {
        this.isSubmittingCreate.set(false);
        this.isCreateModalOpen.set(false);
        this.resetCreateForm();
        this.startEditing();
      },
      error: (err: unknown) => {
        this.isSubmittingCreate.set(false);
        this.createErrorMessage.set(toCreateErrorMessage(err));
      }
    });
  }

  // 專業證照
  addCredential(): void {
    this.draftCredentials.update(list => [...list, '']);
  }

  updateCredential(index: number, value: string): void {
    this.draftCredentials.update(list => replaceAt(list, index, value));
  }

  removeCredential(index: number): void {
    this.draftCredentials.update(list => removeAt(list, index));
  }

  // 專攻領域
  addSpecialty(): void {
    this.draftSpecialties.update(list => [...list, '']);
  }

  updateSpecialty(index: number, value: string): void {
    this.draftSpecialties.update(list => replaceAt(list, index, value));
  }

  removeSpecialty(index: number): void {
    this.draftSpecialties.update(list => removeAt(list, index));
  }

  // 教學理念
  addPhilosophyPoint(): void {
    this.draftPhilosophyPoints.update(list => [...list, { title: '', description: '' }]);
  }

  updatePhilosophyPoint(index: number, field: keyof TeacherPhilosophyPoint, value: string): void {
    this.draftPhilosophyPoints.update(list => replaceAt(list, index, { ...list[index], [field]: value }));
  }

  removePhilosophyPoint(index: number): void {
    this.draftPhilosophyPoints.update(list => removeAt(list, index));
  }

  // 經歷里程碑
  addTimelineItem(): void {
    this.draftTimeline.update(list => [...list, { year: '', title: '', organization: '', description: '' }]);
  }

  updateTimelineItem(index: number, field: keyof CareerMilestone, value: string): void {
    this.draftTimeline.update(list => replaceAt(list, index, { ...list[index], [field]: value }));
  }

  removeTimelineItem(index: number): void {
    this.draftTimeline.update(list => removeAt(list, index));
  }

  // 代表課程與內嵌課程焦點
  addShowcaseClass(): void {
    this.draftShowcaseClasses.update(list => {
      const usedIds = new Set(list.map(c => c.id));
      let id: string;
      do {
        id = `showcase-new-${++this.showcaseSeq}`;
      } while (usedIds.has(id));
      return [...list, { id, title: '', level: '', schedule: '', focusPoints: [] }];
    });
  }

  updateShowcaseClassField(index: number, field: 'title' | 'level' | 'schedule', value: string): void {
    this.draftShowcaseClasses.update(list => replaceAt(list, index, { ...list[index], [field]: value }));
  }

  removeShowcaseClass(index: number): void {
    this.draftShowcaseClasses.update(list => removeAt(list, index));
  }

  addClassFocusPoint(classIndex: number): void {
    this.draftShowcaseClasses.update(list =>
      replaceAt(list, classIndex, { ...list[classIndex], focusPoints: [...list[classIndex].focusPoints, ''] })
    );
  }

  updateClassFocusPoint(classIndex: number, pointIndex: number, value: string): void {
    this.draftShowcaseClasses.update(list =>
      replaceAt(list, classIndex, {
        ...list[classIndex],
        focusPoints: replaceAt(list[classIndex].focusPoints, pointIndex, value)
      })
    );
  }

  removeClassFocusPoint(classIndex: number, pointIndex: number): void {
    this.draftShowcaseClasses.update(list =>
      replaceAt(list, classIndex, {
        ...list[classIndex],
        focusPoints: removeAt(list[classIndex].focusPoints, pointIndex)
      })
    );
  }

  eventValue(event: Event): string {
    return (event.target as HTMLInputElement | HTMLTextAreaElement).value;
  }

  private resetCreateForm(): void {
    this.newTeacherName.set('');
    this.newTeacherEnglishName.set('');
    this.createErrorMessage.set(null);
  }

  private clearMessages(): void {
    this.saveSuccessMessage.set(null);
    this.saveErrorMessage.set(null);
  }
}
