"""apps/api/seed.py
Seeds initial mock dataset matching Angular BalletStateService exact records.
"""
import secrets

from database import Session
from models.user import User
from models.student import Student, TicketPack
from models.session import ClassSession
from models.attendance import AttendanceRecord
from models.course import Course
from models.course_enrollment import CourseEnrollment
from models.schedule_poll import SchedulePoll, PollTimeSlot, PollResponse, PollStudentLink
from models.teacher_profile import (
    DEFAULT_TEACHER_PROFILE_ID,
    DEFAULT_TEACHER_USER_ID,
    TeacherProfileModel,
    build_default_teacher_profile,
)


def seed_mock_data(db: Session) -> None:
    # 0. Courses
    courses = [
        Course(
            id='course-1',
            title='成人優雅芭蕾美姿體雕班 (秋季期班)',
            description='適合成人初學與美姿體態鍛鍊',
            total_sessions=8,
            default_venue_cost=1000,
            default_teacher_fee=2500,
            default_fee_per_student=600,
            min_threshold=4,
            status='active',
            start_date='2026-09-12',
            end_date='2026-10-31',
        ),
        Course(
            id='course-2',
            title='成人芭蕾足尖技巧進階班',
            description='適合具備1年以上基礎學員',
            total_sessions=8,
            default_venue_cost=1000,
            default_teacher_fee=2500,
            default_fee_per_student=600,
            min_threshold=4,
            status='active',
            start_date='2026-09-17',
            end_date='2026-11-05',
        ),
    ]
    for c in courses:
        db.merge(c)

    # 1. 10 Students (Age 40~70 realistic scenarios)
    students = [
        Student(id='stu-1', name='陳秀琴', phone='0912-345-678', line_user_id='U_demo_student', notes='芭蕾3年經驗', registered_at='2025-01-10'),
        Student(id='stu-2', name='王美玲', phone='0923-456-789', notes='膝蓋舊傷，動作適度', registered_at='2025-02-15'),
        Student(id='stu-3', name='林秋月', phone='0934-567-890', notes='退休公務員', registered_at='2025-03-01'),
        Student(id='stu-4', name='張月霞', phone='0945-678-901', notes='全勤模範生', registered_at='2025-01-20'),
        Student(id='stu-5', name='許素貞', phone='0956-789-012', notes='常與桂芬一起報名', registered_at='2025-04-12'),
        Student(id='stu-6', name='黃桂芬', phone='0967-890-123', notes='核心肌力極佳', registered_at='2025-04-12'),
        Student(id='stu-7', name='曾美雲', phone='0978-901-234', notes='熱心班長', registered_at='2025-02-01'),
        Student(id='stu-8', name='吳淑慧', phone='0989-012-345', notes='喜歡軟度伸展', registered_at='2025-05-05'),
        Student(id='stu-9', name='蔡玉蓮', phone='0911-222-333', notes='每週固定週六到課', registered_at='2025-03-20'),
        Student(id='stu-10', name='鄭麗卿', phone='0922-333-444', notes='新加入學員', registered_at='2025-06-01'),
    ]
    for s in students:
        db.merge(s)

    # 2. 10 Ticket Packs (5-class and 10-class schemes)
    packs = [
        TicketPack(id='pack-1', student_id='stu-1', type='10_class', total_count=10, remaining_count=7, purchase_date='2026-08-01', expiry_date='2026-12-15', status='active', price_paid=5000),
        TicketPack(id='pack-2', student_id='stu-2', type='5_class', total_count=5, remaining_count=1, purchase_date='2026-07-20', expiry_date='2026-11-28', status='active', price_paid=2500),
        TicketPack(id='pack-3', student_id='stu-3', type='10_class', total_count=10, remaining_count=4, purchase_date='2026-08-10', expiry_date='2026-12-20', status='active', price_paid=5000),
        TicketPack(id='pack-4', student_id='stu-4', type='10_class', total_count=10, remaining_count=9, purchase_date='2026-09-01', expiry_date='2026-12-15', status='active', price_paid=5000),
        TicketPack(id='pack-5', student_id='stu-5', type='5_class', total_count=5, remaining_count=3, purchase_date='2026-08-15', expiry_date='2026-12-30', status='active', price_paid=2500),
        TicketPack(id='pack-6', student_id='stu-6', type='10_class', total_count=10, remaining_count=5, purchase_date='2026-08-05', expiry_date='2026-12-25', status='active', price_paid=5000),
        TicketPack(id='pack-7', student_id='stu-7', type='10_class', total_count=10, remaining_count=6, purchase_date='2026-08-20', expiry_date='2026-12-30', status='active', price_paid=5000),
        TicketPack(id='pack-8', student_id='stu-8', type='5_class', total_count=5, remaining_count=2, purchase_date='2026-08-18', expiry_date='2026-12-25', status='active', price_paid=2500),
        TicketPack(id='pack-9', student_id='stu-9', type='10_class', total_count=10, remaining_count=8, purchase_date='2026-09-05', expiry_date='2026-12-20', status='active', price_paid=5000),
        TicketPack(id='pack-10', student_id='stu-10', type='5_class', total_count=5, remaining_count=4, purchase_date='2026-08-25', expiry_date='2026-12-05', status='active', price_paid=2500),
    ]
    for p in packs:
        db.merge(p)

    # 3. Class Sessions
    sessions = [
        ClassSession(
            id='session-upcoming',
            course_id='course-1',
            session_index=2,
            date='2026-09-19',
            day_of_week='週六',
            start_time='14:00',
            end_time='15:30',
            title='成人優雅芭蕾美姿體雕班',
            venue_name='敦南日光舞蹈排練室 A 廳',
            venue_cost=1000,
            fee_per_student=600,
            teacher_fee=2500,
            max_capacity=10,
            min_threshold=4,
            status='scheduled'
        ),
        ClassSession(
            id='session-prev',
            course_id='course-1',
            session_index=1,
            date='2026-09-12',
            day_of_week='週六',
            start_time='14:00',
            end_time='15:30',
            title='成人優雅芭蕾美姿體雕班',
            venue_name='敦南日光舞蹈排練室 A 廳',
            venue_cost=1000,
            fee_per_student=600,
            teacher_fee=2500,
            max_capacity=10,
            min_threshold=4,
            status='completed'
        ),
    ]
    for ses in sessions:
        db.merge(ses)

    # 4. Course Enrollments
    enrollments = [
        CourseEnrollment(id='enr-course-1-stu-1', course_id='course-1', student_id='stu-1', enrolled_at='2026-08-01', status='active'),
        CourseEnrollment(id='enr-course-1-stu-2', course_id='course-1', student_id='stu-2', enrolled_at='2026-08-01', status='active'),
        CourseEnrollment(id='enr-course-1-stu-3', course_id='course-1', student_id='stu-3', enrolled_at='2026-08-01', status='active'),
        CourseEnrollment(id='enr-course-1-stu-4', course_id='course-1', student_id='stu-4', enrolled_at='2026-08-01', status='active'),
        CourseEnrollment(id='enr-course-1-stu-5', course_id='course-1', student_id='stu-5', enrolled_at='2026-08-01', status='active'),
        CourseEnrollment(id='enr-course-1-stu-6', course_id='course-1', student_id='stu-6', enrolled_at='2026-08-01', status='active'),
        CourseEnrollment(id='enr-course-1-stu-7', course_id='course-1', student_id='stu-7', enrolled_at='2026-08-01', status='active'),
        CourseEnrollment(id='enr-course-1-stu-8', course_id='course-1', student_id='stu-8', enrolled_at='2026-08-01', status='active'),
        CourseEnrollment(id='enr-course-1-stu-9', course_id='course-1', student_id='stu-9', enrolled_at='2026-08-01', status='active'),
        CourseEnrollment(id='enr-course-2-stu-2', course_id='course-2', student_id='stu-2', enrolled_at='2026-08-15', status='active'),
        CourseEnrollment(id='enr-course-2-stu-3', course_id='course-2', student_id='stu-3', enrolled_at='2026-08-15', status='active'),
        CourseEnrollment(id='enr-course-2-stu-4', course_id='course-2', student_id='stu-4', enrolled_at='2026-08-15', status='active'),
    ]
    for enr in enrollments:
        db.merge(enr)

    # 5. Initial Attendance Records
    sample_signature = 'data:image/svg+xml;utf8,<svg xmlns="http://www.w3.org/2000/svg" width="200" height="80"><path d="M20,50 Q60,10 90,45 T170,30" fill="none" stroke="%231a365d" stroke-width="4" stroke-linecap="round"/></svg>'

    attendances = [
        AttendanceRecord(
            id='att-upcoming-stu-1',
            session_id='session-upcoming',
            student_id='stu-1',
            student_name='陳秀琴',
            status='attended',
            signature_data_url=sample_signature,
            signed_at='13:55:20',
            deducted_count=1,
            remark='教室 iPad 現場手寫簽到'
        ),
        AttendanceRecord(
            id='att-upcoming-stu-2',
            session_id='session-upcoming',
            student_id='stu-2',
            student_name='王美玲',
            status='leave_advance',
            deducted_count=0,
            leave_requested_at='2026-09-17T10:30:00',
            leave_reason='家族聚餐提前請假',
            remark='開課前 36 小時請假，完整保留堂數'
        ),
        *(
            AttendanceRecord(
                id=f'att-upcoming-{student.id}',
                session_id='session-upcoming',
                student_id=student.id,
                student_name=student.name,
                status='registered',
                deducted_count=0,
                remark='期班建立課堂自動帶入名冊',
            )
            for student in students[2:9]
        ),
    ]
    for att in attendances:
        db.merge(att)

    # 6. Schedule Poll for REQ-002
    poll = SchedulePoll(
        id='poll-winter-2026',
        course_id='course-1',
        title='冬季成人優雅芭蕾新班開課時段意願調查',
        description='針對 2026 冬季欲加入芭蕾基礎班之學員，進行常態開課時段意願調查。滿 4 人即確定開班並公布課表。',
        start_date='2026-12-01',
        end_date='2026-12-31',
        min_threshold=4,
        status='open',
        selected_slot_id=None,
        created_at='2026-11-01T10:00:00',
        updated_at='2026-11-01T10:00:00',
    )
    db.merge(poll)

    poll_slots = [
        PollTimeSlot(id='slot-w1', poll_id='poll-winter-2026', date='2026-12-05', day_of_week='週六', start_time='14:00', end_time='15:30', venue_name='敦南日光舞蹈排練室 A 廳'),
        PollTimeSlot(id='slot-w2', poll_id='poll-winter-2026', date='2026-12-06', day_of_week='週日', start_time='10:30', end_time='12:00', venue_name='敦南日光舞蹈排練室 A 廳'),
        PollTimeSlot(id='slot-w3', poll_id='poll-winter-2026', date='2026-12-09', day_of_week='週三', start_time='19:30', end_time='21:00', venue_name='敦南日光舞蹈排練室 A 廳'),
    ]
    for ps in poll_slots:
        db.merge(ps)

    poll_responses = [
        PollResponse(id='resp-01', poll_id='poll-winter-2026', slot_id='slot-w1', student_id='stu-1', student_name='陳秀琴', comment='週六下午最方便', voted_at='2026-11-02T08:30:00'),
        PollResponse(id='resp-02', poll_id='poll-winter-2026', slot_id='slot-w1', student_id='stu-2', student_name='王美玲', comment='週六時間彈性', voted_at='2026-11-02T08:35:00'),
        PollResponse(id='resp-03', poll_id='poll-winter-2026', slot_id='slot-w1', student_id='stu-3', student_name='林秋月', comment='可出席', voted_at='2026-11-02T08:40:00'),
        PollResponse(id='resp-04', poll_id='poll-winter-2026', slot_id='slot-w1', student_id='stu-4', student_name='張月霞', comment='期待開班', voted_at='2026-11-02T08:45:00'),
        PollResponse(id='resp-05', poll_id='poll-winter-2026', slot_id='slot-w2', student_id='stu-1', student_name='陳秀琴', comment='週日早上也可以', voted_at='2026-11-02T08:30:00'),
        PollResponse(id='resp-06', poll_id='poll-winter-2026', slot_id='slot-w2', student_id='stu-5', student_name='許素貞', comment='週日早上舒服', voted_at='2026-11-02T09:00:00'),
        PollResponse(id='resp-07', poll_id='poll-winter-2026', slot_id='slot-w3', student_id='stu-2', student_name='王美玲', comment='平日晚上可配合', voted_at='2026-11-02T08:35:00'),
        PollResponse(id='resp-08', poll_id='poll-winter-2026', slot_id='slot-w3', student_id='stu-3', student_name='林秋月', comment='平日晚上可以', voted_at='2026-11-02T08:40:00'),
        PollResponse(id='resp-09', poll_id='poll-winter-2026', slot_id='slot-w3', student_id='stu-5', student_name='許素貞', comment='可出席', voted_at='2026-11-02T09:00:00'),
    ]
    for pr in poll_responses:
        db.merge(pr)

    # 6a. Personal links of the open poll's active students. A (poll, student) pair that
    # already has a link (e.g. issued by backfill_poll_student_links) keeps its token.
    linked_student_ids = {
        link.student_id
        for link in db.query(PollStudentLink).filter(PollStudentLink.poll_id == poll.id).all()
    }
    for enr in enrollments:
        if enr.course_id != poll.course_id or enr.status != 'active':
            continue
        if enr.student_id in linked_student_ids:
            continue
        db.merge(PollStudentLink(
            id=f'plink-{poll.id}-{enr.student_id}',
            poll_id=poll.id,
            student_id=enr.student_id,
            token=secrets.token_urlsafe(32),
        ))

    # 6b. Closed course-2 poll with a confirmed slot (latest result for enrolled students)
    closed_poll = SchedulePoll(
        id='poll-pointe-autumn-2026',
        course_id='course-2',
        title='成人芭蕾足尖技巧進階班開課時段意願調查',
        description='足尖進階班秋季期班開課時段調查，已依多數學員意願確定開課時段。',
        start_date='2026-09-01',
        end_date='2026-09-30',
        min_threshold=3,
        status='closed',
        selected_slot_id='slot-p1',
        created_at='2026-08-15T10:00:00',
        updated_at='2026-08-31T18:00:00',
    )
    db.merge(closed_poll)

    closed_poll_slots = [
        PollTimeSlot(id='slot-p1', poll_id='poll-pointe-autumn-2026', date='2026-09-17', day_of_week='週四', start_time='19:30', end_time='21:00', venue_name='敦南日光舞蹈排練室 A 廳'),
        PollTimeSlot(id='slot-p2', poll_id='poll-pointe-autumn-2026', date='2026-09-19', day_of_week='週六', start_time='16:00', end_time='17:30', venue_name='敦南日光舞蹈排練室 A 廳'),
    ]
    for ps in closed_poll_slots:
        db.merge(ps)

    closed_poll_responses = [
        PollResponse(id='resp-p01', poll_id='poll-pointe-autumn-2026', slot_id='slot-p1', student_id='stu-4', student_name='張月霞', comment='平日晚上可以', voted_at='2026-08-20T20:00:00'),
        PollResponse(id='resp-p02', poll_id='poll-pointe-autumn-2026', slot_id='slot-p2', student_id='stu-4', student_name='張月霞', comment='平日晚上可以', voted_at='2026-08-20T20:00:00'),
        PollResponse(id='resp-p03', poll_id='poll-pointe-autumn-2026', slot_id='slot-p1', student_id='stu-2', student_name='王美玲', comment='週四最方便', voted_at='2026-08-21T09:15:00'),
        PollResponse(id='resp-p04', poll_id='poll-pointe-autumn-2026', slot_id='slot-p1', student_id='stu-3', student_name='林秋月', comment='兩個時段都可以', voted_at='2026-08-22T11:30:00'),
        PollResponse(id='resp-p05', poll_id='poll-pointe-autumn-2026', slot_id='slot-p2', student_id='stu-3', student_name='林秋月', comment='兩個時段都可以', voted_at='2026-08-22T11:30:00'),
    ]
    for pr in closed_poll_responses:
        db.merge(pr)

    # 7. Seed Demo Accounts for Authentication & RBAC
    demo_users = [
        User(
            id='usr-admin',
            line_user_id='U_demo_admin',
            display_name='系統管理員',
            avatar_url='https://api.dicebear.com/7.x/bottts/svg?seed=admin',
            role='admin',
            is_linked=1,
            student_id=None,
        ),
        User(
            id='usr-teacher',
            line_user_id='U_demo_teacher',
            display_name='芭蕾授課老師',
            avatar_url='https://api.dicebear.com/7.x/bottts/svg?seed=teacher',
            role='teacher',
            is_linked=1,
            student_id=None,
        ),
        User(
            id='usr-student-linked',
            line_user_id='U_demo_student',
            display_name='陳秀琴 (學員)',
            avatar_url='https://api.dicebear.com/7.x/bottts/svg?seed=student1',
            role='student',
            is_linked=1,
            student_id='stu-1',
        ),
        User(
            id='usr-student-pending',
            line_user_id='U_demo_pending',
            display_name='待開通新學員',
            avatar_url='https://api.dicebear.com/7.x/bottts/svg?seed=pending',
            role='student',
            is_linked=0,
            student_id=None,
        ),
    ]
    for u in demo_users:
        db.merge(u)

    # 8. Seed the default teacher profile (teacher-1) for usr-teacher.
    # Skip it if usr-teacher already owns a different profile (unique user_id), or if
    # teacher-1 already belongs to another teacher (e.g. assigned by the D7 backfill).
    owned = (
        db.query(TeacherProfileModel)
        .filter(TeacherProfileModel.user_id == DEFAULT_TEACHER_USER_ID)
        .first()
    )
    default_profile = db.get(TeacherProfileModel, DEFAULT_TEACHER_PROFILE_ID)
    usr_teacher_free = owned is None or owned.id == DEFAULT_TEACHER_PROFILE_ID
    default_id_free = default_profile is None or default_profile.user_id == DEFAULT_TEACHER_USER_ID
    if usr_teacher_free and default_id_free:
        db.merge(build_default_teacher_profile())

    db.commit()
