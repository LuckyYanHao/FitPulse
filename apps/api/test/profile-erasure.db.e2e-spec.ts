import type { INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import { randomUUID } from 'node:crypto';
import type { Pool } from 'pg';
import request from 'supertest';
import { AppModule } from '../src/app.module';
import { configureApp } from '../src/app.setup';
import { PG_POOL } from '../src/database/database.module';
import { ensureTestUsers } from './support/db-test-users';

/**
 * R-PROFILE-001 F-11 撤回与删除真库 e2e（默认跳过）。
 *
 * 前置：
 *   1) RUN_DB_TESTS=1；
 *   2) DATABASE_URL 指向已执行迁移（0001～0017）的 PostgreSQL。
 *
 * 覆盖：画像物理删除 + 计划/训练/组记录/安全事件级联、删除审计不含健康字段、
 * 回执幂等、owner 隔离、并发删除只落一条审计、删除后可重新建档、
 * 软删画像一并物理删除（R-USER-002 B-01）。
 */
const describeDb = process.env.RUN_DB_TESTS === '1' ? describe : describe.skip;

// profile_erasure_log 自 0017 起 append-only，测试无法再按固定 user_id 清理审计行；
// 改为每次运行生成独立 UUID，避免历史审计与本次断言互相干扰。
const USER_DELETE = randomUUID();
const USER_UNTOUCHED = randomUUID();
const USER_CONCURRENT = randomUUID();
const USER_SOFT_DELETED = randomUUID();
const USERS = [USER_DELETE, USER_UNTOUCHED, USER_CONCURRENT, USER_SOFT_DELETED];

const SENSITIVE_COLUMN_PATTERN =
  /(pain|symptom|health|weight|height|payload|note|birth|sex|consent|injur|condition|medicat)/i;

describeDb('画像撤回与删除真库 e2e（需要 PostgreSQL + 0011 迁移）', () => {
  let app: INestApplication;
  let pool: Pool;

  beforeAll(async () => {
    const moduleRef = await Test.createTestingModule({ imports: [AppModule] }).compile();
    app = moduleRef.createNestApplication();
    configureApp(app);
    await app.init();
    pool = app.get<Pool>(PG_POOL);
    const tables = await pool.query<{ exists: boolean }>(
      `SELECT to_regclass('public.profile_erasure_log') IS NOT NULL AS exists`,
    );
    if (!tables.rows[0]?.exists) {
      throw new Error('0011 迁移未执行，请先运行 db:migrate');
    }
    // 0017 起 profiles.user_id 有 users 外键：cleanup 会连带删除占位账号，故先清理再补账号
    await cleanup();
    await ensureTestUsers(pool, USERS);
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
    // profile_erasure_log 自 0017 起 append-only（UPDATE/DELETE 均被触发器拒绝），
    // 连测试也不能清理；按每次运行随机 user_id 隔离，避免跨次运行互相影响。
    for (const userId of USERS) {
      await pool.query('DELETE FROM workout_sessions WHERE user_id = $1', [userId]);
      await pool.query('DELETE FROM plans WHERE user_id = $1', [userId]);
      await pool.query('DELETE FROM profiles WHERE user_id = $1', [userId]);
      await pool.query('DELETE FROM users WHERE id = $1', [userId]);
    }
  }

  async function createProfile(userId: string): Promise<Record<string, unknown>> {
    const response = await request(app.getHttpServer())
      .post('/api/v1/profiles')
      .set('X-User-Id', userId)
      .send({
        goal: 'fat_loss',
        goalCycleWeeks: 8,
        experienceLevel: 'beginner',
        schedule: { sessionsPerWeek: 3, sessionMinutes: 45 },
        body: { heightCm: 170, weightKg: 72 },
        demographics: { birthYear: 1992, sex: 'female' },
        health: { injuries: [{ area: 'knee', code: 'meniscus_tear', status: 'recovering' }] },
        consent: { dataProcessingVersion: 'v1', sensitiveProcessingVersion: 'v1' },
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

  function findTrainingSession(plan: Record<string, unknown>): {
    planId: string;
    weekIndex: number;
    dayOfWeek: number;
  } {
    const weeks = plan.weeks as Array<{
      weekIndex: number;
      sessions: Array<{
        dayOfWeek: number;
        sessionType: string;
        blocks: Array<{ type: string; exercises: Array<{ sets: number }> }>;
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
        };
      }
    }
    throw new Error('计划中未找到训练日');
  }

  async function seedTrainingData(userId: string): Promise<{ sessionId: string }> {
    const profile = await createProfile(userId);
    const plan = await createPlan(userId, profile.version as number);
    const ref = findTrainingSession(plan);
    const started = await request(app.getHttpServer())
      .post('/api/v1/training-sessions')
      .set('X-User-Id', userId)
      .send(ref);
    expect(started.status).toBe(201);
    const sessionId = started.body.id as string;

    const set = await request(app.getHttpServer())
      .post(`/api/v1/training-sessions/${sessionId}/sets`)
      .set('X-User-Id', userId)
      .send({ exerciseIndex: 0, setIndex: 1, status: 'completed', actualReps: 10 });
    expect(set.status).toBe(201);

    const feedback = await request(app.getHttpServer())
      .post(`/api/v1/training-sessions/${sessionId}/feedback`)
      .set('X-User-Id', userId)
      .send({ painScore: 8, painArea: 'chest', symptomCodes: ['chest_pain'] });
    expect(feedback.status).toBe(201);
    expect(feedback.body.effectiveLevel).toBe('L3');
    return { sessionId };
  }

  async function rowCount(table: string, where: string, params: unknown[]): Promise<number> {
    const result = await pool.query<{ count: string }>(
      `SELECT count(*) AS count FROM ${table} WHERE ${where}`,
      params,
    );
    return Number(result.rows[0]?.count ?? 0);
  }

  it('硬删画像并级联计划/训练数据，审计不含健康值且重复删除幂等', async () => {
    const { sessionId } = await seedTrainingData(USER_DELETE);
    const untouched = await createProfile(USER_UNTOUCHED);

    // owner 隔离：删除他人只影响自己的数据
    const deleteOther = await request(app.getHttpServer())
      .delete('/api/v1/profiles/me')
      .set('X-User-Id', USER_UNTOUCHED);
    expect(deleteOther.status).toBe(200);
    expect(deleteOther.body.erased).toBe(true);
    expect(
      await rowCount('profiles', 'id = $1 AND user_id = $2', [
        untouched.id as string,
        USER_UNTOUCHED,
      ]),
    ).toBe(0);

    const erased = await request(app.getHttpServer())
      .delete('/api/v1/profiles/me')
      .set('X-User-Id', USER_DELETE)
      .set('X-Request-Id', 'erase-trace-001');
    expect(erased.status).toBe(200);
    expect(erased.headers['cache-control']).toBe('no-store');
    expect(erased.body).toMatchObject({
      erased: true,
      alreadyErased: false,
      deleted: {
        profiles: 1,
        plans: 1,
        workoutSessions: 1,
        workoutSetLogs: 1,
        workoutSafetyEvents: 1,
      },
    });
    expect(erased.body.receiptId).toMatch(/^[0-9a-f-]{36}$/);
    expect(erased.body.scope).toEqual(
      expect.arrayContaining([
        'profile',
        'profile_risk_flags',
        'profile_access_log',
        'plans',
        'workout_sessions',
        'workout_set_logs',
        'workout_safety_events',
      ]),
    );

    // 物理删除 + 外键级联全部生效
    expect(await rowCount('profiles', 'user_id = $1', [USER_DELETE])).toBe(0);
    expect(await rowCount('profile_risk_flags', 'profile_id = $1', [erased.body.profileId])).toBe(
      0,
    );
    expect(await rowCount('plans', 'user_id = $1', [USER_DELETE])).toBe(0);
    expect(await rowCount('workout_sessions', 'user_id = $1', [USER_DELETE])).toBe(0);
    expect(await rowCount('workout_set_logs', 'user_id = $1', [USER_DELETE])).toBe(0);
    expect(await rowCount('workout_safety_events', 'user_id = $1', [USER_DELETE])).toBe(0);
    expect(await rowCount('profile_access_log', 'actor_user_id = $1', [USER_DELETE])).toBe(0);
    expect(await rowCount('workout_sessions', 'id = $1', [sessionId])).toBe(0);

    const me = await request(app.getHttpServer())
      .get('/api/v1/profiles/me')
      .set('X-User-Id', USER_DELETE);
    expect(me.status).toBe(404);

    // 删除审计：只含范围/计数/追踪 ID，且表结构不存在健康字段列
    const audit = await pool.query<Record<string, unknown>>(
      'SELECT * FROM profile_erasure_log WHERE id = $1',
      [erased.body.receiptId],
    );
    expect(audit.rowCount).toBe(1);
    expect(audit.rows[0]).toMatchObject({
      user_id: USER_DELETE,
      profile_id: expect.any(String),
      request_id: 'erase-trace-001',
      deleted_profiles: 1,
      deleted_plans: 1,
      deleted_sessions: 1,
      deleted_set_logs: 1,
      deleted_safety_events: 1,
      source: 'api',
    });
    expect(JSON.stringify(audit.rows[0])).not.toContain('chest_pain');
    expect(JSON.stringify(audit.rows[0])).not.toContain('meniscus_tear');

    const columns = await pool.query<{ column_name: string }>(
      `SELECT column_name FROM information_schema.columns
        WHERE table_schema = 'public' AND table_name = 'profile_erasure_log'`,
    );
    const sensitiveColumns = columns.rows
      .map((row) => row.column_name)
      .filter((name) => SENSITIVE_COLUMN_PATTERN.test(name));
    expect(sensitiveColumns).toEqual([]);

    // 幂等重放：同一回执，不再新增审计
    const replay = await request(app.getHttpServer())
      .delete('/api/v1/profiles/me')
      .set('X-User-Id', USER_DELETE);
    expect(replay.status).toBe(200);
    expect(replay.body).toMatchObject({
      erased: false,
      alreadyErased: true,
      receiptId: erased.body.receiptId,
    });
    expect(await rowCount('profile_erasure_log', 'user_id = $1', [USER_DELETE])).toBe(1);

    // 硬删除后可重新建档（部分唯一索引允许）
    const recreated = await createProfile(USER_DELETE);
    expect(recreated.id).toEqual(expect.any(String));
    const erasedAgain = await request(app.getHttpServer())
      .delete('/api/v1/profiles/me')
      .set('X-User-Id', USER_DELETE);
    expect(erasedAgain.status).toBe(200);
    expect(erasedAgain.body.erased).toBe(true);
    expect(erasedAgain.body.receiptId).not.toBe(erased.body.receiptId);
    expect(await rowCount('profile_erasure_log', 'user_id = $1', [USER_DELETE])).toBe(2);
  });

  it('并发删除同一用户只产生一条删除审计，两次均返回 200', async () => {
    await createProfile(USER_CONCURRENT);
    const server = app.getHttpServer();
    const [left, right] = await Promise.all([
      request(server).delete('/api/v1/profiles/me').set('X-User-Id', USER_CONCURRENT),
      request(server).delete('/api/v1/profiles/me').set('X-User-Id', USER_CONCURRENT),
    ]);

    expect(left.status).toBe(200);
    expect(right.status).toBe(200);
    const erasedFlags = [left.body.erased, right.body.erased].sort();
    expect(erasedFlags).toEqual([false, true]);
    expect(left.body.receiptId).toBe(right.body.receiptId);
    expect(await rowCount('profile_erasure_log', 'user_id = $1', [USER_CONCURRENT])).toBe(1);
    expect(await rowCount('profiles', 'user_id = $1', [USER_CONCURRENT])).toBe(0);
  });

  it('历史软删画像一并物理删除，回执与审计计数同步（B-01）', async () => {
    const stale = await createProfile(USER_SOFT_DELETED);
    // 模拟历史软删残留：库里同时存在一条软删画像与一条当前有效画像
    await pool.query(`UPDATE profiles SET deleted_at = now() WHERE id = $1`, [stale.id as string]);
    const active = await createProfile(USER_SOFT_DELETED);

    const erased = await request(app.getHttpServer())
      .delete('/api/v1/profiles/me')
      .set('X-User-Id', USER_SOFT_DELETED);

    expect(erased.status).toBe(200);
    expect(erased.body).toMatchObject({
      profileId: active.id,
      erased: true,
      alreadyErased: false,
      deleted: { profiles: 2 },
    });
    // 软删画像也必须物理删除，不能只删 deleted_at IS NULL 那一条
    expect(await rowCount('profiles', 'user_id = $1', [USER_SOFT_DELETED])).toBe(0);

    const audit = await pool.query<Record<string, unknown>>(
      'SELECT * FROM profile_erasure_log WHERE id = $1',
      [erased.body.receiptId],
    );
    expect(audit.rows[0]).toMatchObject({ user_id: USER_SOFT_DELETED, deleted_profiles: 2 });
  });

  it('删除审计 append-only：直连数据库也不能改删，禁止 TRUNCATE（B-03）', async () => {
    const auditRow = await pool.query<{ id: string }>(
      `SELECT id FROM profile_erasure_log WHERE user_id = $1 LIMIT 1`,
      [USER_DELETE],
    );
    const receiptId = auditRow.rows[0]?.id ?? '';
    expect(receiptId).not.toBe('');

    await expect(
      pool.query(`UPDATE profile_erasure_log SET deleted_profiles = 0 WHERE id = $1`, [receiptId]),
    ).rejects.toThrow(/append-only/);
    await expect(
      pool.query(`DELETE FROM profile_erasure_log WHERE id = $1`, [receiptId]),
    ).rejects.toThrow(/append-only/);
    await expect(pool.query('TRUNCATE profile_erasure_log')).rejects.toThrow(/append-only/);
    await expect(pool.query('TRUNCATE account_erasure_log')).rejects.toThrow(/append-only/);
  });
});
