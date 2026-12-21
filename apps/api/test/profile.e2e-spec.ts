import type { INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import request from 'supertest';
import { AppModule } from '../src/app.module';
import { configureApp } from '../src/app.setup';
import { ProfileRepository } from '../src/modules/profile/profile.repository';
import { InMemoryProfileRepository } from './support/in-memory-profile.repository';

const USER_ID = '22222222-2222-4222-8222-222222222222';
const OTHER_USER_ID = '33333333-3333-4333-8333-333333333333';

interface TestContext {
  app: INestApplication;
  repository: InMemoryProfileRepository;
}

async function createApp(): Promise<TestContext> {
  const repository = new InMemoryProfileRepository();
  const moduleRef = await Test.createTestingModule({ imports: [AppModule] })
    .overrideProvider(ProfileRepository)
    .useValue(repository)
    .compile();

  const app = moduleRef.createNestApplication();
  configureApp(app);
  await app.init();
  return { app, repository };
}

function validCreatePayload(): Record<string, unknown> {
  return {
    goal: 'fat_loss',
    goalCycleWeeks: 8,
    experienceLevel: 'beginner',
    schedule: { sessionsPerWeek: 3, sessionMinutes: 45 },
    body: { heightCm: 168, weightKg: 62.5 },
    demographics: { birthYear: 1996, sex: 'female' },
    consent: { dataProcessingVersion: 'v1' },
  };
}

describe('健康画像 HTTP 契约 (e2e)', () => {
  let context: TestContext;

  beforeEach(async () => {
    context = await createApp();
  });

  afterEach(async () => {
    await context.app.close();
  });

  it('缺少身份头返回 401 统一错误体', async () => {
    const response = await request(context.app.getHttpServer())
      .post('/api/v1/profiles')
      .send(validCreatePayload());

    expect(response.status).toBe(401);
    expect(response.body.error).toMatchObject({ code: 'UNAUTHENTICATED' });
    expect(response.body.error.requestId).toBe(response.headers['x-request-id']);
  });

  it('创建画像返回 201、Location 与掩码后的画像', async () => {
    const response = await request(context.app.getHttpServer())
      .post('/api/v1/profiles')
      .set('X-User-Id', USER_ID)
      .send(validCreatePayload());

    expect(response.status).toBe(201);
    expect(response.headers['cache-control']).toBe('no-store');
    expect(response.headers.location).toMatch(/^\/api\/v1\/profiles\/[0-9a-f-]{36}$/);
    expect(response.body).toMatchObject({
      userId: USER_ID,
      goal: 'fat_loss',
      goalCycleWeeks: 8,
      version: 1,
      specialCategories: { present: false },
      health: { cardiovascularSymptoms: { present: false, count: 0 } },
    });
    expect(response.body.disclaimer).toContain('不构成医疗诊断');
  });

  it('PRD F-GOAL-03：目标周期必填、可补填、不可清空、非法取值 400', async () => {
    const missing = await request(context.app.getHttpServer())
      .post('/api/v1/profiles')
      .set('X-User-Id', USER_ID)
      .send({ ...validCreatePayload(), goalCycleWeeks: undefined });

    expect(missing.status).toBe(400);
    expect(missing.body.error.details).toEqual(
      expect.arrayContaining([expect.objectContaining({ field: 'goalCycleWeeks' })]),
    );

    const created = await request(context.app.getHttpServer())
      .post('/api/v1/profiles')
      .set('X-User-Id', USER_ID)
      .send({ ...validCreatePayload(), goalCycleWeeks: 4 });

    expect(created.status).toBe(201);
    expect(created.body.goalCycleWeeks).toBe(4);

    const updated = await request(context.app.getHttpServer())
      .patch(`/api/v1/profiles/${created.body.id}`)
      .set('X-User-Id', USER_ID)
      .send({ version: 1, goalCycleWeeks: 12 });

    expect(updated.status).toBe(200);
    expect(updated.body.goalCycleWeeks).toBe(12);

    const invalid = await request(context.app.getHttpServer())
      .patch(`/api/v1/profiles/${created.body.id}`)
      .set('X-User-Id', USER_ID)
      .send({ version: 2, goalCycleWeeks: 7 });

    expect(invalid.status).toBe(400);
    expect(invalid.body.error.code).toBe('VALIDATION_ERROR');
    expect(invalid.body.error.details).toEqual(
      expect.arrayContaining([expect.objectContaining({ field: 'goalCycleWeeks' })]),
    );

    const clearing = await request(context.app.getHttpServer())
      .patch(`/api/v1/profiles/${created.body.id}`)
      .set('X-User-Id', USER_ID)
      .send({ version: 2, goalCycleWeeks: null });

    expect(clearing.status).toBe(400);
    expect(clearing.body.error.details).toEqual(
      expect.arrayContaining([expect.objectContaining({ field: 'goalCycleWeeks' })]),
    );
  });

  it('PRD F-HEALTH-08：医生限制运动触发高危标记，缺说明时 400', async () => {
    const invalid = await request(context.app.getHttpServer())
      .post('/api/v1/profiles')
      .set('X-User-Id', USER_ID)
      .send({
        ...validCreatePayload(),
        health: { doctorRestriction: { restricted: true } },
        consent: { dataProcessingVersion: 'v1', sensitiveProcessingVersion: 'v1' },
      });

    expect(invalid.status).toBe(400);
    expect(invalid.body.error.details).toEqual(
      expect.arrayContaining([expect.objectContaining({ field: 'health.doctorRestriction.note' })]),
    );

    const created = await request(context.app.getHttpServer())
      .post('/api/v1/profiles')
      .set('X-User-Id', USER_ID)
      .send({
        ...validCreatePayload(),
        health: {
          doctorRestriction: { restricted: true, note: '医生要求 6 周内避免负重' },
          surgeryRecencyWeeks: 3,
        },
        consent: { dataProcessingVersion: 'v1', sensitiveProcessingVersion: 'v1' },
      });

    expect(created.status).toBe(201);
    expect(created.body.health.doctorRestriction).toEqual({ present: true });
    expect(created.body.health.surgeryRecencyWeeks).toEqual({ present: true });
    expect(created.body.riskFlags).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          code: 'RISK_MEDICAL_RESTRICTION',
          severity: 'high',
          requiresMedicalClearance: true,
        }),
        expect.objectContaining({
          code: 'RISK_POST_SURGERY',
          severity: 'high',
          sourceFields: ['health.surgeryRecencyWeeks'],
        }),
      ]),
    );
    expect(JSON.stringify(created.body)).not.toContain('医生要求');
  });

  it('PRD F-HEALTH-03：心血管症状触发高危标记，掩码读取后再按同意返回明文', async () => {
    const created = await request(context.app.getHttpServer())
      .post('/api/v1/profiles')
      .set('X-User-Id', USER_ID)
      .send({
        ...validCreatePayload(),
        health: { cardiovascularSymptoms: ['chest_pain', 'exertional_dyspnea'] },
        consent: { dataProcessingVersion: 'v1', sensitiveProcessingVersion: 'v1' },
      });

    expect(created.status).toBe(201);
    expect(created.body.health.cardiovascularSymptoms).toEqual({ present: true, count: 2 });
    expect(JSON.stringify(created.body)).not.toContain('chest_pain');
    expect(created.body.riskFlags).toEqual([
      expect.objectContaining({
        code: 'RISK_CARDIOVASCULAR_HISTORY',
        severity: 'high',
        requiresMedicalClearance: true,
        sourceFields: ['health.cardiovascularSymptoms'],
      }),
    ]);

    const revealed = await request(context.app.getHttpServer())
      .get('/api/v1/profiles/me?includeSensitive=true')
      .set('X-User-Id', USER_ID);

    expect(revealed.status).toBe(200);
    expect(revealed.body.health.cardiovascularSymptoms).toEqual([
      'chest_pain',
      'exertional_dyspnea',
    ]);
  });

  it('PRD F-HEALTH-03：无敏感数据同意时提交心血管症状被拒绝，且不落库', async () => {
    const response = await request(context.app.getHttpServer())
      .post('/api/v1/profiles')
      .set('X-User-Id', USER_ID)
      .send({
        ...validCreatePayload(),
        health: { cardiovascularSymptoms: ['palpitations'] },
      });

    expect(response.status).toBe(400);
    expect(response.body.error.code).toBe('CONSENT_REQUIRED');
    expect(context.repository.profiles.size).toBe(0);
  });

  it('无经验且周频次偏高时返回风险标记', async () => {
    const response = await request(context.app.getHttpServer())
      .post('/api/v1/profiles')
      .set('X-User-Id', USER_ID)
      .send({
        ...validCreatePayload(),
        experienceLevel: 'none',
        schedule: { sessionsPerWeek: 6, sessionMinutes: 45 },
      });

    expect(response.status).toBe(201);
    expect(response.body.riskFlags).toEqual([
      expect.objectContaining({
        code: 'RISK_HIGH_FREQUENCY_LOW_EXPERIENCE',
        requiresMedicalClearance: false,
      }),
    ]);
  });

  it('请求体校验失败返回 400 与字段级明细（含未知字段）', async () => {
    const response = await request(context.app.getHttpServer())
      .post('/api/v1/profiles')
      .set('X-User-Id', USER_ID)
      .send({
        ...validCreatePayload(),
        body: { heightCm: 999, weightKg: 62.5 },
        unexpected: true,
      });

    expect(response.status).toBe(400);
    expect(response.body.error.code).toBe('VALIDATION_ERROR');
    const fields = (response.body.error.details as Array<{ field: string }>).map(
      (detail) => detail.field,
    );
    expect(fields).toEqual(expect.arrayContaining(['body.heightCm', 'unexpected']));
  });

  it('提交 S3 数据但无敏感数据同意时返回 400 CONSENT_REQUIRED', async () => {
    const response = await request(context.app.getHttpServer())
      .post('/api/v1/profiles')
      .set('X-User-Id', USER_ID)
      .send({
        ...validCreatePayload(),
        health: { conditions: [{ code: 'hypertension', status: 'active' }] },
      });

    expect(response.status).toBe(400);
    expect(response.body.error.code).toBe('CONSENT_REQUIRED');
    expect(response.body.error.details[0].field).toBe('consent.sensitiveProcessingVersion');
  });

  it('读取本人画像：默认掩码，未同意时拒绝明文，同意后可读明文并留审计', async () => {
    const created = await request(context.app.getHttpServer())
      .post('/api/v1/profiles')
      .set('X-User-Id', USER_ID)
      .send({
        ...validCreatePayload(),
        health: {
          conditions: [{ code: 'hypertension', status: 'active', sinceYear: 2020 }],
        },
        consent: { dataProcessingVersion: 'v1', sensitiveProcessingVersion: 'v1' },
      });
    expect(created.status).toBe(201);

    const masked = await request(context.app.getHttpServer())
      .get('/api/v1/profiles/me')
      .set('X-User-Id', USER_ID);
    expect(masked.status).toBe(200);
    expect(masked.body.health.conditions).toEqual({ present: true, count: 1 });
    expect(JSON.stringify(masked.body)).not.toContain('hypertension');

    const revealed = await request(context.app.getHttpServer())
      .get('/api/v1/profiles/me?includeSensitive=true')
      .set('X-User-Id', USER_ID);
    expect(revealed.status).toBe(200);
    expect(revealed.body.health.conditions).toEqual([
      { code: 'hypertension', status: 'active', sinceYear: 2020, note: null },
    ]);
    const reads = context.repository.accessLog.filter(
      (entry) => entry.action === 'profile.read_sensitive',
    );
    expect(reads).toHaveLength(1);
    expect(reads[0]?.changedFields).toEqual([]);
  });

  it('未同意敏感数据处理时 includeSensitive 返回 403', async () => {
    await request(context.app.getHttpServer())
      .post('/api/v1/profiles')
      .set('X-User-Id', USER_ID)
      .send(validCreatePayload());

    const response = await request(context.app.getHttpServer())
      .get('/api/v1/profiles/me?includeSensitive=true')
      .set('X-User-Id', USER_ID);

    expect(response.status).toBe(403);
    expect(response.body.error.code).toBe('SENSITIVE_CONSENT_REQUIRED');
  });

  it('更新采用乐观锁，冲突返回 409 与最新版本', async () => {
    const created = await request(context.app.getHttpServer())
      .post('/api/v1/profiles')
      .set('X-User-Id', USER_ID)
      .send(validCreatePayload());
    const profileId = created.body.id as string;

    const first = await request(context.app.getHttpServer())
      .patch(`/api/v1/profiles/${profileId}`)
      .set('X-User-Id', USER_ID)
      .send({ version: 1, schedule: { sessionsPerWeek: 4, sessionMinutes: 50 } });
    expect(first.status).toBe(200);
    expect(first.body.version).toBe(2);
    expect(first.body.schedule).toEqual({ sessionsPerWeek: 4, sessionMinutes: 50 });

    const conflict = await request(context.app.getHttpServer())
      .patch(`/api/v1/profiles/${profileId}`)
      .set('X-User-Id', USER_ID)
      .send({ version: 1, goal: 'endurance' });

    expect(conflict.status).toBe(409);
    expect(conflict.body.error).toMatchObject({
      code: 'VERSION_CONFLICT',
      details: [{ field: 'version', currentVersion: 2 }],
    });
  });

  it('读取他人画像返回 404，不泄露是否存在', async () => {
    const created = await request(context.app.getHttpServer())
      .post('/api/v1/profiles')
      .set('X-User-Id', USER_ID)
      .send(validCreatePayload());

    const response = await request(context.app.getHttpServer())
      .get(`/api/v1/profiles/${created.body.id}`)
      .set('X-User-Id', OTHER_USER_ID);

    expect(response.status).toBe(404);
    expect(response.body.error.code).toBe('PROFILE_NOT_FOUND');
  });

  it('未建档用户读取 me 返回 404；非法 UUID 返回 400', async () => {
    const me = await request(context.app.getHttpServer())
      .get('/api/v1/profiles/me')
      .set('X-User-Id', OTHER_USER_ID);
    expect(me.status).toBe(404);

    const invalid = await request(context.app.getHttpServer())
      .get('/api/v1/profiles/not-a-uuid')
      .set('X-User-Id', USER_ID);
    expect(invalid.status).toBe(400);
    expect(invalid.body.error.details[0].field).toBe('profileId');
  });

  it('透传调用方 X-Request-Id，未注册路由返回统一 404 错误体', async () => {
    const response = await request(context.app.getHttpServer())
      .get('/api/v1/unknown')
      .set('X-User-Id', USER_ID)
      .set('X-Request-Id', 'trace-abc_123');

    expect(response.status).toBe(404);
    expect(response.headers['x-request-id']).toBe('trace-abc_123');
    expect(response.body.error).toMatchObject({
      code: 'NOT_FOUND',
      requestId: 'trace-abc_123',
    });
  });

  it('F-11 删除画像：返回删除回执，重复删除幂等且不创建新回执', async () => {
    const created = await request(context.app.getHttpServer())
      .post('/api/v1/profiles')
      .set('X-User-Id', USER_ID)
      .send(validCreatePayload());
    expect(created.status).toBe(201);

    const erased = await request(context.app.getHttpServer())
      .delete('/api/v1/profiles/me')
      .set('X-User-Id', USER_ID)
      .set('X-Request-Id', 'trace-erase-001');
    expect(erased.status).toBe(200);
    expect(erased.headers['cache-control']).toBe('no-store');
    expect(erased.body).toMatchObject({
      erased: true,
      alreadyErased: false,
      deleted: { profiles: 1 },
    });
    expect(erased.body.receiptId).toMatch(/^[0-9a-f-]{36}$/);
    expect(erased.body.scope).toEqual(
      expect.arrayContaining(['profile', 'plans', 'workout_sessions', 'workout_safety_events']),
    );
    expect(erased.body.completedAt).toBeTruthy();

    const me = await request(context.app.getHttpServer())
      .get('/api/v1/profiles/me')
      .set('X-User-Id', USER_ID);
    expect(me.status).toBe(404);
    expect(me.body.error.code).toBe('PROFILE_NOT_FOUND');
    expect(context.repository.profiles.size).toBe(0);

    const replay = await request(context.app.getHttpServer())
      .delete('/api/v1/profiles/me')
      .set('X-User-Id', USER_ID);
    expect(replay.status).toBe(200);
    expect(replay.body).toMatchObject({
      erased: false,
      alreadyErased: true,
      receiptId: erased.body.receiptId,
    });
    expect(context.repository.erasures.size).toBe(1);
  });

  it('F-11 删除画像：未建档用户 DELETE 幂等成功，且不影响他人画像', async () => {
    const untouched = await request(context.app.getHttpServer())
      .post('/api/v1/profiles')
      .set('X-User-Id', OTHER_USER_ID)
      .send(validCreatePayload());
    expect(untouched.status).toBe(201);

    const first = await request(context.app.getHttpServer())
      .delete('/api/v1/profiles/me')
      .set('X-User-Id', USER_ID);
    expect(first.status).toBe(200);
    expect(first.body).toMatchObject({ erased: false, alreadyErased: true, receiptId: null });

    const otherMe = await request(context.app.getHttpServer())
      .get('/api/v1/profiles/me')
      .set('X-User-Id', OTHER_USER_ID);
    expect(otherMe.status).toBe(200);
    expect(otherMe.body.id).toBe(untouched.body.id);

    const anonymous = await request(context.app.getHttpServer()).delete('/api/v1/profiles/me');
    expect(anonymous.status).toBe(401);
  });
});
