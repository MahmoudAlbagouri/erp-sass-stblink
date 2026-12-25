import { INestApplication, ValidationPipe } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import request from 'supertest';
import { App } from 'supertest/types';
import { DataSource } from 'typeorm';
import { AppModule } from '../src/app.module';
import { PERMS } from '../src/common/constants/permissions';
import { Branch } from '../src/modules/branches/entities/branch.entity';
import { Employee } from '../src/modules/employees/entities/employee.entity';
import {
  createRole,
  createTenantFixture,
  createUserToken,
  TenantFixture,
} from './utils/fixtures';
import { truncateAllTables } from './utils/test-database';

interface CycleView {
  id: string;
  status: string;
  criteria: { key: string; name: string; weight: number }[];
  counts: {
    total: number;
    pending: number;
    submitted: number;
    acknowledged: number;
  };
}

interface ReviewView {
  id: string;
  employeeId: string;
  reviewerEmployeeId: string | null;
  status: string;
  scores: { key: string; score: number; comment: string | null }[];
  overallScore: number | string | null;
  rating: string | null;
  employeeComment: string | null;
  employee: { id: string; fullName: string } | null;
}

interface EnrollmentView {
  id: string;
  employeeId: string;
  outcome: string;
  attendedHours: number | string | null;
  recordedAt: string | null;
}

interface CourseView {
  id: string;
  status: string;
  enrolled: number;
  completed: number;
  cancelReason: string | null;
}

interface OpeningView {
  id: string;
  status: string;
  closeReason: string | null;
  headcount: number;
  stages: Record<string, number>;
}

interface CandidateView {
  id: string;
  stage: string;
  rejectReason: string | null;
  hiredEmployeeId: string | null;
  history: { stage: string; reason?: string | null }[];
}

/**
 * إدارة المواهب: دورة تقييم بأوزان، فتحها لمقيّم هو المدير المباشر، التسليم
 * بالدرجة الموزونة والتقدير، إقرار الموظف؛ التدريب ونتائجه؛ التوظيف ومراحله
 * وسبب الرفض والإغلاق التلقائي عند اكتمال العدد؛ الميزة والصلاحيات والفروع.
 */
describe('Talent (e2e)', () => {
  let app: INestApplication<App>;
  let dataSource: DataSource;
  let tenant: TenantFixture;
  let sequence = 0;
  const api = () => request(app.getHttpServer());
  const admin = () => ({ Authorization: `Bearer ${tenant.adminToken}` });
  const auth = (token: string) => ({ Authorization: `Bearer ${token}` });
  const data = <T>(res: request.Response): T => (res.body as { data: T }).data;

  const hire = async (extra: Partial<Employee> = {}) => {
    sequence += 1;
    return dataSource.getRepository(Employee).save({
      tenantId: tenant.tenantId,
      fullName: `موظف ${sequence}`,
      employeeCode: `TL${sequence}`,
      nationalityType: 'saudi',
      status: 'active',
      ...extra,
    } as Partial<Employee>);
  };

  /** حساب دخول للموظف (بلا صلاحيات: تقييمه وتقييم فريقه ودوراته لا تحتاج صلاحية) */
  const loginOf = async (employee: Employee): Promise<string> => {
    const role = await createRole(dataSource, tenant.tenantId, []);
    const { userId, token } = await createUserToken(dataSource, {
      tenantId: tenant.tenantId,
      roleId: role.id,
    });
    await dataSource
      .getRepository(Employee)
      .update({ id: employee.id }, { user: { id: userId } });
    return token;
  };

  const newCycle = (token = tenant.adminToken) =>
    api()
      .post('/talent/review-cycles')
      .set(auth(token))
      .send({
        name: 'تقييم 2026',
        periodStart: '2026-01-01',
        periodEnd: '2026-12-31',
        criteria: [
          { name: 'جودة العمل', weight: 50 },
          { name: 'الالتزام', weight: 30 },
          { name: 'العمل الجماعي', weight: 20 },
        ],
      });

  beforeAll(async () => {
    const moduleRef = await Test.createTestingModule({
      imports: [AppModule],
    }).compile();
    app = moduleRef.createNestApplication();
    app.useGlobalPipes(
      new ValidationPipe({
        whitelist: true,
        forbidNonWhitelisted: true,
        transform: true,
      }),
    );
    await app.init();
    dataSource = app.get(DataSource);
  });

  beforeEach(async () => {
    for (let attempt = 1; ; attempt++) {
      await new Promise((resolve) => setTimeout(resolve, 200 * attempt));
      try {
        await truncateAllTables(dataSource);
        break;
      } catch (error) {
        if (attempt === 5) throw error;
      }
    }
    tenant = await createTenantFixture(dataSource, {
      features: ['employees_module', 'talent_module'],
    });
  });

  afterAll(async () => {
    await app?.close();
  });

  it('runs a weighted review cycle: manager fills, submits once, the employee acknowledges', async () => {
    const boss = await hire();
    const worker = await hire({ managerId: boss.id });
    const loner = await hire();
    await hire({ status: 'terminated' });
    const bossToken = await loginOf(boss);
    const workerToken = await loginOf(worker);

    // الأوزان لازم مجموعها 100
    await api()
      .post('/talent/review-cycles')
      .set(admin())
      .send({
        name: 'ناقصة',
        periodStart: '2026-01-01',
        periodEnd: '2026-12-31',
        criteria: [{ name: 'جودة', weight: 60 }],
      })
      .expect(400);
    await api()
      .post('/talent/review-cycles')
      .set(admin())
      .send({
        name: 'مقلوبة',
        periodStart: '2026-12-31',
        periodEnd: '2026-01-01',
        criteria: [{ name: 'جودة', weight: 100 }],
      })
      .expect(400);

    const cycle = data<CycleView>(await newCycle().expect(201));
    expect(cycle.status).toBe('draft');
    expect(cycle.criteria.map((c) => c.key)).toEqual(['c1', 'c2', 'c3']);

    // التعديل مسموح في المسودة
    await api()
      .patch(`/talent/review-cycles/${cycle.id}`)
      .set(admin())
      .send({ name: 'تقييم 2026 السنوي' })
      .expect(200);

    // الفتح: تقييم لكل موظف نشط (لا المنتهية خدمته)، والمقيّم = المدير المباشر
    const opened = data<CycleView>(
      await api()
        .post(`/talent/review-cycles/${cycle.id}/open`)
        .set(admin())
        .send({})
        .expect(201),
    );
    expect(opened.status).toBe('open');
    expect(opened.counts).toEqual({
      total: 3,
      pending: 3,
      submitted: 0,
      acknowledged: 0,
    });
    await api()
      .post(`/talent/review-cycles/${cycle.id}/open`)
      .set(admin())
      .send({})
      .expect(409);
    await api()
      .patch(`/talent/review-cycles/${cycle.id}`)
      .set(admin())
      .send({ name: 'تغيير بعد الفتح' })
      .expect(409);
    await api()
      .delete(`/talent/review-cycles/${cycle.id}`)
      .set(admin())
      .expect(409);

    // المدير يرى تقييم فريقه فقط، والموظف لا يرى المعلّق
    const team = data<ReviewView[]>(
      await api().get('/talent/reviews/team').set(auth(bossToken)).expect(200),
    );
    expect(team.map((r) => r.employeeId)).toEqual([worker.id]);
    const review = team[0];
    expect(review.reviewerEmployeeId).toBe(boss.id);
    expect(
      data<ReviewView[]>(
        await api()
          .get('/talent/reviews/me')
          .set(auth(workerToken))
          .expect(200),
      ),
    ).toEqual([]);
    await api()
      .get(`/talent/reviews/${review.id}`)
      .set(auth(workerToken))
      .expect(404);

    // لا يقيّم الموظف نفسه، ولا غير مديره
    await api()
      .patch(`/talent/reviews/${review.id}`)
      .set(auth(workerToken))
      .send({ scores: [{ key: 'c1', score: 5 }] })
      .expect(403);
    const all = data<ReviewView[]>(
      await api()
        .get(`/talent/reviews?cycleId=${cycle.id}`)
        .set(admin())
        .expect(200),
    );
    const lonerReview = all.find((r) => r.employeeId === loner.id)!;
    expect(lonerReview.reviewerEmployeeId).toBeNull();
    await api()
      .patch(`/talent/reviews/${lonerReview.id}`)
      .set(auth(bossToken))
      .send({ scores: [{ key: 'c1', score: 3 }] })
      .expect(403);

    // حفظ جزئي، ومعيار غير معروف مرفوض، والتسليم يحتاج كل المعايير
    const saved = data<ReviewView>(
      await api()
        .patch(`/talent/reviews/${review.id}`)
        .set(auth(bossToken))
        .send({
          scores: [{ key: 'c1', score: 5, comment: 'ممتاز' }],
          strengths: 'دقيق',
        })
        .expect(200),
    );
    expect(saved.status).toBe('pending');
    expect(saved.scores).toEqual([{ key: 'c1', score: 5, comment: 'ممتاز' }]);
    await api()
      .patch(`/talent/reviews/${review.id}`)
      .set(auth(bossToken))
      .send({ scores: [{ key: 'c9', score: 5 }] })
      .expect(400);
    await api()
      .patch(`/talent/reviews/${review.id}`)
      .set(auth(bossToken))
      .send({ scores: [{ key: 'c2', score: 6 }] })
      .expect(400);
    await api()
      .post(`/talent/reviews/${review.id}/submit`)
      .set(auth(bossToken))
      .send({})
      .expect(400);

    // 5×50 + 4×30 + 3×20 = 430 ÷ 100 = 4.3 ← «جيد جداً»
    const submitted = data<ReviewView>(
      await api()
        .post(`/talent/reviews/${review.id}/submit`)
        .set(auth(bossToken))
        .send({
          scores: [
            { key: 'c2', score: 4 },
            { key: 'c3', score: 3 },
          ],
        })
        .expect(201),
    );
    expect(submitted.status).toBe('submitted');
    expect(Number(submitted.overallScore)).toBe(4.3);
    expect(submitted.rating).toBe('very_good');
    await api()
      .patch(`/talent/reviews/${review.id}`)
      .set(auth(bossToken))
      .send({ strengths: 'بعد التسليم' })
      .expect(409);

    // الموظف يراه الآن ويقرّ مرة واحدة بتعليقه
    const mine = data<ReviewView[]>(
      await api().get('/talent/reviews/me').set(auth(workerToken)).expect(200),
    );
    expect(mine.map((r) => r.id)).toEqual([review.id]);
    const acknowledged = data<ReviewView>(
      await api()
        .post(`/talent/reviews/me/${review.id}/acknowledge`)
        .set(auth(workerToken))
        .send({ comment: 'شكراً' })
        .expect(201),
    );
    expect(acknowledged.status).toBe('acknowledged');
    expect(acknowledged.employeeComment).toBe('شكراً');
    await api()
      .post(`/talent/reviews/me/${review.id}/acknowledge`)
      .set(auth(bossToken))
      .send({})
      .expect(404);

    // مدير التقييمات يملأ تقييم من بلا مدير، والإغلاق يمنع التسليم بعده
    await api()
      .patch(`/talent/reviews/${lonerReview.id}`)
      .set(admin())
      .send({ scores: [{ key: 'c1', score: 2 }] })
      .expect(200);
    const closed = data<CycleView>(
      await api()
        .post(`/talent/review-cycles/${cycle.id}/close`)
        .set(admin())
        .expect(201),
    );
    expect(closed.counts).toEqual({
      total: 3,
      pending: 2,
      submitted: 0,
      acknowledged: 1,
    });
    await api()
      .post(`/talent/reviews/${lonerReview.id}/submit`)
      .set(admin())
      .send({
        scores: [
          { key: 'c2', score: 2 },
          { key: 'c3', score: 2 },
        ],
      })
      .expect(409);
  });

  it('enrolls employees in a course, records outcomes, and cancels with a reason', async () => {
    const first = await hire();
    const second = await hire();
    const leaver = await hire({ status: 'terminated' });
    const firstToken = await loginOf(first);

    await api()
      .post('/talent/courses')
      .set(admin())
      .send({ title: 'مقلوبة', startsOn: '2026-03-10', endsOn: '2026-03-01' })
      .expect(400);
    const course = data<CourseView>(
      await api()
        .post('/talent/courses')
        .set(admin())
        .send({
          title: 'السلامة المهنية',
          provider: 'معهد التدريب',
          mode: 'internal',
          startsOn: '2026-03-01',
          endsOn: '2026-03-03',
          hours: 12,
          cost: 1500,
        })
        .expect(201),
    );
    expect(course.status).toBe('planned');

    await api()
      .post(`/talent/courses/${course.id}/enroll`)
      .set(admin())
      .send({ employeeIds: [leaver.id] })
      .expect(400);
    const enrolled = data<EnrollmentView[]>(
      await api()
        .post(`/talent/courses/${course.id}/enroll`)
        .set(admin())
        .send({ employeeIds: [first.id, second.id] })
        .expect(201),
    );
    expect(enrolled).toHaveLength(2);
    // التكرار لا يضيف صفاً
    expect(
      data<EnrollmentView[]>(
        await api()
          .post(`/talent/courses/${course.id}/enroll`)
          .set(admin())
          .send({ employeeIds: [first.id] })
          .expect(201),
      ),
    ).toHaveLength(2);

    const ofFirst = enrolled.find((e) => e.employeeId === first.id)!;
    const ofSecond = enrolled.find((e) => e.employeeId === second.id)!;
    const result = data<EnrollmentView>(
      await api()
        .patch(`/talent/enrollments/${ofFirst.id}`)
        .set(admin())
        .send({ outcome: 'completed', attendedHours: 12, score: 92.5 })
        .expect(200),
    );
    expect(result.outcome).toBe('completed');
    expect(result.recordedAt).not.toBeNull();
    // سُجّلت نتيجته: لا يُحذف، والمسجَّل فقط يُحذف
    await api()
      .delete(`/talent/enrollments/${ofFirst.id}`)
      .set(admin())
      .expect(409);
    await api()
      .delete(`/talent/enrollments/${ofSecond.id}`)
      .set(admin())
      .expect(200);

    const courses = data<CourseView[]>(
      await api().get('/talent/courses').set(admin()).expect(200),
    );
    expect(courses[0]).toMatchObject({ enrolled: 1, completed: 1 });

    const mine = data<{ outcome: string; course: { title: string } }[]>(
      await api().get('/talent/training/me').set(auth(firstToken)).expect(200),
    );
    expect(mine.map((e) => [e.outcome, e.course.title])).toEqual([
      ['completed', 'السلامة المهنية'],
    ]);

    // الإلغاء بسبب من القائمة، وبعده لا تسجيل ولا تعديل
    await api()
      .post(`/talent/courses/${course.id}/cancel`)
      .set(admin())
      .send({ reason: 'whatever' })
      .expect(400);
    const cancelled = data<CourseView>(
      await api()
        .post(`/talent/courses/${course.id}/cancel`)
        .set(admin())
        .send({ reason: 'low_enrollment' })
        .expect(201),
    );
    expect(cancelled).toMatchObject({
      status: 'cancelled',
      cancelReason: 'low_enrollment',
    });
    await api()
      .post(`/talent/courses/${course.id}/enroll`)
      .set(admin())
      .send({ employeeIds: [second.id] })
      .expect(409);
    await api()
      .patch(`/talent/courses/${course.id}`)
      .set(admin())
      .send({ title: 'بعد الإلغاء' })
      .expect(409);
  });

  it('moves candidates through stages, records reject reasons, and closes a filled opening', async () => {
    const opening = data<OpeningView>(
      await api()
        .post('/talent/openings')
        .set(admin())
        .send({ title: 'محاسب', headcount: 1, employmentType: 'full_time' })
        .expect(201),
    );
    expect(opening.status).toBe('draft');

    // المرشحون للوظيفة المفتوحة فقط
    await api()
      .post(`/talent/openings/${opening.id}/candidates`)
      .set(admin())
      .send({ fullName: 'مرشح مبكر' })
      .expect(409);
    await api()
      .post(`/talent/openings/${opening.id}/status`)
      .set(admin())
      .send({ status: 'open' })
      .expect(201);
    await api()
      .post(`/talent/openings/${opening.id}/status`)
      .set(admin())
      .send({ status: 'draft' })
      .expect(409);

    const add = async (fullName: string) =>
      data<CandidateView>(
        await api()
          .post(`/talent/openings/${opening.id}/candidates`)
          .set(admin())
          .send({
            fullName,
            source: 'referral',
            expectedSalary: 6000,
            rating: 4,
          })
          .expect(201),
      );
    const ahmed = await add('أحمد');
    const sara = await add('سارة');
    const omar = await add('عمر');
    expect(ahmed.stage).toBe('applied');
    expect(ahmed.history.map((h) => h.stage)).toEqual(['applied']);

    // الرفض يحتاج سببه من القائمة
    await api()
      .post(`/talent/candidates/${sara.id}/stage`)
      .set(admin())
      .send({ stage: 'rejected' })
      .expect(400);
    const rejected = data<CandidateView>(
      await api()
        .post(`/talent/candidates/${sara.id}/stage`)
        .set(admin())
        .send({ stage: 'rejected', reason: 'salary_expectation' })
        .expect(201),
    );
    expect(rejected.rejectReason).toBe('salary_expectation');

    const move = (id: string, stage: string, extra = {}) =>
      api()
        .post(`/talent/candidates/${id}/stage`)
        .set(admin())
        .send({ stage, ...extra });
    await move(ahmed.id, 'interview').expect(201);
    await move(ahmed.id, 'offer').expect(201);

    // التعيين بربط الموظف: يكمل العدد ← الوظيفة تُغلق «شُغلت»
    const employee = await hire();
    const hired = data<CandidateView>(
      await move(ahmed.id, 'hired', { employeeId: employee.id }).expect(201),
    );
    expect(hired.hiredEmployeeId).toBe(employee.id);
    expect(hired.history.map((h) => h.stage)).toEqual([
      'applied',
      'interview',
      'offer',
      'hired',
    ]);
    await move(ahmed.id, 'withdrawn').expect(409);

    const [closed] = data<OpeningView[]>(
      await api().get('/talent/openings').set(admin()).expect(200),
    );
    expect(closed).toMatchObject({ status: 'closed', closeReason: 'filled' });
    expect(closed.stages).toMatchObject({ hired: 1, rejected: 1, applied: 1 });

    // بعد الإغلاق: الرفض أو الانسحاب فقط، ولا مرشحين جدد
    await move(omar.id, 'interview').expect(409);
    await move(omar.id, 'withdrawn').expect(201);
    await api()
      .post(`/talent/openings/${opening.id}/candidates`)
      .set(admin())
      .send({ fullName: 'متأخر' })
      .expect(409);

    // الإغلاق اليدوي يحتاج سببه
    const other = data<OpeningView>(
      await api()
        .post('/talent/openings')
        .set(admin())
        .send({ title: 'سائق' })
        .expect(201),
    );
    await api()
      .post(`/talent/openings/${other.id}/status`)
      .set(admin())
      .send({ status: 'closed' })
      .expect(400);
    await api()
      .post(`/talent/openings/${other.id}/status`)
      .set(admin())
      .send({ status: 'closed', closeReason: 'budget' })
      .expect(201);
  });

  it('needs the plan feature, its permissions, and stays inside the user branches', async () => {
    const north = await dataSource
      .getRepository(Branch)
      .save({ tenantId: tenant.tenantId, name: 'الشمال' });
    const south = await dataSource
      .getRepository(Branch)
      .save({ tenantId: tenant.tenantId, name: 'الجنوب' });
    const inNorth = await hire({ branchId: north.id });
    const inSouth = await hire({ branchId: south.id });

    const cycle = data<CycleView>(await newCycle().expect(201));
    await api()
      .post(`/talent/review-cycles/${cycle.id}/open`)
      .set(admin())
      .send({})
      .expect(201);
    const southReview = data<ReviewView[]>(
      await api().get('/talent/reviews').set(admin()).expect(200),
    ).find((r) => r.employeeId === inSouth.id)!;

    // بلا صلاحية: 403، والعرض بلا إدارة لا يكتب
    const nobody = await tenant.tokenWith([PERMS.EMPLOYEE_VIEW.name]);
    await api().get('/talent/review-cycles').set(auth(nobody)).expect(403);
    await api().get('/talent/courses').set(auth(nobody)).expect(403);
    await api().get('/talent/openings').set(auth(nobody)).expect(403);
    // صفحاتي الشخصية لا تحتاج صلاحية
    await api().get('/talent/reviews/me').set(auth(nobody)).expect(200);
    await api().get('/talent/training/me').set(auth(nobody)).expect(200);

    const viewer = await tenant.tokenWith([PERMS.PERFORMANCE_VIEW.name]);
    await newCycle(viewer).expect(403);
    await api()
      .patch(`/talent/reviews/${southReview.id}`)
      .set(auth(viewer))
      .send({ scores: [{ key: 'c1', score: 3 }] })
      .expect(403);

    // مدير الشمال: يرى تقييمات فرعه فقط، ولا يلمس تقييم الجنوب
    const northManager = await tenant.tokenWith(
      [PERMS.PERFORMANCE_VIEW.name, PERMS.PERFORMANCE_MANAGE.name],
      [north.id],
    );
    const seen = data<ReviewView[]>(
      await api().get('/talent/reviews').set(auth(northManager)).expect(200),
    );
    expect(seen.map((r) => r.employeeId)).toEqual([inNorth.id]);
    const counted = data<CycleView[]>(
      await api()
        .get('/talent/review-cycles')
        .set(auth(northManager))
        .expect(200),
    );
    expect(counted[0].counts.total).toBe(1);
    await api()
      .get(`/talent/reviews/${southReview.id}`)
      .set(auth(northManager))
      .expect(404);
    await api()
      .patch(`/talent/reviews/${southReview.id}`)
      .set(auth(northManager))
      .send({ scores: [{ key: 'c1', score: 3 }] })
      .expect(404);

    // التدريب: لا يسجّل موظفاً خارج فرعه
    const trainer = await tenant.tokenWith(
      [PERMS.TRAINING_VIEW.name, PERMS.TRAINING_MANAGE.name],
      [north.id],
    );
    const course = data<CourseView>(
      await api()
        .post('/talent/courses')
        .set(auth(trainer))
        .send({
          title: 'خدمة العملاء',
          startsOn: '2026-04-01',
          endsOn: '2026-04-01',
        })
        .expect(201),
    );
    await api()
      .post(`/talent/courses/${course.id}/enroll`)
      .set(auth(trainer))
      .send({ employeeIds: [inSouth.id] })
      .expect(404);

    // التوظيف: وظيفة الجنوب لا يراها ولا ينشئها مقيّد الشمال
    const recruiter = await tenant.tokenWith(
      [PERMS.RECRUITMENT_VIEW.name, PERMS.RECRUITMENT_MANAGE.name],
      [north.id],
    );
    const southOpening = data<OpeningView>(
      await api()
        .post('/talent/openings')
        .set(admin())
        .send({ title: 'كاشير', branchId: south.id })
        .expect(201),
    );
    await api()
      .post('/talent/openings')
      .set(auth(recruiter))
      .send({ title: 'كاشير', branchId: south.id })
      .expect(403);
    expect(
      data<OpeningView[]>(
        await api().get('/talent/openings').set(auth(recruiter)).expect(200),
      ),
    ).toEqual([]);
    await api()
      .get(`/talent/openings/${southOpening.id}/candidates`)
      .set(auth(recruiter))
      .expect(404);

    // بلا ميزة الباقة: كل المسارات مقفولة حتى للمدير
    const basic = await createTenantFixture(dataSource, {
      features: ['employees_module'],
    });
    await api()
      .get('/talent/review-cycles')
      .set(auth(basic.adminToken))
      .expect(403);
    await api()
      .get('/talent/reviews/me')
      .set(auth(basic.adminToken))
      .expect(403);
  });
});
