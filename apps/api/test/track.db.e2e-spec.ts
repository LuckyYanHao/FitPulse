import type { INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import type { Pool } from 'pg';
import request from 'supertest';
import { AppModule } from '../src/app.module';
import { configureApp } from '../src/app.setup';
import { PG_POOL } from '../src/database/database.module';
import { ensureTestUsers } from './support/db-test-users';

/**
 * R-TRACK-001 真库 e2e（沙箱无库时默认跳过）。
 *
 * 前置：
 *   1) RUN_DB_TESTS=1；
 *   2) DATABASE_URL 指向已执行迁移（0008～0010）的 PostgreSQL。
 *
 * 覆盖：会话落库与版本快照、组记录幂等、S3 加密列、红旗终止、
 * L3 冷却与终态、离线安全停止标记、结束打卡完成度与 skipped 补齐、
 * 周统计 SQL 聚合、会话期间画像变更标记。
 */
const describeDb = process.env.RUN_DB_TESTS === '1' ? describe : describe.skip;

const USER_SESSION = '99999999-9999-4999-8999-999999999991';
const USER_FINISH = '99999999-9999-4999-8999-999999999992';
const USER_HIGH_RISK = '99999999-9999-4999-8999-999999999993';
const USER_STALE = '99999999-9999-4999-8999-999999999994';
const USER_COOLDOWN = '99999999-9999-4999-8999-999999999995';
const USER_OFFLINE = '99999999-9999-4999-8999-999999999996';
const USERS = [USER_SESSION, USER_FINISH, USER_HIGH_RISK, USER_STALE, USER_COOLDOWN, USER_OFFLINE];

interface PlanSessionRef {
  planId: string;
  weekIndex: number;
  dayOfWeek: number;
  plannedSets: number;
  alternative: string | null;
}

describeDb('训练执行与记录真库 e2e（需要 PostgreSQL + 0008～0010 迁移）', () => {
  let app: INestApplication;
  let pool: Pool;

  beforeAll(async () => {
    const moduleRef = await Test.createTestingModule({ imports: [AppModule] }).compile();
    app = moduleRef.createNestApplication();
    configureApp(app);
    await app.init();
    pool = app.get<Pool>(PG_POOL);
    // 0017 起 profiles.user_id 有 users 外键：header 鉴权用例需先补齐账号行
    await ensureTestUsers(pool, USERS);
    await cleanup();
  });

  afterAll(async () => {
    if (pool) {
      await cleanup();
    }
    if (app) {
      await app.close();
    }
  });

  async function cleanup(): Promise<void> {
    for (const userId of USERS) {
      await pool.query('DELETE FROM workout_sessions WHERE user_id = $1', [userId]);
      await pool.query('DELETE FROM plans WHERE user_id = $1', [userId]);
      await pool.query('DELETE FROM profiles WHERE user_id = $1', [userId]);
    }
  }

  async function createProfile(
    userId: string,
    overrides: Record<string, unknown> = {},
  ): Promise<Record<string, unknown>> {
    const response = await request(app.getHttpServer())
      .post('/api/v1/profiles')
      .set('X-User-Id', userId)
      .send({
        goal: 'muscle_gain',
        goalCycleWeeks: 8,
        experienceLevel: 'beginner',
        schedule: { sessionsPerWeek: 3, sessionMinutes: 45 },
        body: { heightCm: 175, weightKg: 70 },
        demographics: { birthYear: 1995, sex: 'male' },
        consent: { dataProcessingVersion: 'v1' },
        ...overrides,
      });
    expect(response.status).toBe(201);
    return response.body as Record<string, unknown>;
  }

  async function createPlan(
    userId: string,
    profileVersion: number,
  ): Promise<Record<string, unknown>> {
    const response = await request(app.getHttpServer())
      .post('/api/v1/plans')
      .set('X-User-Id', userId)
      .send({ profileVersion });
    expect(response.status).toBe(201);
    return response.body as Record<string, unknown>;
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
        if (session.sessionType !== 'training') continue;
        const main = session.blocks.find((block) => block.type === 'main');
        const exercises = main?.exercises ?? [];
        const plannedSets = exercises.reduce((total, exercise) => total + exercise.sets, 0);
        if (plannedSets === 0) continue;
        return {
          planId: plan.id as string,
          weekIndex: week.weekIndex,
          dayOfWeek: session.dayOfWeek,
          plannedSets,
          alternative: exercises[0]?.alternatives[0]?.exerciseId ?? null,
        };
      }
    }
    throw new Error('计划中未找到训练日');
  }

  async function bootstrapUser(userId: string): Promise<PlanSessionRef> {
    const profile = await createProfile(userId);
    const plan = await createPlan(userId, profile.version as number);
    return findTrainingSession(plan);
  }

  async function start(userId: string, ref: PlanSessionRef): Promise<request.Response> {
    return request(app.getHttpServer())
      .post('/api/v1/training-sessions')
      .set('X-User-Id', userId)
      .send({ planId: ref.planId, weekIndex: ref.weekIndex, dayOfWeek: ref.dayOfWeek });
  }

  it('开始训练：会话与版本快照落库，current 可续训', async () => {
    const ref = await bootstrapUser(USER_SESSION);
    const started = await start(USER_SESSION, ref);
    expect(started.status).toBe(201);
    expect(started.body.sessionKey).toBe(`${ref.planId}:${ref.weekIndex}:${ref.dayOfWeek}`);
    expect(started.body.plannedSets).toBe(ref.plannedSets);

    const row = await pool.query<{
      plan_id: string;
      plan_row_version: number;
      profile_version: number;
      ruleset_version: string;
      status: string;
      session_snapshot: { exercises: unknown[] };
    }>(
      `SELECT plan_id, plan_row_version, profile_version, ruleset_version, status, session_snapshot
         FROM workout_sessions WHERE id = $1 AND user_id = $2`,
      [started.body.id, USER_SESSION],
    );
    expect(row.rows[0]).toMatchObject({
      plan_id: ref.planId,
      plan_row_version: 1,
      profile_version: 1,
      ruleset_version: 'rules-v1',
      status: 'in_progress',
    });
    expect(row.rows[0]?.session_snapshot.exercises.length).toBeGreaterThan(0);

    const current = await request(app.getHttpServer())
      .get('/api/v1/training-sessions/current')
      .set('X-User-Id', USER_SESSION);
    expect(current.status).toBe(200);
    expect(current.body.id).toBe(started.body.id);
  });

  it('组记录：同一 set 重复提交只保留一行并刷新计数', async () => {
    const active = await request(app.getHttpServer())
      .get('/api/v1/training-sessions/current')
      .set('X-User-Id', USER_SESSION);
    expect(active.status).toBe(200);
    const sessionId = active.body.id as string;

    const first = await request(app.getHttpServer())
      .post(`/api/v1/training-sessions/${sessionId}/sets`)
      .set('X-User-Id', USER_SESSION)
      .send({ exerciseIndex: 0, setIndex: 1, status: 'completed', actualReps: 10 });
    expect(first.status).toBe(201);

    const second = await request(app.getHttpServer())
      .post(`/api/v1/training-sessions/${sessionId}/sets`)
      .set('X-User-Id', USER_SESSION)
      .send({ exerciseIndex: 0, setIndex: 1, status: 'completed', actualReps: 12, rpe: 8 });
    expect(second.status).toBe(201);
    expect(second.body.progress.completedSets).toBe(1);

    const rows = await pool.query<{ id: string; actual_reps: number }>(
      'SELECT id, actual_reps FROM workout_set_logs WHERE session_id = $1',
      [sessionId],
    );
    expect(rows.rowCount).toBe(1);
    expect(rows.rows[0]?.actual_reps).toBe(12);

    const sessionRow = await pool.query<{ completed_sets: number; completion_rate: string }>(
      'SELECT completed_sets, completion_rate FROM workout_sessions WHERE id = $1',
      [sessionId],
    );
    expect(sessionRow.rows[0]?.completed_sets).toBe(1);
    expect(Number(sessionRow.rows[0]?.completion_rate)).toBeGreaterThan(0);
  });

  it('替换动作：计划外动作被 409 REPLACEMENT_NOT_ALLOWED 拒绝', async () => {
    const active = await request(app.getHttpServer())
      .get('/api/v1/training-sessions/current')
      .set('X-User-Id', USER_SESSION);
    const rejected = await request(app.getHttpServer())
      .post(`/api/v1/training-sessions/${active.body.id}/sets`)
      .set('X-User-Id', USER_SESSION)
      .send({
        exerciseIndex: 0,
        setIndex: 2,
        status: 'completed',
        actualReps: 8,
        performedExerciseId: 'ex_barbell_snatch',
      });
    expect(rejected.status).toBe(409);
    expect(rejected.body.error.code).toBe('REPLACEMENT_NOT_ALLOWED');
  });

  it('红旗症状：会话终止且 S3 字段仅以密文落库', async () => {
    const active = await request(app.getHttpServer())
      .get('/api/v1/training-sessions/current')
      .set('X-User-Id', USER_SESSION);
    const feedback = await request(app.getHttpServer())
      .post(`/api/v1/training-sessions/${active.body.id}/feedback`)
      .set('X-User-Id', USER_SESSION)
      .send({ painScore: 8, painArea: 'chest', symptomCodes: ['chest_pain'] });
    expect(feedback.status).toBe(201);
    expect(feedback.body.effectiveLevel).toBe('L3');
    expect(feedback.body.serverLevel).toBe('L3');
    expect(feedback.body.sessionStatus).toBe('aborted');

    const sessionRow = await pool.query<{
      status: string;
      stop_reason: string;
      pain_area_enc: string | null;
      symptom_codes_enc: string | null;
    }>(
      `SELECT status, stop_reason, pain_area_enc, symptom_codes_enc
         FROM workout_sessions WHERE id = $1`,
      [active.body.id],
    );
    expect(sessionRow.rows[0]).toMatchObject({ status: 'aborted', stop_reason: 'red_flag' });
    const painEnc = sessionRow.rows[0]?.pain_area_enc ?? '';
    const symptomEnc = sessionRow.rows[0]?.symptom_codes_enc ?? '';
    expect(painEnc).not.toContain('chest');
    expect(symptomEnc).not.toContain('chest_pain');
    expect(painEnc.length).toBeGreaterThan(20);

    const events = await pool.query<{ level: string; action: string }>(
      'SELECT level, action FROM workout_safety_events WHERE session_id = $1',
      [active.body.id],
    );
    expect(events.rowCount).toBe(1);
    expect(events.rows[0]).toMatchObject({ level: 'L3', action: 'aborted_session' });
  });

  it('L3 冷却与终态：0–24h 硬阻断、finish 409、等级/文案版本落库', async () => {
    const ref = await bootstrapUser(USER_COOLDOWN);
    const started = await start(USER_COOLDOWN, ref);
    expect(started.status).toBe(201);
    const sessionId = started.body.id as string;

    const feedback = await request(app.getHttpServer())
      .post(`/api/v1/training-sessions/${sessionId}/feedback`)
      .set('X-User-Id', USER_COOLDOWN)
      .send({ symptomCodes: ['chest_pain'], painScore: 2 });
    expect(feedback.status).toBe(201);
    expect(feedback.body.effectiveLevel).toBe('L3');

    const row = await pool.query<{
      status: string;
      effective_level: string | null;
      level_source: string | null;
      safety_copy_version: string;
      ended_at: Date | null;
    }>(
      `SELECT status, effective_level, level_source, safety_copy_version, ended_at
         FROM workout_sessions WHERE id = $1`,
      [sessionId],
    );
    expect(row.rows[0]).toMatchObject({
      status: 'aborted',
      effective_level: 'L3',
      // 本请求未传 clientLevel，最终等级由服务端判定
      level_source: 'server',
      safety_copy_version: 'safety-copy-v1',
    });
    expect(row.rows[0]?.ended_at).not.toBeNull();

    const blocked = await start(USER_COOLDOWN, ref);
    expect(blocked.status).toBe(409);
    expect(blocked.body.error.code).toBe('SESSION_SAFETY_COOLDOWN');
    expect(blocked.body.error.details[1].retryAfterSec).toBeGreaterThan(0);

    const finish = await request(app.getHttpServer())
      .post(`/api/v1/training-sessions/${sessionId}/finish`)
      .set('X-User-Id', USER_COOLDOWN)
      .set('Idempotency-Key', 'db-finish-l3-0001')
      .send({ sessionRpe: 6, painScore: 0, version: 2 });
    expect(finish.status).toBe(409);
    expect(finish.body.error.code).toBe('SESSION_STATE_CONFLICT');
    expect(finish.body.error.details[0].effectiveLevel).toBe('L3');
    expect(finish.body.error.details[0].safetyEventId).toBeDefined();

    // 24–72h：冷却基准为事件 server_recorded_at（N-02），回拨 30h 后允许开始但强制确认
    const event = await pool.query<{ id: string }>(
      `SELECT id FROM workout_safety_events
        WHERE session_id = $1 AND effective_level = 'L3'
        ORDER BY server_recorded_at DESC LIMIT 1`,
      [sessionId],
    );
    expect(event.rowCount).toBe(1);
    await pool.query(
      `UPDATE workout_safety_events SET server_recorded_at = now() - interval '30 hours'
        WHERE id = $1`,
      [event.rows[0]?.id],
    );
    const missingAck = await start(USER_COOLDOWN, ref);
    expect(missingAck.status).toBe(400);
    expect(missingAck.body.error.code).toBe('SAFETY_ACK_REQUIRED');

    const confirm = await request(app.getHttpServer())
      .post('/api/v1/training-sessions')
      .set('X-User-Id', USER_COOLDOWN)
      .send({
        planId: ref.planId,
        weekIndex: ref.weekIndex,
        dayOfWeek: ref.dayOfWeek,
        safetyStopAcknowledged: true,
        acknowledgedSafetyEventId: event.rows[0]?.id,
      });
    expect(confirm.status).toBe(201);
    expect(confirm.body.safetyCooldownNotice).toBe(true);
    expect(confirm.body.continuedAfterSafetyStop).toBe(true);
    expect(confirm.body.acknowledgedSafetyEventId).toBe(event.rows[0]?.id);

    const ackRow = await pool.query<{
      safety_stop_acknowledged_at: Date | null;
      acknowledged_safety_event_id: string | null;
    }>(
      `SELECT safety_stop_acknowledged_at, acknowledged_safety_event_id
         FROM workout_sessions WHERE id = $1`,
      [confirm.body.id],
    );
    expect(ackRow.rows[0]?.safety_stop_acknowledged_at).not.toBeNull();
    expect(ackRow.rows[0]?.acknowledged_safety_event_id).toBe(event.rows[0]?.id);
  });

  it('离线安全停止标记：只落标记与原因分类，不接受 S3 明文', async () => {
    const ref = await bootstrapUser(USER_OFFLINE);
    const started = await start(USER_OFFLINE, ref);
    expect(started.status).toBe(201);
    const sessionId = started.body.id as string;

    const leaked = await request(app.getHttpServer())
      .post(`/api/v1/training-sessions/${sessionId}/feedback`)
      .set('X-User-Id', USER_OFFLINE)
      .send({ symptomDetailLost: true, painScore: 5, reasonCategory: 'chest_symptom' });
    expect(leaked.status).toBe(400);
    expect(leaked.body.error.code).toBe('CLIENT_PAYLOAD_INVALID');

    const marker = await request(app.getHttpServer())
      .post(`/api/v1/training-sessions/${sessionId}/feedback`)
      .set('X-User-Id', USER_OFFLINE)
      .send({ symptomDetailLost: true, reasonCategory: 'chest_symptom' });
    expect(marker.status).toBe(201);
    expect(marker.body.effectiveLevel).toBe('L3');
    expect(marker.body.messageCode).toBe('SAFETY_STOP_UNKNOWN_SYMPTOM');

    const event = await pool.query<{
      level: string;
      symptom_detail_lost: boolean;
      reason_category: string | null;
      pain_score: number | null;
      symptom_codes_enc: string | null;
    }>(
      `SELECT level, symptom_detail_lost, reason_category, pain_score, symptom_codes_enc
         FROM workout_safety_events WHERE session_id = $1`,
      [sessionId],
    );
    expect(event.rows[0]).toMatchObject({
      level: 'L3',
      symptom_detail_lost: true,
      reason_category: 'chest_symptom',
      pain_score: null,
      symptom_codes_enc: null,
    });
  });

  it('高危画像：开始训练被 409 START_BLOCKED 拦截', async () => {
    const profile = await createProfile(USER_HIGH_RISK, {
      health: {
        vitals: { systolicBp: 150, diastolicBp: 95 },
        cardiovascularSymptoms: ['chest_pain'],
      },
      consent: { dataProcessingVersion: 'v1', sensitiveProcessingVersion: 'v1' },
    });
    const plan = await createPlan(USER_HIGH_RISK, profile.version as number);
    expect(plan.restrictionLevel).toBe('medical_clearance_required');
    const ref = findTrainingSession(plan);

    const started = await start(USER_HIGH_RISK, ref);
    expect(started.status).toBe(409);
    expect(started.body.error.code).toBe('START_BLOCKED');
    expect(started.body.error.details[0].reason).toBe('MEDICAL_CLEARANCE_REQUIRED');
  });

  it('结束打卡：完成度计算、未记录组补 skipped、幂等重放', async () => {
    const ref = await bootstrapUser(USER_FINISH);
    const started = await start(USER_FINISH, ref);
    expect(started.status).toBe(201);
    const sessionId = started.body.id as string;

    await request(app.getHttpServer())
      .post(`/api/v1/training-sessions/${sessionId}/sets`)
      .set('X-User-Id', USER_FINISH)
      .send({ exerciseIndex: 0, setIndex: 1, status: 'completed', actualReps: 10 });

    const finished = await request(app.getHttpServer())
      .post(`/api/v1/training-sessions/${sessionId}/finish`)
      .set('X-User-Id', USER_FINISH)
      .set('Idempotency-Key', 'db-finish-key-0001')
      .send({ sessionRpe: 6, painScore: 0, version: 1 });
    expect(finished.status).toBe(201);
    expect(finished.body).toMatchObject({
      status: 'completed',
      plannedSets: ref.plannedSets,
      completedSets: 1,
      skippedSets: ref.plannedSets - 1,
    });

    const replay = await request(app.getHttpServer())
      .post(`/api/v1/training-sessions/${sessionId}/finish`)
      .set('X-User-Id', USER_FINISH)
      .set('Idempotency-Key', 'db-finish-key-0001')
      .send({ sessionRpe: 6, painScore: 0, version: 1 });
    expect(replay.status).toBe(201);
    expect(replay.body.completionRate).toBe(finished.body.completionRate);

    const sets = await pool.query<{ status: string }>(
      'SELECT status FROM workout_set_logs WHERE session_id = $1',
      [sessionId],
    );
    expect(sets.rowCount).toBe(ref.plannedSets);
    expect(sets.rows.filter((row) => row.status === 'skipped')).toHaveLength(ref.plannedSets - 1);
  });

  it('周统计：当前周聚合计划场次、完成场次与完成组', async () => {
    const stats = await request(app.getHttpServer())
      .get('/api/v1/training-stats/weekly?weeks=1')
      .set('X-User-Id', USER_FINISH);
    expect(stats.status).toBe(200);
    expect(stats.body.weekCount).toBe(1);
    expect(stats.body.weeks[0]).toMatchObject({
      planWeekIndex: 1,
      completedSessions: 1,
      isCurrent: true,
    });
    expect(stats.body.weeks[0].plannedSessions).toBeGreaterThan(0);
    expect(stats.body.weeks[0].totalCompletedSets).toBe(1);
    expect(stats.body.streak.currentWeeks).toBe(0);
  });

  it('会话期间画像更新：数据库标记 profile_changed_during 且不中断', async () => {
    const profile = await createProfile(USER_STALE);
    const plan = await createPlan(USER_STALE, profile.version as number);
    const ref = findTrainingSession(plan);
    const started = await start(USER_STALE, ref);
    expect(started.status).toBe(201);

    const updated = await request(app.getHttpServer())
      .patch(`/api/v1/profiles/${profile.id}`)
      .set('X-User-Id', USER_STALE)
      .send({ version: 1, schedule: { sessionsPerWeek: 3, sessionMinutes: 50 } });
    expect(updated.status).toBe(200);

    const recorded = await request(app.getHttpServer())
      .post(`/api/v1/training-sessions/${started.body.id}/sets`)
      .set('X-User-Id', USER_STALE)
      .send({ exerciseIndex: 0, setIndex: 1, status: 'completed', actualReps: 9 });
    expect(recorded.status).toBe(201);

    const row = await pool.query<{
      stale_during_session: boolean;
      profile_changed_during: boolean;
      status: string;
    }>(
      `SELECT stale_during_session, profile_changed_during, status
         FROM workout_sessions WHERE id = $1`,
      [started.body.id],
    );
    expect(row.rows[0]).toMatchObject({
      stale_during_session: true,
      profile_changed_during: true,
      status: 'in_progress',
    });
  });
});
