import type { INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import { randomUUID } from 'node:crypto';
import type { Pool } from 'pg';
import request from 'supertest';
import { AppModule } from '../src/app.module';
import { configureApp } from '../src/app.setup';
import { PG_POOL } from '../src/database/database.module';

/**
 * R-USER-002 / BUG-004 账号注销真库 e2e（默认跳过）。
 *
 * 前置：
 *   1) RUN_DB_TESTS=1，AUTH_MODE=jwt（用例内设置）；
 *   2) DATABASE_URL 指向已执行迁移（0001～0017）的 PostgreSQL。
 *
 * 覆盖：注销级联删除账号/凭据/画像/计划/训练数据、refresh token 吊销、
 * 旧 access token 失效、二次调用幂等、双审计（account_erasure_log + profile_erasure_log）
 * 不含健康明文且 append-only/拒绝 TRUNCATE、软删画像一并删除（B-01）、
 * 注销后不能再写画像（B-02，profiles.user_id 外键）、不误删其他账号数据。
 */
const describeDb = process.env.RUN_DB_TESTS === '1' ? describe : describe.skip;
const EMAIL_PREFIX = 'account-erase-e2e-';
const PASSWORD = 'Fitpulse!2026';
const REQUEST_ID_PREFIX = 'account-erase-e2e-';

const SENSITIVE_COLUMN_PATTERN =
  /(pain|symptom|health|weight|height|payload|note|birth|sex|consent|injur|condition|medicat|email|password|token_hash)/i;

describeDb('账号注销真库 e2e（需要 PostgreSQL + 0016 迁移）', () => {
  let app: INestApplication;
  let pool: Pool;
  const createdUserIds: string[] = [];
  const originalAuthMode = process.env.AUTH_MODE;

  beforeAll(async () => {
    process.env.AUTH_MODE = 'jwt';
    const moduleRef = await Test.createTestingModule({ imports: [AppModule] }).compile();
    app = moduleRef.createNestApplication();
    configureApp(app);
    await app.init();
    pool = app.get<Pool>(PG_POOL);

    const tables = await pool.query<{ accountLog: boolean; profileLog: boolean }>(
      `SELECT to_regclass('public.account_erasure_log') IS NOT NULL AS "accountLog",
              to_regclass('public.profile_erasure_log') IS NOT NULL AS "profileLog"`,
    );
    if (!tables.rows[0]?.accountLog || !tables.rows[0]?.profileLog) {
      throw new Error('0016 迁移未执行，请先运行 db:migrate');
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
    if (originalAuthMode === undefined) {
      delete process.env.AUTH_MODE;
    } else {
      process.env.AUTH_MODE = originalAuthMode;
    }
  });

  async function cleanup(): Promise<void> {
    const ids = new Set<string>(createdUserIds);
    const byEmail = await pool.query<{ id: string }>(`SELECT id FROM users WHERE email LIKE $1`, [
      `${EMAIL_PREFIX}%`,
    ]);
    byEmail.rows.forEach((row) => ids.add(row.id));
    const byRequest = await pool.query<{ user_id: string }>(
      `SELECT user_id FROM account_erasure_log WHERE request_id LIKE $1`,
      [`${REQUEST_ID_PREFIX}%`],
    );
    byRequest.rows.forEach((row) => ids.add(row.user_id));
    if (ids.size === 0) {
      return;
    }
    const userIds = [...ids];
    await pool.query('DELETE FROM profiles WHERE user_id = ANY($1::uuid[])', [userIds]);
    await pool.query('DELETE FROM workout_sessions WHERE user_id = ANY($1::uuid[])', [userIds]);
    await pool.query('DELETE FROM plans WHERE user_id = ANY($1::uuid[])', [userIds]);
    // 注销审计是 append-only，连测试也不能清理；按随机 user_id 隔离，避免跨次运行互相影响
    await pool.query('DELETE FROM users WHERE id = ANY($1::uuid[])', [userIds]);
  }

  async function register(email: string): Promise<{
    userId: string;
    accessToken: string;
    refreshToken: string;
  }> {
    const response = await request(app.getHttpServer())
      .post('/api/v1/auth/register')
      .send({ email, password: PASSWORD });
    expect(response.status).toBe(201);
    const userId = response.body.user.id as string;
    createdUserIds.push(userId);
    return {
      userId,
      accessToken: response.body.tokens.accessToken as string,
      refreshToken: response.body.tokens.refreshToken as string,
    };
  }

  async function createProfile(accessToken: string): Promise<{ id: string; version: number }> {
    const response = await request(app.getHttpServer())
      .post('/api/v1/profiles')
      .set('Authorization', `Bearer ${accessToken}`)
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
    return { id: response.body.id as string, version: response.body.version as number };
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

  async function seedTrainingData(accessToken: string, profileVersion: number): Promise<void> {
    const planResponse = await request(app.getHttpServer())
      .post('/api/v1/plans')
      .set('Authorization', `Bearer ${accessToken}`)
      .send({ profileVersion });
    expect(planResponse.status).toBe(201);

    const started = await request(app.getHttpServer())
      .post('/api/v1/training-sessions')
      .set('Authorization', `Bearer ${accessToken}`)
      .send(findTrainingSession(planResponse.body as Record<string, unknown>));
    expect(started.status).toBe(201);
    const sessionId = started.body.id as string;

    const set = await request(app.getHttpServer())
      .post(`/api/v1/training-sessions/${sessionId}/sets`)
      .set('Authorization', `Bearer ${accessToken}`)
      .send({ exerciseIndex: 0, setIndex: 1, status: 'completed', actualReps: 10 });
    expect(set.status).toBe(201);

    const feedback = await request(app.getHttpServer())
      .post(`/api/v1/training-sessions/${sessionId}/feedback`)
      .set('Authorization', `Bearer ${accessToken}`)
      .send({ painScore: 8, painArea: 'chest', symptomCodes: ['chest_pain'] });
    expect(feedback.status).toBe(201);
  }

  async function rowCount(table: string, where: string, params: unknown[]): Promise<number> {
    const result = await pool.query<{ count: string }>(
      `SELECT count(*) AS count FROM ${table} WHERE ${where}`,
      params,
    );
    return Number(result.rows[0]?.count ?? 0);
  }

  it('注销级联擦除账号与全部业务数据，令牌失效、审计留痕且二次调用幂等', async () => {
    const owner = await register(`${EMAIL_PREFIX}owner@fitpulse.test`);
    const control = await register(`${EMAIL_PREFIX}control@fitpulse.test`);

    const profile = await createProfile(owner.accessToken);
    await seedTrainingData(owner.accessToken, profile.version);
    const controlProfile = await createProfile(control.accessToken);

    const erased = await request(app.getHttpServer())
      .delete('/api/v1/auth/me')
      .set('Authorization', `Bearer ${owner.accessToken}`)
      .set('X-Request-Id', `${REQUEST_ID_PREFIX}001`);

    expect(erased.status).toBe(200);
    expect(erased.headers['cache-control']).toBe('no-store');
    expect(erased.body).toMatchObject({
      userId: owner.userId,
      profileId: profile.id,
      erased: true,
      alreadyErased: false,
      deleted: {
        users: 1,
        profiles: 1,
        plans: 1,
        workoutSessions: 1,
        workoutSetLogs: 1,
        workoutSafetyEvents: 1,
        refreshTokens: 1,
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
        'refresh_tokens',
        'users',
      ]),
    );

    // 账号、凭据与全部业务数据物理删除
    expect(await rowCount('users', 'id = $1', [owner.userId])).toBe(0);
    expect(await rowCount('refresh_tokens', 'user_id = $1', [owner.userId])).toBe(0);
    expect(await rowCount('profiles', 'user_id = $1', [owner.userId])).toBe(0);
    expect(await rowCount('profile_risk_flags', 'profile_id = $1', [profile.id])).toBe(0);
    expect(await rowCount('profile_risk_events', 'user_id = $1', [owner.userId])).toBe(0);
    expect(await rowCount('profile_access_log', 'actor_user_id = $1', [owner.userId])).toBe(0);
    expect(await rowCount('plans', 'user_id = $1', [owner.userId])).toBe(0);
    expect(await rowCount('workout_sessions', 'user_id = $1', [owner.userId])).toBe(0);
    expect(await rowCount('workout_set_logs', 'user_id = $1', [owner.userId])).toBe(0);
    expect(await rowCount('workout_safety_events', 'user_id = $1', [owner.userId])).toBe(0);

    // 其他账号数据不受影响
    expect(await rowCount('users', 'id = $1', [control.userId])).toBe(1);
    expect(
      await rowCount('profiles', 'id = $1 AND user_id = $2', [controlProfile.id, control.userId]),
    ).toBe(1);
    expect(await rowCount('refresh_tokens', 'user_id = $1', [control.userId])).toBe(1);

    // 旧 access token / refresh token / 密码均不能再获得任何访问
    const me = await request(app.getHttpServer())
      .get('/api/v1/auth/me')
      .set('Authorization', `Bearer ${owner.accessToken}`);
    expect(me.status).toBe(401);
    const profileRead = await request(app.getHttpServer())
      .get('/api/v1/profiles/me')
      .set('Authorization', `Bearer ${owner.accessToken}`);
    expect(profileRead.status).toBe(401);
    const refreshed = await request(app.getHttpServer())
      .post('/api/v1/auth/refresh')
      .send({ refreshToken: owner.refreshToken });
    expect(refreshed.status).toBe(401);
    const relogin = await request(app.getHttpServer())
      .post('/api/v1/auth/login')
      .send({ email: `${EMAIL_PREFIX}owner@fitpulse.test`, password: PASSWORD });
    expect(relogin.status).toBe(401);

    // 注销审计：账号级 + 画像级，同一回执 ID，只含范围/计数/追踪 ID
    const accountAudit = await pool.query<Record<string, unknown>>(
      'SELECT * FROM account_erasure_log WHERE id = $1',
      [erased.body.receiptId],
    );
    expect(accountAudit.rowCount).toBe(1);
    expect(accountAudit.rows[0]).toMatchObject({
      user_id: owner.userId,
      profile_id: profile.id,
      request_id: `${REQUEST_ID_PREFIX}001`,
      deleted_users: 1,
      deleted_profiles: 1,
      deleted_plans: 1,
      deleted_sessions: 1,
      deleted_set_logs: 1,
      deleted_safety_events: 1,
      revoked_refresh_tokens: 1,
      source: 'api',
    });
    const auditText = JSON.stringify(accountAudit.rows[0]);
    expect(auditText).not.toContain('meniscus_tear');
    expect(auditText).not.toContain('chest_pain');
    expect(auditText).not.toContain(`${EMAIL_PREFIX}owner@fitpulse.test`);
    expect(auditText).not.toContain('$argon2id$');

    const columns = await pool.query<{ column_name: string }>(
      `SELECT column_name FROM information_schema.columns
        WHERE table_schema = 'public' AND table_name = 'account_erasure_log'`,
    );
    expect(
      columns.rows
        .map((row) => row.column_name)
        .filter((name) => SENSITIVE_COLUMN_PATTERN.test(name)),
    ).toEqual([]);

    const profileAudit = await pool.query<Record<string, unknown>>(
      'SELECT * FROM profile_erasure_log WHERE id = $1',
      [erased.body.receiptId],
    );
    expect(profileAudit.rowCount).toBe(1);
    expect(profileAudit.rows[0]).toMatchObject({
      user_id: owner.userId,
      profile_id: profile.id,
      deleted_profiles: 1,
      deleted_plans: 1,
      deleted_sessions: 1,
      deleted_set_logs: 1,
      deleted_safety_events: 1,
      source: 'api',
    });

    // 幂等重放：同一回执、不新增审计
    const replay = await request(app.getHttpServer())
      .delete('/api/v1/auth/me')
      .set('Authorization', `Bearer ${owner.accessToken}`);
    expect(replay.status).toBe(200);
    expect(replay.body).toMatchObject({
      receiptId: erased.body.receiptId,
      erased: false,
      alreadyErased: true,
      deleted: erased.body.deleted,
    });
    expect(await rowCount('account_erasure_log', 'user_id = $1', [owner.userId])).toBe(1);
    expect(await rowCount('profile_erasure_log', 'user_id = $1', [owner.userId])).toBe(1);

    // 审计 append-only：直连数据库也不得修改或删除或一次性清空
    await expect(
      pool.query('UPDATE account_erasure_log SET deleted_users = 0 WHERE id = $1', [
        erased.body.receiptId,
      ]),
    ).rejects.toThrow(/append-only/);
    await expect(
      pool.query('DELETE FROM account_erasure_log WHERE id = $1', [erased.body.receiptId]),
    ).rejects.toThrow(/append-only/);
    await expect(pool.query('TRUNCATE account_erasure_log')).rejects.toThrow(/append-only/);
    await expect(pool.query('TRUNCATE account_erasure_log, profile_erasure_log')).rejects.toThrow(
      /append-only/,
    );
  });

  it('软删画像与派生训练数据一并注销，计数同步（B-01）', async () => {
    const user = await register(`${EMAIL_PREFIX}soft-deleted@fitpulse.test`);
    const stale = await createProfile(user.accessToken);
    // 模拟历史软删残留：同一 user_id 下同时存在软删画像与当前有效画像
    await pool.query(`UPDATE profiles SET deleted_at = now() WHERE id = $1`, [stale.id]);
    const active = await createProfile(user.accessToken);

    const erased = await request(app.getHttpServer())
      .delete('/api/v1/auth/me')
      .set('Authorization', `Bearer ${user.accessToken}`)
      .set('X-Request-Id', `${REQUEST_ID_PREFIX}004`);

    expect(erased.status).toBe(200);
    expect(erased.body).toMatchObject({
      profileId: active.id,
      erased: true,
      alreadyErased: false,
      deleted: { users: 1, profiles: 2 },
    });
    expect(await rowCount('profiles', 'user_id = $1', [user.userId])).toBe(0);
    expect(await rowCount('profile_erasure_log', 'user_id = $1', [user.userId])).toBe(1);
  });

  it('注销后不能再写入画像：profiles.user_id 外键拦截（B-02）', async () => {
    const user = await register(`${EMAIL_PREFIX}ghost-profile@fitpulse.test`);
    await createProfile(user.accessToken);

    const erased = await request(app.getHttpServer())
      .delete('/api/v1/auth/me')
      .set('Authorization', `Bearer ${user.accessToken}`)
      .set('X-Request-Id', `${REQUEST_ID_PREFIX}005`);
    expect(erased.status).toBe(200);
    expect(await rowCount('users', 'id = $1', [user.userId])).toBe(0);

    // 账号已物理删除：任何直连/旁路写画像都必须被外键拒绝，杜绝注销后幽灵数据
    await expect(
      pool.query(
        `INSERT INTO profiles (
           id, user_id, goal, experience_level, sessions_per_week, session_minutes,
           data_processing_consent_version
         ) VALUES ($1, $2, 'fat_loss', 'beginner', 3, 45, 'v1')`,
        [randomUUID(), user.userId],
      ),
    ).rejects.toThrow(/foreign key|profiles_user_fk/i);

    const fk = await pool.query<{ conname: string }>(
      `SELECT conname FROM pg_constraint
        WHERE conname = 'profiles_user_fk' AND confdeltype = 'c'`,
    );
    expect(fk.rowCount).toBe(1);
  });

  it('并发注销同一账号只落一条审计，两次均返回 200 且回执一致', async () => {
    const user = await register(`${EMAIL_PREFIX}concurrent@fitpulse.test`);
    const server = app.getHttpServer();

    const [left, right] = await Promise.all([
      request(server)
        .delete('/api/v1/auth/me')
        .set('Authorization', `Bearer ${user.accessToken}`)
        .set('X-Request-Id', `${REQUEST_ID_PREFIX}003a`),
      request(server)
        .delete('/api/v1/auth/me')
        .set('Authorization', `Bearer ${user.accessToken}`)
        .set('X-Request-Id', `${REQUEST_ID_PREFIX}003b`),
    ]);

    expect(left.status).toBe(200);
    expect(right.status).toBe(200);
    expect([left.body.erased, right.body.erased].sort()).toEqual([false, true]);
    expect(left.body.receiptId).toBe(right.body.receiptId);
    expect(await rowCount('account_erasure_log', 'user_id = $1', [user.userId])).toBe(1);
    expect(await rowCount('users', 'id = $1', [user.userId])).toBe(0);
  });

  it('未建档账号注销成功；注销后可用同一邮箱重新注册', async () => {
    const user = await register(`${EMAIL_PREFIX}no-profile@fitpulse.test`);

    const erased = await request(app.getHttpServer())
      .delete('/api/v1/auth/me')
      .set('Authorization', `Bearer ${user.accessToken}`)
      .set('X-Request-Id', `${REQUEST_ID_PREFIX}002`);
    expect(erased.status).toBe(200);
    expect(erased.body).toMatchObject({
      profileId: null,
      erased: true,
      alreadyErased: false,
      deleted: { users: 1, profiles: 0, plans: 0, refreshTokens: 1 },
    });
    expect(await rowCount('account_erasure_log', 'user_id = $1', [user.userId])).toBe(1);
    expect(await rowCount('profile_erasure_log', 'user_id = $1', [user.userId])).toBe(0);

    const reRegistered = await request(app.getHttpServer())
      .post('/api/v1/auth/register')
      .send({ email: `${EMAIL_PREFIX}no-profile@fitpulse.test`, password: PASSWORD });
    expect(reRegistered.status).toBe(201);
    createdUserIds.push(reRegistered.body.user.id as string);
  });
});
