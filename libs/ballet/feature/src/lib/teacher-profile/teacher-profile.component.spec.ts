import { ComponentFixture, TestBed } from '@angular/core/testing';
import { provideRouter } from '@angular/router';
import { TeacherProfileComponent } from './teacher-profile.component';
import { BalletStateService } from '@libs/ballet/data-access';

describe('TeacherProfileComponent (師資介紹與教學理念單元測試)', () => {
  let component: TeacherProfileComponent;
  let fixture: ComponentFixture<TeacherProfileComponent>;
  let stateService: BalletStateService;

  beforeEach(async () => {
    localStorage.clear();
    await TestBed.configureTestingModule({
      imports: [TeacherProfileComponent],
      providers: [
        BalletStateService,
        provideRouter([])
      ]
    }).compileComponents();

    stateService = TestBed.inject(BalletStateService);
    stateService.resetMockData();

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
  });

  describe('2. 編輯模式互動與草稿資料綁定', () => {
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
});
