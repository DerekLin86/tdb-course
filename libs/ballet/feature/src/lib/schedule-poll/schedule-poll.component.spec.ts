import { ComponentFixture, TestBed } from '@angular/core/testing';
import { provideRouter } from '@angular/router';
import { SchedulePollComponent } from './schedule-poll.component';
import { BalletStateService } from '@libs/ballet/data-access';

describe('SchedulePollComponent', () => {
  let component: SchedulePollComponent;
  let fixture: ComponentFixture<SchedulePollComponent>;
  let stateService: BalletStateService;

  beforeEach(async () => {
    localStorage.clear();
    await TestBed.configureTestingModule({
      imports: [SchedulePollComponent],
      providers: [provideRouter([])]
    }).compileComponents();

    fixture = TestBed.createComponent(SchedulePollComponent);
    component = fixture.componentInstance;
    stateService = TestBed.inject(BalletStateService);
    fixture.detectChanges();
  });

  it('should create and display the default winter schedule poll', () => {
    expect(component).toBeTruthy();
    const compiled = fixture.nativeElement as HTMLElement;
    expect(compiled.textContent).toContain('冬季成人優雅芭蕾新班開課時段意願調查');
    expect(component.currentPoll()?.slots.length).toBe(3);
  });

  it('should allow student to toggle slot selection and submit vote', () => {
    component.onStudentChange('stu-6');
    component.toggleSlotSelection('slot-w2');
    expect(component.isSlotSelected('slot-w2')).toBeTrue();

    component.submitVote();
    fixture.detectChanges();

    expect(component.actionFeedback()?.type).toBe('success');
    const updatedSlot = component.currentPoll()?.slots.find(s => s.id === 'slot-w2');
    expect(updatedSlot?.voterStudentIds).toContain('stu-6');
  });

  it('should switch to teacher decision matrix view and display ranked slots with threshold status', () => {
    component.switchViewMode('teacher');
    fixture.detectChanges();

    const summary = component.currentPollSummary();
    expect(summary).toBeTruthy();
    expect(summary?.rankedSlots[0].id).toBe('slot-w1');
    expect(summary?.rankedSlots[0].meetsThreshold).toBeTrue();

    const compiled = fixture.nativeElement as HTMLElement;
    expect(compiled.textContent).toContain('時段登記統計排序矩陣');
    expect(compiled.textContent).toContain('達標開課門檻');
  });

  it('should allow teacher to confirm a slot and close the poll', () => {
    component.switchViewMode('teacher');
    component.confirmSlotAndClose('slot-w1');
    fixture.detectChanges();

    expect(component.currentPoll()?.status).toBe('closed');
    expect(component.currentPoll()?.selectedSlotId).toBe('slot-w1');
  });
});
