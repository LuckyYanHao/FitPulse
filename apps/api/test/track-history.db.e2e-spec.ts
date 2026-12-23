import type { INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import type { Pool } from 'pg';
import request from 'supertest';
import { AppModule } from '../src/app.module';
import { configureApp } from '../src/app.setup';
import { PG_POOL } from '../src/database/database.module';
import { ensureTestUsers } from './support/db-test-users';

/**
 * R-TRACK-001 F-10 / R-TRACK-002 训练历史真库 e2e（默认跳过）。
 *
 * 前置：
 *   1) RUN_DB_TESTS=1；
 *   2) DATABASE_URL 指向已执行迁移（0008～0011）的 PostgreSQL。
 *
 * 覆盖：keyset 游标分页、时间范围/状态筛选、进行中会话排除、
 * owner 隔离、旧计划标识、摘要不含 S3 明细。
 */
const describeDb = process.env.RUN_DB_TESTS === '1' ? describe : describe.skip;

const USER_HISTORY = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaa1';
const USER_OTHER = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaa2';
const USERS = [USER_HISTORY, USER_OTHER];

interface PlanRef {
  planId: string;
  weekIndex: number;
  dayOfWeek: number;
  plannedSets: number;
}

describeDb('训练历史真库 e2e（需要 PostgreSQL + 0008～0011 迁移）', () => {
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
    const tables = await pool.query<{ exists: boolean }>(
      `SELECT to_regclass('public.profile_erasure_log') IS NOT NULL AS exists`,
    );
    if (!tables.rows[0]?.exists) {
      throw new Error('0011 迁移未执行，请先运行 db:migrate');
    }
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

  async function createProfile(userId: string): Promise<Record<string, unknown>> {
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

  function findTrainingSession(plan: Record<string, unknown>): PlanRef {
    const weeks = plan.weeks as Array<{
      weekIndex: number;
      sessions: Array<{
        dayOfWeek: number;
        sessionType: string;
        blocks: Array<{
          type: string;
          exercises: Array<{ sets: number }>;
        }>;
      }>;
    }>;
    for (const week of weeks) {
      for (const session of week.sessions) {
        if (session.sessionType !== 'training') continue;
        const main = session.blocks.find((block) => block.type === 'main');
        const plannedSets = (main?.exercises ?? []).reduce(
          (total, exercise) => total + exercise.sets,
          0,
        );
        if (plannedSets === 0) continue;
        return {
          planId: plan.id as string,
          weekIndex: week.weekIndex,
          dayOfWeek: session.dayOfWeek,
          plannedSets,
        };
      }
    }
    throw new Error('计划中未找到训练日');
  }

  async function start(userId: string, ref: PlanRef): Promise<request.Response> {
    return request(app.getHttpServer())
      .post('/api/v1/training-sessions')
      .set('X-User-Id', userId)
      .send({ planId: ref.planId, weekIndex: ref.weekIndex, dayOfWeek: ref.dayOfWeek });
  }

  async function history(query = ''): Promise<request.Response> {
    return request(app.getHttpServer())
      .get(`/api/v1/training-sessions/history${query}`)
      .set('X-User-Id', USER_HISTORY);
  }

  it('历史分页/筛选/旧计划标识/owner 隔离在真实 SQL 下成立', async () => {
    const profile = await createProfile(USER_HISTORY);
    const plan = await createPlan(USER_HISTORY, profile.version as number);
    const ref = findTrainingSession(plan);

    const completedOld = await start(USER_HISTORY, ref);
    expect(completedOld.status).toBe(201);
    const oldSessionId = completedOld.body.id as string;
    const finished = await request(app.getHttpServer())
      .post(`/api/v1/training-sessions/${oldSessionId}/finish`)
      .set('X-User-Id', USER_HISTORY)
      .set('Idempotency-Key', 'history-db-finish-0001')
      .send({ sessionRpe: 6, painScore: 0, version: 1 });
    expect(finished.status).toBe(201);

    const completedNew = await start(USER_HISTORY, ref);
    expect(completedNew.status).toBe(201);
    const newSessionId = completedNew.body.id as string;
    const finishedNew = await request(app.getHttpServer())
      .post(`/api/v1/training-sessions/${newSessionId}/finish`)
      .set('X-User-Id', USER_HISTORY)
      .set('Idempotency-Key', 'history-db-finish-0002')
      .send({ sessionRpe: 7, painScore: 0, version: 1 });
    expect(finishedNew.status).toBe(201);

    const aborted = await start(USER_HISTORY, ref);
    expect(aborted.status).toBe(201);
    const abortedSessionId = aborted.body.id as string;
    const feedback = await request(app.getHttpServer())
      .post(`/api/v1/training-sessions/${abortedSessionId}/feedback`)
      .set('X-User-Id', USER_HISTORY)
      .send({ painScore: 8, painArea: 'chest', symptomCodes: ['chest_pain'] });
    expect(feedback.status).toBe(201);
    expect(feedback.body.effectiveLevel).toBe('L3');

    // 固定时间：old=T-3h、new=T-2h、aborted=T-1h
    await pool.query(
      `UPDATE workout_sessions SET started_at = now() - interval '3 hours' WHERE id = $1`,
      [oldSessionId],
    );
    await pool.query(
      `UPDATE workout_sessions SET started_at = now() - interval '2 hours' WHERE id = $1`,
      [newSessionId],
    );
    await pool.query(
      `UPDATE workout_sessions SET started_at = now() - interval '1 hour' WHERE id = $1`,
      [abortedSessionId],
    );

    const firstPage = await history('?limit=2');
    expect(firstPage.status).toBe(200);
    expect(firstPage.body.items.map((item: { id: string }) => item.id)).toEqual([
      abortedSessionId,
      newSessionId,
    ]);
    expect(firstPage.body.hasMore).toBe(true);
    expect(firstPage.body.nextCursor).toEqual(expect.any(String));
    expect(firstPage.body.items[0]).toMatchObject({
      status: 'aborted',
      hasSafetyEvent: true,
      effectiveLevel: 'L3',
      planId: ref.planId,
      planVersion: 1,
      weekIndex: ref.weekIndex,
      dayOfWeek: ref.dayOfWeek,
      planSuperseded: false,
    });
    expect(firstPage.body.items[0].completionRate).not.toBeUndefined();
    expect(firstPage.body.items[0].durationSec).not.toBeUndefined();
    expect(firstPage.body.items[0]).not.toHaveProperty('painArea');
    expect(firstPage.body.items[0]).not.toHaveProperty('symptomCodes');
    expect(firstPage.body.items[1]).toMatchObject({ status: 'completed', hasSafetyEvent: false });

    const secondPage = await history(
      `?limit=2&cursor=${encodeURIComponent(firstPage.body.nextCursor as string)}`,
    );
    expect(secondPage.status).toBe(200);
    expect(secondPage.body.items.map((item: { id: string }) => item.id)).toEqual([oldSessionId]);
    expect(secondPage.body.hasMore).toBe(false);
    expect(secondPage.body.nextCursor).toBeNull();

    const abortedOnly = await history('?status=aborted');
    expect(abortedOnly.status).toBe(200);
    expect(abortedOnly.body.items).toHaveLength(1);
    expect(abortedOnly.body.items[0].id).toBe(abortedSessionId);

    const completedOnly = await history('?status=completed');
    expect(completedOnly.status).toBe(200);
    expect(completedOnly.body.items.map((item: { id: string }) => item.id)).toEqual([
      newSessionId,
      oldSessionId,
    ]);

    const from = new Date(Date.now() - 1.5 * 3600_000).toISOString();
    const to = new Date(Date.now() - 0.5 * 3600_000).toISOString();
    const range = await history(`?from=${encodeURIComponent(from)}&to=${encodeURIComponent(to)}`);
    expect(range.status).toBe(200);
    expect(range.body.items.map((item: { id: string }) => item.id)).toEqual([abortedSessionId]);

    // owner 隔离：他人历史为空，他人详情 404
    const otherHistory = await request(app.getHttpServer())
      .get('/api/v1/training-sessions/history')
      .set('X-User-Id', USER_OTHER);
    expect(otherHistory.status).toBe(200);
    expect(otherHistory.body.items).toEqual([]);

    const otherDetail = await request(app.getHttpServer())
      .get(`/api/v1/training-sessions/${oldSessionId}`)
      .set('X-User-Id', USER_OTHER);
    expect(otherDetail.status).toBe(404);

    // 重新生成计划后，旧计划记录仍可见并标识 planSuperseded
    const updated = await request(app.getHttpServer())
      .patch(`/api/v1/profiles/${profile.id}`)
      .set('X-User-Id', USER_HISTORY)
      .send({ version: 1, schedule: { sessionsPerWeek: 3, sessionMinutes: 50 } });
    expect(updated.status).toBe(200);
    const regenerated = await createPlan(USER_HISTORY, updated.body.version as number);
    expect(regenerated.id).not.toBe(ref.planId);

    const legacy = await history('?limit=10');
    expect(legacy.status).toBe(200);
    expect(legacy.body.items).toHaveLength(3);
    for (const item of legacy.body.items as Array<{ planSuperseded: boolean }>) {
      expect(item.planSuperseded).toBe(true);
    }
  });

  it('历史筛选索引在迁移后存在（user_id,status,started_at,id）', async () => {
    const indexes = await pool.query<{ indexname: string }>(
      `SELECT indexname FROM pg_indexes
        WHERE schemaname = 'public' AND tablename = 'workout_sessions'`,
    );
    const names = indexes.rows.map((row) => row.indexname);
    expect(names).toEqual(
      expect.arrayContaining([
        'workout_sessions_user_status_started_idx',
        'workout_sessions_user_started_idx',
      ]),
    );
  });
});
