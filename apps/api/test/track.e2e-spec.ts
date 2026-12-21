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
      if (session.sessionType !== 'training') {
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
  throw new Error('计划中未找到训练日');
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
      expect.arrayContaining([
        expect.objectContaining({ reason: 'MEDICAL_CLEARANCE_REQUIRED' }),
      ]),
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
    expect(feedback.body.level).toBe('L3');
    expect(feedback.body.action).toBe('aborted_session');
    expect(feedback.body.sessionStatus).toBe('aborted');
    expect(feedback.body.emergencyAdvice).toBe(true);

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
    expect(feedback.body.level).toBe('L3');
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
    expect(feedback.body.level).toBe('L2');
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
});
