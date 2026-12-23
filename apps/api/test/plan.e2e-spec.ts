import type { INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import request from 'supertest';
import { AppModule } from '../src/app.module';
import { configureApp } from '../src/app.setup';
import { ApiError } from '../src/common/errors/api-error';
import { PlanRepository } from '../src/modules/plan/plan.repository';
import { RulesetService } from '../src/modules/plan/rules/ruleset.service';
import { ProfileRepository } from '../src/modules/profile/profile.repository';
import type { Profile } from '../src/modules/profile/domain/profile.types';
import { InMemoryPlanRepository } from './support/in-memory-plan.repository';
import { InMemoryProfileRepository } from './support/in-memory-profile.repository';

const USER_ID = '22222222-2222-4222-8222-222222222222';
const OTHER_USER_ID = '33333333-3333-4333-8333-333333333333';

/** 模拟敏感数据不可读（解密失败）的仓储：读取画像即抛错 */
class UnreadableProfileRepository extends InMemoryProfileRepository {
  failReads = false;

  override async findByUserId(userId: string): Promise<Profile | null> {
    if (this.failReads) {
      throw new Error('敏感数据解密失败（密钥不匹配或数据被篡改）');
    }
    return super.findByUserId(userId);
  }
}

interface TestContext {
  app: INestApplication;
  profiles: InMemoryProfileRepository;
  plans: InMemoryPlanRepository;
}

async function createApp(
  overrideRuleset = false,
  profileRepository?: InMemoryProfileRepository,
): Promise<TestContext> {
  const profiles = profileRepository ?? new InMemoryProfileRepository();
  const plans = new InMemoryPlanRepository();
  let builder = Test.createTestingModule({ imports: [AppModule] })
    .overrideProvider(ProfileRepository)
    .useValue(profiles)
    .overrideProvider(PlanRepository)
    .useValue(plans);

  if (overrideRuleset) {
    builder = builder.overrideProvider(RulesetService).useValue({
      assertReady: () => {
        throw ApiError.planGenerationUnavailable();
      },
      isReady: () => false,
    });
  }

  const moduleRef = await builder.compile();
  const app = moduleRef.createNestApplication();
  configureApp(app);
  await app.init();
  return { app, profiles, plans };
}

function profilePayload(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    goal: 'fat_loss',
    goalCycleWeeks: 8,
    experienceLevel: 'beginner',
    schedule: { sessionsPerWeek: 3, sessionMinutes: 45 },
    body: { heightCm: 168, weightKg: 62.5 },
    demographics: { birthYear: 1994, sex: 'female' },
    consent: { dataProcessingVersion: 'v1' },
    ...overrides,
  };
}

async function createProfile(
  context: TestContext,
  overrides: Record<string, unknown> = {},
): Promise<Record<string, unknown>> {
  const response = await request(context.app.getHttpServer())
    .post('/api/v1/profiles')
    .set('X-User-Id', USER_ID)
    .send(profilePayload(overrides));
  expect(response.status).toBe(201);
  return response.body as Record<string, unknown>;
}

async function generatePlan(
  context: TestContext,
  profileVersion: number,
  headers: Record<string, string> = {},
): Promise<request.Response> {
  return request(context.app.getHttpServer())
    .post('/api/v1/plans')
    .set('X-User-Id', USER_ID)
    .set(headers)
    .send({ profileVersion });
}

describe('训练计划 HTTP 契约 (e2e)', () => {
  let context: TestContext;

  beforeEach(async () => {
    context = await createApp();
  });

  afterEach(async () => {
    await context.app.close();
  });

  it('生成周期化计划：rulesetVersion、周/天/动作完整，免责声明与 1–3 条依据', async () => {
    const profile = await createProfile(context);
    const response = await generatePlan(context, profile.version as number);

    expect(response.status).toBe(201);
    expect(response.headers['cache-control']).toBe('no-store');
    expect(response.body).toMatchObject({
      profileId: profile.id,
      profileVersion: 1,
      status: 'active',
      generator: 'rule_baseline',
      goal: 'fat_loss',
      goalCycleWeeks: 8,
      rulesetVersion: 'rules-v1',
      version: 1,
    });
    expect(response.body.generationMeta).toMatchObject({
      rulesetVersion: 'rules-v1',
      promptVersion: 'prompt-v1',
      generator: 'rule_baseline',
    });
    expect(response.body.weeks).toHaveLength(8);
    expect(response.body.weeks[0]).toMatchObject({
      weekIndex: 1,
      phase: 'adaptation',
    });
    expect(response.body.weeks[3]).toMatchObject({ weekIndex: 4, phase: 'deload' });
    expect(response.body.explanations.length).toBeGreaterThanOrEqual(1);
    expect(response.body.explanations.length).toBeLessThanOrEqual(3);
    expect(response.body.explanations).toEqual(
      expect.arrayContaining([expect.objectContaining({ code: 'STANDARD_SAFETY_TEMPLATE' })]),
    );
    expect(response.body.disclaimer).toContain('不构成医疗诊断');

    const session = response.body.weeks[0].sessions[0];
    expect(session.sessionType).toBe('training');
    expect(session.durationMinutes).toBe(45);
    expect(session.blocks.map((block: { type: string }) => block.type)).toEqual([
      'warmup',
      'main',
      'cooldown',
    ]);
    expect(session.blocks[1].exercises.length).toBeGreaterThanOrEqual(5);
    for (const exercise of session.blocks[1].exercises) {
      expect(exercise.sets).toBeGreaterThanOrEqual(1);
      expect(exercise.alternatives.length).toBeGreaterThanOrEqual(1);
      expect(exercise.intensity.max).toBeLessThanOrEqual(7);
      expect(exercise.contraindicationFlags).toEqual(expect.any(Array));
    }
  });

  it('心血管症状：强制医疗许可等级、RPE≤4，禁止 HIIT/冲刺，依据含就医提示', async () => {
    const profile = await createProfile(context, {
      experienceLevel: 'intermediate',
      schedule: { sessionsPerWeek: 5, sessionMinutes: 60 },
      demographics: { birthYear: 1966, sex: 'male' },
      health: { cardiovascularSymptoms: ['chest_pain', 'exertional_dyspnea'] },
      consent: { dataProcessingVersion: 'v1', sensitiveProcessingVersion: 'v1' },
    });

    const response = await generatePlan(context, profile.version as number);
    expect(response.status).toBe(201);
    expect(response.body.restrictionLevel).toBe('medical_clearance_required');
    expect(response.body.restrictions).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ code: 'RISK_CARDIOVASCULAR_HISTORY', maxRpe: 4 }),
      ]),
    );
    expect(
      response.body.explanations.map((item: { text: string }) => item.text).join(''),
    ).toContain('建议咨询医生');

    for (const week of response.body.weeks) {
      expect(
        week.sessions.filter((item: { sessionType: string }) => item.sessionType === 'training')
          .length,
      ).toBeLessThanOrEqual(4);
      for (const session of week.sessions) {
        expect(session.durationMinutes).toBeLessThanOrEqual(45);
        for (const block of session.blocks) {
          for (const exercise of block.exercises ?? []) {
            expect(exercise.intensity.max).toBeLessThanOrEqual(4);
            expect(exercise.pattern).not.toBe('hiit');
            expect(exercise.contraindicationFlags).not.toEqual(expect.arrayContaining(['hiit']));
            expect(exercise.contraindicationFlags).not.toEqual(expect.arrayContaining(['sprint']));
          }
        }
      }
    }
  });

  it('孕期：禁止仰卧/跳跃/腹部受压，RPE≤4，仍可生成低强度计划', async () => {
    const profile = await createProfile(context, {
      demographics: { birthYear: 1992, sex: 'female' },
      health: { reproductive: { pregnancyStatus: 'pregnant' } },
      consent: { dataProcessingVersion: 'v1', sensitiveProcessingVersion: 'v1' },
    });

    const response = await generatePlan(context, profile.version as number);
    expect(response.status).toBe(201);
    expect(response.body.restrictionLevel).toBe('medical_clearance_required');

    const flags = response.body.weeks.flatMap(
      (week: {
        sessions: Array<{
          blocks: Array<{ exercises?: Array<{ contraindicationFlags: string[] }> }>;
        }>;
      }) =>
        week.sessions.flatMap((session) =>
          session.blocks.flatMap((block) =>
            (block.exercises ?? []).flatMap((exercise) => exercise.contraindicationFlags),
          ),
        ),
    );
    expect(flags).not.toEqual(expect.arrayContaining(['supine']));
    expect(flags).not.toEqual(expect.arrayContaining(['jump']));
    expect(flags).not.toEqual(expect.arrayContaining(['abdominal_pressure']));
  });

  it('膝伤：避开深蹲/冲击模式，动作含替代与疼痛即停提示', async () => {
    const profile = await createProfile(context, {
      health: {
        injuries: [{ area: 'knee', code: 'meniscus_tear', status: 'recovering' }],
      },
      consent: { dataProcessingVersion: 'v1', sensitiveProcessingVersion: 'v1' },
    });

    const response = await generatePlan(context, profile.version as number);
    expect(response.status).toBe(201);
    expect(response.body.restrictions).toEqual(
      expect.arrayContaining([expect.objectContaining({ code: 'RISK_MUSCULOSKELETAL_INJURY' })]),
    );
    for (const week of response.body.weeks) {
      for (const session of week.sessions) {
        for (const block of session.blocks) {
          for (const exercise of block.exercises ?? []) {
            expect(exercise.pattern).not.toBe('squat');
            expect(exercise.contraindicationFlags).not.toEqual(expect.arrayContaining(['jump']));
            expect(exercise.contraindicationFlags).not.toEqual(
              expect.arrayContaining(['impact_run']),
            );
            expect(exercise.alternatives.length).toBeGreaterThanOrEqual(1);
            expect(exercise.notes).toContain('疼痛');
          }
        }
      }
    }
  });

  it('S4 特殊类别：强制规则基线、仅低强度，且不泄露 S4 明文', async () => {
    const profile = await createProfile(context, {
      specialCategories: { mentalHealthCodes: ['anxiety'] },
      consent: { dataProcessingVersion: 'v1', sensitiveProcessingVersion: 'v1' },
    });

    const response = await generatePlan(context, profile.version as number);
    expect(response.status).toBe(201);
    expect(response.body.generator).toBe('rule_baseline');
    expect(response.body.restrictionLevel).toBe('medical_clearance_required');
    expect(JSON.stringify(response.body)).not.toContain('anxiety');
    for (const week of response.body.weeks) {
      expect(week.sessions.length).toBeLessThanOrEqual(3);
      for (const session of week.sessions) {
        expect(session.durationMinutes).toBeLessThanOrEqual(30);
        for (const block of session.blocks) {
          for (const exercise of block.exercises ?? []) {
            if (exercise.intensity.type === 'rpe') {
              expect(exercise.intensity.max).toBeLessThanOrEqual(4);
            } else {
              expect(exercise.intensity.max).toBeLessThanOrEqual(60);
            }
          }
        }
      }
    }
  });

  it('风险元数据过期（>24h）：服务端自动重算并继续生成计划，不要求手动 PATCH', async () => {
    const profile = await createProfile(context);
    const stored = context.profiles.profiles.get(profile.id as string);
    if (!stored) throw new Error('profile not stored');
    stored.riskEvaluatedAt = new Date(Date.now() - 25 * 3_600_000).toISOString();
    stored.updatedAt = new Date(Date.now() - 26 * 3_600_000).toISOString();

    const response = await generatePlan(context, profile.version as number);
    expect(response.status).toBe(201);

    const refreshed = context.profiles.profiles.get(profile.id as string);
    if (!refreshed) throw new Error('profile not stored');
    const evaluatedAt = Date.parse(refreshed.riskEvaluatedAt ?? '');
    expect(Number.isFinite(evaluatedAt)).toBe(true);
    expect(Date.now() - evaluatedAt).toBeLessThan(60_000);
    expect(refreshed.riskRulesetVersion).toBe('risk-rules-v1');
    expect(refreshed.riskDigest).toMatch(/^[0-9a-f]{64}$/);
    // 自动重算不是画像变更：version 不递增，既有计划不因此变为 PROFILE_CHANGED
    expect(refreshed.version).toBe(profile.version);

    const events = context.profiles.riskEvents.get(profile.id as string) ?? [];
    expect(events.at(-1)?.source).toBe('auto_reevaluation');
  });

  it('风险重算失败（敏感数据不可读）：503 fail-closed，不生成计划', async () => {
    const profiles = new UnreadableProfileRepository();
    const isolated = await createApp(false, profiles);
    try {
      const profile = await createProfile(isolated);
      profiles.failReads = true;

      const response = await generatePlan(isolated, profile.version as number);
      expect(response.status).toBe(503);
      expect(response.body.error.code).toBe('PLAN_GENERATION_UNAVAILABLE');
      expect(isolated.plans.plans.size).toBe(0);
    } finally {
      await isolated.app.close();
    }
  });

  it('画像版本已变化时仍按 PROFILE_CHANGED 拒绝，不被自动重算掩盖', async () => {
    const profile = await createProfile(context);
    const updated = await request(context.app.getHttpServer())
      .patch(`/api/v1/profiles/${profile.id}`)
      .set('X-User-Id', USER_ID)
      .send({ version: 1, schedule: { sessionsPerWeek: 4, sessionMinutes: 50 } });
    expect(updated.status).toBe(200);

    // 再让风险元数据过期：即便可自动重算，客户端持有的旧版本也必须被拒绝
    const stored = context.profiles.profiles.get(profile.id as string);
    if (!stored) throw new Error('profile not stored');
    stored.riskEvaluatedAt = new Date(Date.now() - 25 * 3_600_000).toISOString();
    stored.updatedAt = new Date(Date.now() - 26 * 3_600_000).toISOString();

    const response = await generatePlan(context, profile.version as number);
    expect(response.status).toBe(409);
    expect(response.body.error.code).toBe('PROFILE_CHANGED');
    expect(context.plans.plans.size).toBe(0);
  });

  it('自动重算结果变化：计划按新风险结果生成，startAllowed=false', async () => {
    const profile = await createProfile(context, {
      consent: { dataProcessingVersion: 'v1', sensitiveProcessingVersion: 'v1' },
    });
    const first = await generatePlan(context, profile.version as number);
    expect(first.status).toBe(201);
    expect(first.body.startAllowed).toBe(true);

    // 模拟上游数据漂移：画像健康数据变化但版本未推进、旧风险标记为空且元数据过期
    const stored = context.profiles.profiles.get(profile.id as string);
    if (!stored) throw new Error('profile not stored');
    stored.health = {
      ...stored.health,
      conditions: [{ code: 'hypertension', status: 'active', sinceYear: null, note: null }],
    };
    stored.riskFlags = [];
    stored.riskEvaluatedAt = new Date(Date.now() - 25 * 3_600_000).toISOString();
    stored.updatedAt = new Date(Date.now() - 26 * 3_600_000).toISOString();

    const second = await generatePlan(context, profile.version as number);
    expect(second.status).toBe(201);
    expect(second.body.id).not.toBe(first.body.id);
    expect(second.body.restrictionLevel).toBe('medical_clearance_required');
    expect(second.body.startAllowed).toBe(false);
    expect(second.body.startBlockReasons).toEqual(['MEDICAL_CLEARANCE_REQUIRED']);

    const refreshed = context.profiles.profiles.get(profile.id as string);
    expect((refreshed?.riskFlags ?? []).map((flag) => flag.code)).toContain(
      'RISK_CARDIOVASCULAR_HISTORY',
    );
  });

  it('风险自动重算后同键重试：生成新计划，不回放重算前的旧计划（B-07）', async () => {
    const profile = await createProfile(context);
    const first = await generatePlan(context, profile.version as number, {
      'Idempotency-Key': 'idem-recompute-0001',
    });
    expect(first.status).toBe(201);
    expect(first.body.generationMeta.riskSnapshotDigest).toMatch(/^[0-9a-f]{64}$/);
    expect(first.body.generationMeta.riskSnapshot).toMatchObject({
      riskRulesetVersion: 'risk-rules-v1',
      riskDigest: profile.riskDigest,
    });
    expect(first.body.generationMeta.restrictionSnapshot).toMatchObject({
      restrictionLevel: first.body.restrictionLevel,
    });

    const stored = context.profiles.profiles.get(profile.id as string);
    if (!stored) throw new Error('profile not stored');
    stored.riskEvaluatedAt = new Date(Date.now() - 25 * 3_600_000).toISOString();
    stored.updatedAt = new Date(Date.now() - 26 * 3_600_000).toISOString();

    const second = await generatePlan(context, profile.version as number, {
      'Idempotency-Key': 'idem-recompute-0001',
    });
    expect(second.status).toBe(201);
    expect(second.body.id).not.toBe(first.body.id);
    expect(second.body.generationMeta.riskSnapshotDigest).not.toBe(
      first.body.generationMeta.riskSnapshotDigest,
    );

    const events = context.profiles.riskEvents.get(profile.id as string) ?? [];
    expect(events.at(-1)).toMatchObject({
      source: 'auto_reevaluation',
      triggerSource: 'plan_generation',
      triggerReason: 'RISK_EVALUATED_AT_EXPIRED',
      previousRiskDigest: profile.riskDigest,
    });

    // 元数据已新鲜：同键重试回到幂等回放，返回重算后生成的计划
    const third = await generatePlan(context, profile.version as number, {
      'Idempotency-Key': 'idem-recompute-0001',
    });
    expect(third.status).toBe(200);
    expect(third.body.id).toBe(second.body.id);
  });

  it('同输入复用绑定风险快照：自动重算后不复用旧计划（B-07）', async () => {
    const profile = await createProfile(context);
    const first = await generatePlan(context, profile.version as number);
    expect(first.status).toBe(201);

    const stored = context.profiles.profiles.get(profile.id as string);
    if (!stored) throw new Error('profile not stored');
    stored.riskEvaluatedAt = new Date(Date.now() - 25 * 3_600_000).toISOString();
    stored.updatedAt = new Date(Date.now() - 26 * 3_600_000).toISOString();

    const second = await generatePlan(context, profile.version as number);
    expect(second.status).toBe(201);
    expect(second.body.id).not.toBe(first.body.id);
    expect(second.body.generationMeta.riskSnapshotDigest).not.toBe(
      first.body.generationMeta.riskSnapshotDigest,
    );
  });

  it('并发唯一索引冲突按幂等回放返回，不误报 GENERATION_IN_PROGRESS（B-07）', async () => {
    const profile = await createProfile(context);
    const winner = await generatePlan(context, profile.version as number, {
      'Idempotency-Key': 'idem-conflict-0001',
    });
    expect(winner.status).toBe(201);

    const storedWinner = context.plans.plans.get(winner.body.id as string);
    if (!storedWinner) throw new Error('plan not stored');
    context.plans.conflictPlan = storedWinner;
    context.plans.disableReuse = true;

    const replay = await generatePlan(context, profile.version as number, {
      'Idempotency-Key': 'idem-conflict-0002',
    });
    expect(replay.status).toBe(200);
    expect(replay.body.id).toBe(winner.body.id);
  });

  it('客户端传入健康字段返回 400（FC-25），不信任端侧健康数据', async () => {
    const profile = await createProfile(context);
    const response = await request(context.app.getHttpServer())
      .post('/api/v1/plans')
      .set('X-User-Id', USER_ID)
      .send({ profileVersion: profile.version, riskFlags: [], health: {} });

    expect(response.status).toBe(400);
    expect(response.body.error.code).toBe('VALIDATION_ERROR');
  });

  it('profileVersion 与当前画像不一致返回 409 PROFILE_CHANGED', async () => {
    await createProfile(context);
    const response = await generatePlan(context, 99);
    expect(response.status).toBe(409);
    expect(response.body.error.code).toBe('PROFILE_CHANGED');
  });

  it('幂等键：同键同画像版本返回同一计划（200）；画像版本变化后同键 409', async () => {
    const profile = await createProfile(context);
    const first = await generatePlan(context, profile.version as number, {
      'Idempotency-Key': 'idem-key-0001',
    });
    expect(first.status).toBe(201);

    const second = await generatePlan(context, profile.version as number, {
      'Idempotency-Key': 'idem-key-0001',
    });
    expect(second.status).toBe(200);
    expect(second.body.id).toBe(first.body.id);

    const updated = await request(context.app.getHttpServer())
      .patch(`/api/v1/profiles/${profile.id}`)
      .set('X-User-Id', USER_ID)
      .send({ version: 1, schedule: { sessionsPerWeek: 4, sessionMinutes: 50 } });
    expect(updated.status).toBe(200);

    const conflict = await generatePlan(context, 2, { 'Idempotency-Key': 'idem-key-0001' });
    expect(conflict.status).toBe(409);
    expect(conflict.body.error.code).toBe('PROFILE_CHANGED');

    const stale = await request(context.app.getHttpServer())
      .get('/api/v1/plans/current')
      .set('X-User-Id', USER_ID);
    expect(stale.status).toBe(200);
    expect(stale.body.executable).toBe(false);
    expect(stale.body.staleNotice).toContain('重新生成');
  });

  it('新鲜画像连续生成两次不写自动重算审计（SEC-76）', async () => {
    const profile = await createProfile(context);
    const before = context.profiles.riskEvents.get(profile.id as string) ?? [];
    const first = await generatePlan(context, profile.version as number);
    expect(first.status).toBe(201);

    const second = await generatePlan(context, profile.version as number);
    expect(second.status).toBe(200);
    expect(second.body.id).toBe(first.body.id);

    const events = context.profiles.riskEvents.get(profile.id as string) ?? [];
    expect(events.filter((event) => event.source === 'auto_reevaluation')).toHaveLength(0);
    expect(events).toHaveLength(before.length);
  });

  it('幂等命中只回放 active 计划：superseded 计划按新请求生成（N-15）', async () => {
    const profile = await createProfile(context);
    const first = await generatePlan(context, profile.version as number, {
      'Idempotency-Key': 'idem-superseded-0001',
    });
    expect(first.status).toBe(201);

    const stored = context.plans.plans.get(first.body.id as string);
    if (!stored) throw new Error('plan not stored');
    stored.status = 'superseded';

    const second = await generatePlan(context, profile.version as number, {
      'Idempotency-Key': 'idem-superseded-0001',
    });
    expect(second.status).toBe(201);
    expect(second.body.id).not.toBe(first.body.id);
    expect(second.body.status).toBe('active');
  });

  it('同输入 30 分钟内复用已有计划，避免重复生成', async () => {
    const profile = await createProfile(context);
    const first = await generatePlan(context, profile.version as number);
    const second = await generatePlan(context, profile.version as number);

    expect(second.status).toBe(200);
    expect(second.body.id).toBe(first.body.id);
    expect(context.plans.plans.size).toBe(1);
  });

  it('GET current 与 GET {id} 按 owner 返回；他人访问统一 404', async () => {
    const profile = await createProfile(context);
    const generated = await generatePlan(context, profile.version as number);

    const current = await request(context.app.getHttpServer())
      .get('/api/v1/plans/current')
      .set('X-User-Id', USER_ID);
    expect(current.status).toBe(200);
    expect(current.body.id).toBe(generated.body.id);
    expect(current.body.executable).toBe(true);

    const byId = await request(context.app.getHttpServer())
      .get(`/api/v1/plans/${generated.body.id}`)
      .set('X-User-Id', USER_ID);
    expect(byId.status).toBe(200);

    const other = await request(context.app.getHttpServer())
      .get(`/api/v1/plans/${generated.body.id}`)
      .set('X-User-Id', OTHER_USER_ID);
    expect(other.status).toBe(404);

    const missing = await request(context.app.getHttpServer())
      .get('/api/v1/plans/current')
      .set('X-User-Id', OTHER_USER_ID);
    expect(missing.status).toBe(404);
  });

  it('重新生成将旧计划置为 superseded，版本递增', async () => {
    const profile = await createProfile(context);
    const first = await generatePlan(context, profile.version as number);
    const updated = await request(context.app.getHttpServer())
      .patch(`/api/v1/profiles/${profile.id}`)
      .set('X-User-Id', USER_ID)
      .send({ version: 1, goal: 'muscle_gain' });
    expect(updated.status).toBe(200);

    const second = await generatePlan(context, 2);
    expect(second.status).toBe(201);
    expect(second.body.id).not.toBe(first.body.id);
    expect(context.plans.plans.get(first.body.id)?.status).toBe('superseded');
    expect(context.plans.plans.get(second.body.id)?.status).toBe('active');
  });

  it('高危画像：startAllowed=false 且 executable=true 也不得放行（R-PLAN-002）', async () => {
    const profile = await createProfile(context, {
      health: {
        vitals: { systolicBp: 150, diastolicBp: 95 },
        cardiovascularSymptoms: ['chest_pain'],
      },
      consent: { dataProcessingVersion: 'v1', sensitiveProcessingVersion: 'v1' },
    });

    const response = await generatePlan(context, profile.version as number);
    expect(response.status).toBe(201);
    expect(response.body.restrictionLevel).toBe('medical_clearance_required');
    expect(response.body.executable).toBe(true);
    expect(response.body.startAllowed).toBe(false);
    expect(response.body.startBlockReasons).toEqual(['MEDICAL_CLEARANCE_REQUIRED']);

    const current = await request(context.app.getHttpServer())
      .get('/api/v1/plans/current')
      .set('X-User-Id', USER_ID);
    expect(current.status).toBe(200);
    expect(current.body.startAllowed).toBe(false);
    expect(current.body.startBlockReasons).toEqual(['MEDICAL_CLEARANCE_REQUIRED']);

    const byId = await request(context.app.getHttpServer())
      .get(`/api/v1/plans/${response.body.id}`)
      .set('X-User-Id', USER_ID);
    expect(byId.status).toBe(200);
    expect(byId.body.startAllowed).toBe(false);
    expect(byId.body.startBlockReasons).toEqual(['MEDICAL_CLEARANCE_REQUIRED']);
  });

  it('正常画像：startAllowed=true，限制为空数组（caution 不阻断开始）', async () => {
    const profile = await createProfile(context);
    const response = await generatePlan(context, profile.version as number);

    expect(response.status).toBe(201);
    expect(response.body.executable).toBe(true);
    expect(response.body.startAllowed).toBe(true);
    expect(response.body.startBlockReasons).toEqual([]);
  });

  it('画像版本过期：startAllowed=false 且阻断码为 PROFILE_CHANGED', async () => {
    const profile = await createProfile(context);
    const generated = await generatePlan(context, profile.version as number);
    expect(generated.status).toBe(201);
    expect(generated.body.startAllowed).toBe(true);

    const updated = await request(context.app.getHttpServer())
      .patch(`/api/v1/profiles/${profile.id}`)
      .set('X-User-Id', USER_ID)
      .send({ version: 1, schedule: { sessionsPerWeek: 4, sessionMinutes: 50 } });
    expect(updated.status).toBe(200);

    const stale = await request(context.app.getHttpServer())
      .get('/api/v1/plans/current')
      .set('X-User-Id', USER_ID);
    expect(stale.status).toBe(200);
    expect(stale.body.executable).toBe(false);
    expect(stale.body.startAllowed).toBe(false);
    expect(stale.body.startBlockReasons).toEqual(['PROFILE_CHANGED']);

    const staleById = await request(context.app.getHttpServer())
      .get(`/api/v1/plans/${generated.body.id}`)
      .set('X-User-Id', USER_ID);
    expect(staleById.status).toBe(200);
    expect(staleById.body.startAllowed).toBe(false);
    expect(staleById.body.startBlockReasons).toEqual(['PROFILE_CHANGED']);
  });

  it('规则版本过期：历史计划详情 startAllowed=false 且阻断码为 RULESET_CHANGED', async () => {
    const profile = await createProfile(context);
    const generated = await generatePlan(context, profile.version as number);
    expect(generated.status).toBe(201);

    const stored = context.plans.plans.get(generated.body.id as string);
    if (!stored) throw new Error('plan not stored');
    stored.generationMeta.rulesetVersion = 'rules-v0';

    const stale = await request(context.app.getHttpServer())
      .get(`/api/v1/plans/${generated.body.id}`)
      .set('X-User-Id', USER_ID);
    expect(stale.status).toBe(200);
    expect(stale.body.executable).toBe(false);
    expect(stale.body.startAllowed).toBe(false);
    expect(stale.body.startBlockReasons).toEqual(['RULESET_CHANGED']);
  });

  it('规则集未就绪时 POST 返回 503，且不落库', async () => {
    const isolated = await createApp(true);
    try {
      const response = await request(isolated.app.getHttpServer())
        .post('/api/v1/plans')
        .set('X-User-Id', USER_ID)
        .send({ profileVersion: 1 });
      expect(response.status).toBe(503);
      expect(response.body.error.code).toBe('PLAN_GENERATION_UNAVAILABLE');
      expect(isolated.plans.plans.size).toBe(0);
    } finally {
      await isolated.app.close();
    }
  });
});
