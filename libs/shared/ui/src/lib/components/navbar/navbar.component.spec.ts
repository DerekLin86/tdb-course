import { ComponentFixture, TestBed } from '@angular/core/testing';
import { provideRouter } from '@angular/router';
import { NavbarComponent } from './navbar.component';
import { AccessibilityService } from '../../services/accessibility.service';

describe('NavbarComponent', () => {
  let component: NavbarComponent;
  let fixture: ComponentFixture<NavbarComponent>;
  let a11yService: AccessibilityService;

  beforeEach(async () => {
    await TestBed.configureTestingModule({
      imports: [NavbarComponent],
      providers: [provideRouter([]), AccessibilityService]
    }).compileComponents();

    fixture = TestBed.createComponent(NavbarComponent);
    component = fixture.componentInstance;
    a11yService = TestBed.inject(AccessibilityService);
    fixture.detectChanges();
  });

  it('應正確建立 Navbar 元件', () => {
    expect(component).toBeTruthy();
  });

  it('應呈現熟齡字體縮放切換控制項 (A, A+, A++)', () => {
    const el = fixture.nativeElement as HTMLElement;
    const buttons = el.querySelectorAll('.font-scale-control .scale-btn');
    expect(buttons.length).toBe(3);
  });

  it('點擊 A+ 按鈕應觸發 setFontScale("large") 並套用 active 狀態', () => {
    const el = fixture.nativeElement as HTMLElement;
    const btnLarge = el.querySelector('.scale-btn.scale-large') as HTMLButtonElement;
    expect(btnLarge).toBeTruthy();

    btnLarge.click();
    fixture.detectChanges();

    expect(a11yService.currentScale()).toBe('large');
    expect(btnLarge.classList.contains('active')).toBeTrue();
  });

  it('點擊 A++ 按鈕應觸發 setFontScale("xlarge")', () => {
    const el = fixture.nativeElement as HTMLElement;
    const btnXLarge = el.querySelector('.scale-btn.scale-xlarge') as HTMLButtonElement;
    expect(btnXLarge).toBeTruthy();

    btnXLarge.click();
    fixture.detectChanges();

    expect(a11yService.currentScale()).toBe('xlarge');
    expect(btnXLarge.classList.contains('active')).toBeTrue();
  });
});
