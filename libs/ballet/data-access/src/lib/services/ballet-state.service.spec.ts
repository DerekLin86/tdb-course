import { TestBed } from '@angular/core/testing';
import { Observable, of, throwError, EMPTY, Subject } from 'rxjs';
import { provideHttpClient, HttpErrorResponse } from '@angular/common/http';
import { provideHttpClientTesting, HttpTestingController } from '@angular/common/http/testing';
import { BalletStateService, SCHEDULE_POLL_CLOSED_MESSAGE } from './ballet-state.service';
import { BalletApiService } from './ballet-api.service';
import { newRandomId } from '../utils/random-id.util';
import { AuthService, AUTH_TOKEN_STORAGE_KEY, AUTH_USER_STORAGE_KEY } from './auth.service';
import {
  SchedulePoll,
  StudentSchedulePoll,
  StudentCoursePollOverview,
  PollStatus,
  PollStudentLinksResponse,
  PollImportSessionDraft
} from '../types/schedule-poll.type';
import { User } from '../types/user.type';
import { SaveResult } from '../types/api.type';
import { StudentWithActivePack, TicketPack } from '../types/student.type';
import {
  ClassSession,
  AttendanceRecord,
  AttendanceStatus,
  Course,
  CourseEnrollment,
  StudentBatchImportItem,
  StudentOwnAttendanceItem
} from '../types/attendance.type';
import { CreateTeacherProfilePayload, TeacherProfile, UpdateTeacherProfilePayload } from '../types/teacher.type';

/** 取得儲存結果；伺服器尚未回應時為 undefined */
function resultOf(save: Observable<SaveResult>): SaveResult | undefined {
  let result: SaveResult | undefined;
  save.subscribe(value => (result = value));
  return result;
}

/** 確認建立課堂成功並回傳建立後選取之課堂 */
function createdSession(service: BalletStateService, save: Observable<SaveResult>): ClassSession {
  expect(resultOf(save)?.success).toBeTrue();
  return service.currentSession()!;
}

/** 固定「現在」，以判斷課堂是否已結束；每次讀取遞增 1 毫秒，使以時間產生之編號不重複 */
function setClock(iso: string): void {
  let now = Date.parse(iso);
  const tick = (): number => now++;
  if (jasmine.isSpy(Date.now)) (Date.now as jasmine.Spy).and.callFake(tick);
  else spyOn(Date, 'now').and.callFake(tick);
}

describe('BalletStateService (防虧損與出缺勤業務邏輯測試 - 單機無網路相容性)', () => {
  let service: BalletStateService;

  beforeEach(() => {
    localStorage.clear();
    TestBed.configureTestingModule({});
    service = TestBed.inject(BalletStateService);
    service.resetMockData();
  });

  afterEach(() => {
    localStorage.clear();
  });

  it('應正確載入預設 10 位學員與課程設定', () => {
    expect(service.students().length).toBe(10);
    expect(service.sessions().length).toBeGreaterThanOrEqual(1);
    expect(service.currentSession()).toBeTruthy();
    expect(service.currentSession()?.minThreshold).toBe(4);
  });

  it('【模式 A 手寫簽到】：簽到後應儲存簽名存根並扣抵 1 堂課', () => {
    const studentId = 'stu-3'; // 林秋月
    const initialPack = service.ticketPacks().find(p => p.studentId === studentId && p.status === 'active');
    const initialCount = initialPack!.remainingCount;

    const mockSignature = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==';
    const result = resultOf(service.checkInWithSignature(studentId, mockSignature));

    expect(result?.success).toBeTrue();

    // 檢查票卡扣除
    const updatedPack = service.ticketPacks().find(p => p.studentId === studentId && p.status === 'active');
    expect(updatedPack!.remainingCount).toBe(initialCount - 1);

    // 檢查出勤記錄與簽名
    const record = service.attendance().find(a => a.studentId === studentId && a.sessionId === service.currentSession()?.id);
    expect(record).toBeTruthy();
    expect(record!.status).toBe('attended');
    expect(record!.deductedCount).toBe(1);
    expect(record!.signatureDataUrl).toBe(mockSignature);
  });

  it('【防虧損防線一】：開課前 24 小時以上請假，堂數完整保留 (不扣堂)', () => {
    const studentId = 'stu-4'; // 張月霞
    const initialPack = service.ticketPacks().find(p => p.studentId === studentId && p.status === 'active');
    const initialCount = initialPack!.remainingCount;

    const result = service.requestLeave(studentId, '家族聚餐', true);

    expect(result.success).toBeTrue();
    expect(result.isAdvance).toBeTrue();

    // 堂數不應被扣除
    const updatedPack = service.ticketPacks().find(p => p.studentId === studentId && p.status === 'active');
    expect(updatedPack!.remainingCount).toBe(initialCount);

    // 出勤狀態為 leave_advance
    const record = service.attendance().find(a => a.studentId === studentId && a.sessionId === service.currentSession()?.id);
    expect(record!.status).toBe('leave_advance');
    expect(record!.deductedCount).toBe(0);
  });

  it('【防虧損防線二】：開課前 24 小時內逾期請假，依場租分攤規定扣抵 1 堂', () => {
    const studentId = 'stu-5'; // 許素貞
    const initialPack = service.ticketPacks().find(p => p.studentId === studentId && p.status === 'active');
    const initialCount = initialPack!.remainingCount;

    const result = service.requestLeave(studentId, '臨時有事', false);

    expect(result.success).toBeTrue();
    expect(result.isAdvance).toBeFalse();

    // 依規定扣除 1 堂
    const updatedPack = service.ticketPacks().find(p => p.studentId === studentId && p.status === 'active');
    expect(updatedPack!.remainingCount).toBe(initialCount - 1);

    // 出勤狀態為 leave_late
    const record = service.attendance().find(a => a.studentId === studentId && a.sessionId === service.currentSession()?.id);
    expect(record!.status).toBe('leave_late');
    expect(record!.deductedCount).toBe(1);
  });

  it('【防虧損防線三】：當出席人數低於最低開班門檻時，觸發損益警報', () => {
    // 課堂結束前；無票卡時以課堂學費 600 預估
    setClock('2026-09-19T12:00:00+08:00');
    service.resetMockData();
    service.ticketPacks.set([]);
    // 讓 7 位學員提前請假，只剩 3 人出席 (低於門檻 4 人)
    const studentsToLeave = ['stu-3', 'stu-4', 'stu-5', 'stu-6', 'stu-7', 'stu-8', 'stu-9'];
    for (const sid of studentsToLeave) {
      service.requestLeave(sid, undefined, true);
    }

    const financials = service.currentSessionFinancials();
    expect(financials.expectedAttendees).toBeLessThan(financials.minThreshold);
    expect(financials.isAtRisk).toBeTrue();
    expect(financials.estimatedNetProfit).toBe(200); // 2 人 × 600 − 場租 1000
    expect(financials.estimatedNetProfit).toBeLessThan(financials.teacherFee); // 未達目標師資收入
  });

  it('【老師一鍵防虧退租】：開班未達門檻時順延課堂，全數歸還學員扣堂', () => {
    const sessionId = service.currentSession()!.id;

    // 某學生在 12h 內請假被扣了 1 堂
    service.requestLeave('stu-10', undefined, false);
    const packBefore = service.ticketPacks().find(p => p.studentId === 'stu-10')!;

    // 老師發現人數太少，決定順延本週以退租場地避免虧本
    const result = resultOf(service.cancelSessionDueToThreshold(sessionId));
    expect(result?.success).toBeTrue();
    expect(result?.message).toContain('共退還學員 2 堂');

    const cancelledSession = service.sessions().find(s => s.id === sessionId);
    expect(cancelledSession!.status).toBe('cancelled');

    // 被扣除的 1 堂應退還給學生
    const packAfter = service.ticketPacks().find(p => p.studentId === 'stu-10')!;
    expect(packAfter.remainingCount).toBe(packBefore.remainingCount + 1);
    expect(service.attendance().filter(a => a.sessionId === sessionId).every(a => a.deductedCount === 0)).toBeTrue();
  });

  it('【請假確認視窗】：當 isAdvance 未提供時，應透過 window.confirm 詢問請假性質', () => {
    const confirmSpy = spyOn(window, 'confirm');

    // 1. 使用者點擊「確定」(true) -> 提前請假
    confirmSpy.and.returnValue(true);
    const advanceResult = service.requestLeave('stu-4', '事假測試');
    expect(confirmSpy).toHaveBeenCalled();
    expect(advanceResult.success).toBeTrue();
    expect(advanceResult.isAdvance).toBeTrue();

    // 2. 使用者點擊「取消」(false) -> 逾期請假
    confirmSpy.and.returnValue(false);
    const lateResult = service.requestLeave('stu-5', '事假測試');
    expect(lateResult.success).toBeTrue();
    expect(lateResult.isAdvance).toBeFalse();
  });

  describe('setStudentAttendanceStatus() 老師後台手動變更出勤狀態與票卡扣抵/退還', () => {
    it('transitioning from registered to attended deducts 1 ticket pack count', () => {
      const studentId = 'stu-3';
      const initialPack = service.ticketPacks().find(p => p.studentId === studentId && p.status === 'active')!;
      const initialRemaining = initialPack.remainingCount;

      const initialRec = service.attendance().find(
        a => a.sessionId === service.currentSession()?.id && a.studentId === studentId
      );
      expect(initialRec?.status).toBe('registered');
      expect(initialRec?.deductedCount).toBe(0);

      expect(resultOf(service.setStudentAttendanceStatus(studentId, 'attended'))?.success).toBeTrue();

      const updatedPack = service.ticketPacks().find(p => p.studentId === studentId && p.status === 'active')!;
      expect(updatedPack.remainingCount).toBe(initialRemaining - 1);

      const updatedRec = service.attendance().find(
        a => a.sessionId === service.currentSession()?.id && a.studentId === studentId
      );
      expect(updatedRec?.status).toBe('attended');
      expect(updatedRec?.deductedCount).toBe(1);
      expect(updatedRec?.signedAt).toBeTruthy();
    });

    it('transitioning from attended to leave_advance refunds 1 ticket pack count', () => {
      const studentId = 'stu-3';
      expect(resultOf(service.setStudentAttendanceStatus(studentId, 'attended'))?.success).toBeTrue();
      const attendedPack = service.ticketPacks().find(p => p.studentId === studentId && p.status === 'active')!;
      const attendedRemaining = attendedPack.remainingCount;

      expect(resultOf(service.setStudentAttendanceStatus(studentId, 'leave_advance'))?.success).toBeTrue();

      const refundedPack = service.ticketPacks().find(p => p.studentId === studentId && p.status === 'active')!;
      expect(refundedPack.remainingCount).toBe(attendedRemaining + 1);

      const refundedRec = service.attendance().find(
        a => a.sessionId === service.currentSession()?.id && a.studentId === studentId
      );
      expect(refundedRec?.status).toBe('leave_advance');
      expect(refundedRec?.deductedCount).toBe(0);
    });

    it('transitioning from attended to absent does not change ticket pack count', () => {
      const studentId = 'stu-3';
      expect(resultOf(service.setStudentAttendanceStatus(studentId, 'attended'))?.success).toBeTrue();
      const attendedPack = service.ticketPacks().find(p => p.studentId === studentId && p.status === 'active')!;
      const attendedRemaining = attendedPack.remainingCount;

      expect(resultOf(service.setStudentAttendanceStatus(studentId, 'absent'))?.success).toBeTrue();

      const absentPack = service.ticketPacks().find(p => p.studentId === studentId && p.status === 'active')!;
      expect(absentPack.remainingCount).toBe(attendedRemaining);

      const absentRec = service.attendance().find(
        a => a.sessionId === service.currentSession()?.id && a.studentId === studentId
      );
      expect(absentRec?.status).toBe('absent');
      expect(absentRec?.deductedCount).toBe(1);
    });

    it('transitioning from attended to leave_advance when pack was depleted restores it to active', () => {
      const studentId = 'stu-3';
      const pack = service.ticketPacks().find(p => p.studentId === studentId && p.status === 'active')!;
      service.ticketPacks.set(service.ticketPacks().map(p => p.id === pack.id ? { ...p, remainingCount: 1 } : p));

      expect(resultOf(service.setStudentAttendanceStatus(studentId, 'attended'))?.success).toBeTrue();
      const depletedPack = service.ticketPacks().find(p => p.id === pack.id)!;
      expect(depletedPack.remainingCount).toBe(0);
      expect(depletedPack.status).toBe('depleted');

      expect(resultOf(service.setStudentAttendanceStatus(studentId, 'leave_advance'))?.success).toBeTrue();
      const restoredPack = service.ticketPacks().find(p => p.id === pack.id)!;
      expect(restoredPack.remainingCount).toBe(1);
      expect(restoredPack.status).toBe('active');
    });
  });

  it('【票卡儲值與展延】：應正確新增票卡堂數與展延效期', () => {
    const studentId = 'stu-1';
    service.addTicketPack(studentId, '5_class', 5, 60);

    const packs = service.ticketPacks().filter(p => p.studentId === studentId);
    expect(packs.length).toBe(2);

    const latestPack = packs[packs.length - 1];
    expect(latestPack.remainingCount).toBe(5);

    // 展延 30 天
    const oldExpiry = latestPack.expiryDate;
    service.extendPackExpiry(latestPack.id, 30);
    const renewedPack = service.ticketPacks().find(p => p.id === latestPack.id);
    expect(renewedPack!.expiryDate).not.toBe(oldExpiry);
  });

  it('【建立新課堂與選取】：應正確新增課堂、自動推算星期並切換當前課堂', () => {
    const initialCount = service.sessions().length;
    const newSession = createdSession(service, service.createSession({
      title: '成人芭蕾足尖技巧進階班',
      date: '2026-10-03', // 2026-10-03 為週六
      startTime: '16:00',
      endTime: '17:30',
      venueName: '敦南日光舞蹈排練室 B 廳'
    }));

    expect(service.sessions().length).toBe(initialCount + 1);
    expect(newSession.title).toBe('成人芭蕾足尖技巧進階班');
    expect(newSession.dayOfWeek).toBe('週六');
    expect(newSession.venueCost).toBe(1000);
    expect(newSession.minThreshold).toBe(4);
    expect(service.selectedSessionId()).toBe(newSession.id);
    expect(service.currentSession()?.id).toBe(newSession.id);

    // 切換回先前的課堂
    service.setSelectedSession('session-upcoming');
    expect(service.selectedSessionId()).toBe('session-upcoming');
    expect(service.currentSession()?.id).toBe('session-upcoming');
  });

  it('建立新課堂時若未提供 title，應自動依期班名稱與堂數序號生成課堂標題', () => {
    const course = service.courses()[0];
    const existingCount = service.sessions().filter(s => s.courseId === course.id).length;
    const nextIndex = existingCount + 1;

    const newSession = createdSession(service, service.createSession({
      courseId: course.id,
      date: '2026-10-10',
      startTime: '14:00',
      endTime: '15:30',
      venueName: '台北敦南教室 A 廳'
    }));

    expect(newSession.title).toBe(`${course.title} (第 ${nextIndex} 堂)`);
    expect(newSession.sessionIndex).toBe(nextIndex);
  });

  it('建立新課堂時，不應自動匯入任何學員 (名冊初始為空)', () => {
    const newSession = createdSession(service, service.createSession({
      title: '週四成人芭蕾新開班',
      date: '2026-10-08',
      startTime: '19:00',
      endTime: '20:30',
      venueName: '敦南日光舞蹈排練室 A 廳'
    }));

    expect(service.currentSession()?.id).toBe(newSession.id);
    expect(service.currentSessionAttendance().length).toBe(0);
    expect(service.currentSessionFinancials().expectedAttendees).toBe(0);
  });

  it('老師可手動將學員加入新課堂名冊，並可自課堂名冊移出', () => {
    const newSession = createdSession(service, service.createSession({
      title: '週四成人芭蕾新開班',
      date: '2026-10-08',
      startTime: '19:00',
      endTime: '20:30',
      venueName: '敦南日光舞蹈排練室 A 廳'
    }));

    const enrolled = resultOf(service.enrollStudentInSession(newSession.id, 'stu-1'));
    expect(enrolled?.success).toBeTrue();
    expect(service.currentSessionAttendance().length).toBe(1);
    expect(service.currentSessionAttendance()[0].student.id).toBe('stu-1');

    expect(resultOf(service.removeStudentFromSession(newSession.id, 'stu-1'))?.success).toBeTrue();
    expect(service.currentSessionAttendance().length).toBe(0);
  });

  it('【學員增刪改】：應正確新增學員（含初始票卡）、編輯資料與刪除學員', () => {
    const initialStuCount = service.students().length;

    // 1. 新增學員（含 10 堂票卡）
    const newStu = service.addStudent({
      name: '李雅芬',
      phone: '0912-888-999',
      notes: '瑜珈練習多年',
      initialPackType: '10_class'
    });

    expect(service.students().length).toBe(initialStuCount + 1);
    expect(newStu.name).toBe('李雅芬');
    const pack = service.ticketPacks().find(p => p.studentId === newStu.id);
    expect(pack).toBeTruthy();
    expect(pack?.totalCount).toBe(10);
    expect(pack?.remainingCount).toBe(10);

    // 2. 編輯學員資料
    const edited = resultOf(service.updateStudent(newStu.id, {
      name: '李雅芬 (進階班)',
      phone: '0912-888-999',
      notes: '核心力量佳'
    }));
    expect(edited).toEqual({ success: true, message: '已更新學員【李雅芬 (進階班)】的資料！' });
    const updated = service.students().find(s => s.id === newStu.id);
    expect(updated?.name).toBe('李雅芬 (進階班)');
    expect(updated?.notes).toBe('核心力量佳');

    // 3. 刪除學員
    const deleted = resultOf(service.deleteStudent(newStu.id));
    expect(deleted).toEqual({ success: true, message: '已成功將【李雅芬 (進階班)】自班級名單中移除。' });
    expect(service.students().some(s => s.id === newStu.id)).toBeFalse();
    expect(service.ticketPacks().some(p => p.studentId === newStu.id)).toBeFalse();
  });

  it('addStudent() 與 updateStudent() 應支援選填電話 (phone?: string) 與緊急聯絡人 (emergencyContact?: string)', () => {
    // 1. 新增未填電話但有緊急聯絡人的學員
    const stuWithoutPhone = service.addStudent({
      name: '林無手機',
      emergencyContact: '林媽媽 0911-000-111',
      notes: '由家長代為聯絡'
    });
    expect(stuWithoutPhone.name).toBe('林無手機');
    expect(stuWithoutPhone.phone).toBeUndefined();
    expect(stuWithoutPhone.emergencyContact).toBe('林媽媽 0911-000-111');

    // 2. 更新學員新增電話與修改緊急聯絡人
    service.updateStudent(stuWithoutPhone.id, {
      name: '林有手機',
      phone: '0977-666-555',
      emergencyContact: '林爸爸 0922-333-444'
    });

    const updated = service.students().find(s => s.id === stuWithoutPhone.id);
    expect(updated?.name).toBe('林有手機');
    expect(updated?.phone).toBe('0977-666-555');
    expect(updated?.emergencyContact).toBe('林爸爸 0922-333-444');

    // 3. updateStudentNotes 不應清空緊急聯絡人
    service.updateStudentNotes(stuWithoutPhone.id, '最新備註');
    const afterNotes = service.students().find(s => s.id === stuWithoutPhone.id);
    expect(afterNotes?.notes).toBe('最新備註');
    expect(afterNotes?.emergencyContact).toBe('林爸爸 0922-333-444');
  });

  it('老師可建立全新學員並直接加入課堂名冊', () => {
    const session = createdSession(service, service.createSession({
      title: '成人美姿週六班',
      date: '2026-10-03',
      startTime: '10:00',
      endTime: '11:30',
      venueName: '敦南教室'
    }));

    const newStu = service.addStudent({
      name: '林雅婷',
      phone: '0977-888-999',
      notes: '完全零基礎',
      initialPackType: '10_class'
    });

    expect(service.students().some(s => s.id === newStu.id)).toBeTrue();

    service.enrollStudentInSession(session.id, newStu.id);
    service.setSelectedSession(session.id);

    const attendance = service.currentSessionAttendance();
    expect(attendance.length).toBe(1);
    expect(attendance[0].student.name).toBe('林雅婷');
    expect(attendance[0].activePack?.remainingCount).toBe(10);
  });

  describe('自 localStorage 還原票卡狀態', () => {
    const STORAGE_KEY = 'triple_d_ballet_state_v1';
    const restoreFrom = (ticketPacks: unknown): BalletStateService => {
      const snapshot = {
        students: [{ id: 'stu-cache', name: '快取學員', phone: '0911-000-444', registeredAt: '2020-01-01' }],
        sessions: service.sessions(),
        attendance: [],
        ticketPacks
      };
      TestBed.resetTestingModule();
      localStorage.setItem(STORAGE_KEY, JSON.stringify(snapshot));
      TestBed.configureTestingModule({});
      return TestBed.inject(BalletStateService);
    };

    it('狀態為 expired 的票卡依剩餘堂數還原為 active 或 depleted，其餘欄位不變', () => {
      const restored = restoreFrom([
        { id: 'pack-cache-left', studentId: 'stu-cache', type: '5_class', totalCount: 5, remainingCount: 3, purchaseDate: '2020-01-01', expiryDate: '2020-03-01', status: 'expired' },
        { id: 'pack-cache-empty', studentId: 'stu-cache', type: '5_class', totalCount: 5, remainingCount: 0, purchaseDate: '2019-01-01', expiryDate: '2019-03-01', status: 'expired' }
      ]);

      const left = restored.ticketPacks().find(p => p.id === 'pack-cache-left')!;
      const empty = restored.ticketPacks().find(p => p.id === 'pack-cache-empty')!;
      expect(left.status).toBe('active');
      expect(left.remainingCount).toBe(3);
      expect(left.expiryDate).toBe('2020-03-01');
      expect(empty.status).toBe('depleted');
      expect(restored.getActiveTicketPack('stu-cache')?.id).toBe('pack-cache-left');
      expect(restored.getTotalRemainingCount('stu-cache')).toBe(3);
      expect(restored.studentsWithPacks().find(s => s.id === 'stu-cache')?.totalRemainingCount).toBe(3);
    });

    it('快取中的 ticketPacks 不是陣列時原樣還原', () => {
      const restored = restoreFrom(null);

      expect(restored.ticketPacks() as unknown).toBeNull();
    });
  });

  it('adjustTicketPackCount() 無 API 時應僅本地更新且不標記同步中', () => {
    service.ticketPacks.set([
      { id: 'pack-local-adj', studentId: 'stu-1', type: '10_class', totalCount: 10, remainingCount: 3, purchaseDate: '2099-01-01', expiryDate: '2099-12-31', status: 'active' }
    ]);

    const res = service.adjustTicketPackCount('pack-local-adj', 1);

    expect(res.success).toBeTrue();
    expect(service.ticketPacks()[0].remainingCount).toBe(4);
    expect(service.pendingPackAdjustIds().size).toBe(0);
    expect(service.adjustTicketPackCount('pack-local-adj', 1).success).toBeTrue();
  });

  describe('【體驗課方案管理 (Trial Ticket Pack)】', () => {
    it('購買體驗課應正確設定 1 堂課、14 天效期、NT$ 400 實付金額與 active 狀態', () => {
      const studentId = 'stu-1';
      // 先清除可能存在的舊 trial 卡
      service.ticketPacks.set(service.ticketPacks().filter(p => !(p.studentId === studentId && p.type === 'trial')));

      const result = resultOf(service.addTicketPack(studentId, 'trial', 1, 14, 400));
      const pack = service.ticketPacks().find(p => p.studentId === studentId && p.type === 'trial');

      expect(result?.success).toBeTrue();
      expect(pack).toBeTruthy();
      expect(pack?.type).toBe('trial');
      expect(pack?.totalCount).toBe(1);
      expect(pack?.remainingCount).toBe(1);
      expect(pack?.pricePaid).toBe(400);
      expect(pack?.status).toBe('active');

      // 驗證 14 天到期日
      const today = new Date();
      const expectedExpiry = new Date(today);
      expectedExpiry.setDate(today.getDate() + 14);
      const pad = (n: number) => String(n).padStart(2, '0');
      const expectedExpiryStr = `${expectedExpiry.getFullYear()}-${pad(expectedExpiry.getMonth() + 1)}-${pad(expectedExpiry.getDate())}`;
      expect(pack?.expiryDate).toBe(expectedExpiryStr);
    });

    it('每位學員終身限購 1 次體驗課，重複購買時應被拒絕並保留限制', () => {
      const studentId = 'stu-2';
      // 確保至少已有一次 trial 紀錄
      service.ticketPacks.set(service.ticketPacks().filter(p => !(p.studentId === studentId && p.type === 'trial')));

      const firstPurchase = resultOf(service.addTicketPack(studentId, 'trial', 1, 14, 400));
      expect(firstPurchase?.success).toBeTrue();
      expect(service.hasPurchasedTrial(studentId)).toBeTrue();

      // 再次嘗試加購體驗課
      const secondPurchase = resultOf(service.addTicketPack(studentId, 'trial', 1, 14, 400));
      expect(secondPurchase?.success).toBeFalse();
      expect(secondPurchase?.message).toContain('終身限購 1 次體驗課');

      // 檢查票卡池中仍只有一張體驗課
      const trialPacks = service.ticketPacks().filter(p => p.studentId === studentId && p.type === 'trial');
      expect(trialPacks.length).toBe(1);
    });

    it('addStudent() 帶入 initialPackType: trial 時應自動開卡 1 堂、14 天、400 元體驗課', () => {
      const newStu = service.addStudent({
        name: '體驗課新學員',
        phone: '0966-123-456',
        notes: '初次體驗芭蕾',
        initialPackType: 'trial'
      });

      expect(service.hasPurchasedTrial(newStu.id)).toBeTrue();
      const pack = service.ticketPacks().find(p => p.studentId === newStu.id && p.type === 'trial');
      expect(pack).toBeTruthy();
      expect(pack?.totalCount).toBe(1);
      expect(pack?.remainingCount).toBe(1);
      expect(pack?.pricePaid).toBe(400);
      expect(pack?.status).toBe('active');
    });

    it('hasPurchasedTrial() 應對已購買過/歷史擁有體驗課的學員回傳 true，未購買者回傳 false', () => {
      const testStuId = 'stu-trial-check';
      expect(service.hasPurchasedTrial(testStuId)).toBeFalse();

      service.addTicketPack(testStuId, 'trial', 1, 14, 400);
      expect(service.hasPurchasedTrial(testStuId)).toBeTrue();

      // 即便票卡變成 expired 或 depleted，歷史記錄依然算購買過
      const packs = service.ticketPacks().map(p => {
        if (p.studentId === testStuId && p.type === 'trial') {
          return { ...p, status: 'depleted' as const, remainingCount: 0 };
        }
        return p;
      });
      service.ticketPacks.set(packs);

      expect(service.hasPurchasedTrial(testStuId)).toBeTrue();
    });

    it('【學員歷程查詢】：getStudentAttendanceHistory 應正確關聯課堂資訊並依時間降冪排列', () => {
      const studentId = 'stu-1';
      // 預設 mock 資料中 stu-1 有出席記錄
      const history = service.getStudentAttendanceHistory(studentId);

      expect(history).toBeTruthy();
      expect(history.length).toBeGreaterThanOrEqual(1);

      // 檢查每筆記錄皆屬於該學員
      for (const item of history) {
        expect(item.record.studentId).toBe(studentId);
        if (item.session) {
          expect(item.session.id).toBe(item.record.sessionId);
        }
      }

      // 新增跨日期的課堂與出席記錄測試降冪排序
      service.sessions.set([
        ...service.sessions(),
        {
          id: 'session-future-1',
          date: '2026-10-15',
          dayOfWeek: '週四',
          startTime: '19:00',
          endTime: '20:30',
          title: '芭蕾進階班',
          venueName: '敦南 B 廳',
          venueCost: 2000,
          feePerStudent: 500,
          maxCapacity: 10,
          minThreshold: 4,
          status: 'scheduled'
        }
      ]);
      service.attendance.set([
        ...service.attendance(),
        {
          id: 'att-future-1',
          sessionId: 'session-future-1',
          studentId: studentId,
          studentName: '陳秀琴',
          status: 'registered',
          deductedCount: 0
        }
      ]);

      const updatedHistory = service.getStudentAttendanceHistory(studentId);
      expect(updatedHistory[0].session?.id).toBe('session-future-1');
    });

    it('【學員票卡歷程】：getStudentTicketPacks 應回傳該學員所有票卡並依購買日期降冪排列', () => {
      const studentId = 'stu-2';
      // 先新增一張歷史票卡
      service.addTicketPack(studentId, '5_class', 5, 60);

      const packs = service.getStudentTicketPacks(studentId);
      expect(packs.length).toBeGreaterThanOrEqual(2);

      for (const p of packs) {
        expect(p.studentId).toBe(studentId);
      }

      for (let i = 0; i < packs.length - 1; i++) {
        expect(packs[i].purchaseDate.localeCompare(packs[i + 1].purchaseDate)).toBeGreaterThanOrEqual(0);
      }
    });

    it('【學員備註更新】：updateStudentNotes 應正確更新學員備註並持久化', () => {
      const studentId = 'stu-1';
      const newNotes = '曾有左膝十字韌帶舊傷，做 Grand Plié 時需放慢角度';

      expect(resultOf(service.updateStudentNotes(studentId, newNotes))).toEqual({ success: true, message: '備註已成功儲存！' });

      const student = service.students().find(s => s.id === studentId);
      expect(student?.notes).toBe(newNotes);

      expect(resultOf(service.updateStudentNotes(studentId, '  '))?.success).toBeTrue();
      expect(service.students().find(s => s.id === studentId)?.notes).toBeUndefined();
    });
  });

  it('離線時 deleteSchedulePoll() 回報無法連線且不移除調查', () => {
    const poll = { id: 'poll-a', title: '調查 poll-a' } as SchedulePoll;
    service.schedulePolls.set([poll]);

    service.deleteSchedulePoll('poll-a');

    expect(service.schedulePolls()).toEqual([poll]);
    expect(service.deletingPollId()).toBeNull();
    expect(service.pollActionResult()).toEqual({
      action: 'delete', type: 'error', message: '目前無法連線至伺服器，請稍後再試', pollId: 'poll-a'
    });
  });
});

describe('BalletStateService (後端 API 整合與非同步同步機制)', () => {
  let service: BalletStateService;
  let mockApi: jasmine.SpyObj<BalletApiService>;

  const mockStudents: StudentWithActivePack[] = [
    {
      id: 'stu-remote-1',
      name: '遠端學員1',
      phone: '0900-111-222',
      registeredAt: '2026-09-01',
      activePack: {
        id: 'pack-remote-1',
        studentId: 'stu-remote-1',
        type: '10_class',
        totalCount: 10,
        remainingCount: 8,
        purchaseDate: '2026-09-01',
        expiryDate: '2026-12-31',
        status: 'active'
      }
    }
  ];

  const mockSessions: ClassSession[] = [
    {
      id: 'session-remote-1',
      date: '2026-09-26',
      dayOfWeek: '週六',
      startTime: '14:00',
      endTime: '15:30',
      title: '遠端芭蕾課程',
      venueName: '遠端舞蹈廳',
      venueCost: 2000,
      feePerStudent: 500,
      maxCapacity: 10,
      minThreshold: 4,
      status: 'scheduled'
    }
  ];

  const mockAttendance: AttendanceRecord[] = [
    {
      id: 'att-remote-1',
      sessionId: 'session-remote-1',
      studentId: 'stu-remote-1',
      studentName: '遠端學員1',
      status: 'attended',
      deductedCount: 1
    }
  ];

  beforeEach(() => {
    localStorage.clear();

    mockApi = jasmine.createSpyObj<BalletApiService>('BalletApiService', [
      'getCourses',
      'getCourseStudents',
      'createCourse',
      'getStudents',
      'getSessions',
      'getSessionAttendance',
      'getCourseAttendance',
      'checkIn',
      'requestLeave',
      'cancelLeave',
      'updateAttendanceStatus',
      'purchaseTicketPack',
      'extendTicketPack',
      'adjustTicketPack',
      'cancelSessionDueToThreshold',
      'createSession',
      'createSessionsBatch',
      'createStudent',
      'updateStudent',
      'deleteStudent',
      'removeStudentFromCourse',
      'resetSystem',
      'deleteCourse',
      'deleteSession',
      'enrollStudentInCourse', 'enrollStudentsBatchInCourse', 'batchImportStudentsToCourse'
    ], {
      isAvailable: true,
      baseUrl: 'http://localhost:8000/api/v1'
    });

    mockApi.getCourses.and.returnValue(of([
      {
        id: 'course-1',
        title: '成人優雅芭蕾美姿體雕班 (秋季初階期班)',
        description: '專為成人初學者設計',
        totalSessions: 8,
        defaultVenueCost: 2000,
        defaultTeacherFee: 1200,
        defaultFeePerStudent: 500,
        minThreshold: 4,
        status: 'active'
      }
    ]));
    mockApi.getCourseStudents.and.returnValue(of([]));
    mockApi.createCourse.and.returnValue(of({
      id: 'course-new',
      title: '成人芭蕾進階班',
      description: '',
      totalSessions: 8,
      defaultVenueCost: 2000,
      defaultTeacherFee: 1200,
      defaultFeePerStudent: 500,
      minThreshold: 4,
      status: 'active'
    }));
    mockApi.deleteCourse.and.returnValue(of({ success: true, message: '課程已成功刪除' }));
    mockApi.deleteSession.and.returnValue(of({ success: true, message: '課堂已成功刪除' }));
    mockApi.getStudents.and.returnValue(of(mockStudents));
    mockApi.getSessions.and.returnValue(of(mockSessions));
    mockApi.getSessionAttendance.and.returnValue(of(mockAttendance));
    mockApi.getCourseAttendance.and.returnValue(of([]));
    mockApi.checkIn.and.returnValue(of({
      success: true,
      message: '簽到成功',
      record: mockAttendance[0]
    }));
    mockApi.requestLeave.and.returnValue(of({
      success: true,
      message: '請假成功',
      isAdvance: true,
      deductedCount: 0,
      record: { ...mockAttendance[0], status: 'leave_advance', deductedCount: 0 }
    }));
    mockApi.cancelLeave.and.returnValue(of({
      success: true,
      message: '取消請假成功',
      refunded: false
    }));
    mockApi.updateAttendanceStatus.and.returnValue(of(mockAttendance[0]));
    mockApi.purchaseTicketPack.and.callFake(params => {
      const expiry = new Date();
      expiry.setDate(expiry.getDate() + params.validityDays!);
      const pad = (n: number): string => String(n).padStart(2, '0');
      return of({
        id: params.id!, studentId: params.studentId, type: params.type, totalCount: params.totalCount!,
        remainingCount: params.totalCount!, purchaseDate: '2026-10-01',
        expiryDate: `${expiry.getFullYear()}-${pad(expiry.getMonth() + 1)}-${pad(expiry.getDate())}`,
        status: 'active', pricePaid: params.pricePaid
      });
    });
    mockApi.extendTicketPack.and.returnValue(of(mockStudents[0].activePack!));
    mockApi.adjustTicketPack.and.returnValue(EMPTY);
    mockApi.cancelSessionDueToThreshold.and.returnValue(of({
      message: '課堂已取消',
      refundedCount: 1
    }));
    mockApi.createSession.and.returnValue(of(mockSessions[0]));
    mockApi.createSessionsBatch.and.returnValue(of(mockSessions));
    mockApi.createStudent.and.returnValue(of(mockStudents[0]));
    mockApi.updateStudent.and.returnValue(of(mockStudents[0]));
    mockApi.deleteStudent.and.returnValue(of({ message: '學員已刪除', success: true }));
    mockApi.resetSystem.and.returnValue(of({
      message: '重置完成',
      studentsCount: 10,
      ticketPacksCount: 10,
      sessionsCount: 2,
      attendanceCount: 2
    }));

    TestBed.configureTestingModule({
      providers: [
        { provide: BalletApiService, useValue: mockApi },
        BalletStateService
      ]
    });

    TestBed.inject(AuthService).currentUser.set({
      id: 'usr-staff-spec', displayName: '測試老師', role: 'teacher', isLinked: true
    });
    service = TestBed.inject(BalletStateService);
    TestBed.flushEffects();
  });

  afterEach(() => {
    localStorage.clear();
  });

  it('refreshFromBackend() 成功時應更新學生、課程與出勤狀態，並標記 isOnline 為 true', () => {
    service.refreshFromBackend();

    expect(mockApi.getStudents).toHaveBeenCalled();
    expect(mockApi.getSessions).toHaveBeenCalled();
    expect(service.isOnline()).toBeTrue();
    expect(service.isSyncing()).toBeFalse();
    expect(service.students().length).toBe(1);
    expect(service.students()[0].name).toBe('遠端學員1');
    expect(service.sessions()[0].title).toBe('遠端芭蕾課程');
    expect(service.ticketPacks().length).toBe(1);
  });

  it('refreshFromBackend() 失敗時應捕獲異常並切換為離線狀態，不破壞本地現有數據', () => {
    mockApi.getStudents.and.returnValue(throwError(() => new Error('連線拒絕')));

    service.refreshFromBackend();

    expect(service.isOnline()).toBeFalse();
    expect(service.isSyncing()).toBeFalse();
    expect(service.lastSyncError()).toContain('連線拒絕');
  });

  it('checkInWithSignature() 應呼叫後端 API checkIn 並於接受後回報成功', () => {
    // 先讓 state 擁有遠端學員與課程
    service.refreshFromBackend();
    service.setSelectedSession('session-remote-1');

    const result = resultOf(service.checkInWithSignature('stu-remote-1', 'data:image/png;base64,mock'));
    expect(result?.success).toBeTrue();
    expect(mockApi.checkIn).toHaveBeenCalledWith('session-remote-1', 'stu-remote-1', 'data:image/png;base64,mock');
  });

  it('requestLeave() 在本地計算 24h 後應非同步呼叫後端 API requestLeave', () => {
    service.refreshFromBackend();
    service.setSelectedSession('session-remote-1');

    const result = service.requestLeave('stu-remote-1', '個人事假', true);
    expect(result.success).toBeTrue();
    expect(result.isAdvance).toBeTrue();
    expect(mockApi.requestLeave).toHaveBeenCalledWith('session-remote-1', 'stu-remote-1', '個人事假', 36);
  });

  it('cancelLeave() 應非同步呼叫後端 API cancelLeave', () => {
    service.refreshFromBackend();
    service.setSelectedSession('session-remote-1');
    service.cancelLeave('stu-remote-1');
    expect(mockApi.cancelLeave).toHaveBeenCalledWith('session-remote-1', 'stu-remote-1');
  });

  it('setStudentAttendanceStatus() 應呼叫後端 API updateAttendanceStatus 並套用伺服器回應之紀錄', () => {
    service.refreshFromBackend();
    service.setSelectedSession('session-remote-1');
    mockApi.updateAttendanceStatus.and.returnValue(of({ ...mockAttendance[0], status: 'absent', deductedCount: 1 }));
    mockApi.getSessionAttendance.and.returnValue(of([{ ...mockAttendance[0], status: 'absent', deductedCount: 1 }]));
    const result = resultOf(service.setStudentAttendanceStatus('stu-remote-1', 'absent'));
    expect(result).toEqual({ success: true, message: '已更新【遠端學員1】的出勤狀態' });
    expect(service.attendance().find(a => a.studentId === 'stu-remote-1')?.status).toBe('absent');
    expect(mockApi.updateAttendanceStatus).toHaveBeenCalledWith(
      'session-remote-1',
      'stu-remote-1',
      'absent',
      '老師後台手動變更'
    );
  });

  it('setStudentAttendanceStatus() 不將回應所附之學員個人資料存入出勤紀錄', () => {
    const response = {
      id: 'att-remote-1', sessionId: 'session-remote-1', studentId: 'stu-remote-1', studentName: '測試學員',
      status: 'absent' as const, deductedCount: 1,
      student: { id: 'stu-remote-1', name: '測試學員', notes: '測試備註', registeredAt: '2026-10-01' }
    };
    service.refreshFromBackend();
    service.setSelectedSession('session-remote-1');
    mockApi.updateAttendanceStatus.and.returnValue(of(response));
    const reloaded = new Subject<AttendanceRecord[]>();
    mockApi.getSessionAttendance.and.returnValue(reloaded);
    expect(resultOf(service.setStudentAttendanceStatus('stu-remote-1', 'absent'))?.success).toBeTrue();
    const stored = service.attendance().find(a => a.id === 'att-remote-1');
    expect(stored?.status).toBe('absent');
    expect(JSON.stringify(stored)).not.toContain('測試備註');
  });

  it('setStudentAttendanceStatus() 應同步回應之 activePack，並以重新載入之學員餘額為準', () => {
    service.refreshFromBackend();
    service.setSelectedSession('session-remote-1');
    const mockReturnedPack: TicketPack = {
      id: 'pack-remote-1',
      studentId: 'stu-remote-1',
      type: '10_class',
      totalCount: 10,
      remainingCount: 7,
      purchaseDate: '2026-03-01',
      expiryDate: '2026-09-01',
      status: 'active'
    };
    mockApi.updateAttendanceStatus.and.returnValue(of({
      ...mockAttendance[0],
      status: 'attended',
      deductedCount: 1,
      activePack: mockReturnedPack
    }));

    const reloaded = new Subject<StudentWithActivePack[]>();
    mockApi.getStudents.and.returnValue(reloaded);

    expect(resultOf(service.setStudentAttendanceStatus('stu-remote-1', 'attended'))?.success).toBeTrue();

    expect(mockApi.updateAttendanceStatus).toHaveBeenCalledWith(
      'session-remote-1',
      'stu-remote-1',
      'attended',
      '老師後台手動變更'
    );
    const updatedPack = service.ticketPacks().find(p => p.id === 'pack-remote-1');
    expect(updatedPack?.remainingCount).toBe(7);

    reloaded.next([{ ...mockStudents[0], activePack: undefined, ticketPacks: [{ ...mockReturnedPack, remainingCount: 6 }] }]);
    expect(service.getTotalRemainingCount('stu-remote-1')).toBe(6);
  });

  it('addTicketPack() 應非同步呼叫後端 API purchaseTicketPack', () => {
    service.refreshFromBackend();
    service.addTicketPack('stu-remote-1', '5_class', 5, 60);
    expect(mockApi.purchaseTicketPack).toHaveBeenCalledWith(jasmine.objectContaining({
      studentId: 'stu-remote-1',
      type: '5_class',
      totalCount: 5,
      validityDays: 60
    }));
  });

  it('extendPackExpiry() 應非同步呼叫後端 API extendTicketPack', () => {
    service.refreshFromBackend();
    service.extendPackExpiry('pack-remote-1', 30);
    expect(mockApi.extendTicketPack).toHaveBeenCalledWith('pack-remote-1', 30);
  });

  it('cancelSessionDueToThreshold() 應呼叫後端 API 並顯示伺服器回應之退還堂數', () => {
    service.refreshFromBackend();
    const result = resultOf(service.cancelSessionDueToThreshold('session-remote-1'));
    expect(mockApi.cancelSessionDueToThreshold).toHaveBeenCalledWith('session-remote-1');
    expect(result).toEqual({ success: true, message: '已成功取消並順延課堂【遠端芭蕾課程】，共退還學員 1 堂！' });
    expect(service.sessions()[0].status).toBe('cancelled');
  });

  it('createSession() 應以 32 位十六進位編號呼叫後端 API，並選取伺服器回應之課堂', () => {
    service.refreshFromBackend();
    mockApi.createSession.and.callFake(payload => of({ ...payload, title: '伺服器課堂標題' } as ClassSession));
    const result = resultOf(service.createSession({
      title: '遠端新開芭蕾班',
      date: '2026-10-10',
      startTime: '10:00',
      endTime: '11:30',
      venueName: '敦南日光舞蹈排練室 A 廳'
    }));
    expect(mockApi.createSession).toHaveBeenCalledOnceWith(jasmine.objectContaining({
      id: jasmine.stringMatching(/^session-[0-9a-f]{32}$/),
      title: '遠端新開芭蕾班',
      date: '2026-10-10'
    }));
    expect(result).toEqual({ success: true, message: '已成功排定【伺服器課堂標題】（2026-10-10 週六）！' });
    expect(service.currentSession()?.id).toBe(mockApi.createSession.calls.mostRecent().args[0].id!);
  });

  it('addStudent() 應非同步呼叫後端 API createStudent，並在配置方案時依序呼叫 purchaseTicketPack 並帶入明確 id', () => {
    service.refreshFromBackend();
    const callOrder: string[] = [];
    mockApi.createStudent.and.callFake((student) => {
      callOrder.push('createStudent');
      return of({ ...student, id: (student as any).id || 'stu-test' } as any);
    });
    mockApi.purchaseTicketPack.and.callFake((params) => {
      callOrder.push('purchaseTicketPack');
      return of({
        id: params.id || 'pack-test',
        studentId: params.studentId,
        type: params.type,
        totalCount: params.totalCount || 5,
        remainingCount: params.totalCount || 5,
        purchaseDate: '2026-10-27',
        expiryDate: '2026-12-27',
        status: 'active'
      });
    });

    const newStu = service.addStudent({
      name: '開卡新學員',
      phone: '0911-222-333',
      initialPackType: '5_class'
    });

    expect(callOrder).toEqual(['createStudent', 'purchaseTicketPack']);
    expect(mockApi.purchaseTicketPack).toHaveBeenCalledWith(jasmine.objectContaining({
      id: jasmine.stringMatching(/^pack-/),
      studentId: newStu.id,
      type: '5_class'
    }));
  });

  it('updateStudent() 應呼叫後端 API updateStudent 並套用伺服器回應', () => {
    service.refreshFromBackend();
    mockApi.updateStudent.and.returnValue(of({ ...mockStudents[0], name: '遠端學員 (改名)', phone: '0900-000-222' }));
    const result = resultOf(service.updateStudent('stu-remote-1', {
      name: '遠端學員 (改名)',
      phone: '0900-111-222'
    }));
    expect(mockApi.updateStudent).toHaveBeenCalledWith('stu-remote-1', jasmine.objectContaining({
      name: '遠端學員 (改名)'
    }));
    expect(result).toEqual({ success: true, message: '已更新學員【遠端學員 (改名)】的資料！' });
    expect(service.students()[0]).toEqual(jasmine.objectContaining({ name: '遠端學員 (改名)', phone: '0900-000-222' }));
  });

  it('deleteStudent() 應呼叫後端 API deleteStudent 並回報成功', () => {
    service.refreshFromBackend();
    const result = resultOf(service.deleteStudent('stu-remote-1'));
    expect(mockApi.deleteStudent).toHaveBeenCalledWith('stu-remote-1');
    expect(result?.success).toBeTrue();
    expect(service.students()).toEqual([]);
  });

  it('deleteCourse() 應非同步呼叫後端 API deleteCourse', () => {
    service.refreshFromBackend();
    service.deleteCourse('course-1');
    expect(mockApi.deleteCourse).toHaveBeenCalledWith('course-1');
  });

  it('deleteSession() 應非同步呼叫後端 API deleteSession', () => {
    service.refreshFromBackend();
    service.deleteSession('session-remote-1');
    expect(mockApi.deleteSession).toHaveBeenCalledWith('session-remote-1');
  });

  it('createSessionsBatch() 應呼叫後端 API createSessionsBatch 並套用回應之課堂', () => {
    service.refreshFromBackend();
    mockApi.createSessionsBatch.and.callFake(payload => of(payload as ClassSession[]));
    const result = resultOf(service.createSessionsBatch([
      {
        title: '遠端批次課堂1',
        date: '2026-10-17',
        startTime: '10:00',
        endTime: '11:30',
        venueName: '敦南日光舞蹈排練室 A 廳'
      }
    ]));
    expect(result).toEqual({ success: true, message: '已成功批次排定 1 堂課！名冊學員已全數自動登錄。' });
    const created = service.sessions().filter(s => s.title === '遠端批次課堂1');
    expect(created.length).toBe(1);
    expect(mockApi.createSessionsBatch).toHaveBeenCalledOnceWith(created);
  });

  it('【體驗課方案】：儲值體驗課應為 1 堂、效期 14 天、費用 NT$ 400', () => {
    const studentId = 'stu-10'; // 鄭麗卿 (原無體驗課)
    // 清除該學員既有票卡以利單純驗證
    service.ticketPacks.set(service.ticketPacks().filter(p => p.studentId !== studentId));

    const result = resultOf(service.addTicketPack(studentId, 'trial', 1, 14, 400));
    const pack = service.ticketPacks().find(p => p.studentId === studentId && p.type === 'trial');
    expect(mockApi.purchaseTicketPack).toHaveBeenCalledWith(jasmine.objectContaining({ validityDays: 14, pricePaid: 400, totalCount: 1 }));
    expect(result?.success).toBeTrue();
    expect(pack).toBeTruthy();
    expect(pack!.type).toBe('trial');
    expect(pack!.totalCount).toBe(1);
    expect(pack!.remainingCount).toBe(1);
    expect(pack!.pricePaid).toBe(400);
    expect(pack!.status).toBe('active');

    // 驗證 14 天效期
    const today = new Date();
    const expectedExpiry = new Date(today);
    expectedExpiry.setDate(today.getDate() + 14);
    const pad = (n: number) => String(n).padStart(2, '0');
    const expectedStr = `${expectedExpiry.getFullYear()}-${pad(expectedExpiry.getMonth() + 1)}-${pad(expectedExpiry.getDate())}`;
    expect(pack!.expiryDate).toBe(expectedStr);
  });

  it('【終身限購 1 次防線】：已購買過體驗課之學員無法重複購買體驗課', () => {
    const studentId = 'stu-10';
    service.ticketPacks.set(service.ticketPacks().filter(p => p.studentId !== studentId));

    // 第一次購買體驗課：成功
    const firstResult = resultOf(service.addTicketPack(studentId, 'trial', 1, 14, 400));
    expect(firstResult?.success).toBeTrue();
    expect(service.hasPurchasedTrial(studentId)).toBeTrue();

    // 第二次購買體驗課：應被攔截
    const secondResult = resultOf(service.addTicketPack(studentId, 'trial', 1, 14, 400));
    expect(secondResult?.success).toBeFalse();
    expect(secondResult?.message).toContain('終身限購 1 次');

    // 即使將該體驗課狀態標為 depleted，依然終身限購
    const packs = service.ticketPacks().map(p => {
      if (p.studentId === studentId && p.type === 'trial') {
        return { ...p, remainingCount: 0, status: 'depleted' as const };
      }
      return p;
    });
    service.ticketPacks.set(packs);

    const thirdResult = resultOf(service.addTicketPack(studentId, 'trial', 1, 14, 400));
    expect(thirdResult?.success).toBeFalse();
    expect(thirdResult?.message).toContain('終身限購 1 次');
  });

  it('addStudent() 初始方案若為 trial 應自動建立體驗課票卡', () => {
    const student = service.addStudent({
      name: '體驗課新學員',
      phone: '0977-888-999',
      initialPackType: 'trial'
    });

    const pack = service.ticketPacks().find(p => p.studentId === student.id && p.type === 'trial');
    expect(pack).toBeTruthy();
    expect(pack!.totalCount).toBe(1);
    expect(pack!.remainingCount).toBe(1);
    expect(pack!.pricePaid).toBe(400);
    expect(service.hasPurchasedTrial(student.id)).toBeTrue();
  });

  it('hasPurchasedTrial() 應準確判斷學員是否曾購買過體驗課', () => {
    expect(service.hasPurchasedTrial('stu-1')).toBeFalse();
    service.addTicketPack('stu-1', 'trial', 1, 14, 400);
    expect(service.hasPurchasedTrial('stu-1')).toBeTrue();
  });

  it('多張票卡儲值時應正確累加 totalRemainingCount 跨所有仍有剩餘堂數的票卡', () => {
    const studentId = 'stu-multi-pack';
    service.students.set([
      { id: studentId, name: '多票卡學員', phone: '0911-000-111', registeredAt: '2026-10-01' }
    ]);
    service.ticketPacks.set([
      {
        id: 'pack-1',
        studentId,
        type: '5_class',
        totalCount: 5,
        remainingCount: 3,
        purchaseDate: '2026-10-01',
        expiryDate: '2026-12-01',
        status: 'active'
      },
      {
        id: 'pack-2',
        studentId,
        type: '10_class',
        totalCount: 10,
        remainingCount: 10,
        purchaseDate: '2026-10-15',
        expiryDate: '2027-01-15',
        status: 'active'
      },
      {
        id: 'pack-expired',
        studentId,
        type: '5_class',
        totalCount: 5,
        remainingCount: 2,
        purchaseDate: '2025-01-01',
        expiryDate: '2025-03-01',
        status: 'expired'
      }
    ]);

    const stuWithPack = service.studentsWithPacks().find(s => s.id === studentId);
    expect(stuWithPack).toBeTruthy();
    expect(stuWithPack?.totalRemainingCount).toBe(15);
    expect(service.getTotalRemainingCount(studentId)).toBe(15);
  });

  it('到期日早於今日且狀態為 expired 的票卡仍可扣抵並計入剩餘堂數，且不提供到期天數與即將到期標記', () => {
    const studentId = 'stu-past-expiry';
    service.students.set([
      { id: studentId, name: '舊票卡學員', phone: '0911-000-222', registeredAt: '2020-01-01' }
    ]);
    service.ticketPacks.set([
      {
        id: 'pack-past-expiry',
        studentId,
        type: '5_class',
        totalCount: 5,
        remainingCount: 3,
        purchaseDate: '2020-01-01',
        expiryDate: '2020-03-01',
        status: 'expired'
      }
    ]);

    expect(service.getActiveTicketPack(studentId)?.id).toBe('pack-past-expiry');
    expect(service.getTotalRemainingCount(studentId)).toBe(3);

    const stuWithPack = service.studentsWithPacks().find(s => s.id === studentId);
    expect(stuWithPack?.activePack?.id).toBe('pack-past-expiry');
    expect(stuWithPack?.activePack?.expiryDate).toBe('2020-03-01');
    expect(stuWithPack?.totalRemainingCount).toBe(3);
    expect(stuWithPack?.daysUntilExpiry).toBeUndefined();
    expect(stuWithPack?.isNearExpiry).toBeFalse();
  });

  it('到期日在 14 天內的票卡不標記即將到期', () => {
    const studentId = 'stu-near-expiry';
    const expiryDate = new Date(Date.now() + 3 * 24 * 60 * 60 * 1000).toISOString().slice(0, 10);
    service.students.set([
      { id: studentId, name: '近期票卡學員', phone: '0911-000-333', registeredAt: '2026-10-01' }
    ]);
    service.ticketPacks.set([
      { id: 'pack-near-expiry', studentId, type: '5_class', totalCount: 5, remainingCount: 2, purchaseDate: '2026-10-01', expiryDate, status: 'active' }
    ]);

    const stuWithPack = service.studentsWithPacks().find(s => s.id === studentId);
    expect(stuWithPack?.totalRemainingCount).toBe(2);
    expect(stuWithPack?.daysUntilExpiry).toBeUndefined();
    expect(stuWithPack?.isNearExpiry).toBeFalse();
  });

  it('getActiveTicketPack 應遵循到期日最早者 (FIFO) 優先扣抵規則', () => {
    const studentId = 'stu-fifo';
    // 與 getActiveTicketPack 相同以 UTC 日期字串（toISOString）比較，到期日由今日推算以免受執行日期影響
    const utcDateAfterDays = (days: number): string =>
      new Date(Date.now() + days * 24 * 60 * 60 * 1000).toISOString().slice(0, 10);
    service.ticketPacks.set([
      {
        id: 'pack-later',
        studentId,
        type: '10_class',
        totalCount: 10,
        remainingCount: 10,
        purchaseDate: '2026-10-01',
        expiryDate: utcDateAfterDays(60),
        status: 'active'
      },
      {
        id: 'pack-earlier',
        studentId,
        type: '5_class',
        totalCount: 5,
        remainingCount: 4,
        purchaseDate: '2026-10-05',
        expiryDate: utcDateAfterDays(30),
        status: 'active'
      }
    ]);

    const activePack = service.getActiveTicketPack(studentId);
    expect(activePack).toBeTruthy();
    expect(activePack?.id).toBe('pack-earlier');
    expect(activePack?.remainingCount).toBe(4);
  });

  it('refreshFromBackend() 應無條件替換 ticketPacks (即使遠端學員無票卡亦清空原本地票卡)', () => {
    service.ticketPacks.set([
      {
        id: 'pack-local-old',
        studentId: 'stu-local',
        type: '5_class',
        totalCount: 5,
        remainingCount: 5,
        purchaseDate: '2026-10-01',
        expiryDate: '2026-11-01',
        status: 'active'
      }
    ]);

    mockApi.getStudents.and.returnValue(of([
      {
        id: 'stu-remote-no-pack',
        name: '無票學員',
        phone: '0900-000-000',
        registeredAt: '2026-10-01',
        ticketPacks: []
      }
    ]));

    service.refreshFromBackend();
    expect(service.ticketPacks()).toEqual([]);
  });

  describe('adjustTicketPackCount() 管理員單張票卡逐堂微調', () => {
    const basePacks = (): TicketPack[] => [
      { id: 'pack-adj-1', studentId: 'stu-adj', type: '10_class', totalCount: 10, remainingCount: 3, purchaseDate: '2099-01-01', expiryDate: '2099-12-31', status: 'active' },
      { id: 'pack-adj-full', studentId: 'stu-adj', type: '5_class', totalCount: 5, remainingCount: 5, purchaseDate: '2099-01-02', expiryDate: '2099-12-31', status: 'active' },
      { id: 'pack-adj-one', studentId: 'stu-adj', type: '5_class', totalCount: 5, remainingCount: 1, purchaseDate: '2099-01-03', expiryDate: '2099-12-31', status: 'active' },
      { id: 'pack-adj-zero', studentId: 'stu-adj', type: '5_class', totalCount: 5, remainingCount: 0, purchaseDate: '2099-01-04', expiryDate: '2099-12-31', status: 'depleted' },
      { id: 'pack-adj-zero-expired', studentId: 'stu-adj', type: '5_class', totalCount: 5, remainingCount: 0, purchaseDate: '2000-01-01', expiryDate: '2000-12-31', status: 'depleted' }
    ];
    const findPack = (id: string): TicketPack => service.ticketPacks().find(p => p.id === id)!;

    beforeEach(() => {
      mockApi.adjustTicketPack.and.returnValue(EMPTY);
      service.ticketPacks.set(basePacks());
      service.lastSyncError.set(null);
      service.packAdjustError.set(null);
      service.pendingPackAdjustIds.set(new Set());
    });

    it('+1 應遞增 remainingCount 與學員 totalRemainingCount，並呼叫 API adjustTicketPack', () => {
      const before = service.getTotalRemainingCount('stu-adj');

      const res = service.adjustTicketPackCount('pack-adj-1', 1);

      expect(res.success).toBeTrue();
      expect(findPack('pack-adj-1').remainingCount).toBe(4);
      expect(findPack('pack-adj-1').totalCount).toBe(10);
      expect(findPack('pack-adj-1').status).toBe('active');
      expect(service.getTotalRemainingCount('stu-adj')).toBe(before + 1);
      expect(mockApi.adjustTicketPack).toHaveBeenCalledWith('pack-adj-1', 1);
    });

    it('滿堂票卡 +1 應同步遞增 totalCount', () => {
      service.adjustTicketPackCount('pack-adj-full', 1);

      expect(findPack('pack-adj-full').remainingCount).toBe(6);
      expect(findPack('pack-adj-full').totalCount).toBe(6);
    });

    it('-1 扣至 0 堂時 status 應轉為 depleted', () => {
      const res = service.adjustTicketPackCount('pack-adj-one', -1);

      expect(res.success).toBeTrue();
      expect(findPack('pack-adj-one').remainingCount).toBe(0);
      expect(findPack('pack-adj-one').totalCount).toBe(5);
      expect(findPack('pack-adj-one').status).toBe('depleted');
      expect(mockApi.adjustTicketPack).toHaveBeenCalledWith('pack-adj-one', -1);
    });

    it('remainingCount 為 0 時 -1 應回傳 success=false 且不發送 API', () => {
      const res = service.adjustTicketPackCount('pack-adj-zero', -1);

      expect(res.success).toBeFalse();
      expect(findPack('pack-adj-zero').remainingCount).toBe(0);
      expect(mockApi.adjustTicketPack).not.toHaveBeenCalled();
    });

    it('已耗盡票卡 +1：不論到期日皆轉為 active', () => {
      service.adjustTicketPackCount('pack-adj-zero', 1);
      service.adjustTicketPackCount('pack-adj-zero-expired', 1);

      expect(findPack('pack-adj-zero').remainingCount).toBe(1);
      expect(findPack('pack-adj-zero').status).toBe('active');
      expect(findPack('pack-adj-zero-expired').remainingCount).toBe(1);
      expect(findPack('pack-adj-zero-expired').status).toBe('active');
    });

    it('查無票卡時應回傳 success=false 且不發送 API', () => {
      const res = service.adjustTicketPackCount('pack-not-exist', 1);

      expect(res.success).toBeFalse();
      expect(mockApi.adjustTicketPack).not.toHaveBeenCalled();
    });

    it('API 成功時應以伺服器回傳之票卡覆寫本地狀態', () => {
      const serverPack: TicketPack = { ...basePacks()[0], remainingCount: 4, pricePaid: 5000 };
      mockApi.adjustTicketPack.and.returnValue(of(serverPack));

      service.adjustTicketPackCount('pack-adj-1', 1);

      expect(findPack('pack-adj-1')).toEqual(serverPack);
      expect(service.lastSyncError()).toBeNull();
    });

    it('API 回傳 400 時僅回滾該張票卡（不覆寫期間其他票卡異動）並設定 lastSyncError', () => {
      const response$ = new Subject<TicketPack>();
      mockApi.adjustTicketPack.and.returnValue(response$);

      service.adjustTicketPackCount('pack-adj-1', 1);
      expect(findPack('pack-adj-1').remainingCount).toBe(4);

      // 等待回應期間其他票卡發生異動
      service.ticketPacks.set(service.ticketPacks().map(p => (p.id === 'pack-adj-full' ? { ...p, remainingCount: 2 } : p)));

      response$.error(new HttpErrorResponse({ status: 400, statusText: 'Bad Request' }));

      expect(findPack('pack-adj-1').remainingCount).toBe(3);
      expect(findPack('pack-adj-1').totalCount).toBe(10);
      expect(findPack('pack-adj-1').status).toBe('active');
      expect(findPack('pack-adj-full').remainingCount).toBe(2);
      expect(service.lastSyncError()).toBeTruthy();
    });

    it('API 回傳 403 / 404 / 500 時皆應回滾該張票卡', () => {
      for (const status of [403, 404, 500]) {
        service.ticketPacks.set(basePacks());
        mockApi.adjustTicketPack.and.returnValue(throwError(() => new HttpErrorResponse({ status, statusText: 'Error' })));

        service.adjustTicketPackCount('pack-adj-one', -1);

        expect(findPack('pack-adj-one').remainingCount).toBe(1);
        expect(findPack('pack-adj-one').status).toBe('active');
      }
      expect(service.lastSyncError()).toBeTruthy();
    });

    it('伺服器無法連線（status 0 / 503 或非 HTTP 錯誤）時應保留本地更新', () => {
      const offlineErrors: unknown[] = [
        new HttpErrorResponse({ status: 0, statusText: 'Unknown Error' }),
        new HttpErrorResponse({ status: 503, statusText: 'Service Unavailable' }),
        new Error('連線拒絕')
      ];
      for (const offlineErr of offlineErrors) {
        service.ticketPacks.set(basePacks());
        mockApi.adjustTicketPack.and.returnValue(throwError(() => offlineErr));

        service.adjustTicketPackCount('pack-adj-1', 1);

        expect(findPack('pack-adj-1').remainingCount).toBe(4);
      }
      expect(service.lastSyncError()).toBeTruthy();
      expect(service.packAdjustError()).toBeNull();
      expect(service.pendingPackAdjustIds().size).toBe(0);
    });

    it('同一張票卡同步中時，第二次調整應回傳 success=false 且不再呼叫 API；同步完成後可再次調整', () => {
      const response$ = new Subject<TicketPack>();
      mockApi.adjustTicketPack.and.returnValue(response$);

      expect(service.adjustTicketPackCount('pack-adj-1', 1).success).toBeTrue();
      expect(service.pendingPackAdjustIds().has('pack-adj-1')).toBeTrue();

      const second = service.adjustTicketPackCount('pack-adj-1', -1);

      expect(second.success).toBeFalse();
      expect(second.message).toBe('此票卡正在同步中，請稍候');
      expect(mockApi.adjustTicketPack).toHaveBeenCalledTimes(1);
      expect(findPack('pack-adj-1').remainingCount).toBe(4);

      response$.next({ ...basePacks()[0], remainingCount: 4 });
      response$.complete();

      expect(service.pendingPackAdjustIds().has('pack-adj-1')).toBeFalse();
      mockApi.adjustTicketPack.and.returnValue(EMPTY);
      expect(service.adjustTicketPackCount('pack-adj-1', -1).success).toBeTrue();
      expect(mockApi.adjustTicketPack).toHaveBeenCalledTimes(2);
    });

    it('其他票卡同步中時不應阻擋本張票卡調整', () => {
      mockApi.adjustTicketPack.and.returnValue(new Subject<TicketPack>());

      service.adjustTicketPackCount('pack-adj-1', 1);
      const res = service.adjustTicketPackCount('pack-adj-one', -1);

      expect(res.success).toBeTrue();
      expect(mockApi.adjustTicketPack).toHaveBeenCalledTimes(2);
    });

    it('API 回傳 400 時應反向套用本次調整量，保留期間同一張票卡之其他異動', () => {
      const response$ = new Subject<TicketPack>();
      mockApi.adjustTicketPack.and.returnValue(response$);

      service.adjustTicketPackCount('pack-adj-1', 1);
      expect(findPack('pack-adj-1').remainingCount).toBe(4);

      // 同步期間同一張票卡被其他路徑（如簽到）扣 2 堂
      service.ticketPacks.set(service.ticketPacks().map(p => (p.id === 'pack-adj-1' ? { ...p, remainingCount: 2 } : p)));

      response$.error(new HttpErrorResponse({ status: 400, statusText: 'Bad Request' }));

      expect(findPack('pack-adj-1').remainingCount).toBe(1);
      expect(findPack('pack-adj-1').totalCount).toBe(10);
      expect(findPack('pack-adj-1').status).toBe('active');
      expect(service.pendingPackAdjustIds().has('pack-adj-1')).toBeFalse();
    });

    it('滿堂 +1 被拒時應一併還原本次遞增之 totalCount，並保留期間扣堂', () => {
      const response$ = new Subject<TicketPack>();
      mockApi.adjustTicketPack.and.returnValue(response$);

      service.adjustTicketPackCount('pack-adj-full', 1);
      expect(findPack('pack-adj-full').totalCount).toBe(6);

      service.ticketPacks.set(service.ticketPacks().map(p => (p.id === 'pack-adj-full' ? { ...p, remainingCount: 5 } : p)));

      response$.error(new HttpErrorResponse({ status: 400, statusText: 'Bad Request' }));

      expect(findPack('pack-adj-full').remainingCount).toBe(4);
      expect(findPack('pack-adj-full').totalCount).toBe(5);
    });

    it('反向套用時 remainingCount 不得低於 0，狀態依規則重算', () => {
      const response$ = new Subject<TicketPack>();
      mockApi.adjustTicketPack.and.returnValue(response$);

      service.adjustTicketPackCount('pack-adj-1', 1);
      service.ticketPacks.set(service.ticketPacks().map(p => (p.id === 'pack-adj-1' ? { ...p, remainingCount: 0, status: 'depleted' as const } : p)));

      response$.error(new HttpErrorResponse({ status: 500, statusText: 'Server Error' }));

      expect(findPack('pack-adj-1').remainingCount).toBe(0);
      expect(findPack('pack-adj-1').status).toBe('depleted');
    });

    it('packAdjustError：400 時為伺服器 detail，無 detail 時為預設訊息，下一次調整時清除', () => {
      const detail = '票卡剩餘堂數已為 0，無法再扣減';
      mockApi.adjustTicketPack.and.returnValue(throwError(() => new HttpErrorResponse({ status: 400, statusText: 'Bad Request', error: { detail } })));

      service.adjustTicketPackCount('pack-adj-one', -1);
      expect(service.packAdjustError()).toBe(detail);

      mockApi.adjustTicketPack.and.returnValue(throwError(() => new HttpErrorResponse({ status: 500, statusText: 'Server Error' })));
      service.adjustTicketPackCount('pack-adj-one', -1);
      expect(service.packAdjustError()).toBe('票卡堂數調整失敗，已還原');

      mockApi.adjustTicketPack.and.returnValue(EMPTY);
      service.adjustTicketPackCount('pack-adj-1', 1);
      expect(service.packAdjustError()).toBeNull();
    });

    it('packAdjustError：API 成功時維持 null', () => {
      mockApi.adjustTicketPack.and.returnValue(of({ ...basePacks()[0], remainingCount: 4 }));

      service.adjustTicketPackCount('pack-adj-1', 1);

      expect(service.packAdjustError()).toBeNull();
      expect(service.pendingPackAdjustIds().size).toBe(0);
    });
  });

  describe('addStudent() 建立同步狀態與失敗回滾', () => {
    let response$: Subject<StudentWithActivePack>;

    const createError = (status: number, detail?: string): HttpErrorResponse =>
      new HttpErrorResponse({ status, statusText: 'Error', error: detail ? { detail } : null });

    beforeEach(() => {
      service.refreshFromBackend();
      service.sessions.set([{ ...mockSessions[0], id: 'session-roll-1', courseId: 'course-1' }]);
      response$ = new Subject<StudentWithActivePack>();
      mockApi.createStudent.and.returnValue(response$);
      mockApi.enrollStudentInCourse = jasmine.createSpy('enrollStudentInCourse').and.returnValue(EMPTY);
      service.lastSyncError.set(null);
    });

    it('API 回傳 409 時應移除該學員及其票卡、期班名冊與出勤紀錄，並保留請求期間新增之其他學員', () => {
      let randomSeq = 0;
      spyOn(Math, 'random').and.callFake(() => (randomSeq++ % 1000) / 1000);

      const failed = service.addStudent({ name: '衝突學員', phone: '0911-000-111', initialPackType: '5_class' });
      service.courseEnrollments.update(list => [...list, {
        id: 'enr-roll', courseId: 'course-1', studentId: failed.id, enrolledAt: '2026-10-01', status: 'active' as const
      }]);
      service.attendance.update(list => [...list, {
        ...mockAttendance[0], id: 'att-roll', sessionId: 'session-roll-1', studentId: failed.id, status: 'registered' as const, deductedCount: 0
      }]);

      expect(service.pendingStudentCreateIds().has(failed.id)).toBeTrue();
      expect(service.ticketPacks().some(p => p.studentId === failed.id)).toBeFalse();
      expect(service.courseEnrollments().some(e => e.studentId === failed.id)).toBeTrue();
      expect(service.attendance().some(a => a.studentId === failed.id)).toBeTrue();

      mockApi.createStudent.and.returnValue(of(mockStudents[0]));
      const concurrent = service.addStudent({ name: '並行學員', initialPackType: '10_class' });
      expect(concurrent.id).not.toBe(failed.id);

      response$.error(createError(409, '電話號碼或學員 ID 已存在'));

      expect(service.students().some(s => s.id === failed.id)).toBeFalse();
      expect(service.ticketPacks().some(p => p.studentId === failed.id)).toBeFalse();
      expect(service.courseEnrollments().some(e => e.studentId === failed.id)).toBeFalse();
      expect(service.attendance().some(a => a.studentId === failed.id)).toBeFalse();

      expect(service.students().some(s => s.id === concurrent.id)).toBeTrue();
      expect(service.ticketPacks().some(p => p.studentId === concurrent.id)).toBeTrue();
      expect(service.students().some(s => s.id === 'stu-remote-1')).toBeTrue();

      expect(service.studentCreateError()).toBe('新增學員【衝突學員】失敗：電話號碼或學員 ID 已存在');
      expect(service.pendingStudentCreateIds().has(failed.id)).toBeFalse();
      expect(service.lastSyncError()).toBeTruthy();
      expect(mockApi.purchaseTicketPack).not.toHaveBeenCalledWith(jasmine.objectContaining({ studentId: failed.id }));
    });

    it('API 回傳 500 時應回滾並顯示後端 detail；無 detail 時顯示預設訊息', () => {
      const withDetail = service.addStudent({ name: '失敗學員', initialPackType: '5_class' });
      response$.error(createError(500, '學員建立失敗，請稍後再試'));

      expect(service.students().some(s => s.id === withDetail.id)).toBeFalse();
      expect(service.ticketPacks().some(p => p.studentId === withDetail.id)).toBeFalse();
      expect(service.studentCreateError()).toBe('新增學員【失敗學員】失敗：學員建立失敗，請稍後再試');
      expect(service.pendingStudentCreateIds().size).toBe(0);

      mockApi.createStudent.and.returnValue(throwError(() => createError(500)));
      const withoutDetail = service.addStudent({ name: '無細節學員' });

      expect(service.students().some(s => s.id === withoutDetail.id)).toBeFalse();
      expect(service.studentCreateError()).toBe('新增學員【無細節學員】失敗：伺服器發生錯誤');
      expect(service.pendingStudentCreateIds().size).toBe(0);
    });

    it('建立失敗之學員若為目前選取學員，應改選其餘學員', () => {
      const failed = service.addStudent({ name: '選取中學員' });
      service.selectedStudentId.set(failed.id);

      response$.error(createError(400, '目前系統需填寫電話才能新增學員，請填寫電話後再試'));

      expect(service.selectedStudentId()).toBe('stu-remote-1');
    });

    it('伺服器無法連線（status 0 / 502 / 503 / 504 或非 HTTP 錯誤）時應保留本地學員、不顯示未確認之票卡，並提示尚未同步', () => {
      const offlineErrors: unknown[] = [
        new HttpErrorResponse({ status: 0, statusText: 'Unknown Error' }),
        new HttpErrorResponse({ status: 502, statusText: 'Bad Gateway' }),
        new HttpErrorResponse({ status: 503, statusText: 'Service Unavailable' }),
        new HttpErrorResponse({ status: 504, statusText: 'Gateway Timeout' }),
        new Error('連線拒絕')
      ];
      for (const offlineErr of offlineErrors) {
        service.studentCreateError.set(null);
        mockApi.createStudent.and.returnValue(throwError(() => offlineErr));

        const kept = service.addStudent({ name: '離線學員', initialPackType: '5_class' });

        expect(service.students().some(s => s.id === kept.id)).toBeTrue();
        expect(service.ticketPacks().some(p => p.studentId === kept.id)).toBeFalse();
        expect(service.studentCreateError()).toBe('無法連線伺服器，學員【離線學員】尚未同步');
        expect(service.pendingStudentCreateIds().size).toBe(0);
      }
      expect(service.lastSyncError()).toBeTruthy();
    });

    it('建立成功時 pendingStudentCreateIds 於請求期間包含該 id，完成後清空且 studentCreateError 為 null', () => {
      const created = service.addStudent({ name: '成功學員', initialPackType: '5_class' });

      expect(service.pendingStudentCreateIds().has(created.id)).toBeTrue();

      response$.next({ ...mockStudents[0], id: created.id, name: '成功學員' });
      response$.complete();

      expect(service.pendingStudentCreateIds().size).toBe(0);
      expect(service.studentCreateError()).toBeNull();
      expect(service.students().some(s => s.id === created.id)).toBeTrue();
      expect(mockApi.purchaseTicketPack).toHaveBeenCalledWith(jasmine.objectContaining({ studentId: created.id }));
    });

    it('再次新增學員時應清除上一次的 studentCreateError', () => {
      service.studentCreateError.set('新增學員【舊學員】失敗：伺服器發生錯誤');

      service.addStudent({ name: '下一位學員' });

      expect(service.studentCreateError()).toBeNull();
    });

    it('學員建立成功但初始票卡遭拒時保留學員、不新增票卡並顯示原因', () => {
      mockApi.purchaseTicketPack.and.returnValue(throwError(() => createError(500, '票卡儲值失敗，請稍後再試')));
      const created = service.addStudent({ name: '測試學員丙', initialPackType: '5_class' });
      response$.next({ ...mockStudents[0], id: created.id });

      expect(service.students().some(s => s.id === created.id)).toBeTrue();
      expect(service.ticketPacks().some(p => p.studentId === created.id)).toBeFalse();
      expect(service.studentCreateError()).toContain('初始票卡尚未確認：票卡儲值失敗');
    });

    it('deleteStudent() 應移除學員、票卡、期班名冊與待簽到紀錄，保留其他出勤', () => {
      service.courseEnrollments.set([
        { id: 'enr-course-1-stu-remote-1', courseId: 'course-1', studentId: 'stu-remote-1', enrolledAt: '2026-09-01', status: 'active' }
      ]);
      service.attendance.set([
        { ...mockAttendance[0] },
        { ...mockAttendance[0], id: 'att-remote-2', sessionId: 'session-remote-2', status: 'registered', deductedCount: 0 }
      ]);

      service.deleteStudent('stu-remote-1');

      expect(service.students().some(s => s.id === 'stu-remote-1')).toBeFalse();
      expect(service.ticketPacks().some(p => p.studentId === 'stu-remote-1')).toBeFalse();
      expect(service.attendance()).toEqual([mockAttendance[0]]);
      expect(service.courseEnrollments().some(e => e.studentId === 'stu-remote-1')).toBeFalse();
    });
  });
  describe('須經伺服器確認之名冊儲存', () => {
    const enrolled = (studentId: string): CourseEnrollment => ({
      id: `enr-${studentId}`, courseId: 'course-1', studentId, enrolledAt: '2026-10-01', status: 'active'
    });

    it('批次加入時保留已加入者，並以姓名列出未加入之學員', () => {
      service.students.update(list => [...list, { id: 'stu-gone', name: '測試學員丁', registeredAt: '2026-10-01' }]);
      mockApi.enrollStudentsBatchInCourse.and.returnValue(of({
        courseId: 'course-1', enrolledCount: 1, existingCount: 0, enrollments: [enrolled('stu-remote-1')], skippedStudentIds: ['stu-gone']
      }));

      const result = resultOf(service.enrollStudentsBatchInCourse('course-1', ['stu-remote-1', 'stu-gone']));

      expect(result?.success).toBeFalse();
      expect(result?.message).toContain('測試學員丁');
      expect(service.courseEnrollments().map(e => e.studentId)).toEqual(['stu-remote-1']);
    });

    it('批次匯入時列出初始票卡建立失敗之學員與原因，並重新載入學員', () => {
      mockApi.batchImportStudentsToCourse.and.returnValue(of({
        courseId: 'course-1', totalProcessed: 1, createdStudentsCount: 1, existingStudentsCount: 0, enrolledCount: 1,
        enrollments: [enrolled('stu-new')], failedPacks: [{ studentId: 'stu-new', studentName: '測試學員戊', reason: '每位學員限購一次' }]
      }));
      mockApi.getStudents.calls.reset();

      const result = resultOf(service.batchImportStudentsToCourse('course-1', [{ name: '測試學員戊', phone: '0900-000-105' }]));

      expect(result?.success).toBeFalse();
      expect(result?.message).toContain('測試學員戊（每位學員限購一次）');
      expect(mockApi.getStudents).toHaveBeenCalledTimes(1);
    });

    for (const status of [400, 401, 500, 0]) {
      it(`批次匯入回應 ${status} 時回報失敗且不變更名冊與學員`, () => {
        mockApi.batchImportStudentsToCourse.and.returnValue(throwError(() => new HttpErrorResponse({ status })));
        const studentsBefore = service.students();

        const result = resultOf(service.batchImportStudentsToCourse('course-1', [{ name: '測試學員戊', phone: '0900-000-105' }]));

        expect(result?.success).toBeFalse();
        expect(result?.message).toBeTruthy();
        expect(service.students()).toEqual(studentsBefore);
        expect(service.courseEnrollments()).toEqual([]);
      });
    }
  });
});

describe('【多堂課課程關聯、全期財務損益與學員出勤進度】', () => {
  let service: BalletStateService;

  beforeEach(() => {
    localStorage.clear();
    TestBed.configureTestingModule({});
    service = TestBed.inject(BalletStateService);
    service.resetMockData();
  });

  afterEach(() => {
    localStorage.clear();
  });

  it('應正確載入預設 2 個期班課程及各堂課關聯，並設定預設當前選定課程', () => {
    expect(service.courses().length).toBe(2);
    expect(service.selectedCourseId()).toBe('course-1');
    expect(service.currentCourse()).toBeTruthy();
    expect(service.currentCourse()?.id).toBe('course-1');
    expect(service.currentCourse()?.totalSessions).toBe(8);

    const sessions = service.currentCourseSessions();
    expect(sessions.length).toBe(3);
    for (const s of sessions) {
      expect(s.courseId).toBe('course-1');
    }
  });

  it('createCourse() 應成功建立新期班並切換為當前課程', () => {
    const initialCount = service.courses().length;
    const result = resultOf(service.createCourse({
      title: '成人足尖技巧專班 (冬季班)',
      description: '冬季進階特別訓練',
      totalSessions: 10,
      defaultVenueCost: 2500,
      defaultTeacherFee: 1500,
      defaultFeePerStudent: 600,
      minThreshold: 5
    }));
    const newCourse = service.currentCourse()!;

    expect(result).toEqual({ success: true, message: '已成功建立期班課程【成人足尖技巧專班 (冬季班)】！' });
    expect(newCourse.id).toMatch(/^course-[0-9a-f]{32}$/);
    expect(service.courses().length).toBe(initialCount + 1);
    expect(newCourse.title).toBe('成人足尖技巧專班 (冬季班)');
    expect(newCourse.defaultVenueCost).toBe(2500);
    expect(newCourse.defaultTeacherFee).toBe(1500);
    expect(service.selectedCourseId()).toBe(newCourse.id);
    expect(service.currentCourse()?.id).toBe(newCourse.id);
  });

  it('addSessionToCourse() 應依期班預設成本與堂數序號建立課堂並與期班關聯', () => {
    const courseId = 'course-1';
    const newSession = createdSession(service, service.addSessionToCourse(courseId, {
      date: '2026-10-03',
      startTime: '14:00',
      endTime: '15:30'
    }));

    expect(newSession.courseId).toBe(courseId);
    expect(newSession.sessionIndex).toBe(4);
    expect(newSession.venueCost).toBe(1000);
    expect(newSession.teacherFee).toBe(2500);
    expect(newSession.feePerStudent).toBe(600);
    expect(newSession.minThreshold).toBe(4);
    expect(service.currentCourseSessions().some(s => s.id === newSession.id)).toBeTrue();
  });

  it('setSelectedCourse() 切換期班時應連動更新 currentCourse 與 currentCourseSessions，並優先選取尚未結束（scheduled）之課堂', () => {
    service.setSelectedCourse('course-2');
    expect(service.selectedCourseId()).toBe('course-2');
    expect(service.currentCourse()?.id).toBe('course-2');
    expect(service.currentCourse()?.title).toContain('足尖技巧進階班');

    const course2Sessions = service.currentCourseSessions();
    expect(course2Sessions.length).toBe(2);
    expect(service.currentSession()?.courseId).toBe('course-2');
    // course-2 第一堂課已完成 (completed)，第二堂課未結束 (scheduled)，應優先選取第二堂課
    expect(service.currentSession()?.id).toBe('session-course-2-2');
    expect(service.currentSession()?.status).toBe('scheduled');
  });

  it('setSelectedCourse() 當目標期班所有課堂皆非 scheduled 狀態時應回退選取第一堂課', () => {
    // 將 course-2 僅存的 scheduled 課堂改為 cancelled
    service.cancelSessionDueToThreshold('session-course-2-2');

    // 先切回 course-1
    service.setSelectedCourse('course-1');
    expect(service.selectedCourseId()).toBe('course-1');

    // 再切到 course-2，此時無 scheduled 課堂，應回退至第一堂課
    service.setSelectedCourse('course-2');
    expect(service.currentSession()?.id).toBe('session-course-2-1');
  });

  it('currentCourseFinancials 應準確匯總全期場租、師資鐘點費、總成本、總營收與累積淨結餘', () => {
    service.setSelectedCourse('course-1');
    const financials = service.currentCourseFinancials();

    expect(financials.courseId).toBe('course-1');
    expect(financials.totalSessions).toBe(8);
    expect(financials.completedSessions).toBe(1); // session-prev
    expect(financials.scheduledSessions).toBe(2); // session-upcoming, session-course-1-3

    // 成本驗證: 3 堂課 × 1000 場租 = 3000；目標師資收入 3 × 2500 = 7500 不列入成本
    expect(financials.totalVenueCost).toBe(3000);
    expect(financials.totalTeacherFee).toBe(7500);
    expect(financials.totalOtherCost).toBe(0);
    expect(financials.totalCost).toBe(3000);
    expect(financials.totalCost).toBe(financials.totalVenueCost + financials.totalOtherCost);

    // 營收與結餘均應為正值
    expect(financials.totalRevenue).toBeGreaterThan(0);
    expect(financials.accumulatedNetProfit).toBe(financials.totalRevenue - financials.totalCost);
    expect(financials.averageAttendanceRate).toBeGreaterThanOrEqual(0);
    expect(financials.averageAttendanceRate).toBeLessThanOrEqual(100);
  });

  it('currentSessionFinancials 結餘只扣場租與雜支：學費 600 × 6 人、場租 1000、師資 2500 → 淨結餘 2600、場租打平 2 人、達標 6 人', () => {
    const session: ClassSession = {
      id: 'sess-fin',
      date: '2026-10-10',
      dayOfWeek: '週六',
      startTime: '14:00',
      endTime: '15:30',
      venueName: '敦南日光舞蹈排練室 A 廳',
      venueCost: 1000,
      teacherFee: 2500,
      otherCost: 0,
      feePerStudent: 600,
      maxCapacity: 10,
      minThreshold: 4,
      status: 'scheduled'
    };
    // 課堂結束前；無票卡時以課堂學費 600 預估
    setClock('2026-10-10T12:00:00+08:00');
    service.resetMockData();
    service.ticketPacks.set([]);
    const statuses: AttendanceRecord['status'][] = ['attended', 'attended', 'registered', 'registered', 'leave_late', 'absent', 'leave_advance'];
    service.sessions.set([session]);
    service.attendance.set(statuses.map((status, i) => ({
      id: `att-fin-${i}`,
      sessionId: 'sess-fin',
      studentId: `stu-${i + 1}`,
      studentName: `學員${i + 1}`,
      status,
      deductedCount: status === 'registered' || status === 'leave_advance' ? 0 : 1
    })));
    service.selectedSessionId.set('sess-fin');

    const f = service.currentSessionFinancials();
    expect(f.effectiveRevenue).toBe(3600);
    expect(f.totalCost).toBe(1000);
    expect(f.teacherFee).toBe(2500);
    expect(f.estimatedNetProfit).toBe(2600);
    expect(f.breakEvenAttendees).toBe(2);
    expect(f.targetAttendees).toBe(6);
  });

  it('currentCourseStudentProgress 應精確追蹤學員在各堂課的出席狀態、出勤堂數與出勤率百分比', () => {
    service.setSelectedCourse('course-1');
    const progressList = service.currentCourseStudentProgress();

    expect(progressList.length).toBe(10);

    // stu-1 (陳秀琴) 在 session-prev 與 session-upcoming 皆出席
    const stu1Progress = progressList.find(p => p.studentId === 'stu-1');
    expect(stu1Progress).toBeTruthy();
    expect(stu1Progress!.attendedCount).toBe(2);
    expect(stu1Progress!.totalCourseSessions).toBe(8);
    expect(stu1Progress!.attendanceRate).toBe(25); // 2 / 8 * 100% = 25%
    expect(stu1Progress!.sessionDetails.length).toBe(3);

    // getStudentCourseProgress 單獨查詢亦應回傳一致結果
    const singleProgress = service.getStudentCourseProgress('stu-1', 'course-1');
    expect(singleProgress).toEqual(stu1Progress!);
  });

  it('課堂停課順延時，全期財務統計應排除已取消課堂之成本與營收，保障損益計算準確', () => {
    service.setSelectedCourse('course-1');
    const beforeStats = service.currentCourseFinancials();

    // 將 session-upcoming 順延停課 (退場租)
    service.cancelSessionDueToThreshold('session-upcoming');

    const afterStats = service.currentCourseFinancials();
    // 應少一堂課的場租成本 1000 與目標師資收入 2500
    expect(afterStats.totalCost).toBe(beforeStats.totalCost - 1000);
    expect(afterStats.totalVenueCost).toBe(beforeStats.totalVenueCost - 1000);
    expect(afterStats.totalTeacherFee).toBe(beforeStats.totalTeacherFee - 2500);
  });

  it('deleteCourse() 應成功移除指定期班課程並連動級聯清理其所屬課堂與簽到出勤紀錄', () => {
    const courseToDelete = 'course-1';
    const targetSessionIds = service.sessions()
      .filter(s => s.courseId === courseToDelete)
      .map(s => s.id);

    expect(targetSessionIds.length).toBeGreaterThan(0);
    const relatedAttendance = service.attendance().filter(a => targetSessionIds.includes(a.sessionId));
    expect(relatedAttendance.length).toBeGreaterThan(0);

    service.deleteCourse(courseToDelete);

    expect(service.courses().some(c => c.id === courseToDelete)).toBeFalse();
    expect(service.sessions().some(s => s.courseId === courseToDelete)).toBeFalse();
    expect(service.attendance().some(a => targetSessionIds.includes(a.sessionId))).toBeFalse();
  });

  it('deleteCourse() 刪除當前選定之期班時，若仍有其他期班應回退切換選取下一期班', () => {
    expect(service.selectedCourseId()).toBe('course-1');
    service.deleteCourse('course-1');

    expect(service.selectedCourseId()).toBe('course-2');
    expect(service.currentCourse()?.id).toBe('course-2');
    expect(service.currentSession()?.courseId).toBe('course-2');
  });

  it('deleteCourse() 當所有期班皆被刪除時，selectedCourseId 與 selectedSessionId 應重置為空字串', () => {
    service.deleteCourse('course-1');
    service.deleteCourse('course-2');

    expect(service.courses().length).toBe(0);
    expect(service.selectedCourseId()).toBe('');
    expect(service.selectedSessionId()).toBe('');
    expect(service.currentCourse()).toBeUndefined();
    expect(service.currentCourseSessions()).toEqual([]);
  });

  it('deleteCourse() 傳入不存在之 courseId 時應直接 return 不影響現有狀態', () => {
    const coursesBefore = service.courses();
    const sessionsBefore = service.sessions();
    const attendanceBefore = service.attendance();
    const selectedBefore = service.selectedCourseId();

    service.deleteCourse('non-existent-course-id');

    expect(service.courses()).toEqual(coursesBefore);
    expect(service.sessions()).toEqual(sessionsBefore);
    expect(service.attendance()).toEqual(attendanceBefore);
    expect(service.selectedCourseId()).toBe(selectedBefore);
  });

  it('deleteSession() 應成功移除指定課堂並連動級聯清理該課堂之簽到出勤紀錄', () => {
    const sessionToDelete = 'session-upcoming';
    const targetSession = service.sessions().find(s => s.id === sessionToDelete);
    expect(targetSession).toBeTruthy();

    const relatedAttBefore = service.attendance().filter(a => a.sessionId === sessionToDelete);
    expect(relatedAttBefore.length).toBeGreaterThan(0);

    service.deleteSession(sessionToDelete);

    expect(service.sessions().some(s => s.id === sessionToDelete)).toBeFalse();
    expect(service.attendance().some(a => a.sessionId === sessionToDelete)).toBeFalse();
  });

  it('deleteSession() 應重新編排同期班剩餘課堂序號 (reindexCourseSessions) 與課堂標題', () => {
    const testCourseId = 'course-test-reindex';
    service.courses.set([
      ...service.courses(),
      {
        id: testCourseId,
        title: '芭蕾測試班',
        description: '芭蕾測試班課堂描述',
        totalSessions: 3,
        defaultVenueCost: 2000,
        defaultTeacherFee: 1200,
        defaultFeePerStudent: 500,
        minThreshold: 4,
        status: 'active'
      }
    ]);
    const sess1 = createdSession(service, service.createSession({
      courseId: testCourseId,
      date: '2026-11-01',
      startTime: '10:00',
      endTime: '11:30',
      title: '芭蕾測試班 (第 1 堂)',
      venueName: '敦南排練室'
    }));
    const sess2 = createdSession(service, service.createSession({
      courseId: testCourseId,
      date: '2026-11-08',
      startTime: '10:00',
      endTime: '11:30',
      title: '芭蕾測試班 (第 2 堂)',
      venueName: '敦南排練室'
    }));
    const sess3 = createdSession(service, service.createSession({
      courseId: testCourseId,
      date: '2026-11-15',
      startTime: '10:00',
      endTime: '11:30',
      title: '芭蕾測試班 (第 3 堂)',
      venueName: '敦南排練室'
    }));

    // 刪除第 2 堂課
    service.deleteSession(sess2.id);

    const remaining = service.sessions().filter(s => s.courseId === testCourseId);
    expect(remaining.length).toBe(2);

    const updatedSess1 = remaining.find(s => s.id === sess1.id);
    const updatedSess3 = remaining.find(s => s.id === sess3.id);

    expect(updatedSess1?.sessionIndex).toBe(1);
    expect(updatedSess1?.title).toContain('第 1 堂');
    expect(updatedSess3?.sessionIndex).toBe(2);
    expect(updatedSess3?.title).toContain('第 2 堂');
  });

  it('deleteSession() 刪除當前選定之課堂時，應平滑回退選取同期班的第一堂課或空字串', () => {
    service.setSelectedCourse('course-1');
    const courseSessions = service.sessions().filter(s => s.courseId === 'course-1');
    expect(courseSessions.length).toBeGreaterThan(1);

    const firstSession = courseSessions[0];
    const secondSession = courseSessions[1];

    service.setSelectedSession(firstSession.id);
    expect(service.selectedSessionId()).toBe(firstSession.id);

    service.deleteSession(firstSession.id);
    expect(service.selectedSessionId()).toBe(secondSession.id);

    const remaining = service.sessions().filter(s => s.courseId === 'course-1');
    for (const s of remaining) {
      service.deleteSession(s.id);
    }
    expect(service.selectedSessionId()).toBe('');
  });

  it('deleteSession() 傳入不存在之 sessionId 時應直接 return 不影響現有狀態', () => {
    const sessionsBefore = service.sessions();
    const attendanceBefore = service.attendance();
    const selectedBefore = service.selectedSessionId();

    service.deleteSession('non-existent-session-id');

    expect(service.sessions()).toEqual(sessionsBefore);
    expect(service.attendance()).toEqual(attendanceBefore);
    expect(service.selectedSessionId()).toBe(selectedBefore);
  });

  it('currentCourseSessions 與可預約課堂清單應依日期與時間嚴格升冪排序 (Strict date sorting)', () => {
    service.setSelectedCourse('course-1');
    const disorderedSessions: ClassSession[] = [
      {
        id: 'sess-c',
        courseId: 'course-1',
        date: '2026-11-20',
        dayOfWeek: '週五',
        startTime: '19:00',
        endTime: '20:30',
        title: '課堂 C (最晚)',
        venueName: '台北敦南教室 A 廳',
        venueCost: 2000,
        feePerStudent: 500,
        maxCapacity: 10,
        minThreshold: 4,
        status: 'scheduled'
      },
      {
        id: 'sess-a',
        courseId: 'course-1',
        date: '2026-11-01',
        dayOfWeek: '週日',
        startTime: '10:00',
        endTime: '11:30',
        title: '課堂 A (最早)',
        venueName: '台北敦南教室 A 廳',
        venueCost: 2000,
        feePerStudent: 500,
        maxCapacity: 10,
        minThreshold: 4,
        status: 'scheduled'
      },
      {
        id: 'sess-b',
        courseId: 'course-1',
        date: '2026-11-01',
        dayOfWeek: '週日',
        startTime: '14:00',
        endTime: '15:30',
        title: '課堂 B (同日較晚)',
        venueName: '台北敦南教室 A 廳',
        venueCost: 2000,
        feePerStudent: 500,
        maxCapacity: 10,
        minThreshold: 4,
        status: 'scheduled'
      },
      {
        id: 'sess-cancelled',
        courseId: 'course-1',
        date: '2026-11-10',
        dayOfWeek: '週二',
        startTime: '14:00',
        endTime: '15:30',
        title: '已取消課堂',
        venueName: '台北敦南教室 A 廳',
        venueCost: 2000,
        feePerStudent: 500,
        maxCapacity: 10,
        minThreshold: 4,
        status: 'cancelled'
      }
    ];

    service.sessions.set(disorderedSessions);

    // 驗證 currentCourseSessions 嚴格按 date + startTime 升冪排序
    const sortedCourseSessions = service.currentCourseSessions();
    expect(sortedCourseSessions.map(s => s.id)).toEqual(['sess-a', 'sess-b', 'sess-cancelled', 'sess-c']);

    // 驗證 availableSessions（排除已取消課堂並按日期時間升冪排序）
    const availableSessions = service.sessions()
      .filter(s => s.status !== 'cancelled' && s.courseId === 'course-1')
      .slice()
      .sort((a, b) => a.date.localeCompare(b.date) || a.startTime.localeCompare(b.startTime));
    expect(availableSessions.map(s => s.id)).toEqual(['sess-a', 'sess-b', 'sess-c']);
  });

  it('createSessionsBatch() 批次建立課堂應自動帶入期班註冊學員出勤名冊，並按時間序編排 sessionIndex', () => {
    service.setSelectedCourse('course-1');
    const enrolledStudents = service.courseEnrollments().filter(e => e.courseId === 'course-1' && e.status === 'active');
    expect(enrolledStudents.length).toBeGreaterThan(0);

    const initialAttendanceCount = service.attendance().length;

    // 批次新增兩堂課堂（故意打亂建立順序，測試時間序編排）
    const sessionsBefore = new Set(service.sessions().map(s => s.id));
    const saved = resultOf(service.createSessionsBatch([
      {
        courseId: 'course-1',
        date: '2026-10-17',
        startTime: '14:00',
        endTime: '15:30',
        venueName: '敦南排練室 A 廳'
      },
      {
        courseId: 'course-1',
        date: '2026-10-10',
        startTime: '14:00',
        endTime: '15:30',
        venueName: '敦南排練室 A 廳'
      }
    ]));

    expect(saved).toEqual({ success: true, message: '已成功批次排定 2 堂課！名冊學員已全數自動登錄。' });
    const batchResult = service.sessions().filter(s => !sessionsBefore.has(s.id));
    expect(batchResult.length).toBe(2);
    expect(service.selectedSessionId()).toBe(batchResult[0].id);
    // 課堂清單應已按日期升冪排序
    expect(batchResult[0].date).toBe('2026-10-10');
    expect(batchResult[1].date).toBe('2026-10-17');

    // 原本 course-1 已有 3 堂課 (09-12, 09-19, 09-26)，新建立課堂依序應為第 4 堂與第 5 堂
    expect(batchResult[0].sessionIndex).toBe(4);
    expect(batchResult[1].sessionIndex).toBe(5);

    // 驗證為期班註冊學員自動建立的 attendance 記錄
    const newRecords = service.attendance().slice(initialAttendanceCount);
    expect(newRecords.length).toBe(enrolledStudents.length * 2);
    for (const sess of batchResult) {
      const sessRecords = service.attendance().filter(a => a.sessionId === sess.id);
      expect(sessRecords.length).toBe(enrolledStudents.length);
      for (const rec of sessRecords) {
        expect(rec.status).toBe('registered');
        expect(rec.deductedCount).toBe(0);
        expect(rec.remark).toContain('自動帶入名冊');
      }
    }
  });

  it('為期班插入更早日期的課堂時，應重新按時間排序並重新編號 sessionIndex', () => {
    service.setSelectedCourse('course-1');
    const sessionsBefore = service.currentCourseSessions();
    expect(sessionsBefore.length).toBe(3);
    expect(sessionsBefore[0].date).toBe('2026-09-12');
    expect(sessionsBefore[0].sessionIndex).toBe(1);

    // 插入一堂更早日期的課堂（2026-09-05）
    const earlierSession = createdSession(service, service.addSessionToCourse('course-1', {
      date: '2026-09-05',
      startTime: '14:00',
      endTime: '15:30'
    }));

    const sessionsAfter = service.currentCourseSessions();
    expect(sessionsAfter.length).toBe(4);

    // 新插入之更早課堂應排在第一堂，且 sessionIndex 為 1
    expect(sessionsAfter[0].id).toBe(earlierSession.id);
    expect(sessionsAfter[0].date).toBe('2026-09-05');
    expect(sessionsAfter[0].sessionIndex).toBe(1);

    // 原本的課堂應依序後延重新編號
    expect(sessionsAfter[1].id).toBe(sessionsBefore[0].id);
    expect(sessionsAfter[1].sessionIndex).toBe(2);
    expect(sessionsAfter[2].id).toBe(sessionsBefore[1].id);
    expect(sessionsAfter[2].sessionIndex).toBe(3);
    expect(sessionsAfter[3].id).toBe(sessionsBefore[2].id);
    expect(sessionsAfter[3].sessionIndex).toBe(4);

    // 驗證 sessions state 內的物件 sessionIndex 亦被同步重新計算
    const storedEarlier = service.sessions().find(s => s.id === earlierSession.id);
    expect(storedEarlier?.sessionIndex).toBe(1);
    const storedPrev = service.sessions().find(s => s.id === sessionsBefore[0].id);
    expect(storedPrev?.sessionIndex).toBe(2);
  });

  describe('期班多選與批次匯入學員 (Batch Enrollment & Batch Import)', () => {
    it('enrollStudentsBatchInCourse() 應批次更新 courseEnrollments 並為該期班所有課堂自動登錄 attendance (registered)', () => {
      // 兩堂課皆尚未結束
      setClock('2026-09-01T00:00:00+08:00');
      service.sessions.update(list => list.map(s => ({ ...s, status: 'scheduled' })));
      const initialEnrCount = service.courseEnrollments().length;
      const initialAttCount = service.attendance().length;
      const courseSessions = service.sessions().filter(s => s.courseId === 'course-2');
      expect(courseSessions.length).toBe(2);

      expect(resultOf(service.enrollStudentsBatchInCourse('course-2', ['stu-1', 'stu-2']))?.success).toBeTrue();
      const enrollments = service.courseEnrollments().filter(e => e.courseId === 'course-2' && ['stu-1', 'stu-2'].includes(e.studentId));
      expect(enrollments.length).toBe(2);
      expect(service.courseEnrollments().length).toBe(initialEnrCount + 2);

      // 驗證名冊狀態為 active
      for (const enr of enrollments) {
        expect(enr.courseId).toBe('course-2');
        expect(enr.status).toBe('active');
      }

      // 驗證該期班所有課堂均登錄 attendance (registered)
      expect(service.attendance().length).toBe(initialAttCount + 4);
      for (const s of courseSessions) {
        const att1 = service.attendance().find(a => a.sessionId === s.id && a.studentId === 'stu-1');
        const att2 = service.attendance().find(a => a.sessionId === s.id && a.studentId === 'stu-2');
        expect(att1).toBeTruthy();
        expect(att1?.status).toBe('registered');
        expect(att1?.deductedCount).toBe(0);
        expect(att2).toBeTruthy();
        expect(att2?.status).toBe('registered');
        expect(att2?.deductedCount).toBe(0);
      }
    });

    it('enrollStudentsBatchInCourse() 具備冪等性 (Idempotency)，重複加入不應產生重複名冊或出勤紀錄', () => {
      // 兩堂課皆尚未結束
      setClock('2026-09-01T00:00:00+08:00');
      service.sessions.update(list => list.map(s => ({ ...s, status: 'scheduled' })));
      const initialAttCount = service.attendance().length;

      // 第一次加入：兩位學員登錄於兩堂課
      service.enrollStudentsBatchInCourse('course-2', ['stu-1', 'stu-2']);
      expect(service.attendance().length).toBe(initialAttCount + 4);
      const enrCountAfterFirst = service.courseEnrollments().length;
      const attCountAfterFirst = service.attendance().length;

      // 再次以相同學員及重複 ID 呼叫
      const secondResult = resultOf(service.enrollStudentsBatchInCourse('course-2', ['stu-1', 'stu-2', 'stu-1']));
      expect(secondResult?.success).toBeTrue();

      // 名冊與出勤紀錄數量不應增加
      expect(service.courseEnrollments().length).toBe(enrCountAfterFirst);
      expect(service.attendance().length).toBe(attCountAfterFirst);
    });

    it('batchImportStudentsToCourse() 應辨識既有電話學員並加入期班，對全新學員自動建立帳號、配置票卡並加入期班', () => {
      const items: StudentBatchImportItem[] = [
        {
          name: '陳秀琴 (別名)',
          phone: '0912345678', // 既有學員 stu-1 去除符號的電話
        },
        {
          name: '全新學員黃小晶',
          phone: '0988-777-666',
          initialPackType: '5_class',
          notes: '網路預約匯入'
        }
      ];

      const initialStudentCount = service.students().length;
      const initialPacksCount = service.ticketPacks().length;

      expect(resultOf(service.batchImportStudentsToCourse('course-2', items))?.success).toBeTrue();
      const enrollments = service.courseEnrollments().filter(e => e.courseId === 'course-2');

      // 僅新增 1 位全新學員
      expect(service.students().length).toBe(initialStudentCount + 1);
      const newStudent = service.students().find(s => s.phone === '0988-777-666');
      expect(newStudent).toBeTruthy();
      expect(newStudent?.name).toBe('全新學員黃小晶');
      expect(newStudent?.notes).toBe('網路預約匯入');

      // 驗證全新學員獲配 5 堂課票卡
      expect(service.ticketPacks().length).toBe(initialPacksCount + 1);
      const newPack = service.ticketPacks().find(p => p.studentId === newStudent?.id);
      expect(newPack).toBeTruthy();
      expect(newPack?.type).toBe('5_class');
      expect(newPack?.totalCount).toBe(5);
      expect(newPack?.remainingCount).toBe(5);
      expect(newPack?.status).toBe('active');

      // 驗證既有學員 stu-1 與全新學員均成功登錄 course-2
      expect(enrollments.some(e => e.studentId === 'stu-1')).toBeTrue();
      expect(enrollments.some(e => e.studentId === newStudent?.id)).toBeTrue();
    });

    it('batchImportStudentsToCourse() 若傳入無效課程 ID 或空陣列應回報失敗且不變更名冊', () => {
      const validItems: StudentBatchImportItem[] = [
        { name: '測試學員', phone: '0900-111-222' }
      ];
      const before = service.courseEnrollments();

      expect(resultOf(service.batchImportStudentsToCourse('non-existent-course', validItems))?.success).toBeFalse();
      expect(service.courseEnrollments()).toEqual(before);

      expect(resultOf(service.batchImportStudentsToCourse('course-2', []))?.success).toBeFalse();
      expect(service.courseEnrollments()).toEqual(before);
    });
  });
});

describe('BalletStateService (時段意願調查 API 整合)', () => {
  const baseUrl = 'http://localhost:8010/api/v1';
  const pollsUrl = `${baseUrl}/schedule-polls`;
  let service: BalletStateService;
  let auth: AuthService;
  let httpMock: HttpTestingController;

  const teacher: User = { id: 'usr-teacher-1', displayName: '王老師', role: 'teacher', isLinked: true };
  const student: User = { id: 'usr-student-1', displayName: '陳秀琴', role: 'student', isLinked: true, studentId: 'stu-1' };

  const staffPoll = (id: string, status: PollStatus = 'open'): SchedulePoll => ({
    id, courseId: 'course-1', courseTitle: '成人優雅芭蕾美姿體雕班', title: `調查 ${id}`, description: '',
    startDate: '2026-12-01', endDate: '2026-12-31', minThreshold: 2, status,
    selectedSlotIds: status === 'closed' ? [`${id}-s1`] : [],
    selectedSlotId: status === 'closed' ? `${id}-s1` : null, totalVoters: 2,
    slots: [
      { id: `${id}-s1`, pollId: id, date: '2026-12-05', dayOfWeek: '週六', startTime: '14:00', endTime: '15:30',
        venueName: 'A 廳', voteCount: 2, voterNames: ['陳秀琴', '王美玲'], voterStudentIds: ['stu-1', 'stu-2'], meetsThreshold: true },
      { id: `${id}-s2`, pollId: id, date: '2026-12-06', dayOfWeek: '週日', startTime: '10:30', endTime: '12:00',
        venueName: 'A 廳', voteCount: 0, voterNames: [], voterStudentIds: [], meetsThreshold: false }
    ]
  });

  const studentPoll = (id: string, status: PollStatus = 'open'): StudentSchedulePoll => ({
    id, courseId: 'course-1', courseTitle: '成人優雅芭蕾美姿體雕班', title: `調查 ${id}`, description: '',
    startDate: '2026-12-01', endDate: '2026-12-31', minThreshold: 2, status,
    selectedSlotIds: status === 'closed' ? [`${id}-s1`] : [],
    selectedSlotId: status === 'closed' ? `${id}-s1` : null, totalVoters: 2,
    mySlotIds: [`${id}-s1`], hasResponded: true, myComment: '',
    slots: [
      { id: `${id}-s1`, pollId: id, date: '2026-12-05', dayOfWeek: '週六', startTime: '14:00', endTime: '15:30',
        venueName: 'A 廳', voteCount: 2, meetsThreshold: true },
      { id: `${id}-s2`, pollId: id, date: '2026-12-06', dayOfWeek: '週日', startTime: '10:30', endTime: '12:00',
        venueName: 'A 廳', voteCount: 0, meetsThreshold: false }
    ]
  });

  beforeEach(() => {
    localStorage.clear();
    TestBed.configureTestingModule({
      providers: [provideHttpClient(), provideHttpClientTesting()]
    });
    httpMock = TestBed.inject(HttpTestingController);
    auth = TestBed.inject(AuthService);
    service = TestBed.inject(BalletStateService);
  });

  afterEach(() => {
    localStorage.clear();
  });

  it('不再內建 mock 調查：初始清單為空、selectedPollId 為空字串，未登入不發出請求', () => {
    expect(service.schedulePolls()).toEqual([]);
    expect(service.selectedPollId()).toBe('');
    expect('getDefaultSchedulePolls' in service).toBeFalse();
    httpMock.expectNone(pollsUrl);
  });

  it('教務身分 loadSchedulePolls() 應填入 schedulePolls 並預設選取第一筆', () => {
    auth.currentUser.set(teacher);
    service.loadSchedulePolls();
    httpMock.expectOne(pollsUrl).flush([staffPoll('poll-a'), staffPoll('poll-b')]);

    expect(service.schedulePolls().length).toBe(2);
    expect(service.selectedPollId()).toBe('poll-a');
    expect(service.currentPollSummary()?.rankedSlots[0].id).toBe('poll-a-s1');
    expect(service.pollsLoading()).toBeFalse();
  });

  it('學員身分 loadSchedulePolls() 不發出請求，schedulePolls 維持為空', () => {
    auth.currentUser.set(student);
    service.loadSchedulePolls();

    httpMock.expectNone(pollsUrl);
    expect(service.schedulePolls()).toEqual([]);
    expect(service.pollsLoading()).toBeFalse();
    expect(service.currentPollSummary()).toBeNull();
  });

  it('currentPollSummary 遇學員結構資料（缺 voter 欄位）時不拋錯', () => {
    service.schedulePolls.set([studentPoll('poll-a') as unknown as SchedulePoll]);
    service.selectPoll('poll-a');
    expect(() => service.currentPollSummary()).not.toThrow();
    expect(service.currentPollSummary()?.rankedSlots.length).toBe(2);
  });

  it('selectedPollId 保留已預選且存在之 ?pollId=，不存在時改選第一筆', () => {
    auth.currentUser.set(teacher);
    service.selectPoll('poll-b');
    service.loadSchedulePolls();
    httpMock.expectOne(pollsUrl).flush([staffPoll('poll-a'), staffPoll('poll-b')]);
    expect(service.selectedPollId()).toBe('poll-b');

    service.selectPoll('poll-missing');
    service.loadSchedulePolls();
    httpMock.expectOne(pollsUrl).flush([staffPoll('poll-a')]);
    expect(service.selectedPollId()).toBe('poll-a');
  });

  it('schedulePolls 不寫入 localStorage', () => {
    auth.currentUser.set(teacher);
    service.loadSchedulePolls();
    httpMock.expectOne(pollsUrl).flush([staffPoll('poll-a')]);
    TestBed.flushEffects();

    const saved = JSON.parse(localStorage.getItem('triple_d_ballet_state_v1') || '{}');
    expect(saved.students).toBeDefined();
    expect('schedulePolls' in saved).toBeFalse();
  });

  it('createSchedulePoll() 應 POST 含 courseId，成功後置頂、選取並回報結果', () => {
    auth.currentUser.set(teacher);
    service.createSchedulePoll({
      courseId: 'course-1', title: '新調查', startDate: '2026-12-01', endDate: '2026-12-31',
      slots: [{ date: '2026-12-05', dayOfWeek: '週六', startTime: '14:00', endTime: '15:30' }]
    });
    const req = httpMock.expectOne(pollsUrl);
    expect(req.request.method).toBe('POST');
    expect(req.request.body.courseId).toBe('course-1');
    req.flush(staffPoll('poll-new'));

    expect(service.schedulePolls()[0].id).toBe('poll-new');
    expect(service.selectedPollId()).toBe('poll-new');
    expect(service.pollActionResult()).toEqual(jasmine.objectContaining({ action: 'create', type: 'success', pollId: 'poll-new' }));
  });

  it('closeSchedulePoll() 應 PATCH /close 並以回應更新 schedulePolls', () => {
    auth.currentUser.set(teacher);
    service.loadSchedulePolls();
    httpMock.expectOne(pollsUrl).flush([staffPoll('poll-a')]);

    service.closeSchedulePoll('poll-a', 'poll-a-s1');
    const req = httpMock.expectOne(`${pollsUrl}/poll-a/close`);
    expect(req.request.method).toBe('PATCH');
    expect(req.request.body).toEqual({ selectedSlotIds: ['poll-a-s1'] });
    req.flush(staffPoll('poll-a', 'closed'));

    expect(service.currentPoll()?.status).toBe('closed');
    expect(service.pollActionResult()?.action).toBe('close');
  });

  it('closeSchedulePoll() 傳入多個時段時應送出 selectedSlotIds，currentPollSummary 回傳全部確認時段', () => {
    auth.currentUser.set(teacher);
    service.loadSchedulePolls();
    httpMock.expectOne(pollsUrl).flush([staffPoll('poll-a')]);

    service.closeSchedulePoll('poll-a', ['poll-a-s1', 'poll-a-s2']);
    const req = httpMock.expectOne(`${pollsUrl}/poll-a/close`);
    expect(req.request.body).toEqual({ selectedSlotIds: ['poll-a-s1', 'poll-a-s2'] });
    req.flush({ ...staffPoll('poll-a', 'closed'), selectedSlotIds: ['poll-a-s1', 'poll-a-s2'], selectedSlotId: 'poll-a-s1' });

    expect(service.currentPollSummary()?.selectedSlotIds).toEqual(['poll-a-s1', 'poll-a-s2']);
    expect(service.currentPollSummary()?.selectedSlotId).toBe('poll-a-s1');
    expect(service.pollActionResult()).toEqual(jasmine.objectContaining({ action: 'close', type: 'success' }));
  });

  it('closeSchedulePoll() 未選定任何時段時應送出空陣列', () => {
    auth.currentUser.set(teacher);
    service.closeSchedulePoll('poll-a', []);
    const req = httpMock.expectOne(`${pollsUrl}/poll-a/close`);
    expect(req.request.body).toEqual({ selectedSlotIds: [] });
    req.flush({ ...staffPoll('poll-a', 'closed'), selectedSlotIds: [], selectedSlotId: null });
  });

  it('currentPollSummary 對舊資料（僅 selectedSlotId）回退為單筆 selectedSlotIds', () => {
    const legacy: SchedulePoll = { ...staffPoll('poll-a', 'closed'), selectedSlotId: 'poll-a-s2' };
    delete legacy.selectedSlotIds;
    service.schedulePolls.set([legacy]);
    service.selectPoll('poll-a');
    expect(service.currentPollSummary()?.selectedSlotIds).toEqual(['poll-a-s2']);
    expect(service.currentPollSummary()?.selectedSlotId).toBe('poll-a-s2');
  });

  it('createSchedulePoll() 遇 409 時段衝突應顯示後端 detail（含課程與調查名稱）', () => {
    auth.currentUser.set(teacher);
    const detail = '時段衝突：2026-12-05 14:00-15:30 與課程「成人優雅芭蕾美姿體雕班」已結案調查「調查 poll-x」的正式開課時段（14:00-15:30）重疊';
    service.createSchedulePoll({
      courseId: 'course-1', title: '新調查', startDate: '2026-12-01', endDate: '2026-12-31',
      slots: [{ date: '2026-12-05', dayOfWeek: '週六', startTime: '14:00', endTime: '15:30' }]
    });
    httpMock.expectOne(pollsUrl).flush({ detail }, { status: 409, statusText: 'Conflict' });

    expect(service.pollActionResult()).toEqual(jasmine.objectContaining({ action: 'create', type: 'error', message: detail }));
  });

  it('closeSchedulePoll() 遇 409 時段衝突應顯示後端 detail；無 detail 時維持截止訊息', () => {
    auth.currentUser.set(teacher);
    const detail = '選定的開課時段彼此衝突：2026-12-05 14:00-15:30 與 15:00-16:00 時段重疊';
    service.closeSchedulePoll('poll-a', ['poll-a-s1', 'poll-a-s2']);
    httpMock.expectOne(`${pollsUrl}/poll-a/close`).flush({ detail }, { status: 409, statusText: 'Conflict' });
    expect(service.pollActionResult()).toEqual(jasmine.objectContaining({ action: 'close', type: 'error', message: detail }));

    service.closeSchedulePoll('poll-a', ['poll-a-s1']);
    httpMock.expectOne(`${pollsUrl}/poll-a/close`).flush(null, { status: 409, statusText: 'Conflict' });
    expect(service.pollActionResult()).toEqual(jasmine.objectContaining({ action: 'close', type: 'error', message: SCHEDULE_POLL_CLOSED_MESSAGE }));
  });

  it('角色切換後遲到之教務回應應被丟棄', () => {
    auth.currentUser.set(teacher);
    service.loadSchedulePolls();
    const staleReq = httpMock.expectOne(pollsUrl);

    auth.currentUser.set(student);
    staleReq.flush([staffPoll('poll-a')]);

    expect(service.schedulePolls()).toEqual([]);
  });

  it('切換為學員並重新載入後不發出請求，遲到之教務回應不得寫入 schedulePolls', () => {
    auth.currentUser.set(teacher);
    service.loadSchedulePolls();
    auth.currentUser.set(student);
    service.loadSchedulePolls();

    const requests = httpMock.match(pollsUrl);
    expect(requests.length).toBe(1);
    requests[0].flush([staffPoll('poll-a')]);

    expect(service.schedulePolls()).toEqual([]);
    expect(service.pollsLoading()).toBeFalse();
  });

  it('refreshFromBackend() 不再載入調查（由頁面元件負責）', () => {
    auth.currentUser.set(teacher);
    service.refreshFromBackend();
    httpMock.expectNone(pollsUrl);
  });

  describe('deleteSchedulePoll()', () => {
    const deleteUrl = (id: string): string => `${pollsUrl}/${id}`;

    beforeEach(() => {
      auth.currentUser.set(teacher);
      service.loadSchedulePolls();
      httpMock.expectOne(pollsUrl).flush([staffPoll('poll-a'), staffPoll('poll-b')]);
    });

    afterEach(() => {
      httpMock.verify();
    });

    it('成功時 DELETE 目標調查，僅移除該筆、保留期間新增之調查並重新選取', () => {
      expect(service.selectedPollId()).toBe('poll-a');
      service.deleteSchedulePoll('poll-a');
      expect(service.deletingPollId()).toBe('poll-a');

      service.deleteSchedulePoll('poll-b');
      httpMock.expectNone(deleteUrl('poll-b'));

      const req = httpMock.expectOne(deleteUrl('poll-a'));
      expect(req.request.method).toBe('DELETE');
      service.schedulePolls.update(list => [staffPoll('poll-new'), ...list]);
      req.flush(null, { status: 204, statusText: 'No Content' });

      expect(service.schedulePolls().map(p => p.id)).toEqual(['poll-new', 'poll-b']);
      expect(service.selectedPollId()).toBe('poll-new');
      expect(service.deletingPollId()).toBeNull();
      expect(service.pollActionResult()).toEqual(jasmine.objectContaining({ action: 'delete', type: 'success', pollId: 'poll-a' }));
      expect(service.pollActionResult()?.message).toContain('調查 poll-a');
    });

    it('伺服器錯誤時保留清單並回報錯誤，不重新載入', () => {
      service.deleteSchedulePoll('poll-a');
      httpMock.expectOne(deleteUrl('poll-a')).flush(null, { status: 500, statusText: 'Internal Server Error' });

      expect(service.schedulePolls().map(p => p.id)).toEqual(['poll-a', 'poll-b']);
      expect(service.selectedPollId()).toBe('poll-a');
      expect(service.deletingPollId()).toBeNull();
      expect(service.pollActionResult()).toEqual(jasmine.objectContaining({
        action: 'delete', type: 'error', message: '刪除調查失敗，請稍後再試', pollId: 'poll-a'
      }));
      httpMock.expectNone(pollsUrl);
    });

    it('404 時回報後端訊息、保留本地清單並重新載入調查清單', () => {
      const detail = '找不到開課時段意願調查: poll-a';
      service.deleteSchedulePoll('poll-a');
      httpMock.expectOne(deleteUrl('poll-a')).flush({ detail }, { status: 404, statusText: 'Not Found' });

      expect(service.pollActionResult()).toEqual(jasmine.objectContaining({ action: 'delete', type: 'error', message: detail }));
      expect(service.deletingPollId()).toBeNull();
      expect(service.schedulePolls().map(p => p.id)).toEqual(['poll-a', 'poll-b']);

      httpMock.expectOne(pollsUrl).flush([staffPoll('poll-b')]);
      expect(service.schedulePolls().map(p => p.id)).toEqual(['poll-b']);
      expect(service.selectedPollId()).toBe('poll-b');
    });

    it('刪除遇 409 且帶 detail 時不透傳，顯示 SCHEDULE_POLL_CLOSED_MESSAGE', () => {
      const detail = '此調查目前無法刪除';
      service.deleteSchedulePoll('poll-a');
      httpMock.expectOne(deleteUrl('poll-a')).flush({ detail }, { status: 409, statusText: 'Conflict' });

      expect(service.pollActionResult()).toEqual(jasmine.objectContaining({
        action: 'delete', type: 'error', message: SCHEDULE_POLL_CLOSED_MESSAGE, pollId: 'poll-a'
      }));
      expect(service.pollActionResult()?.message).not.toBe(detail);
      expect(service.deletingPollId()).toBeNull();
      expect(service.schedulePolls().map(p => p.id)).toEqual(['poll-a', 'poll-b']);
      httpMock.expectNone(pollsUrl);
    });
  });

  describe('loadPollStudentLinks()', () => {
    const linksUrl = (id: string): string => `${pollsUrl}/${id}/links`;
    const links = (pollId: string, studentName = '陳秀琴'): PollStudentLinksResponse => ({
      pollId, courseId: 'course-1', totalStudents: 1, respondedCount: 0,
      items: [{
        studentId: 'stu-1', studentName, phone: null, token: `tok-${pollId}`, hasResponded: false,
        selectedSlotIds: [], comment: '', votedAt: null
      }]
    });

    afterEach(() => {
      httpMock.verify();
    });

    it('教務載入時 GET /{id}/links 並填入 pollStudentLinks', () => {
      auth.currentUser.set(teacher);
      service.loadPollStudentLinks('poll-a');
      expect(service.pollStudentLinksLoading()).toBeTrue();

      const req = httpMock.expectOne(linksUrl('poll-a'));
      expect(req.request.method).toBe('GET');
      req.flush(links('poll-a'));

      expect(service.pollStudentLinks()?.pollId).toBe('poll-a');
      expect(service.pollStudentLinks()?.items[0].token).toBe('tok-poll-a');
      expect(service.pollStudentLinksLoading()).toBeFalse();
      expect(service.pollStudentLinksError()).toBeNull();
    });

    it('學員與未登入不發出請求，且清空既有連結', () => {
      service.pollStudentLinks.set(links('poll-a'));
      auth.currentUser.set(student);
      service.loadPollStudentLinks('poll-a');
      httpMock.expectNone(linksUrl('poll-a'));
      expect(service.pollStudentLinks()).toBeNull();

      service.pollStudentLinks.set(links('poll-a'));
      auth.currentUser.set(null);
      service.loadPollStudentLinks('poll-a');
      httpMock.expectNone(linksUrl('poll-a'));
      expect(service.pollStudentLinks()).toBeNull();
    });

    it('較舊請求之回應晚到時應被丟棄，保留最新調查之連結', () => {
      auth.currentUser.set(teacher);
      service.loadPollStudentLinks('poll-a');
      service.loadPollStudentLinks('poll-b');
      const older = httpMock.expectOne(linksUrl('poll-a'));
      const newer = httpMock.expectOne(linksUrl('poll-b'));

      newer.flush(links('poll-b'));
      older.flush(links('poll-a', '過期回應'));

      expect(service.pollStudentLinks()?.pollId).toBe('poll-b');
      expect(service.pollStudentLinksLoading()).toBeFalse();
    });

    it('伺服器錯誤（500）時清空連結並顯示錯誤，不以其他資料替代', () => {
      auth.currentUser.set(teacher);
      service.pollStudentLinks.set(links('poll-a'));
      service.loadPollStudentLinks('poll-a');
      httpMock.expectOne(linksUrl('poll-a')).flush(null, { status: 500, statusText: 'Internal Server Error' });

      expect(service.pollStudentLinks()).toBeNull();
      expect(service.pollStudentLinksError()).toBe('學員專屬連結載入失敗，請稍後再試');
      expect(service.pollStudentLinksLoading()).toBeFalse();
    });

    it('無法連線時清空連結並顯示連線錯誤，不以其他資料替代', () => {
      auth.currentUser.set(teacher);
      service.pollStudentLinks.set(links('poll-a'));
      service.loadPollStudentLinks('poll-a');
      httpMock.expectOne(linksUrl('poll-a')).error(new ProgressEvent('error'));

      expect(service.pollStudentLinks()).toBeNull();
      expect(service.pollStudentLinksError()).toBe('目前無法連線至伺服器，請稍後再試');
    });

    it('刪除調查成功後清空該調查之連結', () => {
      auth.currentUser.set(teacher);
      service.loadSchedulePolls();
      httpMock.expectOne(pollsUrl).flush([staffPoll('poll-a'), staffPoll('poll-b')]);
      service.loadPollStudentLinks('poll-a');
      httpMock.expectOne(linksUrl('poll-a')).flush(links('poll-a'));

      service.deleteSchedulePoll('poll-a');
      httpMock.expectOne(`${pollsUrl}/poll-a`).flush(null, { status: 204, statusText: 'No Content' });

      expect(service.pollStudentLinks()).toBeNull();
    });
  });

  describe('refreshSchedulePoll()', () => {
    const pollUrl = (id: string): string => `${pollsUrl}/${id}`;

    beforeEach(() => {
      auth.currentUser.set(teacher);
      service.loadSchedulePolls();
      httpMock.expectOne(pollsUrl).flush([staffPoll('poll-a'), staffPoll('poll-b')]);
    });

    afterEach(() => {
      httpMock.verify();
    });

    it('GET /{id} 並以回應取代清單中之該筆，不更動順序與選取', () => {
      service.selectPoll('poll-b');
      service.refreshSchedulePoll('poll-b');
      const req = httpMock.expectOne(pollUrl('poll-b'));
      expect(req.request.method).toBe('GET');
      req.flush({ ...staffPoll('poll-b'), totalVoters: 5 });

      expect(service.schedulePolls().map(p => p.id)).toEqual(['poll-a', 'poll-b']);
      expect(service.currentPoll()?.totalVoters).toBe(5);
      expect(service.selectedPollId()).toBe('poll-b');
    });

    it('較舊請求之回應晚到時丟棄，不覆寫任何調查', () => {
      service.refreshSchedulePoll('poll-a');
      service.refreshSchedulePoll('poll-b');
      const older = httpMock.expectOne(pollUrl('poll-a'));
      const newer = httpMock.expectOne(pollUrl('poll-b'));

      newer.flush({ ...staffPoll('poll-b'), totalVoters: 7 });
      older.flush({ ...staffPoll('poll-a'), totalVoters: 9 });

      expect(service.schedulePolls().find(p => p.id === 'poll-b')?.totalVoters).toBe(7);
      expect(service.schedulePolls().find(p => p.id === 'poll-a')?.totalVoters).toBe(2);
    });

    it('失敗時保留既有調查資料；調查已自清單移除時不重新加入', () => {
      service.refreshSchedulePoll('poll-a');
      httpMock.expectOne(pollUrl('poll-a')).flush(null, { status: 500, statusText: 'Internal Server Error' });
      expect(service.schedulePolls().map(p => p.id)).toEqual(['poll-a', 'poll-b']);
      expect(service.pollActionResult()).toBeNull();

      service.refreshSchedulePoll('poll-a');
      const req = httpMock.expectOne(pollUrl('poll-a'));
      service.schedulePolls.update(list => list.filter(p => p.id !== 'poll-a'));
      req.flush(staffPoll('poll-a'));
      expect(service.schedulePolls().map(p => p.id)).toEqual(['poll-b']);
    });

    it('學員身分不發出請求', () => {
      auth.currentUser.set(student);
      service.refreshSchedulePoll('poll-a');
      httpMock.expectNone(pollUrl('poll-a'));
    });
  });

  describe('importPollSessions()', () => {
    const importUrl = (id: string): string => `${pollsUrl}/${id}/import-sessions`;
    const sessionsUrl = `${baseUrl}/sessions`;
    const drafts: PollImportSessionDraft[] = [
      { sourceSlotId: 'poll-a-s1', date: '2026-12-05', startTime: '14:00', endTime: '15:30', venueName: 'A 廳' }
    ];
    const session = (id: string, sessionIndex: number): ClassSession => ({
      id, courseId: 'course-1', sessionIndex, date: '2026-12-05', dayOfWeek: '週六', startTime: '14:00', endTime: '15:30',
      title: `成人優雅芭蕾美姿體雕班 (第 ${sessionIndex} 堂)`, venueName: 'A 廳', venueCost: 2000, teacherFee: 1200,
      feePerStudent: 500, maxCapacity: 10, minThreshold: 4, status: 'scheduled'
    });

    beforeEach(() => {
      service.sessions.set([session('session-old', 1)]);
      auth.currentUser.set(teacher);
      service.loadSchedulePolls();
      httpMock.expectOne(pollsUrl).flush([staffPoll('poll-a', 'closed'), staffPoll('poll-b', 'closed')]);
    });

    afterEach(() => {
      httpMock.verify();
    });

    it('成功時 POST 草稿、以回應更新調查，並重新 GET /sessions 同步伺服器重排後之課堂', () => {
      service.importPollSessions('poll-a', drafts);
      expect(service.importingPollId()).toBe('poll-a');

      const req = httpMock.expectOne(importUrl('poll-a'));
      expect(req.request.method).toBe('POST');
      expect(req.request.body).toEqual({ sessions: drafts });
      req.flush(
        { poll: { ...staffPoll('poll-a', 'closed'), importedAt: '2026-12-22T09:00:00' }, createdSessions: [session('session-new', 1)] },
        { status: 201, statusText: 'Created' }
      );

      expect(service.importingPollId()).toBeNull();
      expect(service.schedulePolls().find(p => p.id === 'poll-a')?.importedAt).toBe('2026-12-22T09:00:00');
      expect(service.schedulePolls().map(p => p.id)).toEqual(['poll-a', 'poll-b']);
      expect(service.pollActionResult()).toEqual(jasmine.objectContaining({ action: 'import', type: 'success', pollId: 'poll-a' }));

      httpMock.expectOne(sessionsUrl).flush([session('session-new', 1), session('session-old', 2)]);
      httpMock.expectOne(`${baseUrl}/courses/course-1/attendance`).flush([]);
      httpMock.expectOne(`${baseUrl}/courses/course-1/students`).flush([]);
      expect(service.sessions().map(s => [s.id, s.sessionIndex])).toEqual([['session-new', 1], ['session-old', 2]]);
    });

    it('成功後重新取得課堂失敗時，改為併入回應中新建之課堂且不拋錯', () => {
      service.importPollSessions('poll-a', drafts);
      httpMock.expectOne(importUrl('poll-a')).flush(
        { poll: { ...staffPoll('poll-a', 'closed'), importedAt: '2026-12-22T09:00:00' }, createdSessions: [session('session-new', 2)] },
        { status: 201, statusText: 'Created' }
      );
      httpMock.expectOne(sessionsUrl).flush(null, { status: 500, statusText: 'Internal Server Error' });
      httpMock.expectOne(`${baseUrl}/courses/course-1/attendance`).flush([]);
      httpMock.expectOne(`${baseUrl}/courses/course-1/students`).flush([]);

      expect(service.sessions().map(s => s.id)).toEqual(['session-old', 'session-new']);
      expect(service.pollActionResult()?.type).toBe('success');
    });

    it('請求進行中再次呼叫不重複送出（單飛鎖定）', () => {
      service.importPollSessions('poll-a', drafts);
      service.importPollSessions('poll-a', drafts);
      service.importPollSessions('poll-b', drafts);

      httpMock.expectNone(importUrl('poll-b'));
      const reqs = httpMock.match(importUrl('poll-a'));
      expect(reqs.length).toBe(1);
      reqs[0].flush(null, { status: 500, statusText: 'Internal Server Error' });
      expect(service.importingPollId()).toBeNull();
    });

    it('409（已由他人匯入）時透傳後端 detail，並重新取得該調查使 importedAt 到位', () => {
      const detail = '此調查已匯入課程，不可重複匯入';
      service.importPollSessions('poll-a', drafts);
      httpMock.expectOne(importUrl('poll-a')).flush({ detail }, { status: 409, statusText: 'Conflict' });

      expect(service.pollActionResult()).toEqual(jasmine.objectContaining({
        action: 'import', type: 'error', message: detail, pollId: 'poll-a'
      }));
      const refresh = httpMock.expectOne(`${pollsUrl}/poll-a`);
      expect(refresh.request.method).toBe('GET');
      refresh.flush({ ...staffPoll('poll-a', 'closed'), importedAt: '2026-12-22T08:00:00' });

      expect(service.schedulePolls().find(p => p.id === 'poll-a')?.importedAt).toBe('2026-12-22T08:00:00');
      expect(service.schedulePolls().map(p => p.id)).toEqual(['poll-a', 'poll-b']);
      expect(service.pollActionResult()?.message).toBe(detail);
      httpMock.expectNone(sessionsUrl);
    });

    it('409 時透傳後端 detail，且不更動 schedulePolls 與 sessions（保留期間之其他異動）', () => {
      const detail = '有 1 筆課堂草稿與該課程既有課堂時間重疊，已取消本次匯入';
      service.importPollSessions('poll-a', drafts);
      const req = httpMock.expectOne(importUrl('poll-a'));
      // 請求進行中之其他異動須被保留
      service.sessions.update(list => [...list, session('session-concurrent', 2)]);
      req.flush({ detail }, { status: 409, statusText: 'Conflict' });

      expect(service.pollActionResult()).toEqual(jasmine.objectContaining({
        action: 'import', type: 'error', message: detail, pollId: 'poll-a'
      }));
      expect(service.importingPollId()).toBeNull();
      httpMock.expectOne(`${pollsUrl}/poll-a`).flush(staffPoll('poll-a', 'closed'));
      expect(service.schedulePolls().find(p => p.id === 'poll-a')?.importedAt).toBeUndefined();
      expect(service.sessions().map(s => s.id)).toEqual(['session-old', 'session-concurrent']);
      httpMock.expectNone(sessionsUrl);
    });

    it('其他錯誤（500）回報預設訊息且不更動狀態', () => {
      service.importPollSessions('poll-a', drafts);
      httpMock.expectOne(importUrl('poll-a')).flush(null, { status: 500, statusText: 'Internal Server Error' });

      expect(service.pollActionResult()).toEqual(jasmine.objectContaining({
        action: 'import', type: 'error', message: '匯入課堂失敗，請稍後再試'
      }));
      expect(service.sessions().map(s => s.id)).toEqual(['session-old']);
      httpMock.expectNone(sessionsUrl);
    });
  });

  it('loadMyCoursePolls() 應 GET /me/latest 並填入 myCoursePolls', () => {
    auth.currentUser.set(student);
    const overview: StudentCoursePollOverview[] = [
      { courseId: 'course-1', courseTitle: '成人優雅芭蕾美姿體雕班', openPoll: studentPoll('poll-a'), latestClosedPoll: null }
    ];
    service.loadMyCoursePolls();
    httpMock.expectOne(`${pollsUrl}/me/latest`).flush(overview);
    expect(service.myCoursePolls()).toEqual(overview);
  });

  describe('學員專區調查：身分切換與載入失敗', () => {
    const studentB: User = { id: 'usr-student-2', displayName: '林小華', role: 'student', isLinked: true, studentId: 'stu-2' };
    const overviewOf = (courseId: string, pollId: string): StudentCoursePollOverview[] => [
      { courseId, courseTitle: `課程 ${courseId}`, openPoll: studentPoll(pollId), latestClosedPoll: null }
    ];

    it('學員 B 登入後不得看到學員 A 的課程調查', () => {
      auth.currentUser.set(student);
      service.loadMyCoursePolls();
      httpMock.expectOne(`${pollsUrl}/me/latest`).flush(overviewOf('course-1', 'poll-a'));
      expect(service.myCoursePolls().length).toBe(1);

      auth.currentUser.set(studentB);
      TestBed.flushEffects();

      expect(service.myCoursePolls()).toEqual([]);
    });

    it('學員 A 的遲到回應於 B 登入後抵達時被忽略', () => {
      auth.currentUser.set(student);
      service.loadMyCoursePolls();
      const late = httpMock.expectOne(`${pollsUrl}/me/latest`);

      auth.currentUser.set(studentB);
      TestBed.flushEffects();
      late.flush(overviewOf('course-1', 'poll-a'));

      expect(service.myCoursePolls()).toEqual([]);
      expect(service.myCoursePollsError()).toBeNull();
    });

    it('載入失敗時設定錯誤訊息（伺服器錯誤與無法連線各一）；重新載入時先清除錯誤；身分改變時清除', () => {
      auth.currentUser.set(student);
      service.loadMyCoursePolls();
      httpMock.expectOne(`${pollsUrl}/me/latest`).flush(null, { status: 500, statusText: 'Internal Server Error' });
      expect(service.myCoursePollsError()).toBe('課程時段調查載入失敗，請稍後再試；若持續發生，請聯絡授課老師');

      service.loadMyCoursePolls();
      expect(service.myCoursePollsError()).toBeNull();
      httpMock.expectOne(`${pollsUrl}/me/latest`).error(new ProgressEvent('error'));
      expect(service.myCoursePollsError()).toBe('目前無法連線至伺服器，請稍後再試');

      auth.currentUser.set(studentB);
      TestBed.flushEffects();
      expect(service.myCoursePollsError()).toBeNull();
    });
  });

  it('非教務身分登入或登出時清除名冊相關之暫存狀態；教務調查清單亦一併清空', () => {
    const dirty = (): void => {
      service.studentCreateError.set('新增學員失敗');
      service.packAdjustError.set('調整票卡失敗');
      service.pendingStudentCreateIds.set(new Set(['stu-pending']));
      service.pendingPackAdjustIds.set(new Set(['pack-pending']));
      service.schedulePolls.set([staffPoll('poll-a')]);
      service.pollStudentLinks.set({ pollId: 'poll-a', courseId: null, totalStudents: 0, respondedCount: 0, items: [] });
      service.pollActionResult.set({ action: 'create', type: 'success', message: '已建立' });
    };
    const expectCleared = (): void => {
      expect(service.studentCreateError()).toBeNull();
      expect(service.packAdjustError()).toBeNull();
      expect(service.pendingStudentCreateIds().size).toBe(0);
      expect(service.pendingPackAdjustIds().size).toBe(0);
      expect(service.schedulePolls()).toEqual([]);
      expect(service.pollStudentLinks()).toBeNull();
      expect(service.pollActionResult()).toBeNull();
    };

    auth.currentUser.set(null);
    TestBed.flushEffects();
    dirty();
    auth.currentUser.set(student);
    TestBed.flushEffects();
    expectCleared();

    dirty();
    auth.currentUser.set(null);
    TestBed.flushEffects();
    expectCleared();
  });
});

describe('BalletStateService (師資檔案 API 整合)', () => {
  const apiUrl = 'http://localhost:8010/api/v1';
  const profilesUrl = `${apiUrl}/teacher-profiles`;
  const serverError = { status: 500, statusText: 'Internal Server Error' };
  let service: BalletStateService;
  let httpMock: HttpTestingController;

  const blank = (id: string, userId: string, name: string): TeacherProfile => ({
    id, userId, name, englishName: '', title: '', quote: '', bio: '', avatarInitials: '',
    yearsOfExperience: 0, totalStudentsTaught: 0, credentials: [], specialties: [],
    philosophyPoints: [], timeline: [], showcaseClasses: [], studioLocation: '', contactNote: ''
  });

  // 教務登入後 refreshFromBackend() 之請求；空 courses / sessions 不觸發名冊與出勤請求
  function flushBackendSync(): void {
    httpMock.expectOne(`${apiUrl}/courses`).flush([]);
    httpMock.expectOne(`${apiUrl}/students`).flush([]);
    httpMock.expectOne(`${apiUrl}/sessions`).flush([]);
  }

  beforeEach(() => {
    localStorage.clear();
    TestBed.configureTestingModule({ providers: [provideHttpClient(), provideHttpClientTesting()] });
    httpMock = TestBed.inject(HttpTestingController);
    service = TestBed.inject(BalletStateService);
  });

  function signInAsTeacher(): void {
    TestBed.inject(AuthService).currentUser.set({
      id: 'usr-teacher-2', displayName: '陳雅筑', role: 'teacher', isLinked: true
    });
  }

  afterEach(() => {
    httpMock.verify();
    localStorage.clear();
  });

  it('載入完成前 teacherProfilesReady 為 false，且 refreshFromBackend 不載入師資檔案', () => {
    expect(service.teacherProfilesReady()).toBeFalse();
    signInAsTeacher();
    service.refreshFromBackend();
    httpMock.expectNone(profilesUrl);
    flushBackendSync();
  });

  it('localStorage 狀態不再包含 teacherProfile，且已移除 updateTeacherProfile', () => {
    signInAsTeacher();
    TestBed.flushEffects();
    flushBackendSync();
    const saved = JSON.parse(localStorage.getItem('triple_d_ballet_state_v1') || '{}');
    expect(saved.students).toBeDefined();
    expect('teacherProfile' in saved).toBeFalse();
    expect('teacherProfiles' in saved).toBeFalse();
    expect('updateTeacherProfile' in service).toBeFalse();
  });

  it('訪客載入：不呼叫 /me，設定清單並選取第一筆', () => {
    service.loadTeacherProfiles(null).subscribe();
    httpMock.expectNone(`${profilesUrl}/me`);
    httpMock.expectOne(profilesUrl).flush([blank('teacher-1', 'usr-teacher', '林映璇'), blank('tp-usr-teacher-2', 'usr-teacher-2', '陳雅筑')]);
    expect(service.teacherProfiles().map(p => p.id)).toEqual(['teacher-1', 'tp-usr-teacher-2']);
    expect(service.teacherProfile().id).toBe('teacher-1');
    expect(service.teacherProfilesReady()).toBeTrue();
  });

  it('教師載入：先 GET /me 再取清單，並預設選取本人檔案', () => {
    service.loadTeacherProfiles({ id: 'usr-teacher-2', role: 'teacher' }).subscribe();
    httpMock.expectOne(`${profilesUrl}/me`).flush(blank('tp-usr-teacher-2', 'usr-teacher-2', '陳雅筑'));
    httpMock.expectOne(profilesUrl).flush([blank('teacher-1', 'usr-teacher', '林映璇'), blank('tp-usr-teacher-2', 'usr-teacher-2', '陳雅筑')]);
    expect(service.selectedTeacherProfileId()).toBe('tp-usr-teacher-2');
  });

  it('後端回傳空陣列時清空清單，不保留硬編碼 teacher-1', () => {
    service.loadTeacherProfiles(null).subscribe();
    httpMock.expectOne(profilesUrl).flush([]);
    expect(service.teacherProfiles()).toEqual([]);
    expect(service.selectedTeacherProfileId()).toBe('');
    expect(service.teacherProfile().id).toBe('');
  });

  it('網路錯誤時保留現有清單（首次即為離線回退預設檔案）並標記 ready', () => {
    const warnSpy = spyOn(console, 'warn');
    service.loadTeacherProfiles(null).subscribe();
    httpMock.expectOne(profilesUrl).error(new ProgressEvent('error'));
    expect(service.teacherProfile().id).toBe('teacher-1');
    expect(service.teacherProfilesReady()).toBeTrue();

    service.loadTeacherProfiles(null).subscribe();
    httpMock.expectOne(profilesUrl).flush([blank('tp-usr-teacher-2', 'usr-teacher-2', '陳雅筑')]);
    service.loadTeacherProfiles(null).subscribe();
    httpMock.expectOne(profilesUrl).error(new ProgressEvent('error'));
    expect(service.teacherProfiles().map(p => p.id)).toEqual(['tp-usr-teacher-2']);
    expect(warnSpy).toHaveBeenCalledTimes(2);
  });

  it('首次載入遇 503（伺服器無法連線）時保留內建離線回退檔案', () => {
    spyOn(console, 'warn');
    service.loadTeacherProfiles(null).subscribe();
    httpMock.expectOne(profilesUrl).flush(null, { status: 503, statusText: 'Service Unavailable' });
    expect(service.teacherProfile().id).toBe('teacher-1');
    expect(service.teacherProfilesReady()).toBeTrue();
  });

  it('首次載入遇 500 時清空清單以顯示空狀態（不回退預設檔案），並標記 ready', () => {
    const warnSpy = spyOn(console, 'warn');
    service.loadTeacherProfiles(null).subscribe();
    httpMock.expectOne(profilesUrl).flush({ detail: 'Internal Server Error' }, serverError);
    expect(service.teacherProfiles()).toEqual([]);
    expect(service.selectedTeacherProfileId()).toBe('');
    expect(service.teacherProfile().id).toBe('');
    expect(service.teacherProfilesReady()).toBeTrue();
    expect(warnSpy).toHaveBeenCalled();
  });

  it('曾成功載入後再遇 500 時保留現有清單', () => {
    spyOn(console, 'warn');
    service.loadTeacherProfiles(null).subscribe();
    httpMock.expectOne(profilesUrl).flush([blank('tp-usr-teacher-2', 'usr-teacher-2', '陳雅筑')]);
    service.loadTeacherProfiles(null).subscribe();
    httpMock.expectOne(profilesUrl).flush({ detail: 'Internal Server Error' }, serverError);
    expect(service.teacherProfiles().map(p => p.id)).toEqual(['tp-usr-teacher-2']);
    expect(service.teacherProfilesReady()).toBeTrue();
  });

  it('selectTeacherProfile() 切換 teacherProfile computed', () => {
    service.loadTeacherProfiles(null).subscribe();
    httpMock.expectOne(profilesUrl).flush([blank('teacher-1', 'usr-teacher', '林映璇'), blank('tp-usr-teacher-2', 'usr-teacher-2', '陳雅筑')]);
    service.selectTeacherProfile('tp-usr-teacher-2');
    expect(service.teacherProfile().name).toBe('陳雅筑');
  });

  it('saveTeacherProfile() 應 PUT 並以回應覆寫對應項目', () => {
    const { id, userId, name, englishName, ...rest } = service.getDefaultTeacherProfile();
    const payload: UpdateTeacherProfilePayload = { ...rest, quote: '新座右銘' };
    service.saveTeacherProfile('teacher-1', payload).subscribe();
    const req = httpMock.expectOne(`${profilesUrl}/teacher-1`);
    expect(req.request.method).toBe('PUT');
    expect(req.request.body).toEqual(payload);
    req.flush({ ...service.getDefaultTeacherProfile(), quote: '新座右銘' });
    expect(service.teacherProfile().quote).toBe('新座右銘');
  });

  it('createTeacherProfile() 應 POST，於 201 後附加至 teacherProfiles 並設為 selectedTeacherProfileId', () => {
    service.loadTeacherProfiles(null).subscribe();
    httpMock.expectOne(profilesUrl).flush([blank('teacher-1', 'usr-teacher', '林映璇')]);

    const payload: CreateTeacherProfilePayload = { name: '陳雅筑', englishName: 'Ya-Chu Chen' };
    const created: TeacherProfile = { ...blank('tp-usr-new', 'usr-new', '陳雅筑'), englishName: 'Ya-Chu Chen' };
    let result: TeacherProfile | undefined;
    service.createTeacherProfile(payload).subscribe(p => (result = p));

    const req = httpMock.expectOne(profilesUrl);
    expect(req.request.method).toBe('POST');
    expect(req.request.body).toEqual(payload);
    expect(service.teacherProfiles().length).toBe(1);
    req.flush(created, { status: 201, statusText: 'Created' });

    expect(result).toEqual(created);
    expect(service.teacherProfiles().map(p => p.id)).toEqual(['teacher-1', 'tp-usr-new']);
    expect(service.selectedTeacherProfileId()).toBe('tp-usr-new');
    expect(service.teacherProfile().name).toBe('陳雅筑');
  });

  it('createTeacherProfile() 後端 500 時不附加檔案亦不變更選取', () => {
    service.loadTeacherProfiles(null).subscribe();
    httpMock.expectOne(profilesUrl).flush([blank('teacher-1', 'usr-teacher', '林映璇')]);

    let status = 0;
    service.createTeacherProfile({ name: '陳雅筑' }).subscribe({
      next: () => fail('應該拋出錯誤'),
      error: (err: HttpErrorResponse) => (status = err.status)
    });
    httpMock.expectOne(profilesUrl).flush({ detail: 'Internal Server Error' }, serverError);

    expect(status).toBe(500);
    expect(service.teacherProfiles().map(p => p.id)).toEqual(['teacher-1']);
    expect(service.selectedTeacherProfileId()).toBe('teacher-1');
  });
});

describe('BalletStateService (登入身分與名冊載入)', () => {
  const apiUrl = 'http://localhost:8010/api/v1';
  const STATE_KEY = 'triple_d_ballet_state_v1';
  const serverError = { status: 500, statusText: 'Internal Server Error' };
  const teacher: User = { id: 'usr-teacher-spec', displayName: '測試老師', role: 'teacher', isLinked: true };
  const student: User = { id: 'usr-student-spec', displayName: '測試學員甲', role: 'student', isLinked: true, studentId: 'stu-own' };
  let service: BalletStateService;
  let auth: AuthService;
  let httpMock: HttpTestingController;

  const course = (id: string): Course => ({
    id, title: `測試期班 ${id}`, description: '', totalSessions: 8, defaultVenueCost: 1000, defaultTeacherFee: 2500,
    defaultFeePerStudent: 600, minThreshold: 4, status: 'active'
  });
  const enrollment = (courseId: string, studentId: string): CourseEnrollment => ({
    id: `enr-${courseId}-${studentId}`, courseId, studentId, enrolledAt: '2026-10-01', status: 'active'
  });
  const rosterStudent: StudentWithActivePack = { id: 'stu-roster', name: '測試學員乙', registeredAt: '2026-10-01', ticketPacks: [] };
  const session: ClassSession = {
    id: 'session-a', courseId: 'course-a', date: '2026-10-03', dayOfWeek: '週六', startTime: '14:00', endTime: '15:30',
    venueName: '測試教室', venueCost: 1000, feePerStudent: 600, maxCapacity: 10, minThreshold: 4, status: 'scheduled'
  };
  const teacherCache = {
    savedBy: teacher.id, courses: [course('course-a')], courseEnrollments: [enrollment('course-a', 'stu-roster')],
    students: [rosterStudent], ticketPacks: [], sessions: [session], attendance: []
  };

  function setup(stored?: { user: User; cache: unknown }): void {
    if (stored) {
      localStorage.setItem(AUTH_TOKEN_STORAGE_KEY, 'jwt-spec');
      localStorage.setItem(AUTH_USER_STORAGE_KEY, JSON.stringify(stored.user));
      localStorage.setItem(STATE_KEY, JSON.stringify(stored.cache));
    }
    TestBed.configureTestingModule({ providers: [provideHttpClient(), provideHttpClientTesting()] });
    httpMock = TestBed.inject(HttpTestingController);
    auth = TestBed.inject(AuthService);
    service = TestBed.inject(BalletStateService);
  }

  function signIn(user: User | null): void {
    auth.currentUser.set(user);
    TestBed.flushEffects();
  }

  function flushRoster(courses: Course[], students: StudentWithActivePack[], sessions: ClassSession[] = []): void {
    httpMock.expectOne(`${apiUrl}/courses`).flush(courses);
    httpMock.expectOne(`${apiUrl}/students`).flush(students);
    httpMock.expectOne(`${apiUrl}/sessions`).flush(sessions);
  }

  function failStudents(status = serverError, body: { detail: string } | null = null): void {
    httpMock.expectOne(`${apiUrl}/courses`).flush([]);
    httpMock.expectOne(`${apiUrl}/students`).flush(body, status);
    httpMock.expectOne(`${apiUrl}/sessions`).flush([]);
  }

  beforeEach(() => localStorage.clear());

  afterEach(() => {
    httpMock.verify();
    localStorage.clear();
  });

  it('未登入時不發出任何請求，亦無示範資料', () => {
    setup();
    TestBed.flushEffects();

    expect(service.students()).toEqual([]);
    expect(service.courses()).toEqual([]);
    expect(service.sessions()).toEqual([]);
    expect(service.courseEnrollments()).toEqual([]);
    expect(localStorage.getItem(STATE_KEY)).toBeNull();
  });

  it('教務登入後載入名冊一次；同一身分之使用者物件更新不重複載入', () => {
    setup();
    signIn(teacher);
    flushRoster([course('course-a')], [rosterStudent]);
    httpMock.expectOne(`${apiUrl}/courses/course-a/students`).flush([enrollment('course-a', 'stu-roster')]);

    expect(service.students().map(s => s.id)).toEqual(['stu-roster']);
    expect(service.isSyncing()).toBeFalse();

    signIn({ ...teacher, displayName: '測試老師（更名）' });
    httpMock.expectNone(`${apiUrl}/students`);
  });

  it('已綁定學員登入時僅請求本人檔案與出勤歷程，名冊維持為空', () => {
    const own: StudentWithActivePack = { id: 'stu-own', name: '測試學員甲', registeredAt: '2026-10-01', totalRemainingCount: 3 };
    const history: StudentOwnAttendanceItem[] = [{
      id: 'att-own', sessionId: 'session-a', status: 'attended', signedAt: '14:02:00', deductedCount: 1, leaveRequestedAt: null,
      sessionDate: '2026-10-03', sessionStartTime: '14:00', sessionTitle: '測試課堂', courseId: 'course-a'
    }];
    setup();
    signIn(student);
    httpMock.expectOne(`${apiUrl}/students/stu-own`).flush(own);
    httpMock.expectOne(`${apiUrl}/students/stu-own/attendance`).flush(history);
    TestBed.flushEffects();

    expect(service.myStudentRecord()).toEqual(own);
    expect(service.myAttendanceHistory()).toEqual(history);
    expect(service.myRecordError()).toBeNull();
    expect(service.students()).toEqual([]);
    expect(localStorage.getItem(STATE_KEY)).toBeNull();
  });

  it('未綁定學員不發出任何請求', () => {
    setup();
    signIn({ ...student, isLinked: false, studentId: undefined });

    expect(service.myStudentRecord()).toBeNull();
    expect(service.myRecordError()).toBeNull();
  });

  it('學員本人資料載入失敗時設定錯誤且不套用部分資料；無法連線時顯示連線訊息', () => {
    setup();
    signIn(student);
    httpMock.expectOne(`${apiUrl}/students/stu-own`).flush({ id: 'stu-own', name: '測試學員甲', registeredAt: '2026-10-01' });
    httpMock.expectOne(`${apiUrl}/students/stu-own/attendance`).flush(null, serverError);

    expect(service.myStudentRecord()).toBeNull();
    expect(service.myRecordError()).toContain('載入失敗');

    service.loadMyStudentRecord();
    httpMock.expectOne(`${apiUrl}/students/stu-own/attendance`);
    httpMock.expectOne(`${apiUrl}/students/stu-own`).error(new ProgressEvent('error'));
    expect(service.myRecordError()).toBe('目前無法連線至伺服器，請稍後再試');
  });

  it('登出後才抵達之名冊回應不套用', () => {
    setup();
    signIn(teacher);
    const pending = ['courses', 'students', 'sessions'].map(path => httpMock.expectOne(`${apiUrl}/${path}`));

    auth.currentUser.set(null);
    pending[0].flush([course('course-a')]);
    pending[1].flush([rosterStudent]);
    pending[2].flush([session]);

    expect(service.students()).toEqual([]);
    TestBed.flushEffects();
    expect(service.students()).toEqual([]);
    expect(service.isSyncing()).toBeFalse();
  });

  it('切換使用者時取消前一身分進行中之請求', () => {
    setup();
    signIn(teacher);
    const rosterRequests = ['courses', 'students', 'sessions'].map(path => httpMock.expectOne(`${apiUrl}/${path}`));

    signIn(student);
    expect(rosterRequests.every(req => req.cancelled)).toBeTrue();
    const ownRequests = ['', '/attendance'].map(path => httpMock.expectOne(`${apiUrl}/students/stu-own${path}`));

    signIn(teacher);
    expect(ownRequests.every(req => req.cancelled)).toBeTrue();
    flushRoster([], [rosterStudent]);
    expect(service.myStudentRecord()).toBeNull();
    expect(service.students().map(s => s.id)).toEqual(['stu-roster']);
  });

  it('教務資料寫入快取但不含簽名；登出後移除快取並清空名冊', () => {
    setup();
    signIn(teacher);
    flushRoster([], [rosterStudent], [session]);
    httpMock.expectOne(`${apiUrl}/courses/course-a/attendance`).flush([{
      id: 'att-a', sessionId: 'session-a', studentId: 'stu-roster', studentName: '測試學員乙', status: 'attended',
      signatureDataUrl: 'data:image/png;base64,c3BlYw==', deductedCount: 1
    }]);
    TestBed.flushEffects();

    const raw = localStorage.getItem(STATE_KEY) ?? '';
    expect(JSON.parse(raw).savedBy).toBe(teacher.id);
    expect(JSON.parse(raw).attendance.length).toBe(1);
    expect(raw).not.toContain('signatureDataUrl');
    expect(service.attendance()[0].signatureDataUrl).toBe('data:image/png;base64,c3BlYw==');

    auth.logout();
    TestBed.flushEffects();

    expect(localStorage.getItem(STATE_KEY)).toBeNull();
    expect(service.students()).toEqual([]);
    expect(service.sessions()).toEqual([]);
    expect(service.attendance()).toEqual([]);
  });

  it('教務重新整理頁面後先顯示本人快取；載入 500 時保留快取並設定錯誤', () => {
    setup({ user: teacher, cache: teacherCache });
    expect(service.students().map(s => s.id)).toEqual(['stu-roster']);

    TestBed.flushEffects();
    failStudents(serverError, { detail: '資料庫忙碌中' });
    TestBed.flushEffects();

    expect(service.students().map(s => s.id)).toEqual(['stu-roster']);
    expect(service.courseEnrollments().length).toBe(1);
    expect(service.rosterLoadError()).toBe('名冊與課堂資料載入失敗：資料庫忙碌中');
    expect(JSON.parse(localStorage.getItem(STATE_KEY)!).students.length).toBe(1);
  });

  it('非本人儲存之快取（含未標示儲存者之示範資料）不還原；載入 500 時顯示空名冊與錯誤', () => {
    const { savedBy, ...unowned } = teacherCache;
    expect(savedBy).toBe(teacher.id);
    setup({ user: teacher, cache: unowned });
    TestBed.flushEffects();
    failStudents();

    expect(service.students()).toEqual([]);
    expect(service.rosterLoadError()).toBe('名冊與課堂資料載入失敗，請稍後再試');
  });

  it('伺服器無法連線時顯示連線訊息且不載入示範資料；重新載入成功後清除錯誤', () => {
    setup();
    signIn(teacher);
    failStudents({ status: 503, statusText: 'Service Unavailable' });
    expect(service.students()).toEqual([]);
    expect(service.rosterLoadError()).toBe('目前無法連線至伺服器，畫面資料可能不是最新');

    service.refreshFromBackend();
    flushRoster([], [rosterStudent]);
    expect(service.rosterLoadError()).toBeNull();
  });

  it('學員登入時不還原教務快取並將其移除', () => {
    setup({ user: student, cache: teacherCache });
    expect(service.students()).toEqual([]);

    TestBed.flushEffects();
    httpMock.expectOne(`${apiUrl}/students/stu-own`).flush({ id: 'stu-own', name: '測試學員甲', registeredAt: '2026-10-01' });
    httpMock.expectOne(`${apiUrl}/students/stu-own/attendance`).flush([]);
    TestBed.flushEffects();

    expect(localStorage.getItem(STATE_KEY)).toBeNull();
    expect(service.students()).toEqual([]);
  });

  it('登出再登入後，期班名冊由伺服器重新載入', () => {
    const loadEnrollments = (): void => {
      flushRoster([course('course-a')], [rosterStudent]);
      httpMock.expectOne(`${apiUrl}/courses/course-a/students`).flush([enrollment('course-a', 'stu-roster')]);
    };
    setup();
    signIn(teacher);
    loadEnrollments();
    expect(service.currentCourseEnrolledStudents().map(e => e.student?.name)).toEqual(['測試學員乙']);

    signIn(null);
    expect(service.courseEnrollments()).toEqual([]);

    signIn(teacher);
    loadEnrollments();
    expect(service.currentCourseEnrolledStudents().map(e => e.student?.name)).toEqual(['測試學員乙']);
  });

  it('單一期班名冊載入失敗時保留該期班現有紀錄、更新其他期班並顯示錯誤', () => {
    setup();
    signIn(teacher);
    flushRoster([course('course-a'), course('course-b')], [rosterStudent]);
    httpMock.expectOne(`${apiUrl}/courses/course-a/students`).flush([enrollment('course-a', 'stu-roster')]);
    httpMock.expectOne(`${apiUrl}/courses/course-b/students`).flush([enrollment('course-b', 'stu-roster')]);

    service.refreshFromBackend();
    flushRoster([course('course-a'), course('course-b')], [rosterStudent]);
    httpMock.expectOne(`${apiUrl}/courses/course-a/students`).flush([]);
    httpMock.expectOne(`${apiUrl}/courses/course-b/students`).flush(null, serverError);

    expect(service.courseEnrollments().map(e => e.courseId)).toEqual(['course-b']);
    expect(service.rosterLoadError()).toBe('名冊與課堂資料載入失敗，請稍後再試');
  });

  describe('期班出勤載入與全期統計', () => {
    // 所有課堂皆尚未結束
    beforeEach(() => setClock('2026-10-01T00:00:00+08:00'));

    const STATUSES: AttendanceStatus[] = ['attended', 'absent', 'leave_late', 'leave_advance', 'registered'];
    const record = (sessionId: string, studentId: string, status: AttendanceStatus = 'attended'): AttendanceRecord => ({
      id: `att-${sessionId}-${studentId}`, sessionId, studentId, studentName: '測試學員乙', status,
      deductedCount: ['attended', 'absent', 'leave_late'].includes(status) ? 1 : 0
    });
    const sessionB: ClassSession = { ...session, id: 'session-b', courseId: 'course-b' };
    const tenSessions: ClassSession[] = Array.from({ length: 10 }, (_, i) => ({
      ...session, id: `session-${i + 1}`, date: `2026-10-${String(i + 1).padStart(2, '0')}`
    }));
    const tenRecords = tenSessions.flatMap((s, i) => [
      record(s.id, 'stu-roster', STATUSES[i % 5]),
      record(s.id, 'stu-second', STATUSES[(i + 1) % 5])
    ]);
    const attendanceUrl = (courseId: string): string => `${apiUrl}/courses/${courseId}/attendance`;
    const studentsUrl = (courseId: string): string => `${apiUrl}/courses/${courseId}/students`;
    const flushCourse = (courseId: string, records: AttendanceRecord[], enrollments: CourseEnrollment[] = []): void => {
      httpMock.expectOne(attendanceUrl(courseId)).flush(records);
      httpMock.expectOne(studentsUrl(courseId)).flush(enrollments);
    };
    const start = (courses: Course[], sessions: ClassSession[]): void => {
      setup();
      signIn(teacher);
      flushRoster(courses, [rosterStudent], sessions);
    };

    it('10 堂課之全期統計於載入後即與伺服器紀錄一致，切換課堂前後不變', () => {
      // 20 筆紀錄：各狀態 4 筆；提前請假不計費，故計費 16 筆 × 600，出席率 4 / 20
      const totals = jasmine.objectContaining({
        totalVenueCost: 10000, totalRevenue: 9600, accumulatedNetProfit: -400, averageAttendanceRate: 20
      });
      start([course('course-a')], tenSessions);
      flushCourse('course-a', tenRecords);
      expect(service.attendance()).toEqual(tenRecords);
      expect(service.currentCourseFinancials()).toEqual(totals);

      for (const id of ['session-7', 'session-2']) {
        service.setSelectedSession(id);
        expect(service.currentCourseFinancials()).withContext(`${id} 載入中`).toEqual(totals);
        flushCourse('course-a', tenRecords);
        expect(service.currentCourseFinancials()).withContext(id).toEqual(totals);
        expect(service.currentSessionAttendance().length).toBe(2);
      }
    });

    it('切換期班時取消前一期班之載入，只套用所選期班之紀錄', () => {
      start([course('course-a'), course('course-b')], [session, sessionB]);
      const late = httpMock.expectOne(attendanceUrl('course-a'));
      httpMock.expectOne(studentsUrl('course-a')).flush([]);
      httpMock.expectOne(studentsUrl('course-b')).flush([]);

      service.setSelectedCourse('course-b');
      expect(late.cancelled).toBeTrue();
      flushCourse('course-b', [record('session-b', 'stu-roster')]);
      expect(service.attendance().map(a => a.sessionId)).toEqual(['session-b']);
    });

    it('登出時取消進行中之出勤載入', () => {
      start([course('course-a')], [session]);
      const pending = httpMock.expectOne(attendanceUrl('course-a'));
      httpMock.expectOne(studentsUrl('course-a')).flush([]);

      signIn(null);
      expect(pending.cancelled).toBeTrue();
      expect(service.attendance()).toEqual([]);
    });

    it('載入失敗時保留現有紀錄並顯示錯誤；空結果則取代舊紀錄', () => {
      start([course('course-a')], [session]);
      flushCourse('course-a', [record('session-a', 'stu-roster')]);

      service.setSelectedSession('session-a');
      httpMock.expectOne(attendanceUrl('course-a')).flush(null, serverError);
      httpMock.expectOne(studentsUrl('course-a')).flush([]);
      expect(service.attendance().length).toBe(1);
      expect(service.rosterLoadError()).toBe('名冊與課堂資料載入失敗，請稍後再試');

      service.setSelectedCourse('course-a');
      flushCourse('course-a', []);
      expect(service.attendance()).toEqual([]);
    });

    it('未歸屬期班之課堂載入該堂出勤；失敗時保留紀錄並顯示錯誤', () => {
      start([], [{ ...session, courseId: undefined }]);
      const url = `${apiUrl}/sessions/session-a/attendance`;
      httpMock.expectOne(url).flush([record('session-a', 'stu-roster')]);
      expect(service.currentSessionAttendance().length).toBe(1);

      service.setSelectedSession('session-a');
      httpMock.expectOne(url).flush({ detail: '資料庫忙碌中' }, serverError);
      expect(service.currentSessionAttendance().length).toBe(1);
      expect(service.rosterLoadError()).toBe('名冊與課堂資料載入失敗：資料庫忙碌中');
    });

    it('出勤與期班名冊一併重新載入，全期統計與名單人數一致', () => {
      start([course('course-a')], [session]);
      flushCourse('course-a', [record('session-a', 'stu-roster')], [enrollment('course-a', 'stu-roster')]);

      service.setSelectedSession('session-a');
      flushCourse(
        'course-a',
        [record('session-a', 'stu-roster'), record('session-a', 'stu-second', 'registered')],
        [enrollment('course-a', 'stu-roster'), enrollment('course-a', 'stu-second')]
      );
      expect(service.currentCourseEnrollments().length).toBe(2);
      expect(service.currentSessionAttendance().length).toBe(2);
      expect(service.currentCourseFinancials().totalRevenue).toBe(1200);
    });

    it('建立課堂後待伺服器接受才重新載入該期班出勤', () => {
      start([course('course-a')], [session]);
      flushCourse('course-a', []);

      service.createSession({
        courseId: 'course-a', title: '測試新課堂', date: '2026-10-10', startTime: '14:00', endTime: '15:30', venueName: '測試教室'
      });
      httpMock.expectNone(attendanceUrl('course-a'));
      expect(service.sessions().map(s => s.id)).toEqual(['session-a']);
      const post = httpMock.expectOne(`${apiUrl}/sessions`);
      const createdId: string = post.request.body.id;
      post.flush(post.request.body);
      flushCourse('course-a', [record(createdId, 'stu-roster', 'registered')]);
      expect(service.selectedSessionId()).toBe(createdId);
      expect(service.currentSessionAttendance().length).toBe(1);
    });
  });

  describe('所選期班沒有課堂時之目前課堂', () => {
    beforeEach(() => setClock('2026-10-01T00:00:00+08:00'));

    const signature = 'data:image/png;base64,mock';
    const paidStudent: StudentWithActivePack = {
      ...rosterStudent,
      ticketPacks: [{
        id: 'pack-roster', studentId: 'stu-roster', type: '5_class', totalCount: 5, remainingCount: 3,
        purchaseDate: '2026-10-01', expiryDate: '2099-12-31', status: 'active'
      }]
    };
    const sessionOf = (id: string, courseId?: string, extra: Partial<ClassSession> = {}): ClassSession =>
      ({ ...session, id, courseId, ...extra });
    const recordOf = (sessionId: string): AttendanceRecord => ({
      id: `att-${sessionId}`, sessionId, studentId: 'stu-roster', studentName: '測試學員乙', status: 'registered', deductedCount: 0
    });
    const courseA = course('course-a');
    const courseB = course('course-b');
    const single = sessionOf('session-single', undefined, { title: '測試單堂課' });

    /** 回應進行中之學員、期班名冊與出勤載入；每堂課之名冊皆有一位待簽到學員 */
    const flushLoads = (): void => {
      const loads = httpMock.match(req => req.method === 'GET' && /\/(students|attendance)$/.test(req.url));
      for (const load of loads.filter(req => !req.cancelled)) {
        const [, scope, id] = /\/(courses|sessions)\/([^/]+)\/attendance$/.exec(load.request.url) ?? [];
        if (scope === 'sessions') load.flush([recordOf(id)]);
        else if (scope) load.flush(service.sessions().filter(s => s.courseId === id).map(s => recordOf(s.id)));
        else load.flush(load.request.url === `${apiUrl}/students` ? [paidStudent] : []);
      }
    };
    const load = (courses: Course[], sessions: ClassSession[]): void => {
      flushRoster(courses, [paidStudent], sessions);
      flushLoads();
    };
    const open = (courses: Course[], sessions: ClassSession[]): void => {
      setup();
      signIn(teacher);
      load(courses, sessions);
    };
    const selectCourse = (id: string): void => {
      service.setSelectedCourse(id);
      flushLoads();
    };
    const deleteSession = (id: string): void => {
      service.deleteSession(id);
      httpMock.expectOne({ method: 'DELETE', url: `${apiUrl}/sessions/${id}` }).flush({ success: true, message: '已刪除' });
      flushLoads();
    };
    const createCourse = (): void => {
      service.createCourse({ id: 'course-new', title: '測試新期班', totalSessions: 8 });
      const req = httpMock.expectOne({ method: 'POST', url: `${apiUrl}/courses` });
      req.flush(req.request.body);
    };
    const expectNoSession = (): void => {
      expect(service.currentSession()).toBeUndefined();
      expect(service.currentSessionAttendance()).toEqual([]);
      expect(resultOf(service.setStudentAttendanceStatus('stu-roster', 'attended'))?.success).toBeFalse();
      expect(resultOf(service.checkInWithSignature('stu-roster', signature))?.success).toBeFalse();
      expect(service.requestLeave('stu-roster', undefined, true).success).toBeFalse();
      httpMock.verify();
    };
    /** 目前課堂可變更出勤，且請求送至該堂 */
    const expectOperable = (sessionId: string): void => {
      expect(service.currentSession()?.id).toBe(sessionId);
      expect(service.currentSessionAttendance().map(a => a.sessionId)).toEqual([sessionId]);
      const save = service.setStudentAttendanceStatus('stu-roster', 'leave_advance');
      httpMock.expectOne({ method: 'PUT', url: `${apiUrl}/sessions/${sessionId}/attendance/stu-roster` })
        .flush({ ...recordOf(sessionId), status: 'leave_advance' });
      flushLoads();
      expect(resultOf(save)?.success).toBeTrue();
    };

    const scenarios = [
      { name: '切換至沒有課堂之期班', courses: [courseA, courseB], enter: () => {
        open([courseA, courseB], [sessionOf('session-a', 'course-a')]);
        selectCourse('course-b');
      } },
      { name: '建立期班', courses: [courseA, course('course-new')], enter: () => {
        open([courseA], [sessionOf('session-a', 'course-a')]);
        createCourse();
      } },
      { name: '刪除期班之最後一堂', courses: [courseA, courseB], enter: () => {
        open([courseA, courseB], [sessionOf('session-a', 'course-a'), sessionOf('session-b', 'course-b')]);
        selectCourse('course-b');
        deleteSession('session-b');
      } }
    ];
    const reloads = [
      { name: '相同之其他期班課堂', sessions: [sessionOf('session-a', 'course-a')] },
      { name: '第一堂屬於其他期班且原課堂已不存在', sessions: [sessionOf('session-a2', 'course-a')] },
      { name: '第一堂未歸屬期班且原課堂已不存在', sessions: [single] }
    ];
    for (const scenario of scenarios) {
      it(`${scenario.name}後沒有目前課堂，改出勤、簽到與請假皆失敗且不送出請求`, () => {
        scenario.enter();
        expectNoSession();
      });

      for (const reload of reloads) {
        it(`${scenario.name}後重新載入（${reload.name}）仍沒有目前課堂`, () => {
          scenario.enter();
          service.refreshFromBackend();
          load(scenario.courses, reload.sessions);
          expectNoSession();
        });
      }
    }

    it('切換至沒有課堂之期班再切回時恢復原課堂', () => {
      open([courseA, courseB], [
        sessionOf('session-a', 'course-a'), sessionOf('session-a2', 'course-a', { date: '2026-10-10' })
      ]);
      service.setSelectedSession('session-a2');
      flushLoads();
      selectCourse('course-b');
      expect(service.currentSession()).toBeUndefined();
      selectCourse('course-a');
      expect(service.currentSession()?.id).toBe('session-a2');
    });

    it('未歸屬期班之課堂可選取並變更出勤', () => {
      open([courseA, courseB], [sessionOf('session-a', 'course-a'), single]);
      service.setSelectedSession('session-single');
      flushLoads();
      expectOperable('session-single');
    });

    it('首次登入時第一堂未歸屬期班而目前期班有課堂，以該堂為目前課堂且可變更出勤', () => {
      open([courseA], [single, sessionOf('session-a', 'course-a')]);
      expectOperable('session-single');
    });

    it('未歸屬期班之課堂於切換至沒有課堂之期班或建立期班後不再是目前課堂', () => {
      open([courseA, courseB], [single, sessionOf('session-a', 'course-a')]);
      selectCourse('course-b');
      expectNoSession();

      service.setSelectedSession('session-single');
      flushLoads();
      createCourse();
      expectNoSession();
    });

    it('沒有任何期班時，未歸屬期班或期班已不存在之課堂皆可使用', () => {
      open([], [single]);
      expectOperable('session-single');
      service.refreshFromBackend();
      load([], [sessionOf('session-orphan', 'course-gone')]);
      expect(service.currentSession()?.id).toBe('session-orphan');
    });

    it('首次登入時第一堂屬於其他期班則沒有目前課堂；切換至該期班後維持該堂，重新載入亦同，刪除後改選下一堂', () => {
      const first = sessionOf('session-b1', 'course-b', { status: 'completed' });
      const next = sessionOf('session-b2', 'course-b', { date: '2026-10-10' });
      open([courseA, courseB], [first, next]);
      expect(service.currentSession()).toBeUndefined();

      selectCourse('course-b');
      expect(service.currentSession()?.id).toBe('session-b1');
      service.refreshFromBackend();
      load([courseA, courseB], [sessionOf('session-a', 'course-a', { date: '2026-09-26' }), first, next]);
      expect(service.currentSession()?.id).toBe('session-b1');

      deleteSession('session-b1');
      expect(service.currentSession()?.id).toBe('session-b2');
    });
  });

  describe('儲存與載入同時進行，以及儲存失敗', () => {
    const packOf = (remainingCount: number, id = 'pack-a'): TicketPack => ({
      id, studentId: 'stu-roster', type: '5_class', totalCount: 5, remainingCount,
      purchaseDate: '2026-10-01', expiryDate: '2099-12-31', status: 'active'
    });
    const rosterWith = (...ticketPacks: TicketPack[]): StudentWithActivePack[] => [
      { ...rosterStudent, ticketPacks },
      { id: 'stu-second', name: '測試學員丙', registeredAt: '2026-10-01', ticketPacks: [] }
    ];
    const sessionB: ClassSession = { ...session, id: 'session-b', date: '2026-10-10' };
    const sessionC: ClassSession = { ...session, id: 'session-c', date: '2026-10-17' };
    const soloSession: ClassSession = { ...session, id: 'session-solo', date: '2026-10-24', courseId: undefined };
    const allSessions = [session, sessionB, sessionC, soloSession];
    const attended = (sessionId: string): AttendanceRecord => ({
      id: `att-${sessionId}`, sessionId, studentId: 'stu-roster', studentName: '測試學員乙', status: 'attended', deductedCount: 1
    });
    const request = (method: string, path: string) => httpMock.expectOne({ method, url: `${apiUrl}${path}` });
    const flushCourseData = (enrollments: CourseEnrollment[] = [], records: AttendanceRecord[] = []): void => {
      request('GET', '/courses/course-a/students').flush(enrollments);
      request('GET', '/courses/course-a/attendance').flush(records);
    };
    /** 取出進行中之期班出勤與名冊載入，供斷言其已被較新之載入取代 */
    const pendingCourseData = () =>
      ['/courses/course-a/students', '/courses/course-a/attendance'].map(path => request('GET', path));
    const packIds = (): string[] => service.ticketPacks().map(p => p.id);
    const remaining = (): number => service.getTotalRemainingCount('stu-roster');
    const fail = (req: ReturnType<typeof request>, status: number): void => {
      if (status === 0) req.error(new ProgressEvent('error'));
      else req.flush({ detail: '測試錯誤' }, { status, statusText: 'Error' });
    };
    const startRefresh = () => {
      service.refreshFromBackend();
      return ['/courses', '/students', '/sessions'].map(path => request('GET', path));
    };

    beforeEach(() => {
      setup();
      signIn(teacher);
      flushRoster([course('course-a')], rosterWith(packOf(3)), allSessions);
    });

    describe('載入中之舊回應不覆蓋已接受之儲存', () => {
      it('儲值：重新整理進行中時改以新的請求載入', () => {
        flushCourseData();
        const old = startRefresh();
        service.addTicketPack('stu-roster', '5_class', 5, 60, undefined, 'pack-new');
        request('POST', '/ticket-packs').flush(packOf(5, 'pack-new'));

        expect(old.every(r => r.cancelled)).toBeTrue();
        expect(packIds()).toEqual(['pack-a', 'pack-new']);
        const superseded = pendingCourseData();
        flushRoster([course('course-a')], rosterWith(packOf(3), packOf(5, 'pack-new')), allSessions);
        expect(superseded.every(r => r.cancelled)).toBeTrue();
        flushCourseData();
        expect(packIds()).toEqual(['pack-a', 'pack-new']);
        expect(service.isSyncing()).toBeFalse();
      });

      it('儲值：刪除課堂後之學員重新載入進行中時，改以新的請求載入', () => {
        flushCourseData();
        service.deleteSession('session-b');
        request('DELETE', '/sessions/session-b').flush({ success: true, message: '已刪除', refundedCount: 0 });
        const old = request('GET', '/students');
        const superseded = pendingCourseData();
        service.addTicketPack('stu-roster', '5_class', 5, 60, undefined, 'pack-new');
        request('POST', '/ticket-packs').flush(packOf(5, 'pack-new'));

        expect(old.cancelled).toBeTrue();
        expect(superseded.every(r => r.cancelled)).toBeTrue();
        request('GET', '/students').flush(rosterWith(packOf(3), packOf(5, 'pack-new')));
        flushCourseData();
        expect(packIds()).toEqual(['pack-a', 'pack-new']);
      });

      it('簽到：重新整理進行中時餘額不回到簽到前', () => {
        flushCourseData();
        const old = startRefresh();
        service.checkInWithSignature('stu-roster', 'data:image/png;base64,c3BlYw==');
        request('POST', '/sessions/session-a/check-in').flush({
          success: true, message: '簽到成功',
          record: { ...attended('session-a'), student: { ...rosterStudent, ticketPacks: [packOf(2)] } }
        });

        expect(old.every(r => r.cancelled)).toBeTrue();
        expect(remaining()).toBe(2);
        const superseded = pendingCourseData();
        flushRoster([course('course-a')], rosterWith(packOf(2)), allSessions);
        expect(superseded.every(r => r.cancelled)).toBeTrue();
        flushCourseData([], [attended('session-a')]);
        expect(remaining()).toBe(2);
      });

      it('連續刪除兩堂課：只套用第二次刪除後之餘額', () => {
        flushCourseData();
        service.deleteSession('session-b');
        service.deleteSession('session-c');
        request('DELETE', '/sessions/session-b').flush({ success: true, message: '已刪除', refundedCount: 1 });
        const first = request('GET', '/students');
        const superseded = pendingCourseData();
        request('DELETE', '/sessions/session-c').flush({ success: true, message: '已刪除', refundedCount: 1 });

        expect(first.cancelled).toBeTrue();
        expect(superseded.every(r => r.cancelled)).toBeTrue();
        request('GET', '/students').flush(rosterWith(packOf(5)));
        flushCourseData();
        expect(remaining()).toBe(5);
      });

      it('加入期班：重新整理後之名冊載入進行中時，新學員不被移除', () => {
        const oldStudents = request('GET', '/courses/course-a/students');
        const oldAttendance = request('GET', '/courses/course-a/attendance');
        service.enrollStudentInCourse('course-a', 'stu-second');
        request('POST', '/courses/course-a/students').flush(enrollment('course-a', 'stu-second'));

        expect(oldStudents.cancelled).toBeTrue();
        expect(oldAttendance.cancelled).toBeTrue();
        flushCourseData([enrollment('course-a', 'stu-second')]);
        expect(service.courseEnrollments().map(e => e.studentId)).toEqual(['stu-second']);
      });

      it('刪除課堂：出勤載入進行中時，不加回已刪除課堂之紀錄', () => {
        flushCourseData([], [attended('session-a'), attended('session-b')]);
        service.setSelectedSession('session-a');
        const oldStudents = request('GET', '/courses/course-a/students');
        const oldAttendance = request('GET', '/courses/course-a/attendance');
        service.deleteSession('session-b');
        request('DELETE', '/sessions/session-b').flush({ success: true, message: '已刪除', refundedCount: 1 });

        expect(oldStudents.cancelled).toBeTrue();
        expect(oldAttendance.cancelled).toBeTrue();
        request('GET', '/students').flush(rosterWith(packOf(4)));
        flushCourseData([], [attended('session-a')]);
        expect(service.attendance().map(a => a.sessionId)).toEqual(['session-a']);
      });
    });

    it('簽到回應晚於其後接受之儲值時，重新載入餘額，兩者皆顯示', () => {
      flushCourseData();
      service.checkInWithSignature('stu-roster', 'data:image/png;base64,c3BlYw==');
      service.addTicketPack('stu-roster', '5_class', 5, 60, undefined, 'pack-new');
      request('POST', '/ticket-packs').flush(packOf(5, 'pack-new'));
      const superseded = pendingCourseData();
      request('POST', '/sessions/session-a/check-in').flush({
        success: true, message: '簽到成功',
        record: { ...attended('session-a'), student: { ...rosterStudent, ticketPacks: [packOf(2)] } }
      });

      request('GET', '/students').flush(rosterWith(packOf(2), packOf(5, 'pack-new')));
      expect(superseded.every(r => r.cancelled)).toBeTrue();
      flushCourseData([], [attended('session-a')]);
      expect(packIds()).toEqual(['pack-a', 'pack-new']);
      expect(remaining()).toBe(7);
    });

    it('儲存依序而非重疊完成時，不重新載入餘額', () => {
      flushCourseData();
      service.addTicketPack('stu-roster', '5_class', 5, 60, undefined, 'pack-new');
      request('POST', '/ticket-packs').flush(packOf(5, 'pack-new'));
      flushCourseData();
      service.checkInWithSignature('stu-roster', 'data:image/png;base64,c3BlYw==');
      request('POST', '/sessions/session-a/check-in').flush({
        success: true, message: '簽到成功',
        record: { ...attended('session-a'), student: { ...rosterStudent, ticketPacks: [packOf(2), packOf(4, 'pack-new')] } }
      });

      httpMock.expectNone(`${apiUrl}/students`);
      flushCourseData([], [attended('session-a')]);
      expect(packIds()).toEqual(['pack-a', 'pack-new']);
      expect(remaining()).toBe(6);
    });

    it('教務身分直接切換為另一教務身分時，清除儲存失敗訊息', () => {
      flushCourseData();
      service.unseenSaveError.set('【測試學員乙】票卡儲值失敗：測試錯誤');
      service.studentCreateError.set('新增學員【測試學員丙】失敗：測試錯誤');

      signIn({ ...teacher, id: 'usr-teacher-second', displayName: '測試老師乙' });
      expect(service.unseenSaveError()).toBeNull();
      expect(service.studentCreateError()).toBeNull();
      flushRoster([course('course-a')], [rosterStudent], allSessions);
      flushCourseData();
    });

    describe('無法確認之儲值', () => {
      beforeEach(() => flushCourseData());

      it('重新載入餘額，顯示伺服器已建立之票卡', () => {
        const results: SaveResult[] = [];
        service.addTicketPack('stu-roster', '5_class', 5, 60, undefined, 'pack-new').subscribe(r => results.push(r));
        fail(request('POST', '/ticket-packs'), 0);
        request('GET', '/students').flush(rosterWith(packOf(3), packOf(5, 'pack-new')));

        expect(results.length).toBe(1);
        expect(results[0].success).toBeFalse();
        expect(results[0].unconfirmed).toBeTrue();
        expect(packIds()).toEqual(['pack-a', 'pack-new']);
      });

      it('伺服器明確拒絕時不重新載入', () => {
        const results: SaveResult[] = [];
        service.addTicketPack('stu-roster', '5_class', 5, 60).subscribe(r => results.push(r));
        fail(request('POST', '/ticket-packs'), 500);

        httpMock.expectNone(`${apiUrl}/students`);
        expect(results[0].unconfirmed).toBeFalse();
      });

      it('addStudentAndEnroll() 與 addStudent() 之初始票卡亦重新載入', () => {
        const results: SaveResult[] = [];
        service.addStudentAndEnroll({ name: '測試學員丁', initialPackType: '5_class' }, {}).subscribe(r => results.push(r));
        const created = request('POST', '/students');
        created.flush(created.request.body);
        fail(request('POST', '/ticket-packs'), 0);
        request('GET', '/students').flush(rosterWith(packOf(3), packOf(5, 'pack-first')));
        expect(results[0].message).toContain('學員【測試學員丁】已建立');
        expect(packIds()).toContain('pack-first');

        service.addStudent({ name: '測試學員戊', initialPackType: '5_class' });
        const added = request('POST', '/students');
        added.flush(added.request.body);
        fail(request('POST', '/ticket-packs'), 0);
        request('GET', '/students').flush(rosterWith(packOf(3), packOf(5, 'pack-second')));
        expect(service.studentCreateError()).toContain('初始票卡尚未確認');
        expect(packIds()).toContain('pack-second');
      });
    });

    describe('加入名冊失敗', () => {
      beforeEach(() => flushCourseData([enrollment('course-a', 'stu-roster')], [attended('session-a')]));

      const targets = [
        { name: 'enrollStudentInCourse', action: '加入期班名冊', method: 'POST', path: '/courses/course-a/students',
          save: () => service.enrollStudentInCourse('course-a', 'stu-second') },
        { name: 'enrollStudentInSession', action: '加入課堂名冊', method: 'PUT', path: '/sessions/session-solo/attendance/stu-second',
          save: () => service.enrollStudentInSession('session-solo', 'stu-second') }
      ];
      for (const target of targets) {
        for (const status of [400, 401, 500, 0]) {
          it(`${target.name}() 回應 ${status} 時名冊不變並回傳訊息`, () => {
            const before = { enrollments: service.courseEnrollments(), attendance: service.attendance() };
            const results: SaveResult[] = [];
            target.save().subscribe(r => results.push(r));
            fail(request(target.method, target.path), status);

            const expected = status === 401 ? '登入已過期，請重新登入'
              : status === 0 ? '無法連線至伺服器' : `${target.action}失敗：測試錯誤`;
            expect(results.length).toBe(1);
            expect(results[0].success).toBeFalse();
            expect(results[0].message).toContain(expected);
            expect(service.courseEnrollments()).toEqual(before.enrollments);
            expect(service.attendance()).toEqual(before.attendance);
          });
        }
      }
    });

    describe('學員、出勤、期班與課堂之變更待伺服器接受', () => {
      const updatedStudent = { ...rosterStudent, name: '伺服器姓名', phone: '0900-000-201', emergencyContact: '測試聯絡人', notes: '伺服器備註' };
      const sessionInput = { courseId: 'course-a', date: '2026-10-31', startTime: '14:00', endTime: '15:30', venueName: '測試教室' };
      const newSession: ClassSession = { ...session, ...sessionInput, id: 'session-new', title: '伺服器課堂', sessionIndex: 4 };
      const newSessionB: ClassSession = { ...newSession, id: 'session-new-b', date: '2026-11-07', title: '伺服器課堂二' };
      const savedCourse: Course = { ...course('course-new'), title: '伺服器期班' };
      const roster = [enrollment('course-a', 'stu-roster')];
      const records = [attended('session-a'), { ...attended('session-b'), status: 'registered' as const, deductedCount: 0 }];
      const snapshot = () => ({
        students: service.students(), packs: service.ticketPacks(), sessions: service.sessions(), courses: service.courses(),
        attendance: service.attendance(), enrollments: service.courseEnrollments(),
        selected: [service.selectedCourseId(), service.selectedSessionId(), service.selectedStudentId()]
      });
      const recordOf = (sessionId: string): AttendanceRecord | undefined =>
        service.attendance().find(a => a.sessionId === sessionId && a.studentId === 'stu-roster');
      const count = (list: { id: string }[], id: string): number => list.filter(item => item.id === id).length;

      const saves: {
        name: string; action: string; method: string; path: string; response: object; message: string;
        save: () => Observable<SaveResult>; accepted: () => void;
      }[] = [
        {
          name: 'setStudentAttendanceStatus', action: '更新出勤狀態', method: 'PUT', path: '/sessions/session-a/attendance/stu-roster',
          response: { ...attended('session-a'), status: 'leave_advance', deductedCount: 0, activePack: packOf(4) },
          message: '已更新【測試學員乙】的出勤狀態',
          save: () => service.setStudentAttendanceStatus('stu-roster', 'leave_advance'),
          accepted: () => {
            expect(recordOf('session-a')?.status).toBe('leave_advance');
            expect(remaining()).toBe(4);
            request('GET', '/students').flush(rosterWith(packOf(4)));
            flushCourseData(roster, [{ ...attended('session-a'), status: 'leave_advance', deductedCount: 0 }, records[1]]);
          }
        },
        {
          name: 'updateStudent', action: '更新學員資料', method: 'PUT', path: '/students/stu-roster',
          response: updatedStudent, message: '已更新學員【伺服器姓名】的資料！',
          save: () => service.updateStudent('stu-roster', { name: '送出姓名' }),
          accepted: () => {
            expect(service.students()[0]).toEqual(jasmine.objectContaining(
              { name: '伺服器姓名', phone: '0900-000-201', emergencyContact: '測試聯絡人', notes: '伺服器備註' }
            ));
            expect(recordOf('session-a')?.studentName).toBe('伺服器姓名');
          }
        },
        {
          name: 'updateStudentNotes', action: '儲存備註', method: 'PUT', path: '/students/stu-roster',
          response: { ...rosterStudent, notes: '伺服器備註' }, message: '備註已成功儲存！',
          save: () => service.updateStudentNotes('stu-roster', '送出備註'),
          accepted: () => expect(service.students()[0].notes).toBe('伺服器備註')
        },
        {
          name: 'deleteStudent', action: '刪除學員', method: 'DELETE', path: '/students/stu-roster',
          response: { success: true, message: '已刪除' }, message: '已成功將【測試學員乙】自班級名單中移除。',
          save: () => service.deleteStudent('stu-roster'),
          accepted: () => {
            expect(service.students().map(s => s.id)).toEqual(['stu-second']);
            expect(service.ticketPacks()).toEqual([]);
            expect(service.attendance()).toEqual([records[0]]);
            expect(service.courseEnrollments()).toEqual([]);
          }
        },
        {
          name: 'cancelSessionDueToThreshold', action: '取消課堂', method: 'POST', path: '/sessions/session-a/cancel-threshold',
          response: { message: '課堂已取消', refundedCount: 1 }, message: '已成功取消並順延課堂【2026-10-03】，共退還學員 1 堂！',
          save: () => service.cancelSessionDueToThreshold('session-a'),
          accepted: () => {
            const cancelled = service.sessions().find(s => s.id === 'session-a');
            expect(cancelled?.status).toBe('cancelled');
            expect(cancelled?.cancellationReason).toBeTruthy();
            expect(recordOf('session-a')?.deductedCount).toBe(0);
            // 退還後之餘額只來自伺服器
            expect(remaining()).toBe(3);
            request('GET', '/students').flush(rosterWith(packOf(4)));
            flushCourseData(roster, [{ ...attended('session-a'), deductedCount: 0 }, records[1]]);
            expect(remaining()).toBe(4);
          }
        },
        {
          name: 'createCourse', action: '建立期班', method: 'POST', path: '/courses',
          response: savedCourse, message: '已成功建立期班課程【伺服器期班】！',
          save: () => service.createCourse({ id: 'course-new', title: '送出期班', totalSessions: 8 }),
          accepted: () => {
            expect(service.courses().map(c => c.title)).toEqual(['測試期班 course-a', '伺服器期班']);
            expect(service.selectedCourseId()).toBe('course-new');
          }
        },
        {
          name: 'createSession', action: '排定課堂', method: 'POST', path: '/sessions',
          response: newSession, message: '已成功排定【伺服器課堂】（2026-10-31 週六）！',
          save: () => service.createSession({ ...sessionInput, id: 'session-new' }),
          accepted: () => {
            expect(service.currentSession()?.title).toBe('伺服器課堂');
            expect(recordOf('session-new')?.status).toBe('registered');
            flushCourseData(roster, records);
          }
        },
        {
          name: 'addSessionToCourse', action: '排定課堂', method: 'POST', path: '/sessions',
          response: newSession, message: '已成功排定【伺服器課堂】（2026-10-31 週六）！',
          save: () => service.addSessionToCourse('course-a', { ...sessionInput, id: 'session-new' }),
          accepted: () => {
            expect(service.selectedSessionId()).toBe('session-new');
            flushCourseData(roster, records);
          }
        },
        {
          name: 'createSessionsBatch', action: '批次排定課堂', method: 'POST', path: '/sessions/batch',
          response: [newSession, newSessionB], message: '已成功批次排定 2 堂課！名冊學員已全數自動登錄。',
          save: () => service.createSessionsBatch([
            { ...sessionInput, id: 'session-new' }, { ...sessionInput, id: 'session-new-b', date: '2026-11-07' }
          ]),
          accepted: () => {
            expect(service.currentCourseSessions().map(s => s.sessionIndex)).toEqual([1, 2, 3, 4, 5]);
            expect(service.selectedSessionId()).toBe('session-new');
            expect(recordOf('session-new-b')?.status).toBe('registered');
            flushCourseData(roster, records);
          }
        },
        {
          name: 'removeStudentFromCourse', action: '移出期班名冊', method: 'DELETE', path: '/courses/course-a/students/stu-roster',
          response: { success: true, message: '已移除', removedScheduledCount: 1, preservedAttendedCount: 1 },
          message: '已將【測試學員乙】自期班【測試期班 course-a】名冊中移出',
          save: () => service.removeStudentFromCourse('course-a', 'stu-roster'),
          accepted: () => {
            expect(service.courseEnrollments()).toEqual([]);
            expect(service.attendance().map(a => a.sessionId)).toEqual(['session-a']);
          }
        }
      ];

      beforeEach(() => flushCourseData(roster, records));

      for (const item of saves) {
        it(`${item.name}() 於回應前不變更狀態，接受後才套用伺服器資料`, () => {
          const before = snapshot();
          const results: SaveResult[] = [];
          item.save().subscribe(r => results.push(r));
          const req = request(item.method, item.path);
          expect(snapshot()).toEqual(before);
          expect(results).toEqual([]);

          req.flush(item.response);
          expect(results).toEqual([{ success: true, message: item.message }]);
          item.accepted();
        });

        for (const status of [500, 0]) {
          it(`${item.name}() 回應 ${status} 時狀態不變並回傳訊息`, () => {
            const before = snapshot();
            const results: SaveResult[] = [];
            item.save().subscribe(r => results.push(r));
            fail(request(item.method, item.path), status);

            expect(results).toEqual([{
              success: false,
              message: status === 0
                ? (/^(create|addSession)/.test(item.name)
                    ? '無法連線至伺服器，無法確認是否已建立。若表單仍開啟，可直接再次送出，不會重複建立；若已離開表單，請先重新整理確認，勿重新填寫'
                    : `無法連線至伺服器，無法確認${item.action}是否完成；請重新整理確認後再試`)
                : `${item.action}失敗：測試錯誤`,
              unconfirmed: status === 0
            }]);
            expect(snapshot()).toEqual(before);
            expect(service.lastSyncError()).toBeNull();
          });
        }
      }

      it('查無學員、期班或課堂，或未提供課堂時不送出請求並回傳訊息', () => {
        const early = [
          service.setStudentAttendanceStatus('stu-missing', 'attended'),
          service.updateStudent('stu-missing', { name: '測試' }),
          service.updateStudentNotes('stu-missing', '測試'),
          service.deleteStudent('stu-missing'),
          service.cancelSessionDueToThreshold('session-missing'),
          service.removeStudentFromCourse('course-missing', 'stu-roster'),
          service.createSessionsBatch([])
        ].map(resultOf);
        for (const result of early) {
          expect(result?.success).toBeFalse();
          expect(result?.message).toBeTruthy();
        }
      });

      it('清空備註時送出 null，接受後備註為空', () => {
        service.updateStudentNotes('stu-roster', '   ');
        const req = request('PUT', '/students/stu-roster');
        expect(req.request.body.notes).toBeNull();
        req.flush({ ...rosterStudent, notes: null });
        expect(service.students()[0].notes).toBeFalsy();
      });

      it('票卡用罄、回應不附票卡時，餘額以重新載入之學員為準', () => {
        service.setStudentAttendanceStatus('stu-roster', 'attended');
        request('PUT', '/sessions/session-a/attendance/stu-roster').flush({ ...attended('session-a'), activePack: null });
        request('GET', '/students').flush(rosterWith({ ...packOf(0), status: 'depleted' }));
        flushCourseData(roster, records);
        expect(remaining()).toBe(0);
        expect(service.ticketPacks()[0].status).toBe('depleted');
      });

      it('兩位學員之變更重疊且其一失敗時，已接受者保留且失敗者維持原狀', () => {
        const results: SaveResult[] = [];
        service.setStudentAttendanceStatus('stu-roster', 'absent').subscribe(r => results.push(r));
        service.setStudentAttendanceStatus('stu-second', 'attended').subscribe(r => results.push(r));
        const failing = request('PUT', '/sessions/session-a/attendance/stu-second');
        request('PUT', '/sessions/session-a/attendance/stu-roster')
          .flush({ ...attended('session-a'), status: 'absent', activePack: packOf(2) });
        request('GET', '/students').flush(rosterWith(packOf(2)));
        flushCourseData(roster, [{ ...attended('session-a'), status: 'absent' }, records[1]]);

        fail(failing, 500);
        expect(results.map(r => r.success)).toEqual([true, false]);
        expect(recordOf('session-a')?.status).toBe('absent');
        expect(remaining()).toBe(2);
        expect(service.attendance().some(a => a.studentId === 'stu-second')).toBeFalse();
      });

      it('兩筆變更重疊且皆接受時，較晚之回應不蓋回較早接受者之餘額', () => {
        service.setStudentAttendanceStatus('stu-roster', 'leave_advance');
        service.cancelSessionDueToThreshold('session-b');
        const attendance = request('PUT', '/sessions/session-a/attendance/stu-roster');
        request('POST', '/sessions/session-b/cancel-threshold').flush({ message: '課堂已取消', refundedCount: 1 });
        const stale = request('GET', '/students');
        const superseded = pendingCourseData();
        attendance.flush({ ...attended('session-a'), status: 'leave_advance', deductedCount: 0, activePack: packOf(4) });

        expect(stale.cancelled).toBeTrue();
        expect(superseded.every(r => r.cancelled)).toBeTrue();
        request('GET', '/students').flush(rosterWith(packOf(5)));
        flushCourseData(roster, [{ ...attended('session-a'), status: 'leave_advance', deductedCount: 0 }, records[1]]);
        expect(remaining()).toBe(5);
        expect(service.sessions().find(s => s.id === 'session-b')?.status).toBe('cancelled');
      });

      it('建立期班無法確認後以相同編號重試，只保留一筆並套用修改後之內容', () => {
        const id = newRandomId('course');
        service.createCourse({ id, title: '測試新期班', totalSessions: 8 });
        const first = request('POST', '/courses');
        fail(first, 0);
        const refreshed = startRefresh();
        refreshed[0].flush([course('course-a'), first.request.body]);
        refreshed[1].flush(rosterWith(packOf(3)));
        refreshed[2].flush(allSessions);
        request('GET', `/courses/${id}/students`).flush([]);
        flushCourseData(roster, records);
        expect(count(service.courses(), id)).toBe(1);

        service.createCourse({ id, title: '修改後期班', totalSessions: 8 });
        const retry = request('POST', '/courses');
        expect(retry.request.body.id).toBe(first.request.body.id);
        retry.flush(retry.request.body);
        expect(count(service.courses(), id)).toBe(1);
        expect(service.currentCourse()?.title).toBe('修改後期班');
      });

      const createTargets = [
        { name: 'createSession', path: '/sessions', ids: ['session-new'],
          save: () => service.createSession({ ...sessionInput, id: 'session-new' }) },
        { name: 'createSessionsBatch', path: '/sessions/batch', ids: ['session-new', 'session-new-b'],
          save: () => service.createSessionsBatch([
            { ...sessionInput, id: 'session-new' }, { ...sessionInput, id: 'session-new-b', date: '2026-11-07' }
          ]) }
      ];
      for (const target of createTargets) {
        it(`${target.name}() 無法確認後重試送出相同內容；重新整理已含該課堂時不重複，且保留既有出勤`, () => {
          target.save();
          const first = request('POST', target.path);
          fail(first, 0);
          const body = first.request.body;
          const saved: ClassSession[] = body.sessions ?? [body];
          const savedRecords = [...records, ...target.ids.map(attended)];
          const refreshed = startRefresh();
          refreshed[0].flush([course('course-a')]);
          refreshed[1].flush(rosterWith(packOf(3)));
          refreshed[2].flush([...allSessions, ...saved]);
          flushCourseData(roster, savedRecords);

          const results: SaveResult[] = [];
          target.save().subscribe(r => results.push(r));
          const retry = request('POST', target.path);
          expect(retry.request.body).toEqual(body);
          retry.flush(body.sessions ? saved : body);

          expect(results[0].success).toBeTrue();
          for (const id of target.ids) {
            expect(count(service.sessions(), id)).toBe(1);
            expect(service.attendance().filter(a => a.sessionId === id).map(a => a.status)).toEqual(['attended']);
          }
          expect(service.selectedSessionId()).toBe('session-new');
          flushCourseData(roster, savedRecords);
        });
      }

      it('重新整理進行中時建立課堂，改以新的請求載入，課堂不消失', () => {
        const old = startRefresh();
        service.createSession({ ...sessionInput, id: 'session-new' });
        request('POST', '/sessions').flush(newSession);

        expect(old.every(r => r.cancelled)).toBeTrue();
        // 套用時送出之期班載入由重新整理後之載入取代
        const superseded = [request('GET', '/courses/course-a/students'), request('GET', '/courses/course-a/attendance')];
        flushRoster([course('course-a')], rosterWith(packOf(3)), [...allSessions, newSession]);
        expect(superseded.every(r => r.cancelled)).toBeTrue();
        flushCourseData(roster, records);
        expect(count(service.sessions(), 'session-new')).toBe(1);
        expect(service.selectedSessionId()).toBe('session-new');
      });

      it('時鐘固定時，批次課堂與連續建立之期班編號皆不重複', () => {
        jasmine.clock().install();
        try {
          jasmine.clock().mockDate(new Date(2026, 9, 1));
          service.createSessionsBatch(Array.from({ length: 20 }, () => ({ ...sessionInput })));
          const batch = request('POST', '/sessions/batch');
          const sessionIds: string[] = batch.request.body.sessions.map((s: ClassSession) => s.id);
          expect(new Set(sessionIds).size).toBe(20);
          expect(sessionIds.every(id => /^session-[0-9a-f]{32}$/.test(id))).toBeTrue();
          fail(batch, 500);

          const courseIds = [1, 2].map(() => {
            service.createCourse({ title: '測試期班', totalSessions: 8 });
            const post = request('POST', '/courses');
            fail(post, 500);
            return post.request.body.id as string;
          });
          expect(courseIds[0]).toMatch(/^course-[0-9a-f]{32}$/);
          expect(courseIds[0]).not.toBe(courseIds[1]);
        } finally {
          jasmine.clock().uninstall();
        }
      });
    });

    describe('已無畫面等候之儲存失敗', () => {
      beforeEach(() => flushCourseData());

      it('顯示學員與原因，後續名冊載入成功亦不清除', () => {
        service.addTicketPack('stu-roster', '5_class', 5, 60).subscribe().unsubscribe();
        fail(request('POST', '/ticket-packs'), 500);
        expect(service.unseenSaveError()).toBe('【測試學員乙】票卡儲值失敗：測試錯誤');

        service.refreshFromBackend();
        flushRoster([course('course-a')], rosterWith(packOf(3)), allSessions);
        flushCourseData();
        expect(service.unseenSaveError()).toBe('【測試學員乙】票卡儲值失敗：測試錯誤');
      });

      it('仍有畫面等候時不重複顯示', () => {
        service.addTicketPack('stu-roster', '5_class', 5, 60).subscribe();
        fail(request('POST', '/ticket-packs'), 500);
        expect(service.unseenSaveError()).toBeNull();
      });

      it('登出後抵達者不顯示；登出時清除既有訊息', () => {
        service.addTicketPack('stu-roster', '5_class', 5, 60);
        const late = request('POST', '/ticket-packs');
        service.unseenSaveError.set('既有訊息');
        auth.logout();
        TestBed.flushEffects();
        expect(service.unseenSaveError()).toBeNull();

        fail(late, 500);
        expect(service.unseenSaveError()).toBeNull();
      });
    });
  });
  describe('登出後才抵達之儲存回應', () => {
    const pack: TicketPack = {
      id: 'pack-late', studentId: 'stu-roster', type: '5_class', totalCount: 5, remainingCount: 3,
      purchaseDate: '2026-10-01', expiryDate: '2099-12-31', status: 'active'
    };
    const expectNothingWritten = (): void => {
      TestBed.flushEffects();
      expect(service.students()).toEqual([]);
      expect(service.ticketPacks()).toEqual([]);
      expect(service.attendance()).toEqual([]);
      expect(service.studentCreateError()).toBeNull();
      expect(service.lastSyncError()).toBeNull();
      expect(localStorage.getItem(STATE_KEY)).toBeNull();
    };

    beforeEach(() => {
      setup();
      signIn(teacher);
      flushRoster([course('course-a')], [{ ...rosterStudent, ticketPacks: [pack] }], [session]);
      httpMock.expectOne(`${apiUrl}/courses/course-a/students`).flush([]);
      httpMock.expectOne(`${apiUrl}/courses/course-a/attendance`).flush([]);
    });

    it('簽到成功回應不寫入出勤與票卡，亦不回報成功', () => {
      const results: SaveResult[] = [];
      service.checkInWithSignature('stu-roster', 'data:image/png;base64,c3BlYw==').subscribe(r => results.push(r));
      const req = httpMock.expectOne(`${apiUrl}/sessions/session-a/check-in`);
      auth.logout();
      TestBed.flushEffects();

      req.flush({
        success: true, message: '簽到成功',
        record: {
          id: 'att-late', sessionId: 'session-a', studentId: 'stu-roster', studentName: '測試學員乙', status: 'attended',
          deductedCount: 1, student: { ...rosterStudent, ticketPacks: [{ ...pack, remainingCount: 2 }] }
        }
      });

      expect(results).toEqual([]);
      expectNothingWritten();
    });

    for (const outcome of ['成功', '失敗'] as const) {
      it(`建立學員${outcome}之回應不寫入狀態，亦不再送出初始票卡`, () => {
        service.addStudent({ name: '測試學員丙', initialPackType: '5_class' });
        const req = httpMock.expectOne(`${apiUrl}/students`);
        auth.logout();
        TestBed.flushEffects();

        if (outcome === '成功') req.flush({ id: 'stu-late', name: '測試學員丙', registeredAt: '2026-10-01' });
        else req.flush(null, serverError);

        httpMock.expectNone(`${apiUrl}/ticket-packs`);
        expect(service.pendingStudentCreateIds().size).toBe(0);
        expectNothingWritten();
      });
    }
  });
});

describe('BalletStateService (課堂名冊與計費營收)', () => {
  const BEFORE_END = '2026-10-03T15:29:00+08:00';
  const AFTER_END = '2026-10-03T15:30:00+08:00';
  const course: Course = {
    id: 'course-a', title: '測試期班', description: '', totalSessions: 8, defaultVenueCost: 1000, defaultTeacherFee: 2500,
    defaultFeePerStudent: 600, minThreshold: 4, status: 'active'
  };
  const sessionOf = (id: string, date: string, extra: Partial<ClassSession> = {}): ClassSession => ({
    id, courseId: 'course-a', date, dayOfWeek: '週六', startTime: '14:00', endTime: '15:30', venueName: '測試教室',
    venueCost: 1000, feePerStudent: 600, maxCapacity: 10, minThreshold: 4, status: 'scheduled', ...extra
  });
  const enrolled = (studentId: string): CourseEnrollment => ({
    id: `enr-${studentId}`, courseId: 'course-a', studentId, enrolledAt: '2026-10-01', status: 'active'
  });
  const packOf = (studentId: string, extra: Partial<TicketPack> = {}): TicketPack => ({
    id: `pack-${studentId}`, studentId, type: '5_class', totalCount: 3, remainingCount: 2, purchaseDate: '2026-09-01',
    expiryDate: '2026-12-31', status: 'active', pricePaid: 1000, ...extra
  });
  const recordOf = (sessionId: string, studentId: string, extra: Partial<AttendanceRecord> = {}): AttendanceRecord => ({
    id: `att-${sessionId}-${studentId}`, sessionId, studentId, studentName: '測試學員', status: 'registered', deductedCount: 0, ...extra
  });
  const attendedAt = (sessionId: string, studentId: string, unitPrice: number): AttendanceRecord =>
    recordOf(sessionId, studentId, { status: 'attended', deductedCount: 1, unitPrice });
  let service: BalletStateService;

  afterEach(() => localStorage.clear());

  describe('單機模式', () => {
    const load = (now: string, sessions: ClassSession[]): void => {
      setClock(now);
      localStorage.clear();
      TestBed.configureTestingModule({});
      service = TestBed.inject(BalletStateService);
      service.courses.set([course]);
      service.sessions.set(sessions);
      service.students.set(['stu-a', 'stu-b'].map(id => ({ id, name: `測試學員 ${id}`, registeredAt: '2026-10-01' })));
      service.ticketPacks.set([packOf('stu-a'), packOf('stu-b')]);
      service.courseEnrollments.set([enrolled('stu-a'), enrolled('stu-b')]);
      service.attendance.set([]);
      service.setSelectedSession(sessions[0].id);
    };
    const rosterIds = (): string[] => service.currentSessionAttendance().map(a => a.studentId);
    const storedRecord = (studentId: string): AttendanceRecord | undefined =>
      service.attendance().find(a => a.studentId === studentId);

    it('各堂營收加總等於全期，含待簽到名冊、不能整除之單價與已取消課堂', () => {
      const sessions = [
        sessionOf('session-ended', '2026-09-26'), sessionOf('session-today', '2026-10-03'),
        sessionOf('session-cancelled', '2026-10-10', { status: 'cancelled' }), sessionOf('session-next', '2026-10-17')
      ];
      load(BEFORE_END, sessions);
      service.attendance.set([
        attendedAt('session-ended', 'stu-a', 1000 / 3), attendedAt('session-ended', 'stu-b', 1000 / 3),
        recordOf('session-ended', 'stu-c'), recordOf('session-cancelled', 'stu-a', { status: 'attended' }),
        ...['session-today', 'session-next'].flatMap(id => [recordOf(id, 'stu-a'), recordOf(id, 'stu-b')])
      ]);

      const perSession = sessions.map(s => {
        service.setSelectedSession(s.id);
        return service.currentSessionFinancials();
      });
      expect(perSession.map(f => f.effectiveRevenue)).toEqual([667, 667, 0, 667]);
      expect(perSession.map(f => f.estimatedNetProfit)).toEqual([-333, -333, 0, -333]);
      expect(perSession[2].totalCost).toBe(1000);
      expect(service.currentCourseFinancials().totalRevenue).toBe(2001);
      expect(service.currentCourseFinancials().accumulatedNetProfit).toBe(-999);
    });

    it('名冊與平均出席率只依出勤紀錄，不含已報名但本堂無紀錄之學員', () => {
      load(BEFORE_END, [sessionOf('session-a', '2026-10-03')]);
      service.attendance.set([attendedAt('session-a', 'stu-a', 500)]);
      expect(rosterIds()).toEqual(['stu-a']);
      expect(service.currentSessionFinancials().expectedAttendees).toBe(1);
      expect(service.currentCourseFinancials().averageAttendanceRate).toBe(100);
    });

    it('待簽到於下課前計入預估；下課後再次選取時仍列於名冊但不計費', () => {
      load(BEFORE_END, [sessionOf('session-a', '2026-10-03')]);
      service.attendance.set([recordOf('session-a', 'stu-a'), recordOf('session-a', 'stu-b')]);
      expect(rosterIds()).toEqual(['stu-a', 'stu-b']);
      expect(service.currentSessionFinancials().effectiveRevenue).toBe(667);

      setClock(AFTER_END);
      service.setSelectedSession('session-a');
      expect(rosterIds()).toEqual(['stu-a', 'stu-b']);
      expect(service.currentSessionFinancials().effectiveRevenue).toBe(0);
    });

    it('學員清單中查無之期班學員仍列於名冊並計入預估', () => {
      load(BEFORE_END, [sessionOf('session-a', '2026-10-03')]);
      service.courseEnrollments.set([{ ...enrolled('stu-new'), student: { name: '測試新學員' } }]);
      service.attendance.set([recordOf('session-a', 'stu-new', { studentName: '測試新學員' })]);
      expect(service.currentSessionAttendance().map(a => a.student.name)).toEqual(['測試新學員']);
      expect(service.currentSessionFinancials().effectiveRevenue).toBe(600);
    });

    it('報名期班時略過已結束課堂；新建立之過去課堂仍帶入名冊', () => {
      load(BEFORE_END, [sessionOf('session-ended', '2026-09-26'), sessionOf('session-today', '2026-10-03')]);
      service.courseEnrollments.set([]);
      expect(resultOf(service.enrollStudentInCourse('course-a', 'stu-a'))?.success).toBeTrue();
      expect(service.attendance().map(a => a.sessionId)).toEqual(['session-today']);

      createdSession(service, service.createSession({
        id: 'session-past', courseId: 'course-a', date: '2026-09-19', startTime: '14:00', endTime: '15:30', venueName: '測試教室'
      }));
      expect(service.attendance().map(a => a.sessionId)).toEqual(['session-today', 'session-past']);
    });

    it('儲存於下課後才接受時，以接受當下判斷課堂是否已結束', () => {
      load(BEFORE_END, [sessionOf('session-a', '2026-10-03')]);
      service.courseEnrollments.set([]);
      setClock(AFTER_END);
      service.enrollStudentInCourse('course-a', 'stu-a');
      expect(service.courseEnrollments().length).toBe(1);
      expect(service.attendance()).toEqual([]);
    });

    it('簽到與出勤變更記錄扣抵票卡與單價；扣堂不變時保留，退堂時清空', () => {
      load(BEFORE_END, [sessionOf('session-a', '2026-10-03')]);
      const deducted = jasmine.objectContaining({ deductedCount: 1, ticketPackId: 'pack-stu-a', unitPrice: 1000 / 3 });
      const refunded = jasmine.objectContaining({ deductedCount: 0, ticketPackId: null, unitPrice: null });

      service.checkInWithSignature('stu-a', 'data:image/png;base64,c3BlYw==');
      expect(storedRecord('stu-a')).toEqual(deducted);
      service.ticketPacks.update(list => [packOf('stu-a', { id: 'pack-newer', expiryDate: '2026-11-01', pricePaid: 0 }), ...list]);
      service.setStudentAttendanceStatus('stu-a', 'absent');
      expect(storedRecord('stu-a')).toEqual(deducted);
      service.setStudentAttendanceStatus('stu-a', 'registered');
      expect(storedRecord('stu-a')).toEqual(refunded);

      service.setStudentAttendanceStatus('stu-b', 'attended');
      expect(storedRecord('stu-b')?.ticketPackId).toBe('pack-stu-b');
      service.cancelSessionDueToThreshold('session-a');
      expect(storedRecord('stu-b')).toEqual(refunded);
    });

    it('取消已結束課堂之逾期請假後，該列改為待簽到、退還堂數且不計費', () => {
      load(AFTER_END, [sessionOf('session-a', '2026-10-03')]);
      service.requestLeave('stu-a', undefined, false);
      expect(storedRecord('stu-a')).toEqual(jasmine.objectContaining({ ticketPackId: 'pack-stu-a', unitPrice: 1000 / 3 }));
      expect(service.currentSessionFinancials().effectiveRevenue).toBe(333);
      expect(service.getTotalRemainingCount('stu-a')).toBe(1);

      service.cancelLeave('stu-a');
      expect(service.currentSessionAttendance()).toEqual([jasmine.objectContaining({
        studentId: 'stu-a', status: 'registered', deductedCount: 0, ticketPackId: null, unitPrice: null
      })]);
      expect(service.currentSessionFinancials().effectiveRevenue).toBe(0);
      expect(service.getTotalRemainingCount('stu-a')).toBe(2);
    });

    it('刪除學員後已結束課堂之營收不變，未結束課堂不再列入該學員', () => {
      load(BEFORE_END, [sessionOf('session-ended', '2026-09-26'), sessionOf('session-today', '2026-10-03')]);
      service.attendance.set([
        attendedAt('session-ended', 'stu-a', 500), recordOf('session-today', 'stu-a'), recordOf('session-today', 'stu-b')
      ]);
      service.deleteStudent('stu-a');
      expect(service.currentSessionFinancials().effectiveRevenue).toBe(500);
      expect(rosterIds()).toEqual(['stu-a']);
      service.setSelectedSession('session-today');
      expect(rosterIds()).toEqual(['stu-b']);
    });

    for (const status of ['registered', 'leave_advance'] as const) {
      it(`移出本堂（${status}）只移除該堂紀錄，期班報名、其他課堂與票卡不變`, () => {
        load(BEFORE_END, [sessionOf('session-a', '2026-10-03'), sessionOf('session-b', '2026-10-10')]);
        const others = [recordOf('session-a', 'stu-b'), recordOf('session-b', 'stu-a')];
        service.attendance.set([recordOf('session-a', 'stu-a', { status }), ...others]);
        const before = { enrollments: service.courseEnrollments(), packs: service.ticketPacks() };

        expect(resultOf(service.removeStudentFromSession('session-a', 'stu-a')))
          .toEqual({ success: true, message: '已將【測試學員 stu-a】自本堂名冊移出' });
        expect(service.attendance()).toEqual(others);
        expect(service.courseEnrollments()).toEqual(before.enrollments);
        expect(service.ticketPacks()).toEqual(before.packs);

        service.setSelectedSession('session-a');
        expect(rosterIds()).toEqual(['stu-b']);
      });
    }

    it('移出本堂拒絕已有出勤或扣堂紀錄、已停課之出勤紀錄與不在名冊者，資料與票卡不變', () => {
      load(BEFORE_END, [sessionOf('session-a', '2026-10-03'), sessionOf('session-off', '2026-10-10', { status: 'cancelled' })]);
      const message = (sessionId: string, record?: Partial<AttendanceRecord>): string => {
        service.attendance.set(record ? [recordOf(sessionId, 'stu-a', record)] : []);
        const before = { attendance: service.attendance(), packs: service.ticketPacks() };
        const result = resultOf(service.removeStudentFromSession(sessionId, 'stu-a'))!;
        expect(result.success).toBeFalse();
        expect(service.attendance()).toEqual(before.attendance);
        expect(service.ticketPacks()).toEqual(before.packs);
        return result.message;
      };
      for (const status of ['attended', 'leave_late', 'absent'] as const) {
        expect(message('session-a', { status, deductedCount: 1 })).withContext(status).toContain('請先改回「待簽到」');
        expect(message('session-a', { status })).withContext(`${status} 未扣堂`).toContain('請先改回「待簽到」');
        expect(message('session-off', { status })).withContext(`${status} 已停課`).toContain('本堂已停課');
      }
      expect(message('session-a', { deductedCount: 1 })).toContain('請先改回「待簽到」');
      expect(message('session-a')).toContain('不在本堂名冊中');
    });

    it('再次加入已在期班之學員時不復原已移出之課堂；新加入者登錄於未結束課堂', () => {
      load(BEFORE_END, [sessionOf('session-a', '2026-10-03')]);
      service.courseEnrollments.set([enrolled('stu-a')]);
      service.attendance.set([recordOf('session-a', 'stu-a')]);
      service.removeStudentFromSession('session-a', 'stu-a');
      service.enrollStudentInCourse('course-a', 'stu-a');
      expect(rosterIds()).toEqual([]);
      service.enrollStudentsBatchInCourse('course-a', ['stu-a', 'stu-b']);
      expect(rosterIds()).toEqual(['stu-b']);
    });
  });

  describe('單堂營收與淨結餘', () => {
    interface BillingScenario {
      name: string;
      now?: string;
      session?: Partial<ClassSession>;
      records: AttendanceRecord[];
      packs?: TicketPack[];
      enrollments?: CourseEnrollment[];
      revenue: number;
      netProfit: number;
    }

    const NEXT_DAY = '2026-10-04T12:00:00+08:00';
    const charged = (studentId: string, status: AttendanceStatus, unitPrice: number | null): AttendanceRecord =>
      recordOf('session-a', studentId, { status, deductedCount: 1, ticketPackId: `pack-${studentId}`, unitPrice });
    const usablePack = (studentId: string, pricePaid: number | undefined, extra: Partial<TicketPack> = {}): TicketPack =>
      packOf(studentId, { type: '10_class', totalCount: 10, remainingCount: 5, pricePaid, ...extra });
    const pending = { records: [recordOf('session-a', 'stu-5')], packs: [usablePack('stu-5', 4000)] };
    // 已刪除學員之待簽到由伺服器過濾，不在回應中；已刪除學員 stu-8 之出席仍計費
    const mixed = {
      records: [
        charged('stu-1', 'attended', 5000 / 10),
        charged('stu-2', 'leave_late', 3000 / 5),
        charged('stu-3', 'absent', null),
        recordOf('session-a', 'stu-4', { status: 'leave_advance' }),
        recordOf('session-a', 'stu-5'),
        recordOf('session-a', 'stu-6'),
        charged('stu-8', 'attended', 2500 / 5)
      ],
      packs: [
        usablePack('stu-3', undefined),
        usablePack('stu-5', 4000),
        usablePack('stu-6', undefined, { id: 'pack-first', expiryDate: '2026-11-30' }),
        usablePack('stu-6', 5000, { id: 'pack-second' })
      ],
      enrollments: [enrolled('stu-6')]
    };
    const uneven = [4999 / 6, 5000 / 10, 2990 / 6].map((price, i) => charged(`stu-${i + 1}`, 'attended', price));

    const scenarios: BillingScenario[] = [
      { name: 'mixed roster, before end', ...mixed, revenue: 3200, netProfit: 2000 },
      { name: 'mixed roster, after end', now: AFTER_END, ...mixed, revenue: 2200, netProfit: 1000 },
      ...[[0, 1, 2], [0, 2, 1], [1, 0, 2], [1, 2, 0], [2, 0, 1], [2, 1, 0]].map(order => ({
        name: `uneven prices, every order (${order.join('-')})`, records: order.map(i => uneven[i]), revenue: 1832, netProfit: 632
      })),
      { name: 'free pack', now: AFTER_END, records: [charged('stu-1', 'attended', 0)], revenue: 0, netProfit: -1200 },
      { name: 'cancelled class', session: { status: 'cancelled' }, records: [charged('stu-1', 'attended', 5000 / 10)],
        revenue: 0, netProfit: 0 },
      { name: 'class without a course', session: { courseId: undefined }, records: [charged('stu-1', 'attended', 5000 / 10)],
        enrollments: [enrolled('stu-2')], revenue: 500, netProfit: -700 },
      { name: 'end time with seconds', now: NEXT_DAY, session: { endTime: '15:30:00' }, ...pending, revenue: 400, netProfit: -800 },
      { name: 'impossible date', now: NEXT_DAY, session: { date: '2026-02-30' }, ...pending, revenue: 400, netProfit: -800 }
    ];

    for (const scenario of scenarios) {
      it(scenario.name, () => {
        setClock(scenario.now ?? BEFORE_END);
        localStorage.clear();
        TestBed.configureTestingModule({});
        service = TestBed.inject(BalletStateService);
        const session = sessionOf('session-a', '2026-10-03', { otherCost: 200, teacherFee: 2500, ...scenario.session });
        service.courses.set([course]);
        service.sessions.set([session]);
        service.students.set(['stu-1', 'stu-2', 'stu-3', 'stu-4', 'stu-5', 'stu-6'].map(id => (
          { id, name: `測試學員 ${id}`, registeredAt: '2026-10-01' }
        )));
        service.ticketPacks.set(scenario.packs ?? []);
        service.courseEnrollments.set(scenario.enrollments ?? []);
        service.attendance.set(scenario.records);
        service.selectedSessionId.set('session-a');

        const financials = service.currentSessionFinancials();
        expect(financials.effectiveRevenue).toBe(scenario.revenue);
        expect(financials.estimatedNetProfit).toBe(scenario.netProfit);
        // 未歸屬期班之課堂不計入期班統計
        const inCourse = !!session.courseId;
        expect(service.currentCourseFinancials().totalRevenue).toBe(inCourse ? scenario.revenue : 0);
        expect(service.currentCourseFinancials().accumulatedNetProfit).toBe(inCourse ? scenario.netProfit : 0);
      });
    }
  });

  describe('接受儲存後重新載入出勤與報名', () => {
    const apiUrl = 'http://localhost:8010/api/v1';
    let httpMock: HttpTestingController;
    const request = (method: string, path: string) => httpMock.expectOne({ method, url: `${apiUrl}${path}` });
    const courseData = () => ['/courses/course-a/attendance', '/courses/course-a/students'].map(path => request('GET', path));
    const flushCourseData = (records: AttendanceRecord[]): void => {
      const [attendance, enrollments] = courseData();
      attendance.flush(records);
      enrollments.flush([enrolled('stu-a')]);
    };
    const students = (remainingCount = 2): StudentWithActivePack[] => [
      { id: 'stu-a', name: '測試學員甲', registeredAt: '2026-10-01', ticketPacks: [packOf('stu-a', { remainingCount })] }
    ];

    beforeEach(() => {
      localStorage.clear();
      setClock(AFTER_END);
      TestBed.configureTestingModule({ providers: [provideHttpClient(), provideHttpClientTesting()] });
      httpMock = TestBed.inject(HttpTestingController);
      TestBed.inject(AuthService).currentUser.set({ id: 'usr-staff', displayName: '測試老師', role: 'teacher', isLinked: true });
      service = TestBed.inject(BalletStateService);
      TestBed.flushEffects();
      request('GET', '/courses').flush([course]);
      request('GET', '/students').flush(students());
      request('GET', '/sessions').flush([sessionOf('session-a', '2026-10-03'), sessionOf('session-b', '2026-10-10')]);
      flushCourseData([attendedAt('session-a', 'stu-a', 600)]);
      expect(service.currentSessionFinancials().effectiveRevenue).toBe(600);
    });

    afterEach(() => httpMock.verify());

    const saves: { name: string; save: () => void; method: string; path: string; response: object | null; reloadsStudents: boolean }[] = [
      { name: '出勤變更', save: () => service.setStudentAttendanceStatus('stu-a', 'absent'), method: 'PUT',
        path: '/sessions/session-a/attendance/stu-a', response: { ...attendedAt('session-a', 'stu-a', 600), status: 'absent' }, reloadsStudents: true },
      { name: '取消課堂', save: () => service.cancelSessionDueToThreshold('session-b'), method: 'POST',
        path: '/sessions/session-b/cancel-threshold', response: { message: '課堂已取消', refundedCount: 1 }, reloadsStudents: true },
      { name: '刪除課堂', save: () => service.deleteSession('session-b'), method: 'DELETE',
        path: '/sessions/session-b', response: { success: true, message: '已刪除' }, reloadsStudents: true },
      { name: '票卡購買', save: () => service.addTicketPack('stu-a', '5_class', 5, 60, undefined, 'pack-new'), method: 'POST',
        path: '/ticket-packs', response: packOf('stu-a', { id: 'pack-new' }), reloadsStudents: false },
      { name: '票卡展延', save: () => service.extendPackExpiry('pack-stu-a', 30), method: 'PATCH',
        path: '/ticket-packs/pack-stu-a/extend', response: packOf('stu-a'), reloadsStudents: false },
      { name: '票卡微調', save: () => { service.adjustTicketPackCount('pack-stu-a', -1); }, method: 'PATCH',
        path: '/ticket-packs/pack-stu-a/adjust', response: packOf('stu-a', { remainingCount: 1 }), reloadsStudents: false }
    ];
    for (const item of saves) {
      it(`${item.name}經接受後採用伺服器重新計算之單價`, () => {
        item.save();
        const req = request(item.method, item.path);
        httpMock.expectNone(`${apiUrl}/courses/course-a/attendance`);
        req.flush(item.response);
        if (item.reloadsStudents) request('GET', '/students').flush(students());
        flushCourseData([attendedAt('session-a', 'stu-a', 0)]);
        expect(service.currentSessionFinancials().effectiveRevenue).toBe(0);
      });
    }

    it('票卡展延與微調遭拒絕時不重新載入', () => {
      service.extendPackExpiry('pack-stu-a', 30);
      request('PATCH', '/ticket-packs/pack-stu-a/extend').flush({ detail: '測試錯誤' }, { status: 500, statusText: 'Error' });
      service.adjustTicketPackCount('pack-stu-a', -1);
      request('PATCH', '/ticket-packs/pack-stu-a/adjust').flush({ detail: '測試錯誤' }, { status: 500, statusText: 'Error' });
      httpMock.expectNone(`${apiUrl}/courses/course-a/attendance`);
      expect(service.currentSessionFinancials().effectiveRevenue).toBe(600);
    });

    it('刪除期班後載入改為選取之期班', () => {
      service.courses.update(list => [...list, { ...course, id: 'course-b' }]);
      service.sessions.update(list => [...list, sessionOf('session-c', '2026-10-10', { courseId: 'course-b' })]);
      service.deleteCourse('course-a');
      request('DELETE', '/courses/course-a').flush({ success: true, message: '已刪除' });
      request('GET', '/students').flush(students());
      for (const path of ['/courses/course-b/attendance', '/courses/course-b/students']) {
        const active = httpMock.match(`${apiUrl}${path}`).filter(r => !r.cancelled);
        expect(active.length).withContext(path).toBe(1);
        active[0].flush([]);
      }
    });

    it('切換課堂之載入未完成前接受簽到時，出勤與報名皆重新送出', () => {
      service.setSelectedSession('session-b');
      const old = courseData();
      service.checkInWithSignature('stu-a', 'data:image/png;base64,c3BlYw==');
      const attended = attendedAt('session-b', 'stu-a', 1000 / 3);
      request('POST', '/sessions/session-b/check-in').flush({ success: true, message: '簽到成功', record: { ...attended, student: students(1)[0] } });

      expect(old.every(r => r.cancelled)).toBeTrue();
      flushCourseData([attendedAt('session-a', 'stu-a', 600), attended]);
      expect(service.currentSessionFinancials().effectiveRevenue).toBe(333);
      expect(service.currentCourseFinancials().totalRevenue).toBe(933);
      expect(service.currentCourseEnrollments().length).toBe(1);
    });

    describe('移出本堂', () => {
      const path = '/sessions/session-b/attendance/stu-a';
      const kept = attendedAt('session-a', 'stu-a', 600);
      const sessionIds = (): string[] => service.attendance().map(a => a.sessionId);

      beforeEach(() => {
        service.setSelectedSession('session-b');
        flushCourseData([kept, recordOf('session-b', 'stu-a')]);
        expect(service.currentSessionFinancials().expectedAttendees).toBe(1);
      });

      it('伺服器接受後才移除，期班報名、其他課堂與票卡不變；重新載入後不再出現，應到人數與預估營收減少', () => {
        const packs = service.ticketPacks();
        const results: SaveResult[] = [];
        service.removeStudentFromSession('session-b', 'stu-a').subscribe(r => results.push(r));
        const req = request('DELETE', path);
        expect(sessionIds()).toEqual(['session-a', 'session-b']);
        expect(results).toEqual([]);

        req.flush({ success: true, message: '已移出' });
        expect(results).toEqual([{ success: true, message: '已將【測試學員甲】自本堂名冊移出' }]);
        const expectRemoved = (): void => {
          expect(service.attendance()).toEqual([kept]);
          expect(service.currentSessionAttendance()).toEqual([]);
          expect(service.currentSessionFinancials().expectedAttendees).toBe(0);
          expect(service.currentSessionFinancials().effectiveRevenue).toBe(0);
          expect(service.currentCourseEnrollments().map(e => e.studentId)).toEqual(['stu-a']);
          expect(service.ticketPacks()).toEqual(packs);
        };
        expectRemoved();

        service.setSelectedSession('session-b');
        flushCourseData([kept]);
        expectRemoved();
      });

      for (const status of [400, 404, 500, 0]) {
        it(`回應 ${status} 時${status === 400 || status === 404 ? '重新載入' : '不重新載入，資料不變'}並回傳訊息`, () => {
          const before = { attendance: service.attendance(), packs: service.ticketPacks(), enrollments: service.courseEnrollments() };
          const results: SaveResult[] = [];
          service.removeStudentFromSession('session-b', 'stu-a').subscribe(r => results.push(r));
          const req = request('DELETE', path);
          if (status === 0) req.error(new ProgressEvent('error'));
          else req.flush({ detail: '測試錯誤' }, { status, statusText: 'Error' });
          if (status === 400 || status === 404) {
            request('GET', '/students').flush(students());
            flushCourseData([kept, recordOf('session-b', 'stu-a')]);
          }

          expect(results.length).toBe(1);
          expect(results[0].success).toBeFalse();
          expect(results[0].message).toContain(status === 0 ? '無法確認移出本堂是否完成' : '移出本堂失敗：測試錯誤');
          expect(service.attendance()).toEqual(before.attendance);
          expect(service.ticketPacks()).toEqual(before.packs);
          expect(service.courseEnrollments()).toEqual(before.enrollments);
        });
      }

      it('載入進行中時改以新的請求載入，舊回應不加回已移出之紀錄', () => {
        service.setSelectedSession('session-b');
        const old = courseData();
        service.removeStudentFromSession('session-b', 'stu-a');
        request('DELETE', path).flush({ success: true, message: '已移出' });
        expect(old.every(r => r.cancelled)).toBeTrue();
        flushCourseData([kept]);
        expect(sessionIds()).toEqual(['session-a']);
      });

      const reEnrollments = [
        { name: '單筆', path: '/courses/course-a/students', save: () => service.enrollStudentInCourse('course-a', 'stu-a'),
          response: enrolled('stu-a') as object, reloadsStudents: false },
        { name: '批次', path: '/courses/course-a/students/batch', save: () => service.enrollStudentsBatchInCourse('course-a', ['stu-a']),
          response: { courseId: 'course-a', enrolledCount: 0, existingCount: 1, enrollments: [enrolled('stu-a')] }, reloadsStudents: false },
        { name: '匯入', path: '/courses/course-a/students/batch-import',
          save: () => service.batchImportStudentsToCourse('course-a', [{ name: '測試學員甲', phone: '0900-000-101' }]),
          response: { courseId: 'course-a', enrollments: [enrolled('stu-a')] }, reloadsStudents: true }
      ];
      for (const item of reEnrollments) {
        it(`移出後以${item.name}再次報名既有學員時不補列，出勤與報名各重新載入一次`, () => {
          service.removeStudentFromSession('session-b', 'stu-a');
          request('DELETE', path).flush({ success: true, message: '已移出' });
          item.save();
          request('POST', item.path).flush(item.response);
          expect(sessionIds()).toEqual(['session-a']);

          if (item.reloadsStudents) request('GET', '/students').flush(students());
          flushCourseData([kept]);
          expect(sessionIds()).toEqual(['session-a']);
        });
      }

      it('新加入期班者先列於未結束課堂，重新載入後以伺服器之出勤為準', () => {
        service.enrollStudentsBatchInCourse('course-a', ['stu-a', 'stu-new']);
        request('POST', '/courses/course-a/students/batch').flush({
          courseId: 'course-a', enrolledCount: 1, existingCount: 1, enrollments: [enrolled('stu-a'), enrolled('stu-new')]
        });
        expect(service.currentSessionAttendance().map(a => a.studentId)).toEqual(['stu-a', 'stu-new']);
        expect(service.attendance().filter(a => a.sessionId === 'session-a')).toEqual([kept]);

        const [attendance, enrollments] = courseData();
        attendance.flush([kept, recordOf('session-b', 'stu-a')]);
        enrollments.flush([enrolled('stu-a'), enrolled('stu-new')]);
        expect(service.currentSessionAttendance().map(a => a.studentId)).toEqual(['stu-a']);
      });
    });

    it('刪除學員經接受後營收不變；遭拒絕時名冊與報名不變', () => {
      service.deleteStudent('stu-a');
      request('DELETE', '/students/stu-a').flush({ detail: '測試錯誤' }, { status: 500, statusText: 'Error' });
      expect(service.courseEnrollments().length).toBe(1);
      expect(service.students().length).toBe(1);

      service.deleteStudent('stu-a');
      request('DELETE', '/students/stu-a').flush({ success: true, message: '已刪除' });
      expect(service.courseEnrollments()).toEqual([]);
      expect(service.students()).toEqual([]);
      expect(service.currentSessionFinancials().effectiveRevenue).toBe(600);
    });
  });
});

describe('BalletStateService (師資檔案離線模式)', () => {
  let service: BalletStateService;

  beforeEach(() => {
    localStorage.clear();
    TestBed.configureTestingModule({});
    service = TestBed.inject(BalletStateService);
  });

  afterEach(() => localStorage.clear());

  it('無 HttpClient 時同步以預設檔案完成載入並選取教師本人', (done) => {
    service.loadTeacherProfiles({ id: 'usr-teacher', role: 'teacher' }).subscribe(list => {
      expect(list.map(p => p.id)).toEqual(['teacher-1']);
      expect(service.teacherProfilesReady()).toBeTrue();
      done();
    });
  });

  it('離線儲存未帶 name 時保留原姓名', (done) => {
    const { id, userId, name, englishName, ...rest } = service.getDefaultTeacherProfile();
    service.saveTeacherProfile('teacher-1', { ...rest, title: '藝術總監' }).subscribe(updated => {
      expect(updated.name).toBe('林映璇');
      expect(service.teacherProfile().title).toBe('藝術總監');
      done();
    });
  });

  it('無 HttpClient 時 createTeacherProfile() 回傳錯誤且不產生本機假檔案', (done) => {
    const before = service.teacherProfiles();
    service.createTeacherProfile({ name: '陳雅筑' }).subscribe({
      next: () => fail('應該拋出錯誤'),
      error: (err: Error) => {
        expect(err.message).toBe('無法連線至伺服器');
        expect(service.teacherProfiles()).toEqual(before);
        done();
      }
    });
  });
});



