import { TestBed } from '@angular/core/testing';
import { provideHttpClient, HttpErrorResponse } from '@angular/common/http';
import { provideHttpClientTesting, HttpTestingController } from '@angular/common/http/testing';
import { BalletApiService, BALLET_API_BASE_URL } from './ballet-api.service';
import { StudentWithActivePack, TicketPack } from '../types/student.type';
import {
  ClassSession,
  AttendanceRecord,
  SessionFinancialStats,
  Course,
  CreateCourseParams,
  CourseEnrollmentBatchRequest,
  CourseEnrollmentBatchResponse,
  CourseEnrollmentBatchImportRequest,
  CourseEnrollmentBatchImportResponse
} from '../types/attendance.type';
import {
  CheckInResponse,
  LeaveResponse,
  CancelLeaveResponse,
  CancelThresholdResponse,
  SystemResetResponse,
  DeleteCourseResponse,
} from '../types/api.type';
import {
  SchedulePoll,
  StudentSchedulePoll,
  StudentCoursePollOverview,
  PollStudentLinksResponse,
  PublicStudentPoll,
  PollImportSessionsResponse
} from '../types/schedule-poll.type';
import { CreateTeacherProfilePayload, TeacherProfile, UpdateTeacherProfilePayload } from '../types/teacher.type';

describe('BalletApiService', () => {
  let service: BalletApiService;
  let httpMock: HttpTestingController;
  const baseUrl = 'http://localhost:8010/api/v1';

  beforeEach(() => {
    TestBed.configureTestingModule({
      providers: [
        provideHttpClient(),
        provideHttpClientTesting(),
        BalletApiService,
      ]
    });
    service = TestBed.inject(BalletApiService);
    httpMock = TestBed.inject(HttpTestingController);
  });

  afterEach(() => {
    httpMock.verify();
  });

  it('應正確建立服務並標記 isAvailable 為 true', () => {
    expect(service).toBeTruthy();
    expect(service.isAvailable).toBeTrue();
    expect(service.baseUrl).toBe(baseUrl);
  });

  describe('Students & Ticket Packs Endpoints', () => {
    it('getStudents() 應發送 GET 請求至 /students', () => {
      const mockStudents: StudentWithActivePack[] = [
        { id: 'stu-1', name: '陳秀琴', phone: '0912-345-678', registeredAt: '2025-01-10' }
      ];

      service.getStudents().subscribe(students => {
        expect(students).toEqual(mockStudents);
      });

      const req = httpMock.expectOne(`${baseUrl}/students`);
      expect(req.request.method).toBe('GET');
      req.flush(mockStudents);
    });

    it('createStudent() 應發送 POST 請求至 /students', () => {
      const payload = { name: '林秋月', phone: '0934-567-890' };
      const mockResponse: StudentWithActivePack = {
        id: 'stu-new',
        name: '林秋月',
        phone: '0934-567-890',
        registeredAt: '2026-09-18'
      };

      service.createStudent(payload).subscribe(res => {
        expect(res).toEqual(mockResponse);
      });

      const req = httpMock.expectOne(`${baseUrl}/students`);
      expect(req.request.method).toBe('POST');
      expect(req.request.body).toEqual(payload);
      req.flush(mockResponse);
    });

    it('getStudentById() 應發送 GET 請求至 /students/{id}', () => {
      const mockStudent: StudentWithActivePack = {
        id: 'stu-1',
        name: '陳秀琴',
        phone: '0912-345-678',
        registeredAt: '2025-01-10'
      };

      service.getStudentById('stu-1').subscribe(res => {
        expect(res).toEqual(mockStudent);
      });

      const req = httpMock.expectOne(`${baseUrl}/students/stu-1`);
      expect(req.request.method).toBe('GET');
      req.flush(mockStudent);
    });

    it('getStudentAttendance() 應發送 GET 請求至 /students/{id}/attendance', () => {
      const history = [{
        id: 'att-own-1', sessionId: 'session-own-1', status: 'attended' as const, signedAt: '14:02:00', deductedCount: 1,
        leaveRequestedAt: null, sessionDate: '2026-10-03', sessionStartTime: '14:00', sessionTitle: '測試課堂', courseId: null
      }];
      let result: unknown;
      service.getStudentAttendance('stu-own').subscribe(res => (result = res));

      const req = httpMock.expectOne(`${baseUrl}/students/stu-own/attendance`);
      expect(req.request.method).toBe('GET');
      req.flush(history);
      expect(result).toEqual(history);
    });

    it('purchaseTicketPack() 應發送 POST 請求至 /ticket-packs', () => {
      const payload = {
        studentId: 'stu-1',
        type: '10_class' as const,
        totalCount: 10,
        validityDays: 100,
        pricePaid: 5000
      };
      const mockPack: TicketPack = {
        id: 'pack-new',
        studentId: 'stu-1',
        type: '10_class',
        totalCount: 10,
        remainingCount: 10,
        purchaseDate: '2026-09-18',
        expiryDate: '2026-12-27',
        status: 'active',
        pricePaid: 5000
      };

      service.purchaseTicketPack(payload).subscribe(res => {
        expect(res).toEqual(mockPack);
      });

      const req = httpMock.expectOne(`${baseUrl}/ticket-packs`);
      expect(req.request.method).toBe('POST');
      expect(req.request.body).toEqual(payload);
      req.flush(mockPack);
    });

    it('extendTicketPack() 應發送 PATCH 請求至 /ticket-packs/{id}/extend', () => {
      const mockPack: TicketPack = {
        id: 'pack-1',
        studentId: 'stu-1',
        type: '10_class',
        totalCount: 10,
        remainingCount: 7,
        purchaseDate: '2026-08-01',
        expiryDate: '2026-12-15',
        status: 'active'
      };

      service.extendTicketPack('pack-1', 30).subscribe(res => {
        expect(res).toEqual(mockPack);
      });

      const req = httpMock.expectOne(`${baseUrl}/ticket-packs/pack-1/extend`);
      expect(req.request.method).toBe('PATCH');
      expect(req.request.body).toEqual({ extraDays: 30 });
      req.flush(mockPack);
    });

    it('adjustTicketPack() 應發送 PATCH 請求至 /ticket-packs/{id}/adjust 並帶入 delta (+1 / -1)', () => {
      const mockPack: TicketPack = {
        id: 'pack-1',
        studentId: 'stu-1',
        type: '10_class',
        totalCount: 10,
        remainingCount: 8,
        purchaseDate: '2026-08-01',
        expiryDate: '2026-12-15',
        status: 'active'
      };

      service.adjustTicketPack('pack-1', 1).subscribe(res => {
        expect(res).toEqual(mockPack);
      });
      const incReq = httpMock.expectOne(`${baseUrl}/ticket-packs/pack-1/adjust`);
      expect(incReq.request.method).toBe('PATCH');
      expect(incReq.request.body).toEqual({ delta: 1 });
      incReq.flush(mockPack);

      service.adjustTicketPack('pack-1', -1).subscribe(res => {
        expect(res.remainingCount).toBe(7);
      });
      const decReq = httpMock.expectOne(`${baseUrl}/ticket-packs/pack-1/adjust`);
      expect(decReq.request.method).toBe('PATCH');
      expect(decReq.request.body).toEqual({ delta: -1 });
      decReq.flush({ ...mockPack, remainingCount: 7 });
    });

    it('adjustTicketPack() 後端回傳 400 時應將 HttpErrorResponse 傳遞給訂閱者', () => {
      let errorStatus = -1;
      service.adjustTicketPack('pack-1', -1).subscribe({
        next: () => fail('應該拋出錯誤'),
        error: (err: HttpErrorResponse) => {
          errorStatus = err.status;
        }
      });

      const req = httpMock.expectOne(`${baseUrl}/ticket-packs/pack-1/adjust`);
      req.flush({ detail: '票卡剩餘堂數已為 0，無法再扣減' }, { status: 400, statusText: 'Bad Request' });
      expect(errorStatus).toBe(400);
    });
  });

  describe('Courses Endpoints', () => {
    it('getCourses() 應發送 GET 請求至 /courses', () => {
      const mockCourses: Course[] = [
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
      ];

      service.getCourses().subscribe(courses => {
        expect(courses).toEqual(mockCourses);
      });

      const req = httpMock.expectOne(`${baseUrl}/courses`);
      expect(req.request.method).toBe('GET');
      req.flush(mockCourses);
    });

    it('createCourse() 應發送 POST 請求至 /courses', () => {
      const payload: CreateCourseParams = {
        title: '成人芭蕾進階硬鞋班',
        totalSessions: 10,
        defaultVenueCost: 2500,
        defaultTeacherFee: 1500,
        defaultFeePerStudent: 600,
        minThreshold: 4,
      };
      const mockCourse: Course = {
        id: 'course-new',
        title: '成人芭蕾進階硬鞋班',
        description: '',
        totalSessions: 10,
        defaultVenueCost: 2500,
        defaultTeacherFee: 1500,
        defaultFeePerStudent: 600,
        minThreshold: 4,
        status: 'active'
      };

      service.createCourse(payload).subscribe(res => {
        expect(res).toEqual(mockCourse);
      });

      const req = httpMock.expectOne(`${baseUrl}/courses`);
      expect(req.request.method).toBe('POST');
      expect(req.request.body).toEqual(payload);
      req.flush(mockCourse);
    });

    it('removeStudentFromSession() 應發送 DELETE 請求至 /sessions/{sessionId}/attendance/{studentId}', () => {
      const response = { success: true, message: '已自本堂名冊移出' };
      let result: unknown;
      service.removeStudentFromSession('session-1', 'stu-1').subscribe(res => (result = res));

      const req = httpMock.expectOne(`${baseUrl}/sessions/session-1/attendance/stu-1`);
      expect(req.request.method).toBe('DELETE');
      req.flush(response);
      expect(result).toEqual(response);
    });

    it('deleteCourse() 應發送 DELETE 請求至 /courses/{id}', () => {
      const mockResponse: DeleteCourseResponse = {
        success: true,
        message: '課程已成功刪除',
        refundedCount: 2
      };

      service.deleteCourse('course-test-1').subscribe(res => {
        expect(res).toEqual(mockResponse);
      });

      const req = httpMock.expectOne(`${baseUrl}/courses/course-test-1`);
      expect(req.request.method).toBe('DELETE');
      req.flush(mockResponse);
    });

    it('enrollStudentsBatchInCourse() 應發送 POST 請求至 /courses/{courseId}/students/batch', () => {
      const payload: CourseEnrollmentBatchRequest = {
        studentIds: ['stu-1', 'stu-2']
      };
      const mockResponse: CourseEnrollmentBatchResponse = {
        courseId: 'course-1',
        enrolledCount: 2,
        existingCount: 0,
        enrollments: [
          { id: 'enr-1', courseId: 'course-1', studentId: 'stu-1', enrolledAt: '2026-10-20', status: 'active' },
          { id: 'enr-2', courseId: 'course-1', studentId: 'stu-2', enrolledAt: '2026-10-20', status: 'active' }
        ]
      };

      service.enrollStudentsBatchInCourse('course-1', payload).subscribe(res => {
        expect(res).toEqual(mockResponse);
      });

      const req = httpMock.expectOne(`${baseUrl}/courses/course-1/students/batch`);
      expect(req.request.method).toBe('POST');
      expect(req.request.body).toEqual(payload);
      req.flush(mockResponse);
    });

    it('batchImportStudentsToCourse() 應發送 POST 請求至 /courses/{courseId}/students/batch-import', () => {
      const payload: CourseEnrollmentBatchImportRequest = {
        students: [
          { name: '王小芬', phone: '0911-222-333', initialPackType: '5_class' }
        ]
      };
      const mockResponse: CourseEnrollmentBatchImportResponse = {
        courseId: 'course-1',
        totalProcessed: 1,
        createdStudentsCount: 1,
        existingStudentsCount: 0,
        enrolledCount: 1,
        enrollments: [
          { id: 'enr-batch-1', courseId: 'course-1', studentId: 'stu-new-1', enrolledAt: '2026-10-20', status: 'active' }
        ]
      };

      service.batchImportStudentsToCourse('course-1', payload).subscribe(res => {
        expect(res).toEqual(mockResponse);
      });

      const req = httpMock.expectOne(`${baseUrl}/courses/course-1/students/batch-import`);
      expect(req.request.method).toBe('POST');
      expect(req.request.body).toEqual(payload);
      req.flush(mockResponse);
    });
  });

  describe('Class Sessions & Financials Endpoints', () => {
    it('getSessions() 應發送 GET 請求至 /sessions', () => {
      const mockSessions: ClassSession[] = [
        {
          id: 'session-upcoming',
          date: '2026-09-19',
          dayOfWeek: '週六',
          startTime: '14:00',
          endTime: '15:30',
          title: '成人優雅芭蕾美姿體雕班',
          venueName: '台北敦南教室 A 廳',
          venueCost: 2000,
          feePerStudent: 500,
          maxCapacity: 10,
          minThreshold: 4,
          status: 'scheduled'
        }
      ];

      service.getSessions().subscribe(sessions => {
        expect(sessions).toEqual(mockSessions);
      });

      const req = httpMock.expectOne(`${baseUrl}/sessions`);
      expect(req.request.method).toBe('GET');
      req.flush(mockSessions);
    });

    it('getSession() 應發送 GET 請求至 /sessions/{id}', () => {
      const mockSession: ClassSession = {
        id: 'session-upcoming',
        date: '2026-09-19',
        dayOfWeek: '週六',
        startTime: '14:00',
        endTime: '15:30',
        title: '成人優雅芭蕾美姿體雕班',
        venueName: '台北敦南教室 A 廳',
        venueCost: 2000,
        feePerStudent: 500,
        maxCapacity: 10,
        minThreshold: 4,
        status: 'scheduled'
      };

      service.getSession('session-upcoming').subscribe(res => {
        expect(res).toEqual(mockSession);
      });

      const req = httpMock.expectOne(`${baseUrl}/sessions/session-upcoming`);
      expect(req.request.method).toBe('GET');
      req.flush(mockSession);
    });

    it('getSessionFinancials() 應發送 GET 請求至 /sessions/{id}/financials', () => {
      const mockStats: SessionFinancialStats = {
        totalCapacity: 10,
        expectedAttendees: 5,
        actualAttendedCount: 4,
        advanceLeaveCount: 1,
        lateLeaveCount: 0,
        absentCount: 0,
        minThreshold: 4,
        isAtRisk: false,
        effectiveRevenue: 2500,
        venueCost: 2000,
        teacherFee: 1200,
        otherCost: 0,
        totalCost: 3200,
        estimatedNetProfit: 500,
        breakEvenAttendees: 7,
        targetAttendees: 9
      };

      service.getSessionFinancials('session-upcoming').subscribe(stats => {
        expect(stats).toEqual(mockStats);
      });

      const req = httpMock.expectOne(`${baseUrl}/sessions/session-upcoming/financials`);
      expect(req.request.method).toBe('GET');
      req.flush(mockStats);
    });

    it('cancelSessionDueToThreshold() 應發送 POST 請求至 /sessions/{id}/cancel-threshold', () => {
      const mockResponse: CancelThresholdResponse = {
        message: '課堂已成功取消，共退還 2 堂扣額',
        refundedCount: 2
      };

      service.cancelSessionDueToThreshold('session-upcoming', '人數不足').subscribe(res => {
        expect(res).toEqual(mockResponse);
      });

      const req = httpMock.expectOne(`${baseUrl}/sessions/session-upcoming/cancel-threshold`);
      expect(req.request.method).toBe('POST');
      expect(req.request.body).toEqual({ reason: '人數不足' });
      req.flush(mockResponse);
    });

    it('createSession() 應發送 POST 請求至 /sessions', () => {
      const payload = {
        date: '2026-11-01',
        dayOfWeek: '週日',
        startTime: '14:00',
        endTime: '15:30',
        venueName: '敦南排練室 A 廳'
      };
      const mockSession: ClassSession = {
        id: 'sess-new',
        date: '2026-11-01',
        dayOfWeek: '週日',
        startTime: '14:00',
        endTime: '15:30',
        title: '芭蕾課堂',
        venueName: '敦南排練室 A 廳',
        venueCost: 2000,
        feePerStudent: 500,
        maxCapacity: 10,
        minThreshold: 4,
        status: 'scheduled'
      };

      service.createSession(payload).subscribe(res => {
        expect(res).toEqual(mockSession);
      });

      const req = httpMock.expectOne(`${baseUrl}/sessions`);
      expect(req.request.method).toBe('POST');
      expect(req.request.body).toEqual(payload);
      req.flush(mockSession);
    });

    it('createSessionsBatch() 應發送 POST 請求至 /sessions/batch', () => {
      const payload = [
        {
          date: '2026-11-01',
          dayOfWeek: '週日',
          startTime: '14:00',
          endTime: '15:30',
          venueName: '敦南排練室 A 廳'
        },
        {
          date: '2026-11-08',
          dayOfWeek: '週日',
          startTime: '14:00',
          endTime: '15:30',
          venueName: '敦南排練室 A 廳'
        }
      ];

      service.createSessionsBatch(payload).subscribe(res => {
        expect(res.length).toBe(2);
      });

      const req = httpMock.expectOne(`${baseUrl}/sessions/batch`);
      expect(req.request.method).toBe('POST');
      expect(req.request.body).toEqual({ sessions: payload });
      req.flush([
        { id: 'sess-1', ...payload[0] },
        { id: 'sess-2', ...payload[1] }
      ]);
    });
  });

  describe('Attendance & Mode A Check-in Endpoints', () => {
    it('getSessionAttendance() 應發送 GET 請求至 /sessions/{id}/attendance', () => {
      const mockAttendance: AttendanceRecord[] = [
        {
          id: 'att-1',
          sessionId: 'session-upcoming',
          studentId: 'stu-1',
          studentName: '陳秀琴',
          status: 'attended',
          deductedCount: 1
        }
      ];

      service.getSessionAttendance('session-upcoming').subscribe(records => {
        expect(records).toEqual(mockAttendance);
      });

      const req = httpMock.expectOne(`${baseUrl}/sessions/session-upcoming/attendance`);
      expect(req.request.method).toBe('GET');
      req.flush(mockAttendance);
    });

    it('getCourseAttendance() 應發送 GET 請求至 /courses/{id}/attendance', () => {
      const records: AttendanceRecord[] = [
        { id: 'att-1', sessionId: 'session-1', studentId: 'stu-1', studentName: '測試學員甲', status: 'attended', deductedCount: 1 }
      ];
      service.getCourseAttendance('course-1').subscribe(res => expect(res).toEqual(records));

      const req = httpMock.expectOne(`${baseUrl}/courses/course-1/attendance`);
      expect(req.request.method).toBe('GET');
      req.flush(records);
    });

    it('checkIn() 應發送 POST 請求至 /sessions/{id}/check-in', () => {
      const signatureDataUrl = 'data:image/png;base64,mockSignature';
      const mockResponse: CheckInResponse = {
        success: true,
        message: '簽到成功',
        record: {
          id: 'att-1',
          sessionId: 'session-upcoming',
          studentId: 'stu-1',
          studentName: '陳秀琴',
          status: 'attended',
          deductedCount: 1,
          signatureDataUrl
        }
      };

      service.checkIn('session-upcoming', 'stu-1', signatureDataUrl).subscribe(res => {
        expect(res).toEqual(mockResponse);
      });

      const req = httpMock.expectOne(`${baseUrl}/sessions/session-upcoming/check-in`);
      expect(req.request.method).toBe('POST');
      expect(req.request.body).toEqual({
        studentId: 'stu-1',
        signatureDataUrl
      });
      req.flush(mockResponse);
    });

    it('requestLeave() 應發送 POST 請求至 /sessions/{id}/leave', () => {
      const mockResponse: LeaveResponse = {
        success: true,
        message: '已提前請假',
        isAdvance: true,
        deductedCount: 0,
        record: {
          id: 'att-2',
          sessionId: 'session-upcoming',
          studentId: 'stu-2',
          studentName: '王美玲',
          status: 'leave_advance',
          deductedCount: 0
        }
      };

      service.requestLeave('session-upcoming', 'stu-2', '家族聚餐', 36).subscribe(res => {
        expect(res).toEqual(mockResponse);
      });

      const req = httpMock.expectOne(`${baseUrl}/sessions/session-upcoming/leave`);
      expect(req.request.method).toBe('POST');
      expect(req.request.body).toEqual({
        studentId: 'stu-2',
        leaveReason: '家族聚餐',
        simulationHours: 36
      });
      req.flush(mockResponse);
    });

    it('cancelLeave() 應發送 POST 請求至 /sessions/{id}/cancel-leave', () => {
      const mockResponse: CancelLeaveResponse = {
        success: true,
        message: '請假已取消，預約已恢復',
        refunded: true
      };

      service.cancelLeave('session-upcoming', 'stu-2').subscribe(res => {
        expect(res).toEqual(mockResponse);
      });

      const req = httpMock.expectOne(`${baseUrl}/sessions/session-upcoming/cancel-leave`);
      expect(req.request.method).toBe('POST');
      expect(req.request.body).toEqual({ studentId: 'stu-2' });
      req.flush(mockResponse);
    });

    it('updateAttendanceStatus() 應發送 PUT 請求至 /sessions/{id}/attendance/{studentId}', () => {
      const mockRecord: AttendanceRecord = {
        id: 'att-3',
        sessionId: 'session-upcoming',
        studentId: 'stu-3',
        studentName: '林秋月',
        status: 'attended',
        deductedCount: 1,
        remark: '老師手動變更'
      };

      service.updateAttendanceStatus('session-upcoming', 'stu-3', 'attended', '老師手動變更').subscribe(res => {
        expect(res).toEqual(mockRecord);
      });

      const req = httpMock.expectOne(`${baseUrl}/sessions/session-upcoming/attendance/stu-3`);
      expect(req.request.method).toBe('PUT');
      expect(req.request.body).toEqual({
        status: 'attended',
        remark: '老師手動變更'
      });
      req.flush(mockRecord);
    });
  });

  describe('Schedule Polls Endpoints', () => {
    const staffPoll: SchedulePoll = {
      id: 'poll-1', courseId: 'course-1', courseTitle: '成人優雅芭蕾美姿體雕班', title: '冬季時段調查',
      description: '', startDate: '2026-12-01', endDate: '2026-12-31', minThreshold: 2, status: 'open',
      selectedSlotId: null, totalVoters: 1,
      slots: [{
        id: 'slot-1', pollId: 'poll-1', date: '2026-12-05', dayOfWeek: '週六', startTime: '14:00', endTime: '15:30',
        venueName: 'A 廳', voteCount: 1, voterNames: ['陳秀琴'], voterStudentIds: ['stu-1'], meetsThreshold: false
      }]
    };
    const studentPoll: StudentSchedulePoll = {
      id: 'poll-1', courseId: 'course-1', courseTitle: '成人優雅芭蕾美姿體雕班', title: '冬季時段調查',
      description: '', startDate: '2026-12-01', endDate: '2026-12-31', minThreshold: 2, status: 'open',
      selectedSlotId: null, totalVoters: 1, mySlotIds: ['slot-1'], hasResponded: true, myComment: '',
      slots: [{
        id: 'slot-1', pollId: 'poll-1', date: '2026-12-05', dayOfWeek: '週六', startTime: '14:00', endTime: '15:30',
        venueName: 'A 廳', voteCount: 1, meetsThreshold: false
      }]
    };

    it('getSchedulePolls() 未指定課程時應 GET /schedule-polls 且不帶 course_id', () => {
      service.getSchedulePolls().subscribe(res => expect(res).toEqual([staffPoll]));
      const req = httpMock.expectOne(`${baseUrl}/schedule-polls`);
      expect(req.request.method).toBe('GET');
      expect(req.request.params.has('course_id')).toBeFalse();
      req.flush([staffPoll]);
    });

    it('getSchedulePolls(courseId) 應帶 course_id', () => {
      service.getSchedulePolls('course-2').subscribe(res => expect(res).toEqual([staffPoll]));
      const req = httpMock.expectOne(r => r.url === `${baseUrl}/schedule-polls` && r.params.get('course_id') === 'course-2');
      expect(req.request.method).toBe('GET');
      req.flush([staffPoll]);
    });

    it('getMyLatestPolls() 應 GET /schedule-polls/me/latest', () => {
      const overview: StudentCoursePollOverview[] = [
        { courseId: 'course-1', courseTitle: '成人優雅芭蕾美姿體雕班', openPoll: studentPoll, latestClosedPoll: null }
      ];
      service.getMyLatestPolls().subscribe(res => expect(res).toEqual(overview));
      const req = httpMock.expectOne(`${baseUrl}/schedule-polls/me/latest`);
      expect(req.request.method).toBe('GET');
      req.flush(overview);
    });

    it('createSchedulePoll() 應 POST 並攜帶 courseId', () => {
      service.createSchedulePoll({
        courseId: 'course-1', title: '冬季時段調查', startDate: '2026-12-01', endDate: '2026-12-31',
        slots: [{ date: '2026-12-05', dayOfWeek: '週六', startTime: '14:00', endTime: '15:30' }]
      }).subscribe(res => expect(res.courseId).toBe('course-1'));
      const req = httpMock.expectOne(`${baseUrl}/schedule-polls`);
      expect(req.request.method).toBe('POST');
      expect(req.request.body.courseId).toBe('course-1');
      req.flush(staffPoll);
    });

    it('getSchedulePollLinks() 應 GET /schedule-polls/{id}/links', () => {
      const links: PollStudentLinksResponse = {
        pollId: 'poll-1', courseId: 'course-1', totalStudents: 1, respondedCount: 1,
        items: [{
          studentId: 'stu-1', studentName: '陳秀琴', phone: null, token: 'tok-1', hasResponded: true,
          selectedSlotIds: ['slot-1'], comment: '', votedAt: '2026-12-02T10:00:00'
        }]
      };
      service.getSchedulePollLinks('poll-1').subscribe(res => expect(res).toEqual(links));
      const req = httpMock.expectOne(`${baseUrl}/schedule-polls/poll-1/links`);
      expect(req.request.method).toBe('GET');
      req.flush(links);
    });

    it('getPublicSchedulePoll() 應 GET /public/schedule-polls/{token}，token 經 URL 編碼', () => {
      const publicPoll: PublicStudentPoll = { ...studentPoll, studentName: '陳秀琴', totalRemainingCount: 7 };
      service.getPublicSchedulePoll('tok/1 a').subscribe(res => expect(res.studentName).toBe('陳秀琴'));
      const req = httpMock.expectOne(`${baseUrl}/public/schedule-polls/tok%2F1%20a`);
      expect(req.request.method).toBe('GET');
      req.flush(publicPoll);
    });

    it('submitPublicPollVote() 應 POST /public/schedule-polls/{token}/vote，內容僅含 slotIds 與 comment', () => {
      const publicPoll: PublicStudentPoll = { ...studentPoll, studentName: '陳秀琴', totalRemainingCount: 7 };
      service.submitPublicPollVote('tok-1', { slotIds: ['slot-1'], comment: '平日晚上' })
        .subscribe(res => expect(res.hasResponded).toBeTrue());
      const req = httpMock.expectOne(`${baseUrl}/public/schedule-polls/tok-1/vote`);
      expect(req.request.method).toBe('POST');
      expect(req.request.body).toEqual({ slotIds: ['slot-1'], comment: '平日晚上' });
      req.flush(publicPoll);
    });

    it('importPollSessions() 應 POST /schedule-polls/{id}/import-sessions 並攜帶課堂草稿', () => {
      const drafts = [{ sourceSlotId: 'slot-1', date: '2026-12-05', startTime: '14:00', endTime: '15:30', venueName: 'A 廳' }];
      const response: PollImportSessionsResponse = {
        poll: { ...staffPoll, status: 'closed', importedAt: '2026-12-22T09:00:00' },
        createdSessions: []
      };
      service.importPollSessions('poll-1', { sessions: drafts })
        .subscribe(res => expect(res.poll.importedAt).toBe('2026-12-22T09:00:00'));
      const req = httpMock.expectOne(`${baseUrl}/schedule-polls/poll-1/import-sessions`);
      expect(req.request.method).toBe('POST');
      expect(req.request.body).toEqual({ sessions: drafts });
      req.flush(response, { status: 201, statusText: 'Created' });
    });

    it('deleteSchedulePoll() 應 DELETE /schedule-polls/{id} 並於 204 後完成', () => {
      let completed = false;
      service.deleteSchedulePoll('poll-1').subscribe({ complete: () => (completed = true) });
      const req = httpMock.expectOne(`${baseUrl}/schedule-polls/poll-1`);
      expect(req.request.method).toBe('DELETE');
      req.flush(null, { status: 204, statusText: 'No Content' });
      expect(completed).toBeTrue();
    });
  });

  describe('Teacher Profiles Endpoints', () => {
    const profile: TeacherProfile = {
      id: 'teacher-1', userId: 'usr-teacher', name: '林映璇', englishName: 'Cynthia Lin', title: '', quote: '', bio: '',
      avatarInitials: 'CL', yearsOfExperience: 15, totalStudentsTaught: 380, credentials: [], specialties: [],
      philosophyPoints: [], timeline: [], showcaseClasses: [], studioLocation: '', contactNote: ''
    };

    it('getTeacherProfiles() 應發送 GET 請求至 /teacher-profiles', () => {
      service.getTeacherProfiles().subscribe(list => expect(list).toEqual([profile]));
      const req = httpMock.expectOne(`${baseUrl}/teacher-profiles`);
      expect(req.request.method).toBe('GET');
      req.flush([profile]);
    });

    it('getMyTeacherProfile() 應發送 GET 請求至 /teacher-profiles/me', () => {
      service.getMyTeacherProfile().subscribe(p => expect(p).toEqual(profile));
      const req = httpMock.expectOne(`${baseUrl}/teacher-profiles/me`);
      expect(req.request.method).toBe('GET');
      req.flush(profile);
    });

    it('getTeacherProfile() 應發送 GET 請求至 /teacher-profiles/{id}', () => {
      service.getTeacherProfile('teacher-1').subscribe(p => expect(p).toEqual(profile));
      const req = httpMock.expectOne(`${baseUrl}/teacher-profiles/teacher-1`);
      expect(req.request.method).toBe('GET');
      req.flush(profile);
    });

    it('updateTeacherProfile() 應發送 PUT 請求並帶入 payload', () => {
      const { id, userId, name, englishName, ...rest } = profile;
      const payload: UpdateTeacherProfilePayload = { ...rest, quote: '新座右銘' };
      service.updateTeacherProfile('teacher-1', payload).subscribe(p => expect(p.quote).toBe('新座右銘'));
      const req = httpMock.expectOne(`${baseUrl}/teacher-profiles/teacher-1`);
      expect(req.request.method).toBe('PUT');
      expect(req.request.body).toEqual(payload);
      expect('name' in req.request.body).toBeFalse();
      req.flush({ ...profile, quote: '新座右銘' });
    });

    it('createTeacherProfile() 應發送 POST 請求至 /teacher-profiles 並帶入 payload', () => {
      const payload: CreateTeacherProfilePayload = { name: '陳雅筑', englishName: 'Ya-Chu Chen' };
      const created: TeacherProfile = { ...profile, id: 'tp-usr-new', userId: 'usr-new', name: '陳雅筑', englishName: 'Ya-Chu Chen' };
      service.createTeacherProfile(payload).subscribe(p => expect(p).toEqual(created));
      const req = httpMock.expectOne(`${baseUrl}/teacher-profiles`);
      expect(req.request.method).toBe('POST');
      expect(req.request.body).toEqual(payload);
      req.flush(created, { status: 201, statusText: 'Created' });
    });
  });

  describe('System Utility Endpoints', () => {
    it('resetSystem() 應發送 POST 請求至 /system/reset', () => {
      const mockResponse: SystemResetResponse = {
        message: '系統資料已成功重置為初始示範狀態',
        studentsCount: 10,
        ticketPacksCount: 10,
        sessionsCount: 2,
        attendanceCount: 2
      };

      service.resetSystem().subscribe(res => {
        expect(res).toEqual(mockResponse);
      });

      const req = httpMock.expectOne(`${baseUrl}/system/reset`);
      expect(req.request.method).toBe('POST');
      expect(req.request.body).toEqual({});
      req.flush(mockResponse);
    });
  });
});

describe('BalletApiService (HttpClient 未注入時)', () => {
  let service: BalletApiService;

  beforeEach(() => {
    TestBed.configureTestingModule({
      providers: [
        BalletApiService,
      ]
    });
    service = TestBed.inject(BalletApiService);
  });

  it('當 HttpClient 未提供時，isAvailable 應為 false', () => {
    expect(service.isAvailable).toBeFalse();
  });

  it('當 HttpClient 未提供時，唯讀查詢回傳空陣列 Observable', (done) => {
    service.getStudents().subscribe(students => {
      expect(students).toEqual([]);
      service.getCourses().subscribe(courses => {
        expect(courses).toEqual([]);
        done();
      });
    });
  });

  it('當 HttpClient 未提供時，時段調查查詢回傳空陣列', (done) => {
    service.getMyLatestPolls().subscribe(latest => {
      expect(latest).toEqual([]);
      service.getSchedulePolls().subscribe(polls => {
        expect(polls).toEqual([]);
        done();
      });
    });
  });

  it('當 HttpClient 未提供時，師資清單回傳空陣列、更新應拋出錯誤', (done) => {
    service.getTeacherProfiles().subscribe(list => {
      expect(list).toEqual([]);
      service.getMyTeacherProfile().subscribe({
        next: () => fail('應該拋出錯誤'),
        error: (err) => {
          expect(err.message).toBe('HttpClient not available');
          done();
        }
      });
    });
  });

  it('當 HttpClient 未提供時，createTeacherProfile 應拋出錯誤', (done) => {
    service.createTeacherProfile({ name: '陳雅筑' }).subscribe({
      next: () => fail('應該拋出錯誤'),
      error: (err) => {
        expect(err.message).toBe('HttpClient not available');
        done();
      }
    });
  });

  it('當 HttpClient 未提供時，adjustTicketPack 應拋出錯誤', (done) => {
    service.adjustTicketPack('pack-1', 1).subscribe({
      next: () => fail('應該拋出錯誤'),
      error: (err) => {
        expect(err.message).toBe('HttpClient not available');
        done();
      }
    });
  });

  it('當 HttpClient 未提供時，deleteSchedulePoll 應拋出錯誤', (done) => {
    service.deleteSchedulePoll('poll-1').subscribe({
      next: () => fail('應該拋出錯誤'),
      error: (err) => {
        expect(err.message).toBe('HttpClient not available');
        done();
      }
    });
  });

  it('當 HttpClient 未提供時，deleteCourse 應拋出錯誤', (done) => {
    service.deleteCourse('course-1').subscribe({
      next: () => fail('應該拋出錯誤'),
      error: (err) => {
        expect(err.message).toBe('HttpClient not available');
        done();
      }
    });
  });
});
