import type { INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import { createHash } from 'node:crypto';
import jwt from 'jsonwebtoken';
import type { Pool } from 'pg';
import request from 'supertest';
import { AppModule } from '../src/app.module';
import { configureApp } from '../src/app.setup';
import { PG_POOL } from '../src/database/database.module';

/**
 * 真实账号体系真库 e2e（默认跳过）。
 *
 * 运行前置：
 *   1) 可用 PostgreSQL，且已执行 `pnpm --filter @fitpulse/api db:migrate`；
 *   2) RUN_DB_TESTS=1，DATABASE_URL 指向该库，AUTH_MODE=jwt。
 *
 * 目的：验证迁移后的唯一约束、argon2 哈希落库、refresh token 只存摘要、
 * 旋转/重放的原子性与登出失效，而非内存替身。
 */
const describeDb = process.env.RUN_DB_TESTS === '1' ? describe : describe.skip;
const EMAIL_PREFIX = 'auth-e2e-';
const PASSWORD = 'Fitpulse!2026';

describeDb('账号与会话真库 e2e（需要 PostgreSQL + 迁移）', () => {
  let app: INestApplication;
  let pool: Pool;
  const originalAuthMode = process.env.AUTH_MODE;

  beforeAll(async () => {
    process.env.AUTH_MODE = 'jwt';
    const moduleRef = await Test.createTestingModule({ imports: [AppModule] }).compile();
    app = moduleRef.createNestApplication();
    configureApp(app);
    await app.init();
    pool = app.get<Pool>(PG_POOL);

    const tables = await pool.query<{ users: boolean; tokens: boolean }>(
      `SELECT to_regclass('public.users') IS NOT NULL AS users,
              to_regclass('public.refresh_tokens') IS NOT NULL AS tokens`,
    );
    if (!tables.rows[0]?.users || !tables.rows[0]?.tokens) {
      throw new Error('users / refresh_tokens 表不存在，请先执行 db:migrate 再运行真库 e2e');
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
    const users = await pool.query<{ id: string }>(`SELECT id FROM users WHERE email LIKE $1`, [
      `${EMAIL_PREFIX}%`,
    ]);
    for (const row of users.rows) {
      await pool.query('DELETE FROM profiles WHERE user_id = $1', [row.id]);
    }
    await pool.query('DELETE FROM users WHERE email LIKE $1', [`${EMAIL_PREFIX}%`]);
  }

  function register(email: string) {
    return request(app.getHttpServer())
      .post('/api/v1/auth/register')
      .send({ email, password: PASSWORD });
  }

  function login(email: string, candidate = PASSWORD) {
    return request(app.getHttpServer())
      .post('/api/v1/auth/login')
      .send({ email, password: candidate });
  }

  function refresh(refreshToken: string) {
    return request(app.getHttpServer()).post('/api/v1/auth/refresh').send({ refreshToken });
  }

  function sha256(value: string): string {
    return createHash('sha256').update(value).digest('hex');
  }

  it('注册落库：argon2id 哈希 + refresh token 只存摘要', async () => {
    const response = await register(`${EMAIL_PREFIX}register@fitpulse.test`);
    expect(response.status).toBe(201);

    const user = await pool.query<{
      id: string;
      email: string;
      password_hash: string;
      status: string;
    }>('SELECT id, email, password_hash, status FROM users WHERE email = $1', [
      `${EMAIL_PREFIX}register@fitpulse.test`,
    ]);
    expect(user.rows).toHaveLength(1);
    expect(user.rows[0]?.password_hash.startsWith('$argon2id$')).toBe(true);
    expect(user.rows[0]?.password_hash).not.toContain(PASSWORD);
    expect(user.rows[0]?.status).toBe('active');

    const rawRefresh: string = response.body.tokens.refreshToken;
    const token = await pool.query<{
      token_hash: string;
      rotated_from: string | null;
      revoked_at: Date | null;
    }>('SELECT token_hash, rotated_from, revoked_at FROM refresh_tokens WHERE token_hash = $1', [
      sha256(rawRefresh),
    ]);
    expect(token.rows).toHaveLength(1);
    expect(token.rows[0]?.token_hash).toBe(sha256(rawRefresh));
    expect(token.rows[0]?.token_hash).not.toBe(rawRefresh);
    expect(token.rows[0]?.revoked_at).toBeNull();

    const leaked = await pool.query(
      'SELECT 1 FROM refresh_tokens WHERE token_hash = $1 OR id::text = $1',
      [rawRefresh],
    );
    expect(leaked.rowCount).toBe(0);
  });

  it('重复注册（大小写不同）返回 409，数据库唯一约束兜底', async () => {
    await register(`${EMAIL_PREFIX}dup@fitpulse.test`);
    const response = await register(`${EMAIL_PREFIX}DUP@fitpulse.test`);

    expect(response.status).toBe(409);
    expect(response.body.error.code).toBe('EMAIL_ALREADY_REGISTERED');
  });

  it('登录成功；密码错误与未知邮箱返回一致文案', async () => {
    await register(`${EMAIL_PREFIX}login@fitpulse.test`);

    const ok = await login(`${EMAIL_PREFIX}LOGIN@fitpulse.test`);
    const wrong = await login(`${EMAIL_PREFIX}login@fitpulse.test`, 'WrongPass123');
    const unknown = await login(`${EMAIL_PREFIX}nobody@fitpulse.test`);

    expect(ok.status).toBe(200);
    expect(wrong.status).toBe(401);
    expect(unknown.status).toBe(401);
    expect(wrong.body.error.message).toBe(unknown.body.error.message);
  });

  it('refresh 旋转原子生效，旧令牌重放会吊销全部令牌', async () => {
    const registered = await register(`${EMAIL_PREFIX}rotate@fitpulse.test`);
    const firstRefresh: string = registered.body.tokens.refreshToken;
    const userId: string = registered.body.user.id;

    const rotated = await refresh(firstRefresh);
    expect(rotated.status).toBe(200);
    const secondRefresh: string = rotated.body.refreshToken;

    const rows = await pool.query<{
      id: string;
      token_hash: string;
      rotated_from: string | null;
      revoked_at: Date | null;
    }>('SELECT id, token_hash, rotated_from, revoked_at FROM refresh_tokens WHERE user_id = $1', [
      userId,
    ]);
    const oldRow = rows.rows.find((row) => row.token_hash === sha256(firstRefresh));
    const newRow = rows.rows.find((row) => row.token_hash === sha256(secondRefresh));
    expect(oldRow?.revoked_at).not.toBeNull();
    expect(newRow?.revoked_at).toBeNull();
    expect(newRow?.rotated_from).toBe(oldRow?.id);

    const replay = await refresh(firstRefresh);
    expect(replay.status).toBe(401);

    const afterReplay = await refresh(secondRefresh);
    expect(afterReplay.status).toBe(401);
    const active = await pool.query(
      'SELECT 1 FROM refresh_tokens WHERE user_id = $1 AND revoked_at IS NULL',
      [userId],
    );
    expect(active.rowCount).toBe(0);
  });

  it('logout 后 refresh 立即失效', async () => {
    const registered = await register(`${EMAIL_PREFIX}logout@fitpulse.test`);
    const refreshToken: string = registered.body.tokens.refreshToken;

    const loggedOut = await request(app.getHttpServer())
      .post('/api/v1/auth/logout')
      .send({ refreshToken });
    expect(loggedOut.status).toBe(204);

    const afterLogout = await refresh(refreshToken);
    expect(afterLogout.status).toBe(401);
  });

  it('篡改 / 过期 access token 均 401，me 可正常读取', async () => {
    const registered = await register(`${EMAIL_PREFIX}token@fitpulse.test`);
    const accessToken: string = registered.body.tokens.accessToken;
    const userId: string = registered.body.user.id;

    const me = await request(app.getHttpServer())
      .get('/api/v1/auth/me')
      .set('Authorization', `Bearer ${accessToken}`);
    expect(me.status).toBe(200);
    expect(me.body.email).toBe(`${EMAIL_PREFIX}token@fitpulse.test`);

    const parts = accessToken.split('.');
    const tampered = `${parts[0]}.${parts[1]}.${(parts[2] ?? '').slice(0, -2)}aa`;
    const tamperedResponse = await request(app.getHttpServer())
      .get('/api/v1/auth/me')
      .set('Authorization', `Bearer ${tampered}`);
    expect(tamperedResponse.status).toBe(401);

    const expired = jwt.sign({ typ: 'access' }, process.env.AUTH_JWT_SECRET ?? '', {
      algorithm: 'HS256',
      subject: userId,
      jwtid: 'expired-token',
      issuer: 'fitpulse-api',
      audience: 'fitpulse-client',
      expiresIn: -10,
    });
    const expiredResponse = await request(app.getHttpServer())
      .get('/api/v1/auth/me')
      .set('Authorization', `Bearer ${expired}`);
    expect(expiredResponse.status).toBe(401);
  });

  it('跨用户访问他人画像返回 404', async () => {
    const userA = await register(`${EMAIL_PREFIX}owner-a@fitpulse.test`);
    const userB = await register(`${EMAIL_PREFIX}owner-b@fitpulse.test`);

    const created = await request(app.getHttpServer())
      .post('/api/v1/profiles')
      .set('Authorization', `Bearer ${userA.body.tokens.accessToken}`)
      .send({
        goal: 'fat_loss',
        goalCycleWeeks: 8,
        experienceLevel: 'beginner',
        schedule: { sessionsPerWeek: 3, sessionMinutes: 45 },
        body: { heightCm: 168, weightKg: 62.5 },
        demographics: { birthYear: 1996, sex: 'female' },
        consent: { dataProcessingVersion: 'v1' },
      });
    expect(created.status).toBe(201);

    const crossRead = await request(app.getHttpServer())
      .get(`/api/v1/profiles/${created.body.id}`)
      .set('Authorization', `Bearer ${userB.body.tokens.accessToken}`);
    expect(crossRead.status).toBe(404);
    expect(crossRead.body.error.code).toBe('PROFILE_NOT_FOUND');
  });
});
