import { ComponentFixture, TestBed } from '@angular/core/testing';
import { provideRouter } from '@angular/router';
import { provideHttpClient } from '@angular/common/http';
import { HttpTestingController, provideHttpClientTesting } from '@angular/common/http/testing';
import { throwError } from 'rxjs';
import { TeacherProfileComponent } from './teacher-profile.component';
import { AuthService, BalletStateService, TeacherProfile, User } from '@libs/ballet/data-access';

const API_URL = 'http://localhost:8010/api/v1';
const PROFILES_URL = `${API_URL}/teacher-profiles`;

// 教師預設對齊種子教師 usr-teacher（teacher-1.userId），以符合本人所有權檢查
function createUser(role: User['role'], displayName = '測試使用者', id?: string): User {
  return { id: id ?? (role === 'teacher' ? 'usr-teacher' : `${role}-test-id`), displayName, role, isLinked: true };
}

function blankProfile(id: string, userId: string, name: string): TeacherProfile {
  return {
    id, userId, name, englishName: '', title: '', quote: '', bio: '', avatarInitials: '',
    yearsOfExperience: 0, totalStudentsTaught: 0, credentials: [], specialties: [],
    philosophyPoints: [], timeline: [], showcaseClasses: [], studioLocation: '', contactNote: ''
  };
}

describe('TeacherProfileComponent (師資介紹與教學理念單元測試)', () => {
  let component: TeacherProfileComponent;
  let fixture: ComponentFixture<TeacherProfileComponent>;
  let stateService: BalletStateService;
  let authService: AuthService;

  beforeEach(async () => {
    localStorage.clear();
    await TestBed.configureTestingModule({
      imports: [TeacherProfileComponent],
      providers: [
        BalletStateService,
        AuthService,
        provideRouter([])
      ]
    }).compileComponents();

    stateService = TestBed.inject(BalletStateService);
    stateService.resetMockData();
    authService = TestBed.inject(AuthService);

    fixture = TestBed.createComponent(TeacherProfileComponent);
    component = fixture.componentInstance;
    fixture.detectChanges();
  });

  afterEach(() => {
    localStorage.clear();
  });

  describe('1. 元件建立與預設資料渲染', () => {
    it('應成功建立 TeacherProfileComponent 元件實例', () => {
      expect(component).toBeTruthy();
    });

    it('應正確載入預設師資姓名與英文名稱', () => {
      const profile = component.teacher();
      expect(profile.name).toBe('林映璇');
      expect(profile.englishName).toBe('Cynthia Lin');

      const nativeEl: HTMLElement = fixture.nativeElement;
      expect(nativeEl.textContent).toContain('林映璇');
      expect(nativeEl.textContent).toContain('Cynthia Lin');
      expect(nativeEl.textContent).toContain('Triple-D 芭蕾藝術總監 / 首席導師');
    });

    it('應正確顯示 RAD 及 ABT 專業認證資格標籤', () => {
      const nativeEl: HTMLElement = fixture.nativeElement;
      expect(nativeEl.textContent).toContain('英國皇家舞蹈學院 RAD 註冊教師 (RTS)');
      expect(nativeEl.textContent).toContain('美國芭蕾舞劇院 ABT® 認證國家培訓導師');
    });

    it('應正確渲染教學三大核心理念', () => {
      const nativeEl: HTMLElement = fixture.nativeElement;
      expect(nativeEl.textContent).toContain('精準肌群認知與安全第一');
      expect(nativeEl.textContent).toContain('動作背後的音樂呼吸');
      expect(nativeEl.textContent).toContain('個人節奏的優雅累積');
    });

    it('應正確渲染藝術經歷里程碑與代表課程', () => {
      const nativeEl: HTMLElement = fixture.nativeElement;
      expect(nativeEl.textContent).toContain('歐洲市立芭蕾舞團');
      expect(nativeEl.textContent).toContain('成人優雅芭蕾美姿體雕班');
      expect(nativeEl.textContent).toContain('敦南日光舞蹈排練室');
    });

    it('僅一位老師時不渲染 .teacher-selector-bar，且離線模式不顯示載入卡片', () => {
      expect(fixture.nativeElement.querySelector('.teacher-selector-bar')).toBeNull();
      expect(fixture.nativeElement.querySelector('.loading-profile-card')).toBeNull();
    });
  });

  describe('2. 編輯模式互動與草稿資料綁定', () => {
    beforeEach(() => {
      authService.currentUser.set(createUser('teacher', '導師測試'));
      fixture.detectChanges();
    });

    it('導師身分應渲染編輯按鈕容器 .header-actions', () => {
      const headerActions = fixture.nativeElement.querySelector('.header-actions');
      expect(headerActions).not.toBeNull();
    });

    it('預設 isEditing 應為 false，且不顯示編輯表單', () => {
      expect(component.isEditing()).toBeFalse();
      const editCard = fixture.nativeElement.querySelector('.edit-card-section');
      expect(editCard).toBeNull();
    });

    it('呼叫 startEditing() 應切換為編輯模式並載入當前資料至草稿 Signals', () => {
      component.startEditing();
      expect(component.isEditing()).toBeTrue();

      const current = component.teacher();
      expect(component.draftQuote()).toBe(current.quote);
      expect(component.draftBio()).toBe(current.bio);
      expect(component.draftContactNote()).toBe(current.contactNote);
      expect(component.draftCredentials()).toEqual(current.credentials);
      expect(component.draftShowcaseClasses()).toEqual(current.showcaseClasses);

      fixture.detectChanges();
      const editCard = fixture.nativeElement.querySelector('.edit-card-section');
      expect(editCard).not.toBeNull();
    });

    it('呼叫 cancelEditing() 應退出編輯模式且不修改 BalletStateService 狀態', () => {
      const initialQuote = component.teacher().quote;
      component.startEditing();
      component.draftQuote.set('此草稿變更應在取消後被捨棄');

      component.cancelEditing();
      expect(component.isEditing()).toBeFalse();
      expect(stateService.teacherProfile().quote).toBe(initialQuote);
    });

    it('呼叫 saveProfile() 應更新 BalletStateService 並同步反映於畫面', () => {
      component.startEditing();
      component.draftQuote.set('芭蕾是流動的雕塑，每一次延伸皆為專注的美好。');
      component.draftBio.set('更新之簡介：深耕成人舞蹈教學十五載，引導學員建立身心平衡。');
      component.draftContactNote.set('歡迎至敦南日光舞蹈排練室親臨體驗或洽詢官方 LINE@。');

      component.saveProfile();

      expect(component.isEditing()).toBeFalse();
      expect(component.saveSuccessMessage()).toBe('師資資料已成功更新並完成儲存');

      const updated = stateService.teacherProfile();
      expect(updated.quote).toBe('芭蕾是流動的雕塑，每一次延伸皆為專注的美好。');
      expect(updated.bio).toBe('更新之簡介：深耕成人舞蹈教學十五載，引導學員建立身心平衡。');
      expect(updated.contactNote).toBe('歡迎至敦南日光舞蹈排練室親臨體驗或洽詢官方 LINE@。');

      fixture.detectChanges();
      const nativeEl: HTMLElement = fixture.nativeElement;
      expect(nativeEl.textContent).toContain('芭蕾是流動的雕塑，每一次延伸皆為專注的美好。');
    });
  });

  describe('3. 學員與訪客權限', () => {
    const readOnlyCases: { label: string; user: User | null }[] = [
      { label: '學員 (student)', user: createUser('student', '學員測試') },
      { label: '訪客 (未登入)', user: null }
    ];

    readOnlyCases.forEach(({ label, user }) => {
      describe(`${label} 唯讀`, () => {
        beforeEach(() => {
          authService.currentUser.set(user);
          fixture.detectChanges();
        });

        it('不應渲染編輯按鈕容器 .header-actions', () => {
          const headerActions = fixture.nativeElement.querySelector('.header-actions');
          expect(headerActions).toBeNull();
        });

        it('不應渲染 .btn-edit-toggle 編輯按鈕', () => {
          const editToggle = fixture.nativeElement.querySelector('.btn-edit-toggle');
          expect(editToggle).toBeNull();
        });

        it('呼叫 startEditing() 應被阻擋，不進入編輯模式且不顯示編輯卡片', () => {
          component.startEditing();
          fixture.detectChanges();

          expect(component.isEditing()).toBeFalse();
          const editCard = fixture.nativeElement.querySelector('.edit-card-section');
          expect(editCard).toBeNull();
        });

        it('呼叫 saveProfile() 應被阻擋，不修改 BalletStateService 狀態', () => {
          const initialQuote = stateService.teacherProfile().quote;
          component.draftQuote.set('學員或訪客不應能寫入的草稿');

          component.saveProfile();

          expect(stateService.teacherProfile().quote).toBe(initialQuote);
          expect(component.saveSuccessMessage()).toBeNull();
        });
      });
    });
  });

  describe('4. 角色權限矩陣', () => {
    const cases: { label: string; user: User | null; canEdit: boolean; canEditName: boolean }[] = [
      { label: '管理員', user: createUser('admin', '管理員'), canEdit: true, canEditName: true },
      { label: '教師本人', user: createUser('teacher', '林映璇'), canEdit: true, canEditName: false },
      { label: '其他教師', user: createUser('teacher', '陳雅筑', 'usr-teacher-2'), canEdit: false, canEditName: false },
      { label: '學員', user: createUser('student', '學員測試'), canEdit: false, canEditName: false },
      { label: '訪客', user: null, canEdit: false, canEditName: false }
    ];

    cases.forEach(c => {
      it(`${c.label}：canEdit=${c.canEdit}、canEditName=${c.canEditName}，編輯容器依權限渲染`, () => {
        authService.currentUser.set(c.user);
        fixture.detectChanges();

        expect(component.canEdit()).toBe(c.canEdit);
        expect(component.canEditName()).toBe(c.canEditName);
        expect(!!fixture.nativeElement.querySelector('.header-actions')).toBe(c.canEdit);

        component.startEditing();
        fixture.detectChanges();
        expect(component.isEditing()).toBe(c.canEdit);
        expect(!!fixture.nativeElement.querySelector('.edit-card-section')).toBe(c.canEdit);
      });
    });
  });

  describe('5. 姓名欄位鎖定', () => {
    it('教師本人編輯時不渲染姓名輸入框、顯示唯讀提示，且儲存 payload 不帶入姓名', () => {
      authService.currentUser.set(createUser('teacher', '林映璇'));
      fixture.detectChanges();
      const saveSpy = spyOn(stateService, 'saveTeacherProfile').and.callThrough();

      component.startEditing();
      fixture.detectChanges();
      expect(fixture.nativeElement.querySelector('#draftName')).toBeNull();
      expect(fixture.nativeElement.querySelector('#draftEnglishName')).toBeNull();
      expect(fixture.nativeElement.querySelector('.name-locked-note')).not.toBeNull();

      component.draftName.set('竄改姓名');
      component.draftEnglishName.set('Hacked');
      component.saveProfile();

      const payload = saveSpy.calls.mostRecent().args[1];
      expect('name' in payload).toBeFalse();
      expect('englishName' in payload).toBeFalse();
      expect(stateService.teacherProfile().name).toBe('林映璇');
      expect(stateService.teacherProfile().englishName).toBe('Cynthia Lin');
    });

    it('管理員可編輯並儲存姓名與英文姓名', () => {
      authService.currentUser.set(createUser('admin', '管理員'));
      fixture.detectChanges();
      component.startEditing();
      fixture.detectChanges();
      expect(fixture.nativeElement.querySelector('#draftName')).not.toBeNull();
      expect(fixture.nativeElement.querySelector('#draftEnglishName')).not.toBeNull();
      expect(fixture.nativeElement.querySelector('.name-locked-note')).toBeNull();

      component.draftName.set('  林映璇老師  ');
      component.draftEnglishName.set(' Cynthia L. ');
      component.saveProfile();

      expect(stateService.teacherProfile().name).toBe('林映璇老師');
      expect(stateService.teacherProfile().englishName).toBe('Cynthia L.');
    });

    it('管理員姓名空白時顯示錯誤橫幅並維持編輯模式', () => {
      authService.currentUser.set(createUser('admin', '管理員'));
      fixture.detectChanges();
      component.startEditing();
      component.draftName.set('   ');
      component.saveProfile();
      fixture.detectChanges();

      expect(component.isEditing()).toBeTrue();
      expect(component.saveErrorMessage()).toBe('請輸入教師姓名');
      expect(fixture.nativeElement.querySelector('.alert-error-banner')?.textContent).toContain('請輸入教師姓名');
      expect(stateService.teacherProfile().name).toBe('林映璇');
    });
  });

  describe('6. 清單欄位增刪改與空白項目剔除', () => {
    beforeEach(() => {
      authService.currentUser.set(createUser('teacher', '林映璇'));
      fixture.detectChanges();
      component.startEditing();
      fixture.detectChanges();
    });

    it('點擊新增 / 移除按鈕應增減證照編輯列', () => {
      const rows = (): number => fixture.nativeElement.querySelectorAll('.credentials-edit .edit-array-row').length;
      expect(rows()).toBe(3);

      (fixture.nativeElement.querySelector('.credentials-edit .btn-add-item') as HTMLButtonElement).click();
      fixture.detectChanges();
      expect(rows()).toBe(4);

      (fixture.nativeElement.querySelector('.credentials-edit .btn-remove-item') as HTMLButtonElement).click();
      fixture.detectChanges();
      expect(rows()).toBe(3);
      expect(component.draftCredentials()[0]).toBe('美國芭蕾舞劇院 ABT® 認證國家培訓導師');
    });

    it('行內輸入應更新對應草稿項目', () => {
      const input = fixture.nativeElement.querySelector('.specialties-edit .edit-array-row input') as HTMLInputElement;
      input.value = '成人芭蕾入門';
      input.dispatchEvent(new Event('input'));
      expect(component.draftSpecialties()[0]).toBe('成人芭蕾入門');
    });

    it('清單全部移除時不渲染空的 .edit-array-list，改顯示提示文字', () => {
      while (component.draftCredentials().length > 0) component.removeCredential(0);
      fixture.detectChanges();
      expect(fixture.nativeElement.querySelector('.credentials-edit .edit-array-list')).toBeNull();
      expect(fixture.nativeElement.querySelector('.credentials-edit .empty-array-hint')).not.toBeNull();
    });

    it('儲存時應 trim 並剔除所有清單之空白項目，數值不得小於 0', () => {
      component.updateCredential(0, '  RAD 註冊教師  ');
      component.addCredential();
      component.removeSpecialty(0);
      component.addSpecialty();
      component.updateSpecialty(3, '   ');
      component.addPhilosophyPoint();
      component.updatePhilosophyPoint(0, 'title', '  安全第一  ');
      component.addTimelineItem();
      component.updateTimelineItem(0, 'title', ' 創辦人 ');
      component.addShowcaseClass();
      component.addClassFocusPoint(0);
      component.updateClassFocusPoint(0, 0, ' 把桿暖身 ');
      component.removeClassFocusPoint(1, 0);
      component.draftTitle.set('  藝術總監  ');
      component.draftAvatarInitials.set(' YL ');
      component.draftYearsOfExperience.set(-3);
      component.draftTotalStudentsTaught.set(420);
      component.draftStudioLocation.set('  敦南排練室  ');

      component.saveProfile();

      const saved = stateService.teacherProfile();
      expect(saved.credentials).toEqual([
        'RAD 註冊教師',
        '美國芭蕾舞劇院 ABT® 認證國家培訓導師',
        'Pilates 核心皮拉提斯國際墊上與器械認證'
      ]);
      expect(saved.specialties).toEqual(['足尖技巧 (Pointe Work) 安全引導', '古典芭蕾經典變奏詮釋', '筋膜伸展與傷後修復訓練']);
      expect(saved.philosophyPoints.length).toBe(3);
      expect(saved.philosophyPoints[0].title).toBe('安全第一');
      expect(saved.timeline.length).toBe(4);
      expect(saved.timeline[0].title).toBe('創辦人');
      expect(saved.showcaseClasses.length).toBe(2);
      expect(saved.showcaseClasses[0].focusPoints).toEqual(['把桿暖身', '核心背肌收緊與肩頸延伸', '柔和音樂律動組合']);
      expect(saved.showcaseClasses[1].focusPoints).toEqual(['中間小跳與旋轉重心轉換', '經典變奏劇目實作']);
      expect(saved.title).toBe('藝術總監');
      expect(saved.avatarInitials).toBe('YL');
      expect(saved.yearsOfExperience).toBe(0);
      expect(saved.totalStudentsTaught).toBe(420);
      expect(saved.studioLocation).toBe('敦南排練室');
      expect(saved.name).toBe('林映璇');
    });
  });

  describe('7. 儲存失敗錯誤橫幅', () => {
    beforeEach(() => {
      authService.currentUser.set(createUser('teacher', '林映璇'));
      fixture.detectChanges();
      component.startEditing();
    });

    it('後端回傳 detail 時顯示於 .alert-error-banner 並維持編輯模式', () => {
      spyOn(stateService, 'saveTeacherProfile').and.returnValue(
        throwError(() => ({ error: { detail: '權限不足：教師不可修改姓名與英文姓名' } }))
      );
      component.saveProfile();
      fixture.detectChanges();

      expect(component.isEditing()).toBeTrue();
      expect(component.saveSuccessMessage()).toBeNull();
      expect(fixture.nativeElement.querySelector('.alert-error-banner')?.textContent).toContain('權限不足');
    });

    it('無可讀 detail 時顯示預設錯誤訊息', () => {
      spyOn(stateService, 'saveTeacherProfile').and.returnValue(
        throwError(() => ({ error: { detail: [{ msg: 'invalid' }] } }))
      );
      component.saveProfile();
      expect(component.saveErrorMessage()).toBe('儲存師資資料失敗，請稍後再試');
    });
  });

  describe('8. 編輯 / 預覽分頁與即時草稿預覽', () => {
    function el(selector: string): HTMLElement | null {
      return (fixture.nativeElement as HTMLElement).querySelector(selector);
    }

    function clickAndRender(selector: string): void {
      (el(selector) as HTMLElement).click();
      fixture.detectChanges();
    }

    function enterEditing(): void {
      component.startEditing();
      fixture.detectChanges();
    }

    beforeEach(() => {
      authService.currentUser.set(createUser('teacher', '林映璇'));
      fixture.detectChanges();
    });

    it('分頁列僅於編輯時渲染，預設為編輯分頁並顯示表單、不顯示卡片', () => {
      expect(el('.edit-tab-bar')).toBeNull();

      enterEditing();
      expect(el('.edit-tab-bar')).not.toBeNull();
      expect(component.editTab()).toBe('edit');
      expect(el('#teacher-edit-tab-edit')?.getAttribute('aria-selected')).toBe('true');
      expect(el('#teacher-edit-tab-preview')?.getAttribute('aria-selected')).toBe('false');
      expect(el('#teacher-edit-panel-edit .edit-form')).not.toBeNull();
      expect(el('.hero-profile-card')).toBeNull();
      expect(el('#teacher-edit-panel-preview')).toBeNull();
    });

    it('切換至預覽分頁時隱藏表單，卡片顯示草稿值且不修改狀態', () => {
      const original = stateService.teacherProfile();
      enterEditing();
      component.draftTitle.set('預覽用頭銜');
      component.draftBio.set('預覽用的導師簡介內容');

      clickAndRender('#teacher-edit-tab-preview');

      expect(component.editTab()).toBe('preview');
      expect(el('.edit-form')).toBeNull();
      expect(el('.preview-notice')?.textContent).toContain('以下為尚未儲存的預覽，確認無誤後請儲存');
      expect(el('#teacher-edit-panel-preview .hero-profile-card')).not.toBeNull();
      expect(el('.teacher-title')?.textContent).toContain('預覽用頭銜');
      expect(el('.bio-narrative')?.textContent).toContain('預覽用的導師簡介內容');
      expect(stateService.teacherProfile().title).toBe(original.title);
      expect(stateService.teacherProfile().bio).toBe(original.bio);
    });

    it('預覽時清空排練室與諮詢說明不渲染 .studio-info-card，清空證照不渲染 .credentials-badge-list', () => {
      enterEditing();
      component.draftStudioLocation.set('');
      component.draftContactNote.set('');
      component.draftCredentials.set([]);

      clickAndRender('#teacher-edit-tab-preview');

      expect(el('.hero-profile-card')).not.toBeNull();
      expect(el('.studio-info-card')).toBeNull();
      expect(el('.credentials-badge-list')).toBeNull();
    });

    it('自預覽返回編輯分頁時保留草稿值', async () => {
      enterEditing();
      component.draftQuote.set('切換分頁後仍應保留的草稿');

      clickAndRender('#teacher-edit-tab-preview');
      clickAndRender('.preview-notice .btn-cancel');
      await fixture.whenStable();
      fixture.detectChanges();

      expect(component.editTab()).toBe('edit');
      expect(component.draftQuote()).toBe('切換分頁後仍應保留的草稿');
      expect((el('#draftQuote') as HTMLTextAreaElement).value).toBe('切換分頁後仍應保留的草稿');
      expect(document.activeElement).toBe(el('#teacher-edit-tab-edit'));
    });

    it('於預覽橫幅點擊確認儲存應寫入狀態並結束編輯', () => {
      enterEditing();
      component.draftQuote.set('預覽確認後儲存的座右銘');

      clickAndRender('#teacher-edit-tab-preview');
      clickAndRender('.preview-notice .btn-save');

      expect(stateService.teacherProfile().quote).toBe('預覽確認後儲存的座右銘');
      expect(component.isEditing()).toBeFalse();
      expect(el('.edit-tab-bar')).toBeNull();
      expect(el('.preview-notice')).toBeNull();
      expect(el('.hero-profile-card')).not.toBeNull();
      expect(el('.quote-text')?.textContent).toContain('預覽確認後儲存的座右銘');
    });

    it('方向鍵於分頁列切換分頁與焦點，aria-controls 僅存在於作用中分頁', () => {
      enterEditing();
      const editTab = el('#teacher-edit-tab-edit') as HTMLButtonElement;
      const previewTab = el('#teacher-edit-tab-preview') as HTMLButtonElement;
      expect(editTab.getAttribute('aria-controls')).toBe('teacher-edit-panel-edit');
      expect(previewTab.hasAttribute('aria-controls')).toBeFalse();

      const right = new KeyboardEvent('keydown', { key: 'ArrowRight', bubbles: true, cancelable: true });
      editTab.dispatchEvent(right);
      fixture.detectChanges();

      expect(right.defaultPrevented).toBeTrue();
      expect(component.editTab()).toBe('preview');
      expect(document.activeElement).toBe(previewTab);
      expect(previewTab.getAttribute('aria-controls')).toBe('teacher-edit-panel-preview');
      expect(previewTab.getAttribute('tabindex')).toBe('0');
      expect(editTab.hasAttribute('aria-controls')).toBeFalse();
      expect(editTab.getAttribute('tabindex')).toBe('-1');

      previewTab.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowLeft', bubbles: true, cancelable: true }));
      fixture.detectChanges();

      expect(component.editTab()).toBe('edit');
      expect(document.activeElement).toBe(editTab);
      expect(el('.edit-form')).not.toBeNull();
    });

    it('管理員姓名空白時預覽回退原姓名；自預覽儲存則切回編輯分頁並顯示錯誤橫幅', () => {
      authService.currentUser.set(createUser('admin', '管理員'));
      fixture.detectChanges();
      enterEditing();
      component.draftName.set('   ');

      clickAndRender('#teacher-edit-tab-preview');
      expect(el('.teacher-name')?.textContent).toContain('林映璇');

      clickAndRender('.preview-notice .btn-save');

      expect(component.editTab()).toBe('edit');
      expect(component.isEditing()).toBeTrue();
      expect(el('.edit-form')).not.toBeNull();
      expect(el('.preview-notice')).toBeNull();
      expect(el('.alert-error-banner')?.textContent).toContain('請輸入教師姓名');
      expect(stateService.teacherProfile().name).toBe('林映璇');
    });

    it('預覽時代表課程連結為無作用之 span，非編輯時為導覽連結', () => {
      expect(el('.class-card-footer a.class-link-btn')).not.toBeNull();
      expect(el('.class-link-btn.is-inert')).toBeNull();

      enterEditing();
      clickAndRender('#teacher-edit-tab-preview');

      expect(el('.class-card-footer a')).toBeNull();
      const inert = el('.class-card-footer .class-link-btn.is-inert') as HTMLElement;
      expect(inert).not.toBeNull();
      expect(inert.tagName).toBe('SPAN');
      expect(inert.querySelector('svg')).toBeNull();
      expect(inert.hasAttribute('aria-disabled')).toBeFalse();
    });

    it('取消編輯後重新進入編輯應重置為編輯分頁', () => {
      enterEditing();
      clickAndRender('#teacher-edit-tab-preview');
      expect(component.editTab()).toBe('preview');

      component.cancelEditing();
      fixture.detectChanges();
      expect(el('.edit-tab-bar')).toBeNull();
      expect(el('.hero-profile-card')).not.toBeNull();

      enterEditing();
      expect(component.editTab()).toBe('edit');
      expect(el('.edit-form')).not.toBeNull();
      expect(el('#teacher-edit-panel-preview')).toBeNull();
    });
  });
});

describe('TeacherProfileComponent (後端載入狀態與多師資)', () => {
  let fixture: ComponentFixture<TeacherProfileComponent>;
  let component: TeacherProfileComponent;
  let httpMock: HttpTestingController;
  let authService: AuthService;
  let seeded: TeacherProfile;
  const second = blankProfile('tp-usr-teacher-2', 'usr-teacher-2', '陳雅筑');
  const admin = createUser('admin', '管理員');

  beforeEach(async () => {
    localStorage.clear();
    await TestBed.configureTestingModule({
      imports: [TeacherProfileComponent],
      providers: [provideHttpClient(), provideHttpClientTesting(), provideRouter([])]
    }).compileComponents();
    httpMock = TestBed.inject(HttpTestingController);
    authService = TestBed.inject(AuthService);
    seeded = TestBed.inject(BalletStateService).getDefaultTeacherProfile();
    // BalletStateService 建構子 refreshFromBackend() 之 forkJoin 請求；空 sessions 不觸發 attendance 請求
    httpMock.expectOne(`${API_URL}/courses`).flush([]);
    httpMock.expectOne(`${API_URL}/students`).flush([]);
    httpMock.expectOne(`${API_URL}/sessions`).flush([]);
  });

  afterEach(() => {
    httpMock.verify();
    localStorage.clear();
  });

  function render(user: User | null): void {
    authService.currentUser.set(user);
    fixture = TestBed.createComponent(TeacherProfileComponent);
    component = fixture.componentInstance;
    fixture.detectChanges();
  }

  function el(selector: string): Element | null {
    return (fixture.nativeElement as HTMLElement).querySelector(selector);
  }

  function text(): string {
    return (fixture.nativeElement as HTMLElement).textContent ?? '';
  }

  it('後端回應前僅顯示載入卡片，不顯示預設師資或任何空容器', () => {
    render(admin);
    expect(el('.loading-profile-card')).not.toBeNull();
    [
      '.hero-profile-card', '.empty-profile-card', '.teacher-selector-bar', '.header-actions',
      '.edit-card-section', '.credentials-badge-list', '.philosophy-grid', '.timeline-container', '.classes-grid'
    ].forEach(selector => expect(el(selector)).withContext(selector).toBeNull());
    expect(text()).not.toContain('林映璇');

    httpMock.expectOne(PROFILES_URL).flush([seeded]);
    fixture.detectChanges();
    expect(el('.loading-profile-card')).toBeNull();
    expect(el('.hero-profile-card')).not.toBeNull();
  });

  it('後端回傳空陣列時顯示空狀態卡片，不顯示預設師資與編輯容器', () => {
    render(admin);
    httpMock.expectOne(PROFILES_URL).flush([]);
    fixture.detectChanges();

    expect(el('.empty-profile-card')).not.toBeNull();
    expect(el('.hero-profile-card')).toBeNull();
    expect(el('.header-actions')).toBeNull();
    expect(el('.teacher-selector-bar')).toBeNull();
    expect(component.canEdit()).toBeFalse();
    expect(text()).not.toContain('林映璇');
  });

  it('網路錯誤時以內建預設師資作為離線回退', () => {
    const warnSpy = spyOn(console, 'warn');
    render(null);
    httpMock.expectOne(PROFILES_URL).error(new ProgressEvent('error'));
    fixture.detectChanges();

    expect(el('.loading-profile-card')).toBeNull();
    expect(el('.hero-profile-card')).not.toBeNull();
    expect(text()).toContain('林映璇');
    expect(warnSpy).toHaveBeenCalled();
  });

  it('首次載入遇 500 時顯示空狀態，不顯示內建預設師資', () => {
    spyOn(console, 'warn');
    render(admin);
    httpMock.expectOne(PROFILES_URL).flush({ detail: 'Internal Server Error' }, { status: 500, statusText: 'Internal Server Error' });
    fixture.detectChanges();

    expect(el('.loading-profile-card')).toBeNull();
    expect(el('.empty-profile-card')).not.toBeNull();
    expect(el('.hero-profile-card')).toBeNull();
    expect(el('.header-actions')).toBeNull();
    expect(text()).not.toContain('林映璇');
  });

  it('管理員於多位老師時可透過 .teacher-selector-bar 切換並編輯任一檔案', () => {
    render(admin);
    httpMock.expectOne(PROFILES_URL).flush([seeded, second]);
    fixture.detectChanges();

    const tabs = fixture.nativeElement.querySelectorAll('.teacher-selector-bar .teacher-tab-btn');
    expect(tabs.length).toBe(2);
    (tabs[1] as HTMLButtonElement).click();
    fixture.detectChanges();

    expect(component.teacher().id).toBe('tp-usr-teacher-2');
    expect(el('.header-actions')).not.toBeNull();
    expect(component.canEditName()).toBeTrue();
  });

  it('教師登入時先呼叫 /me 並預設顯示本人檔案；切換至他人檔案時隱藏編輯容器', () => {
    render(createUser('teacher', '陳雅筑', 'usr-teacher-2'));
    httpMock.expectOne(`${PROFILES_URL}/me`).flush(second);
    httpMock.expectOne(PROFILES_URL).flush([seeded, second]);
    fixture.detectChanges();

    expect(component.teacher().id).toBe('tp-usr-teacher-2');
    expect(el('.header-actions')).not.toBeNull();

    component.selectTeacher('teacher-1');
    fixture.detectChanges();
    expect(component.canEdit()).toBeFalse();
    expect(el('.header-actions')).toBeNull();
    expect(el('.edit-card-section')).toBeNull();
  });

  it('惰性建立之空白檔案不渲染任何空清單容器', () => {
    render(null);
    httpMock.expectOne(PROFILES_URL).flush([second]);
    fixture.detectChanges();

    [
      '.teacher-selector-bar', '.credentials-badge-list', '.specialties-block', '.philosophy-grid',
      '.timeline-container', '.classes-grid', '.quote-container', '.bio-narrative', '.teacher-title',
      '.teacher-en-name', '.studio-info-card', '.info-block'
    ].forEach(selector => expect(el(selector)).withContext(selector).toBeNull());
    expect(fixture.nativeElement.querySelectorAll('.empty-section-placeholder').length).toBe(4);
  });

  it('僅填寫排練室據點時 footer 只渲染單一 .info-block', () => {
    render(null);
    httpMock.expectOne(PROFILES_URL).flush([{ ...second, studioLocation: '敦南排練室' }]);
    fixture.detectChanges();

    expect(el('.studio-info-card')).not.toBeNull();
    expect(fixture.nativeElement.querySelectorAll('.studio-info-card .info-block').length).toBe(1);
    expect(text()).toContain('敦南排練室');
  });

  it('代表課程焦點為空時不渲染 .class-focus-section', () => {
    render(null);
    httpMock.expectOne(PROFILES_URL).flush([{
      ...second,
      showcaseClasses: [{ id: 'showcase-1', title: '基礎班', level: '初階', schedule: '每週六', focusPoints: [] }]
    }]);
    fixture.detectChanges();

    expect(el('.class-item-card')).not.toBeNull();
    expect(el('.class-focus-section')).toBeNull();
    expect(el('ul.focus-list')).toBeNull();
  });

  it('開關編輯不重新發送載入請求；登入身分變更時關閉編輯並重新載入', () => {
    render(admin);
    httpMock.expectOne(PROFILES_URL).flush([seeded]);
    fixture.detectChanges();

    component.startEditing();
    fixture.detectChanges();
    component.cancelEditing();
    fixture.detectChanges();
    component.startEditing();
    fixture.detectChanges();
    httpMock.expectNone(PROFILES_URL);

    authService.currentUser.set(createUser('student', '學員測試'));
    fixture.detectChanges();
    expect(component.isEditing()).toBeFalse();
    httpMock.expectOne(PROFILES_URL).flush([seeded]);
  });

  it('教師本人儲存時 PUT 不帶 name / englishName 並以回應更新畫面', () => {
    render(createUser('teacher', '林映璇'));
    httpMock.expectOne(`${PROFILES_URL}/me`).flush(seeded);
    httpMock.expectOne(PROFILES_URL).flush([seeded]);
    fixture.detectChanges();

    component.startEditing();
    component.draftQuote.set(' 新座右銘 ');
    component.saveProfile();

    const req = httpMock.expectOne(`${PROFILES_URL}/teacher-1`);
    expect(req.request.method).toBe('PUT');
    expect('name' in req.request.body).toBeFalse();
    expect('englishName' in req.request.body).toBeFalse();
    expect(req.request.body.quote).toBe('新座右銘');
    req.flush({ ...seeded, quote: '新座右銘' });
    fixture.detectChanges();

    expect(component.saveSuccessMessage()).toBe('師資資料已成功更新並完成儲存');
    expect(component.teacher().quote).toBe('新座右銘');
  });

  it('管理員 PUT 帶入 name / englishName；後端 403 時顯示錯誤橫幅並維持編輯', () => {
    render(admin);
    httpMock.expectOne(PROFILES_URL).flush([seeded]);
    fixture.detectChanges();

    component.startEditing();
    component.saveProfile();
    const req = httpMock.expectOne(`${PROFILES_URL}/teacher-1`);
    expect(req.request.body.name).toBe('林映璇');
    expect(req.request.body.englishName).toBe('Cynthia Lin');
    req.flush({ detail: '權限不足' }, { status: 403, statusText: 'Forbidden' });
    fixture.detectChanges();

    expect(component.isEditing()).toBeTrue();
    expect(el('.alert-error-banner')?.textContent).toContain('權限不足');
  });
});
