import type { INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import request from 'supertest';
import { AppModule } from '../src/app.module';
import { configureApp } from '../src/app.setup';
import { PlanRepository } from '../src/modules/plan/plan.repository';
import { ProfileRepository } from '../src/modules/profile/profile.repository';
import { TrainingSessionRepository } from '../src/modules/track/training-session.repository';
import { InMemoryPlanRepository } from './support/in-memory-plan.repository';
import { InMemoryProfileRepository } from './support/in-memory-profile.repository';
import { InMemoryTrainingSessionRepository } from './support/in-memory-training-session.repository';

const USER_ID = '77777777-7777-4777-8777-777777777777';
const OTHER_USER_ID = '88888888-8888-4888-8888-888888888888';

interface TestContext {
  app: INestApplication;
  profiles: InMemoryProfileRepository;
  plans: InMemoryPlanRepository;
  sessions: InMemoryTrainingSessionRepository;
}

async function createApp(): Promise<TestContext> {
  const profiles = new InMemoryProfileRepository();
  const plans = new InMemoryPlanRepository();
  const sessions = new InMemoryTrainingSessionRepository();
  const moduleRef = await Test.createTestingModule({ imports: [AppModule] })
    .overrideProvider(ProfileRepository)
    .useValue(profiles)
    .overrideProvider(PlanRepository)
    .useValue(plans)
    .overrideProvider(TrainingSessionRepository)
    .useValue(sessions)
    .compile();
  const app = moduleRef.createNestApplication();
  configureApp(app);
  await app.init();
  return { app, profiles, plans, sessions };
}

function profilePayload(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    goal: 'muscle_gain',
    goalCycleWeeks: 8,
    experienceLevel: 'beginner',
    schedule: { sessionsPerWeek: 3, sessionMinutes: 45 },
    body: { heightCm: 175, weightKg: 70 },
    demographics: { birthYear: 1995, sex: 'male' },
    consent: { dataProcessingVersion: 'v1' },
    ...overrides,
  };
}

async function createProfile(
  context: TestContext,
  userId = USER_ID,
  overrides: Record<string, unknown> = {},
): Promise<Record<string, unknown>> {
  const response = await request(context.app.getHttpServer())
    .post('/api/v1/profiles')
    .set('X-User-Id', userId)
    .send(profilePayload(overrides));
  expect(response.status).toBe(201);
  return response.body as Record<string, unknown>;
}

async function createPlan(
  context: TestContext,
  profileVersion: number,
  userId = USER_ID,
): Promise<Record<string, unknown>> {
  const response = await request(context.app.getHttpServer())
    .post('/api/v1/plans')
    .set('X-User-Id', userId)
    .send({ profileVersion });
  expect(response.status).toBe(201);
  return response.body as Record<string, unknown>;
}

interface PlanSessionRef {
  planId: string;
  weekIndex: number;
  dayOfWeek: number;
  exerciseIndex: number;
  exerciseSets: number;
  alternative: string | null;
}

function findTrainingSession(plan: Record<string, unknown>): PlanSessionRef {
  return findSessionByType(plan, 'training');
}

function findRecoverySession(plan: Record<string, unknown>): PlanSessionRef {
  return findSessionByType(plan, 'active_recovery');
}

function findSessionByType(
  plan: Record<string, unknown>,
  sessionType: 'training' | 'active_recovery',
): PlanSessionRef {
  const weeks = plan.weeks as Array<{
    weekIndex: number;
    sessions: Array<{
      dayOfWeek: number;
      sessionType: string;
      blocks: Array<{
        type: string;
        exercises: Array<{
          sets: number;
          alternatives: Array<{ exerciseId: string }>;
        }>;
      }>;
    }>;
  }>;
  for (const week of weeks) {
    for (const session of week.sessions) {
      if (session.sessionType !== sessionType) {
        continue;
      }
      const main = session.blocks.find((block) => block.type === 'main');
      const exercise = main?.exercises[0];
      if (!exercise) {
        continue;
      }
      return {
        planId: plan.id as string,
        weekIndex: week.weekIndex,
        dayOfWeek: session.dayOfWeek,
        exerciseIndex: 0,
        exerciseSets: exercise.sets,
        alternative: exercise.alternatives[0]?.exerciseId ?? null,
      };
    }
  }
  throw new Error(`计划中未找到 ${sessionType} 训练日`);
}

async function startSession(
  context: TestContext,
  ref: PlanSessionRef,
  userId = USER_ID,
  idempotencyKey?: string,
): Promise<request.Response> {
  const call = request(context.app.getHttpServer())
    .post('/api/v1/training-sessions')
    .set('X-User-Id', userId)
    .send({ planId: ref.planId, weekIndex: ref.weekIndex, dayOfWeek: ref.dayOfWeek });
  if (idempotencyKey) {
    call.set('Idempotency-Key', idempotencyKey);
  }
  return call;
}

async function finishSession(
  context: TestContext,
  sessionId: string,
  version: number,
  idempotencyKey: string,
  payload: Record<string, unknown> = {},
): Promise<request.Response> {
  return request(context.app.getHttpServer())
    .post(`/api/v1/training-sessions/${sessionId}/finish`)
    .set('X-User-Id', USER_ID)
    .set('Idempotency-Key', idempotencyKey)
    .send({ sessionRpe: 6, painScore: 0, symptomCodes: [], version, ...payload });
}

describe('训练执行与记录 HTTP 契约 (e2e)', () => {
  let context: TestContext;

  beforeEach(async () => {
    context = await createApp();
  });

  afterEach(async () => {
    await context.app.close();
  });

  async function bootstrapPlan(): Promise<PlanSessionRef> {
    const profile = await createProfile(context);
    const plan = await createPlan(context, profile.version as number);
    return findTrainingSession(plan);
  }

  it('开始训练：返回 sessionId/sessionKey 与 plan/profile/ruleset 版本快照', async () => {
    const ref = await bootstrapPlan();
    const response = await startSession(context, ref);

    expect(response.status).toBe(201);
    expect(response.headers['cache-control']).toBe('no-store');
    expect(response.body).toMatchObject({
      planId: ref.planId,
      planVersion: 1,
      profileVersion: 1,
      rulesetVersion: 'rules-v1',
      weekIndex: ref.weekIndex,
      dayOfWeek: ref.dayOfWeek,
      status: 'in_progress',
      version: 1,
      client: 'unknown',
      disclaimerVersion: 'disclaimer-v1',
    });
    expect(response.body.sessionKey).toBe(`${ref.planId}:${ref.weekIndex}:${ref.dayOfWeek}`);
    expect(response.body.sessionId ?? response.body.id).toBeDefined();
    expect(response.body.plannedSets).toBeGreaterThan(0);
    expect(response.body.disclaimer).toContain('不构成医疗诊断');
  });

  it('开始训练：同一 Idempotency-Key 重放返回同一会话（200）', async () => {
    const ref = await bootstrapPlan();
    const key = 'start-key-0001';
    const first = await startSession(context, ref, USER_ID, key);
    expect(first.status).toBe(201);

    const replay = await startSession(context, ref, USER_ID, key);
    expect(replay.status).toBe(200);
    expect(replay.body.id).toBe(first.body.id);
  });

  it('开始训练前风险元数据过期：服务端自动重算后继续，画像 version 不递增', async () => {
    const ref = await bootstrapPlan();
    const stored = [...context.profiles.profiles.values()].find(
      (profile) => profile.userId === USER_ID,
    );
    if (!stored) throw new Error('profile not stored');
    stored.riskEvaluatedAt = new Date(Date.now() - 25 * 3_600_000).toISOString();
    stored.updatedAt = new Date(Date.now() - 26 * 3_600_000).toISOString();

    const response = await startSession(context, ref);
    expect(response.status).toBe(201);

    const refreshed = context.profiles.profiles.get(stored.id);
    if (!refreshed) throw new Error('profile not stored');
    expect(refreshed.version).toBe(stored.version);
    expect(Date.now() - Date.parse(refreshed.riskEvaluatedAt ?? '')).toBeLessThan(60_000);
    expect(refreshed.riskDigest).toMatch(/^[0-9a-f]{64}$/);
    const events = context.profiles.riskEvents.get(stored.id) ?? [];
    expect(events.at(-1)?.source).toBe('auto_reevaluation');
  });

  it('开始训练前自动重算变为受限：立即 409 START_BLOCKED，不创建会话', async () => {
    const profile = await createProfile(context, USER_ID, {
      consent: { dataProcessingVersion: 'v1', sensitiveProcessingVersion: 'v1' },
    });
    const plan = await createPlan(context, profile.version as number);
    const ref = findTrainingSession(plan);

    // 模拟上游数据漂移：健康数据已有心血管病史，但旧风险标记为空且元数据过期
    const stored = context.profiles.profiles.get(profile.id as string);
    if (!stored) throw new Error('profile not stored');
    stored.health = {
      ...stored.health,
      conditions: [{ code: 'hypertension', status: 'active', sinceYear: null, note: null }],
    };
    stored.riskFlags = [];
    stored.riskEvaluatedAt = new Date(Date.now() - 25 * 3_600_000).toISOString();
    stored.updatedAt = new Date(Date.now() - 26 * 3_600_000).toISOString();

    const response = await startSession(context, ref);
    expect(response.status).toBe(409);
    expect(response.body.error.code).toBe('START_BLOCKED');
    expect(response.body.error.details).toEqual(
      expect.arrayContaining([expect.objectContaining({ reason: 'MEDICAL_CLEARANCE_REQUIRED' })]),
    );
    expect(context.sessions.sessions.size).toBe(0);

    const refreshed = context.profiles.profiles.get(stored.id);
    expect((refreshed?.riskFlags ?? []).map((flag) => flag.code)).toContain(
      'RISK_CARDIOVASCULAR_HISTORY',
    );
  });

  it('开始训练前 caution 级加严（RPE 8→6）：409 START_BLOCKED(RISK_REEVALUATED_REGENERATE)，不创建会话（SEC-77）', async () => {
    const profile = await createProfile(context, USER_ID, {
      experienceLevel: 'intermediate',
      consent: { dataProcessingVersion: 'v1', sensitiveProcessingVersion: 'v1' },
    });
    const plan = await createPlan(context, profile.version as number);
    const ref = findTrainingSession(plan);
    expect(
      (plan.generationMeta as { restrictionSnapshot?: { maxRpe?: number } }).restrictionSnapshot
        ?.maxRpe,
    ).toBeGreaterThan(6);

    // 模拟规则收紧/上游数据漂移：健康数据新增代谢病史，旧风险标记为空且元数据过期
    const stored = context.profiles.profiles.get(profile.id as string);
    if (!stored) throw new Error('profile not stored');
    stored.health = {
      ...stored.health,
      conditions: [
        { code: 'diabetes_type2', status: 'active', sinceYear: null, note: null },
      ],
    };
    stored.riskFlags = [];
    stored.riskEvaluatedAt = new Date(Date.now() - 25 * 3_600_000).toISOString();
    stored.updatedAt = new Date(Date.now() - 26 * 3_600_000).toISOString();

    const response = await startSession(context, ref);
    expect(response.status).toBe(409);
    expect(response.body.error.code).toBe('START_BLOCKED');
    expect(response.body.error.details).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ reason: 'RISK_REEVALUATED_REGENERATE' }),
      ]),
    );
    expect(context.sessions.sessions.size).toBe(0);

    const refreshed = context.profiles.profiles.get(stored.id);
    expect((refreshed?.riskFlags ?? []).map((flag) => flag.code)).toContain(
      'RISK_METABOLIC_CONDITION',
    );
  });

  it('开始训练：已有进行中会话返回 409 SESSION_IN_PROGRESS 并带会话 ID', async () => {
    const ref = await bootstrapPlan();
    const first = await startSession(context, ref);
    expect(first.status).toBe(201);

    const second = await startSession(context, ref);
    expect(second.status).toBe(409);
    expect(second.body.error.code).toBe('SESSION_IN_PROGRESS');
    expect(second.body.error.details[0].sessionId).toBe(first.body.id);
  });

  it('开始训练：高危画像服务端独立复算 startAllowed，返回 409 START_BLOCKED + 阻断码', async () => {
    const profile = await createProfile(context, OTHER_USER_ID, {
      health: {
        vitals: { systolicBp: 150, diastolicBp: 95 },
        cardiovascularSymptoms: ['chest_pain'],
      },
      consent: { dataProcessingVersion: 'v1', sensitiveProcessingVersion: 'v1' },
    });
    const plan = await createPlan(context, profile.version as number, OTHER_USER_ID);
    expect(plan.restrictionLevel).toBe('medical_clearance_required');

    const ref = findTrainingSession(plan);
    const response = await startSession(context, ref, OTHER_USER_ID);
    expect(response.status).toBe(409);
    expect(response.body.error.code).toBe('START_BLOCKED');
    expect(response.body.error.details).toEqual(
      expect.arrayContaining([expect.objectContaining({ reason: 'MEDICAL_CLEARANCE_REQUIRED' })]),
    );
  });

  it('组记录：按 exerciseId+setIndex 幂等，重复提交只更新不新增', async () => {
    const ref = await bootstrapPlan();
    const started = await startSession(context, ref);
    const sessionId = started.body.id as string;

    const first = await request(context.app.getHttpServer())
      .post(`/api/v1/training-sessions/${sessionId}/sets`)
      .set('X-User-Id', USER_ID)
      .send({ exerciseIndex: ref.exerciseIndex, setIndex: 1, status: 'completed', actualReps: 10 });
    expect(first.status).toBe(201);
    expect(first.body.progress.completedSets).toBe(1);
    expect(first.body.progress.plannedSets).toBe(started.body.plannedSets);

    const second = await request(context.app.getHttpServer())
      .post(`/api/v1/training-sessions/${sessionId}/sets`)
      .set('X-User-Id', USER_ID)
      .send({
        exerciseIndex: ref.exerciseIndex,
        setIndex: 1,
        status: 'completed',
        actualReps: 12,
        rpe: 7,
      });
    expect(second.status).toBe(201);
    expect(second.body.progress.completedSets).toBe(1);
    expect(second.body.set.actualReps).toBe(12);

    const detail = await request(context.app.getHttpServer())
      .get(`/api/v1/training-sessions/${sessionId}`)
      .set('X-User-Id', USER_ID);
    expect(detail.status).toBe(200);
    expect(detail.body.sets).toHaveLength(1);
  });

  it('组记录：替换动作仅允许计划 alternatives 或白名单，其余 409', async () => {
    const ref = await bootstrapPlan();
    const started = await startSession(context, ref);
    const sessionId = started.body.id as string;

    const rejected = await request(context.app.getHttpServer())
      .post(`/api/v1/training-sessions/${sessionId}/sets`)
      .set('X-User-Id', USER_ID)
      .send({
        exerciseIndex: ref.exerciseIndex,
        setIndex: 1,
        status: 'completed',
        actualReps: 8,
        performedExerciseId: 'ex_barbell_snatch',
      });
    expect(rejected.status).toBe(409);
    expect(rejected.body.error.code).toBe('REPLACEMENT_NOT_ALLOWED');

    const allowed = await request(context.app.getHttpServer())
      .post(`/api/v1/training-sessions/${sessionId}/sets`)
      .set('X-User-Id', USER_ID)
      .send({
        exerciseIndex: ref.exerciseIndex,
        setIndex: 1,
        status: 'completed',
        actualReps: 8,
        performedExerciseId: ref.alternative ?? 'ex_chair_squat',
      });
    expect(allowed.status).toBe(201);
    expect(allowed.body.set.replacedFromExerciseId).toBeDefined();
  });

  it('不适上报：红旗症状触发会话终止并返回急救建议', async () => {
    const ref = await bootstrapPlan();
    const started = await startSession(context, ref);
    const sessionId = started.body.id as string;

    const feedback = await request(context.app.getHttpServer())
      .post(`/api/v1/training-sessions/${sessionId}/feedback`)
      .set('X-User-Id', USER_ID)
      .send({ painScore: 8, painArea: 'chest', symptomCodes: ['chest_pain'] });
    expect(feedback.status).toBe(201);
    expect(feedback.body.effectiveLevel).toBe('L3');
    expect(feedback.body.serverLevel).toBe('L3');
    expect(feedback.body.action).toBe('aborted_session');
    expect(feedback.body.sessionStatus).toBe('aborted');
    expect(feedback.body.emergencyAdvice).toBe(true);
    expect(feedback.body.safetyTriggerVersion).toBe('safety-trigger-v1');
    expect(feedback.body.safetyCopyVersion).toBe('safety-copy-v1');

    const current = await request(context.app.getHttpServer())
      .get('/api/v1/training-sessions/current')
      .set('X-User-Id', USER_ID);
    expect(current.status).toBe(404);

    const detail = await request(context.app.getHttpServer())
      .get(`/api/v1/training-sessions/${sessionId}`)
      .set('X-User-Id', USER_ID);
    expect(detail.status).toBe(200);
    expect(detail.body.status).toBe('aborted');
    expect(detail.body.stopReason).toBe('red_flag');
  });

  it('不适上报：疼痛 7 分（非胸部）同样 L3 终止', async () => {
    const ref = await bootstrapPlan();
    const started = await startSession(context, ref);
    const feedback = await request(context.app.getHttpServer())
      .post(`/api/v1/training-sessions/${started.body.id}/feedback`)
      .set('X-User-Id', USER_ID)
      .send({ painScore: 7, painArea: 'knee' });
    expect(feedback.status).toBe(201);
    expect(feedback.body.effectiveLevel).toBe('L3');
    expect(feedback.body.sessionStatus).toBe('aborted');
  });

  it('结束打卡：计算完成度、未记录组按 skipped 落库，同键重放幂等', async () => {
    const ref = await bootstrapPlan();
    const started = await startSession(context, ref);
    const sessionId = started.body.id as string;
    const plannedSets = started.body.plannedSets as number;

    await request(context.app.getHttpServer())
      .post(`/api/v1/training-sessions/${sessionId}/sets`)
      .set('X-User-Id', USER_ID)
      .send({ exerciseIndex: ref.exerciseIndex, setIndex: 1, status: 'completed', actualReps: 10 });

    const finished = await finishSession(context, sessionId, 1, 'finish-key-0001');
    expect(finished.status).toBe(201);
    expect(finished.body).toMatchObject({
      sessionId,
      status: 'completed',
      plannedSets,
      completedSets: 1,
      skippedSets: plannedSets - 1,
      validCompletion: plannedSets === 1,
    });
    expect(finished.body.completionRate).toBeCloseTo(1 / plannedSets, 4);
    expect(finished.body.sessionRpe).toBe(6);

    const replay = await finishSession(context, sessionId, 1, 'finish-key-0001');
    expect(replay.status).toBe(201);
    expect(replay.body).toEqual(finished.body);

    const conflictKey = await finishSession(context, sessionId, 1, 'finish-key-0002');
    expect(conflictKey.status).toBe(409);
    expect(conflictKey.body.error.code).toBe('SESSION_STATE_CONFLICT');

    const detail = await request(context.app.getHttpServer())
      .get(`/api/v1/training-sessions/${sessionId}`)
      .set('X-User-Id', USER_ID);
    expect(detail.body.sets).toHaveLength(plannedSets);
    expect(
      (detail.body.sets as Array<{ status: string }>).filter((set) => set.status === 'skipped'),
    ).toHaveLength(plannedSets - 1);
  });

  it('结束打卡：缺少 Idempotency-Key 返回 400，版本过期返回 409 VERSION_CONFLICT', async () => {
    const ref = await bootstrapPlan();
    const started = await startSession(context, ref);
    const sessionId = started.body.id as string;

    const missingKey = await request(context.app.getHttpServer())
      .post(`/api/v1/training-sessions/${sessionId}/finish`)
      .set('X-User-Id', USER_ID)
      .send({ sessionRpe: 5, painScore: 0, version: 1 });
    expect(missingKey.status).toBe(400);

    const staleVersion = await finishSession(context, sessionId, 99, 'finish-key-0003');
    expect(staleVersion.status).toBe(409);
    expect(staleVersion.body.error.code).toBe('VERSION_CONFLICT');
    expect(staleVersion.body.error.details[0].currentVersion).toBe(1);
  });

  it('不适上报：疼痛 5 分触发 L2，只建议停止当前动作不终止会话', async () => {
    const ref = await bootstrapPlan();
    const started = await startSession(context, ref);
    const feedback = await request(context.app.getHttpServer())
      .post(`/api/v1/training-sessions/${started.body.id}/feedback`)
      .set('X-User-Id', USER_ID)
      .send({ painScore: 5, painArea: 'lower_back', sessionRpe: 7 });
    expect(feedback.status).toBe(201);
    expect(feedback.body.effectiveLevel).toBe('L2');
    expect(feedback.body.action).toBe('stopped_exercise');
    expect(feedback.body.sessionStatus).toBe('in_progress');

    const current = await request(context.app.getHttpServer())
      .get('/api/v1/training-sessions/current')
      .set('X-User-Id', USER_ID);
    expect(current.status).toBe(200);
    expect(current.body.sessionRpe).toBe(7);
  });

  it('查询：无身份 401、他人会话 404、非法 UUID 400', async () => {
    const anonymous = await request(context.app.getHttpServer()).get(
      '/api/v1/training-sessions/current',
    );
    expect(anonymous.status).toBe(401);

    const ref = await bootstrapPlan();
    const started = await startSession(context, ref);
    const other = await request(context.app.getHttpServer())
      .get(`/api/v1/training-sessions/${started.body.id}`)
      .set('X-User-Id', OTHER_USER_ID);
    expect(other.status).toBe(404);

    const invalid = await request(context.app.getHttpServer())
      .get('/api/v1/training-sessions/not-a-uuid')
      .set('X-User-Id', USER_ID);
    expect(invalid.status).toBe(400);
  });

  it('周统计：完成打卡计入本周完成场次，未达 80% 不计有效完成', async () => {
    const ref = await bootstrapPlan();
    const started = await startSession(context, ref);
    await request(context.app.getHttpServer())
      .post(`/api/v1/training-sessions/${started.body.id}/sets`)
      .set('X-User-Id', USER_ID)
      .send({ exerciseIndex: ref.exerciseIndex, setIndex: 1, status: 'completed', actualReps: 10 });
    await finishSession(context, started.body.id, 1, 'finish-key-0004');

    const stats = await request(context.app.getHttpServer())
      .get('/api/v1/training-stats/weekly?weeks=1')
      .set('X-User-Id', USER_ID);
    expect(stats.status).toBe(200);
    expect(stats.body.weekCount).toBe(1);
    expect(stats.body.weeks).toHaveLength(1);
    expect(stats.body.planId).toBe(ref.planId);
    expect(stats.body.weeks[0]).toMatchObject({
      planWeekIndex: 1,
      completedSessions: 1,
      isCurrent: true,
    });
    expect(stats.body.weeks[0].plannedSessions).toBeGreaterThan(0);
    expect(stats.body.weeks[0].completionRate).toBeLessThan(0.8);
    expect(stats.body.weeks[0].validCompletedSessions).toBe(0);
    expect(stats.body.weeks[0].totalCompletedSets).toBe(1);
    expect(stats.body.disclaimer).toContain('不构成医疗诊断');
  });

  it('会话期间画像更新：标记 staleDuringSession，仍可继续记录', async () => {
    const profile = await createProfile(context);
    const plan = await createPlan(context, profile.version as number);
    const ref = findTrainingSession(plan);
    const started = await startSession(context, ref);

    const updated = await request(context.app.getHttpServer())
      .patch(`/api/v1/profiles/${profile.id}`)
      .set('X-User-Id', USER_ID)
      .send({ version: 1, schedule: { sessionsPerWeek: 3, sessionMinutes: 50 } });
    expect(updated.status).toBe(200);

    const recorded = await request(context.app.getHttpServer())
      .post(`/api/v1/training-sessions/${started.body.id}/sets`)
      .set('X-User-Id', USER_ID)
      .send({ exerciseIndex: ref.exerciseIndex, setIndex: 1, status: 'completed', actualReps: 9 });
    expect(recorded.status).toBe(201);

    const detail = await request(context.app.getHttpServer())
      .get(`/api/v1/training-sessions/${started.body.id}`)
      .set('X-User-Id', USER_ID);
    expect(detail.body.staleDuringSession).toBe(true);
    expect(detail.body.profileChangedDuring).toBe(true);
  });

  it('开始训练：返回触发清单/文案版本与会话打卡字段', async () => {
    const ref = await bootstrapPlan();
    const response = await startSession(context, ref);
    expect(response.status).toBe(201);
    expect(response.body).toMatchObject({
      safetyTriggerVersion: 'safety-trigger-v1',
      safetyCopyVersion: 'safety-copy-v1',
      sessionCompleted: false,
      effectiveLevel: null,
      levelSource: null,
      continuedAfterSafetyStop: false,
      safetyCooldownNotice: false,
    });
    expect(response.body.safetyTriggerManifest.baselineVersion).toBe('safety-trigger-baseline-v1');
    expect(response.body.safetyTriggerManifest.checksum).toMatch(/^sha256:[0-9a-f]{64}$/);
    expect(response.body.safetyTriggerManifest.symptomCodes).toEqual(
      expect.arrayContaining(['stroke_signs', 'pregnancy_red_flag', 'other']),
    );
  });

  it('L3 终态不可下调：finish 409，组记录 409，未知症状码按 L3', async () => {
    const ref = await bootstrapPlan();
    const started = await startSession(context, ref);
    const sessionId = started.body.id as string;

    const feedback = await request(context.app.getHttpServer())
      .post(`/api/v1/training-sessions/${sessionId}/feedback`)
      .set('X-User-Id', USER_ID)
      .send({ symptomCodes: ['mystery_symptom'], painScore: 0 });
    expect(feedback.status).toBe(201);
    expect(feedback.body.effectiveLevel).toBe('L3');
    expect(feedback.body.messageCode).toBe('SAFETY_STOP_UNKNOWN_SYMPTOM');

    const finish = await finishSession(context, sessionId, 2, 'finish-l3-0001');
    expect(finish.status).toBe(409);
    expect(finish.body.error.code).toBe('SESSION_STATE_CONFLICT');
    expect(finish.body.error.details[0].effectiveLevel).toBe('L3');
    expect(finish.body.error.details[0].sessionStatus).toBe('aborted');
    expect(finish.body.error.details[0].safetyEventId).toBeDefined();

    const setAfterL3 = await request(context.app.getHttpServer())
      .post(`/api/v1/training-sessions/${sessionId}/sets`)
      .set('X-User-Id', USER_ID)
      .send({ exerciseIndex: ref.exerciseIndex, setIndex: 1, status: 'completed', actualReps: 8 });
    expect(setAfterL3.status).toBe(409);
    expect(setAfterL3.body.error.details[0].reason).toBe('CK-04');

    const detail = await request(context.app.getHttpServer())
      .get(`/api/v1/training-sessions/${sessionId}`)
      .set('X-User-Id', USER_ID);
    expect(detail.body.status).toBe('aborted');
    expect(detail.body.effectiveLevel).toBe('L3');
    expect(detail.body.sessionCompleted).toBe(false);
  });

  it('L3 后冷却：0–24h 硬阻断，24–72h 二次确认，>72h 恢复', async () => {
    const ref = await bootstrapPlan();
    const first = await startSession(context, ref);
    const sessionId = first.body.id as string;
    await request(context.app.getHttpServer())
      .post(`/api/v1/training-sessions/${sessionId}/feedback`)
      .set('X-User-Id', USER_ID)
      .send({ symptomCodes: ['chest_pain'], painScore: 3 });

    const blocked = await startSession(context, ref);
    expect(blocked.status).toBe(409);
    expect(blocked.body.error.code).toBe('SESSION_SAFETY_COOLDOWN');
    expect(blocked.body.error.details[0].reason).toBe('RECENT_SAFETY_STOP');
    expect(blocked.body.error.details[0].safetyEventId).toBeDefined();
    expect(blocked.body.error.details[0].eventAt).toBeDefined();
    expect(blocked.body.error.details[1].retryAfterSec).toBeGreaterThan(0);

    // 冷却基准改为事件 server_recorded_at（N-02），回拨最近 L3 事件到 30h 前
    const event = context.sessions.events.find(
      (item) => item.sessionId === sessionId && item.effectiveLevel === 'L3',
    );
    expect(event).toBeDefined();
    event!.serverRecordedAt = new Date(Date.now() - 30 * 60 * 60 * 1000).toISOString();

    const missingAck = await startSession(context, ref);
    expect(missingAck.status).toBe(400);
    expect(missingAck.body.error.code).toBe('SAFETY_ACK_REQUIRED');

    const confirm = await request(context.app.getHttpServer())
      .post('/api/v1/training-sessions')
      .set('X-User-Id', USER_ID)
      .send({
        planId: ref.planId,
        weekIndex: ref.weekIndex,
        dayOfWeek: ref.dayOfWeek,
        safetyStopAcknowledged: true,
        acknowledgedSafetyEventId: event!.id,
      });
    expect(confirm.status).toBe(201);
    expect(confirm.body.safetyCooldownNotice).toBe(true);
    expect(confirm.body.continuedAfterSafetyStop).toBe(true);
    expect(confirm.body.safetyStopAcknowledgedAt).toBeDefined();
    expect(confirm.body.acknowledgedSafetyEventId).toBe(event!.id);
  });

  it('离线安全停止标记：只接受标记，夹带 S3 明文字段返回 400', async () => {
    const ref = await bootstrapPlan();
    const started = await startSession(context, ref);

    const leaked = await request(context.app.getHttpServer())
      .post(`/api/v1/training-sessions/${started.body.id}/feedback`)
      .set('X-User-Id', USER_ID)
      .send({ symptomDetailLost: true, painScore: 5, reasonCategory: 'chest_symptom' });
    expect(leaked.status).toBe(400);
    expect(leaked.body.error.code).toBe('CLIENT_PAYLOAD_INVALID');

    const marker = await request(context.app.getHttpServer())
      .post(`/api/v1/training-sessions/${started.body.id}/feedback`)
      .set('X-User-Id', USER_ID)
      .send({ symptomDetailLost: true, reasonCategory: 'chest_symptom' });
    expect(marker.status).toBe(201);
    expect(marker.body.effectiveLevel).toBe('L3');
    expect(marker.body.messageCode).toBe('SAFETY_STOP_UNKNOWN_SYMPTOM');

    const detail = await request(context.app.getHttpServer())
      .get(`/api/v1/training-sessions/${started.body.id}`)
      .set('X-User-Id', USER_ID);
    expect(detail.body.status).toBe('aborted');
    expect(detail.body.symptomCodes).toEqual([]);
  });

  it('替换动作与越权字段：计划外 RP-01、强度字段 400 CLIENT_PAYLOAD_INVALID', async () => {
    const ref = await bootstrapPlan();
    const started = await startSession(context, ref);
    const sessionId = started.body.id as string;

    const rp01 = await request(context.app.getHttpServer())
      .post(`/api/v1/training-sessions/${sessionId}/sets`)
      .set('X-User-Id', USER_ID)
      .send({
        exerciseIndex: ref.exerciseIndex,
        setIndex: 1,
        status: 'completed',
        actualReps: 8,
        performedExerciseId: 'ex_sprint',
      });
    expect(rp01.status).toBe(409);
    expect(rp01.body.error.code).toBe('REPLACEMENT_NOT_ALLOWED');
    expect(rp01.body.error.details[0].reason).toBe('RP-01');

    const overreach = await request(context.app.getHttpServer())
      .post(`/api/v1/training-sessions/${sessionId}/sets`)
      .set('X-User-Id', USER_ID)
      .send({
        exerciseIndex: ref.exerciseIndex,
        setIndex: 1,
        status: 'completed',
        actualReps: 8,
        intensity: { type: 'rpe', min: 8, max: 10 },
      });
    expect(overreach.status).toBe(400);
    expect(overreach.body.error.code).toBe('CLIENT_PAYLOAD_INVALID');
    expect(overreach.body.error.details[0].reason).toBe('RP-10');
  });

  it('N-01：清单下发 signature/signatureAlgorithm/keyId/issuedAt 与红旗全量', async () => {
    const ref = await bootstrapPlan();
    const response = await startSession(context, ref);
    expect(response.status).toBe(201);
    const manifest = response.body.safetyTriggerManifest;
    expect(manifest.signatureAlgorithm).toBe('Ed25519');
    expect(manifest.keyId).toBeTruthy();
    expect(manifest.signature).toMatch(/^base64:/);
    expect(manifest.issuedAt).toBeTruthy();
    expect(manifest.checksumAlgorithm).toBe('SHA-256');
    expect(manifest.degraded).toBe(false);
    expect(manifest.redFlags).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ code: 'chest_pain', level: 'L3', areas: ['chest'] }),
        expect.objectContaining({ code: 'pregnancy_red_flag', level: 'L3' }),
      ]),
    );
    expect(manifest.painRules).toEqual(
      expect.arrayContaining([expect.objectContaining({ min: 0, max: 0, level: 'none' })]),
    );
  });

  it('N-02：L3 事件为冷却唯一基准，会话 auto_closed 不影响冷却', async () => {
    const ref = await bootstrapPlan();
    const started = await startSession(context, ref);
    const sessionId = started.body.id as string;
    await request(context.app.getHttpServer())
      .post(`/api/v1/training-sessions/${sessionId}/feedback`)
      .set('X-User-Id', USER_ID)
      .send({ symptomCodes: ['chest_pain'], painScore: 2 });

    // 模拟杀进程后会话被 auto_closed：无 aborted 行也不能放行
    const stored = context.sessions.sessions.get(sessionId);
    expect(stored).toBeDefined();
    stored!.status = 'auto_closed';
    stored!.endedAt = null;

    const blocked = await startSession(context, ref);
    expect(blocked.status).toBe(409);
    expect(blocked.body.error.code).toBe('SESSION_SAFETY_COOLDOWN');
    expect(blocked.body.error.details[0].safetyEventId).toBe(
      context.sessions.events.find((event) => event.sessionId === sessionId)?.id,
    );
  });

  it('N-02：事件已提交但会话更新失败返回 200 + sessionUpdatePending，冷却仍生效', async () => {
    const ref = await bootstrapPlan();
    const started = await startSession(context, ref);
    context.sessions.failNextSessionUpdate = true;

    const feedback = await request(context.app.getHttpServer())
      .post(`/api/v1/training-sessions/${started.body.id}/feedback`)
      .set('X-User-Id', USER_ID)
      .send({ symptomCodes: ['chest_pain'], painScore: 3 });
    expect(feedback.status).toBe(201);
    expect(feedback.body.recorded).toBe(true);
    expect(feedback.body.sessionUpdatePending).toBe(true);
    expect(feedback.body.effectiveLevel).toBe('L3');
    expect(feedback.body.sessionStatus).toBe('in_progress');

    // 会话仍是 in_progress，但冷却必须优先于 SESSION_IN_PROGRESS
    const blocked = await startSession(context, ref);
    expect(blocked.status).toBe(409);
    expect(blocked.body.error.code).toBe('SESSION_SAFETY_COOLDOWN');
  });

  it('N-03：24–72h 事件变化返回 409 SAFETY_EVENT_CHANGED', async () => {
    const ref = await bootstrapPlan();
    const started = await startSession(context, ref);
    await request(context.app.getHttpServer())
      .post(`/api/v1/training-sessions/${started.body.id}/feedback`)
      .set('X-User-Id', USER_ID)
      .send({ symptomCodes: ['chest_pain'], painScore: 2 });
    const event = context.sessions.events.find(
      (item) => item.sessionId === started.body.id && item.effectiveLevel === 'L3',
    );
    event!.serverRecordedAt = new Date(Date.now() - 30 * 60 * 60 * 1000).toISOString();

    const changed = await request(context.app.getHttpServer())
      .post('/api/v1/training-sessions')
      .set('X-User-Id', USER_ID)
      .send({
        planId: ref.planId,
        weekIndex: ref.weekIndex,
        dayOfWeek: ref.dayOfWeek,
        safetyStopAcknowledged: true,
        acknowledgedSafetyEventId: '11111111-1111-4111-8111-111111111111',
      });
    expect(changed.status).toBe(409);
    expect(changed.body.error.code).toBe('SAFETY_EVENT_CHANGED');
    expect(changed.body.error.details[0].latestSafetyEventId).toBe(event!.id);
  });

  it('N-04：finish 上报胸痛返回 409 FINISH_SAFETY_STOP，不得 completed', async () => {
    const ref = await bootstrapPlan();
    const started = await startSession(context, ref);
    const sessionId = started.body.id as string;

    const finished = await finishSession(context, sessionId, 1, 'finish-n04-l3', {
      sessionRpe: 6,
      painScore: 5,
      painArea: 'chest',
      symptomCodes: ['chest_pain'],
    });
    expect(finished.status).toBe(409);
    expect(finished.body.error.code).toBe('SESSION_STATE_CONFLICT');
    expect(finished.body.error.details[0]).toMatchObject({
      reason: 'FINISH_SAFETY_STOP',
      action: 'abort_session',
      effectiveLevel: 'L3',
      sessionStatus: 'aborted',
      sessionCompleted: false,
      sessionUpdatePending: false,
    });
    expect(finished.body.error.details[0].safetyEventId).toBeDefined();

    const detail = await request(context.app.getHttpServer())
      .get(`/api/v1/training-sessions/${sessionId}`)
      .set('X-User-Id', USER_ID);
    expect(detail.body.status).toBe('aborted');
    expect(detail.body.sessionCompleted).toBe(false);
    expect(detail.body.stopReason).toBe('red_flag');
    expect(detail.body.effectiveLevel).toBe('L3');
    expect(context.sessions.events.filter((event) => event.sessionId === sessionId)).toHaveLength(
      1,
    );
  });

  it('N-04：finish 上报 L2 可完成但必须留事件并返回 safetyNotice', async () => {
    const ref = await bootstrapPlan();
    const started = await startSession(context, ref);
    const sessionId = started.body.id as string;

    const finished = await finishSession(context, sessionId, 1, 'finish-n04-l2', {
      sessionRpe: 6,
      painScore: 5,
      painArea: 'lower_back',
      symptomCodes: [],
    });
    expect(finished.status).toBe(201);
    expect(finished.body.status).toBe('completed');
    expect(finished.body.sessionCompleted).toBe(true);
    expect(finished.body.effectiveLevel).toBe('L2');
    expect(finished.body.safetyNotice).toContain('中度疼痛');

    const events = context.sessions.events.filter((event) => event.sessionId === sessionId);
    expect(events).toHaveLength(1);
    expect(events[0]).toMatchObject({ effectiveLevel: 'L2', source: 'finish' });
  });

  it('历史列表：keyset 游标分页按 startedAt 倒序，不重复不漏项', async () => {
    const ref = await bootstrapPlan();
    const sessionIds: string[] = [];
    for (let index = 0; index < 3; index += 1) {
      const started = await startSession(context, ref);
      expect(started.status).toBe(201);
      const finished = await finishSession(context, started.body.id, 1, `history-finish-${index}`);
      expect(finished.status).toBe(201);
      sessionIds.push(started.body.id as string);
      const stored = context.sessions.sessions.get(started.body.id as string);
      expect(stored).toBeDefined();
      stored!.startedAt = new Date(Date.now() - (3 - index) * 60 * 60 * 1000).toISOString();
    }

    const firstPage = await request(context.app.getHttpServer())
      .get('/api/v1/training-sessions/history?limit=2')
      .set('X-User-Id', USER_ID);
    expect(firstPage.status).toBe(200);
    expect(firstPage.headers['cache-control']).toBe('no-store');
    expect(firstPage.body.items).toHaveLength(2);
    expect(firstPage.body.items[0].id).toBe(sessionIds[2]);
    expect(firstPage.body.items[1].id).toBe(sessionIds[1]);
    expect(firstPage.body.hasMore).toBe(true);
    expect(firstPage.body.nextCursor).toEqual(expect.any(String));
    expect(firstPage.body.items[0]).toMatchObject({
      planId: ref.planId,
      planVersion: 1,
      weekIndex: ref.weekIndex,
      dayOfWeek: ref.dayOfWeek,
      status: 'completed',
      hasSafetyEvent: false,
      planSuperseded: false,
    });
    expect(firstPage.body.items[0].completionRate).toBeGreaterThanOrEqual(0);
    expect(firstPage.body.items[0].durationSec).toBeGreaterThanOrEqual(0);

    const secondPage = await request(context.app.getHttpServer())
      .get(
        `/api/v1/training-sessions/history?limit=2&cursor=${encodeURIComponent(firstPage.body.nextCursor as string)}`,
      )
      .set('X-User-Id', USER_ID);
    expect(secondPage.status).toBe(200);
    expect(secondPage.body.items).toHaveLength(1);
    expect(secondPage.body.items[0].id).toBe(sessionIds[0]);
    expect(secondPage.body.hasMore).toBe(false);
    expect(secondPage.body.nextCursor).toBeNull();
  });

  it('历史列表：状态/时间范围筛选生效，进行中会话不进入历史', async () => {
    const ref = await bootstrapPlan();
    const sessionIds: string[] = [];
    for (let index = 0; index < 3; index += 1) {
      const started = await startSession(context, ref);
      expect(started.status).toBe(201);
      await finishSession(context, started.body.id, 1, `history-filter-finish-${index}`);
      sessionIds.push(started.body.id as string);
    }

    const base = Date.now();
    const times = [base - 3 * 3600_000, base - 2 * 3600_000, base - 1 * 3600_000];
    context.sessions.sessions.get(sessionIds[0]!)!.startedAt = new Date(times[0]!).toISOString();
    const aborted = context.sessions.sessions.get(sessionIds[1]!)!;
    aborted.startedAt = new Date(times[1]!).toISOString();
    aborted.status = 'aborted';
    aborted.stopReason = 'red_flag';
    aborted.effectiveLevel = 'L3';
    aborted.safetyEventId = '11111111-1111-4111-8111-111111111111';
    aborted.painScore = 8;
    context.sessions.sessions.get(sessionIds[2]!)!.startedAt = new Date(times[2]!).toISOString();
    context.sessions.sessions.get(sessionIds[2]!)!.status = 'in_progress';

    const all = await request(context.app.getHttpServer())
      .get('/api/v1/training-sessions/history')
      .set('X-User-Id', USER_ID);
    expect(all.status).toBe(200);
    expect(all.body.items).toHaveLength(2);
    expect(all.body.items[0].id).toBe(sessionIds[1]);
    expect(all.body.items[1].id).toBe(sessionIds[0]);

    const abortedOnly = await request(context.app.getHttpServer())
      .get('/api/v1/training-sessions/history?status=aborted')
      .set('X-User-Id', USER_ID);
    expect(abortedOnly.status).toBe(200);
    expect(abortedOnly.body.items).toHaveLength(1);
    expect(abortedOnly.body.items[0]).toMatchObject({
      status: 'aborted',
      hasSafetyEvent: true,
      effectiveLevel: 'L3',
    });
    expect(abortedOnly.body.items[0]).not.toHaveProperty('painArea');
    expect(abortedOnly.body.items[0]).not.toHaveProperty('symptomCodes');

    const from = new Date(base - 2.5 * 3600_000).toISOString();
    const to = new Date(base - 1.5 * 3600_000).toISOString();
    const range = await request(context.app.getHttpServer())
      .get(
        `/api/v1/training-sessions/history?from=${encodeURIComponent(from)}&to=${encodeURIComponent(to)}`,
      )
      .set('X-User-Id', USER_ID);
    expect(range.status).toBe(200);
    expect(range.body.items).toHaveLength(1);
    expect(range.body.items[0].id).toBe(sessionIds[1]);
    expect(range.body.filters).toEqual({ from, to, status: null });

    const other = await request(context.app.getHttpServer())
      .get('/api/v1/training-sessions/history')
      .set('X-User-Id', OTHER_USER_ID);
    expect(other.status).toBe(200);
    expect(other.body.items).toEqual([]);
    expect(other.body.nextCursor).toBeNull();
  });

  it('历史列表：非法时间范围/游标/状态/分页参数返回 400', async () => {
    const invalidRange = await request(context.app.getHttpServer())
      .get(
        `/api/v1/training-sessions/history?from=${encodeURIComponent('2026-02-01T00:00:00.000Z')}&to=${encodeURIComponent('2026-01-01T00:00:00.000Z')}`,
      )
      .set('X-User-Id', USER_ID);
    expect(invalidRange.status).toBe(400);
    expect(invalidRange.body.error.code).toBe('VALIDATION_ERROR');
    expect(invalidRange.body.error.details[0].field).toBe('from');

    const invalidCursor = await request(context.app.getHttpServer())
      .get('/api/v1/training-sessions/history?cursor=not-a-cursor')
      .set('X-User-Id', USER_ID);
    expect(invalidCursor.status).toBe(400);
    expect(invalidCursor.body.error.details[0].field).toBe('cursor');

    const invalidStatus = await request(context.app.getHttpServer())
      .get('/api/v1/training-sessions/history?status=in_progress')
      .set('X-User-Id', USER_ID);
    expect(invalidStatus.status).toBe(400);
    expect(invalidStatus.body.error.details[0].field).toBe('status');

    const invalidLimit = await request(context.app.getHttpServer())
      .get('/api/v1/training-sessions/history?limit=0')
      .set('X-User-Id', USER_ID);
    expect(invalidLimit.status).toBe(400);
    expect(invalidLimit.body.error.details[0].field).toBe('limit');
  });

  it('AR：冷却期 active_recovery 按白名单裁剪，plannedSets=0 且返回策略版本', async () => {
    const profile = await createProfile(context, USER_ID, {
      goal: 'general_fitness',
      schedule: { sessionsPerWeek: 6, sessionMinutes: 45 },
    });
    const plan = await createPlan(context, profile.version as number);
    const training = findTrainingSession(plan);
    const recovery = findRecoverySession(plan);

    const started = await startSession(context, training);
    expect(started.status).toBe(201);
    await request(context.app.getHttpServer())
      .post(`/api/v1/training-sessions/${started.body.id}/feedback`)
      .set('X-User-Id', USER_ID)
      .send({ symptomCodes: ['chest_pain'], painScore: 2 });
    const event = context.sessions.events.find(
      (item) => item.sessionId === started.body.id && item.effectiveLevel === 'L3',
    );
    event!.serverRecordedAt = new Date(Date.now() - 2 * 60 * 60 * 1000).toISOString();

    const recoveryStarted = await startSession(context, recovery);
    expect(recoveryStarted.status).toBe(201);
    expect(recoveryStarted.body.sessionType).toBe('active_recovery');
    expect(recoveryStarted.body.plannedSets).toBe(0);
    expect(recoveryStarted.body.completionRate).toBeNull();
    expect(recoveryStarted.body.recoveryPolicyVersion).toBe('recovery-policy-v1');
    expect(typeof recoveryStarted.body.recoveryTrimmed).toBe('boolean');
    expect(Array.isArray(recoveryStarted.body.trimmedExerciseIds)).toBe(true);
    expect(recoveryStarted.body.exercises.length).toBeGreaterThan(0);
    expect(recoveryStarted.body.safetyCooldown.window).toBe('0_24h');
  });
});
