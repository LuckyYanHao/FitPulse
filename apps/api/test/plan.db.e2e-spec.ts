import type { INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import type { Pool } from 'pg';
import request from 'supertest';
import { AppModule } from '../src/app.module';
import { configureApp } from '../src/app.setup';
import { PG_POOL } from '../src/database/database.module';

/**
 * R-PLAN-001 真库 e2e（默认跳过）。
 *
 * 前置：
 *   1) RUN_DB_TESTS=1；
 *   2) DATABASE_URL 指向已执行 `pnpm --filter @fitpulse/api db:migrate` 的 PostgreSQL。
 *
 * 验证真实 SQL：risk metadata 迁移、plans JSONB 落库、active 唯一索引、
 * 重新生成的 superseded 语义、幂等与同输入复用。
 */
const describeDb = process.env.RUN_DB_TESTS === '1' ? describe : describe.skip;
const USER_ID = '55555555-5555-4555-8555-555555555555';

describeDb('训练计划真库 e2e（需要 PostgreSQL + 迁移）', () => {
  let app: INestApplication;
  let pool: Pool;
  let profileId = '';

  beforeAll(async () => {
    const moduleRef = await Test.createTestingModule({ imports: [AppModule] }).compile();
    app = moduleRef.createNestApplication();
    configureApp(app);
    await app.init();
    pool = app.get<Pool>(PG_POOL);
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
    await pool.query('DELETE FROM plans WHERE user_id = $1', [USER_ID]);
    await pool.query('DELETE FROM profiles WHERE user_id = $1', [USER_ID]);
  }

  async function createProfile(): Promise<Record<string, unknown>> {
    const response = await request(app.getHttpServer())
      .post('/api/v1/profiles')
      .set('X-User-Id', USER_ID)
      .send({
        goal: 'fat_loss',
        goalCycleWeeks: 8,
        experienceLevel: 'beginner',
        schedule: { sessionsPerWeek: 3, sessionMinutes: 45 },
        body: { heightCm: 170, weightKg: 70 },
        demographics: { birthYear: 1993, sex: 'female' },
        health: {
          injuries: [{ area: 'knee', code: 'meniscus_tear', status: 'recovering' }],
        },
        consent: { dataProcessingVersion: 'v1', sensitiveProcessingVersion: 'v1' },
      });
    expect(response.status).toBe(201);
    profileId = response.body.id as string;
    return response.body as Record<string, unknown>;
  }

  it('画像风险元数据落库：版本/评估时间/摘要可查，响应 v1.3 字段齐全', async () => {
    const profile = await createProfile();
    expect(profile.riskRulesetVersion).toBe('risk-rules-v1');
    expect(typeof profile.riskEvaluatedAt).toBe('string');
    expect(profile.riskDigest).toMatch(/^[0-9a-f]{64}$/);

    const row = await pool.query<{
      risk_ruleset_version: string;
      risk_evaluated_at: Date;
      risk_digest: string;
    }>(
      `SELECT risk_ruleset_version, risk_evaluated_at, risk_digest
         FROM profiles WHERE id = $1`,
      [profileId],
    );
    expect(row.rows[0]?.risk_ruleset_version).toBe('risk-rules-v1');
    expect(row.rows[0]?.risk_evaluated_at).toBeInstanceOf(Date);
    expect(row.rows[0]?.risk_digest).toMatch(/^[0-9a-f]{64}$/);
  });

  it('生成计划真实落库：JSONB、ruleset_version、active 唯一、无 S3 原文', async () => {
    const profile = await request(app.getHttpServer())
      .get('/api/v1/profiles/me')
      .set('X-User-Id', USER_ID);
    expect(profile.status).toBe(200);

    const generated = await request(app.getHttpServer())
      .post('/api/v1/plans')
      .set('X-User-Id', USER_ID)
      .set('Idempotency-Key', 'db-idem-key-0001')
      .send({ profileVersion: profile.body.version });
    expect(generated.status).toBe(201);
    expect(generated.body.rulesetVersion).toBe('rules-v1');

    const row = await pool.query<{
      status: string;
      ruleset_version: string;
      plan_payload: Record<string, unknown>;
      profile_version: number;
      restriction_level: string;
    }>(
      `SELECT status, ruleset_version, plan_payload, profile_version, restriction_level
         FROM plans WHERE id = $1 AND user_id = $2`,
      [generated.body.id, USER_ID],
    );
    expect(row.rowCount).toBe(1);
    expect(row.rows[0]).toMatchObject({
      status: 'active',
      ruleset_version: 'rules-v1',
      profile_version: 1,
    });
    expect(row.rows[0]?.plan_payload.rulesetVersion).toBe('rules-v1');
    expect(JSON.stringify(row.rows[0]?.plan_payload)).not.toContain('meniscus_tear');
    expect(JSON.stringify(row.rows[0]?.plan_payload)).not.toContain('chest_pain');

    const active = await pool.query(
      `SELECT count(*)::int AS count FROM plans WHERE user_id = $1 AND status = 'active'`,
      [USER_ID],
    );
    expect(active.rows[0]?.count).toBe(1);

    const fetched = await request(app.getHttpServer())
      .get(`/api/v1/plans/${generated.body.id}`)
      .set('X-User-Id', USER_ID);
    expect(fetched.status).toBe(200);
    expect(fetched.body.id).toBe(generated.body.id);
  });

  it('同输入 30 分钟复用；更新画像后重新生成，旧计划 superseded', async () => {
    const first = await request(app.getHttpServer())
      .get('/api/v1/plans/current')
      .set('X-User-Id', USER_ID);
    expect(first.status).toBe(200);

    const reused = await request(app.getHttpServer())
      .post('/api/v1/plans')
      .set('X-User-Id', USER_ID)
      .send({ profileVersion: first.body.profileVersion });
    expect(reused.status).toBe(200);
    expect(reused.body.id).toBe(first.body.id);

    const updated = await request(app.getHttpServer())
      .patch(`/api/v1/profiles/${profileId}`)
      .set('X-User-Id', USER_ID)
      .send({ version: first.body.profileVersion, goalCycleWeeks: 12 });
    expect(updated.status).toBe(200);

    const regenerated = await request(app.getHttpServer())
      .post('/api/v1/plans')
      .set('X-User-Id', USER_ID)
      .send({ profileVersion: updated.body.version });
    expect(regenerated.status).toBe(201);
    expect(regenerated.body.id).not.toBe(first.body.id);
    expect(regenerated.body.goalCycleWeeks).toBe(12);

    const statuses = await pool.query<{ id: string; status: string }>(
      'SELECT id, status FROM plans WHERE user_id = $1 ORDER BY created_at',
      [USER_ID],
    );
    expect(statuses.rows.find((row) => row.id === first.body.id)?.status).toBe('superseded');
    expect(statuses.rows.find((row) => row.id === regenerated.body.id)?.status).toBe('active');

    const active = await pool.query(
      `SELECT count(*)::int AS count FROM plans WHERE user_id = $1 AND status = 'active'`,
      [USER_ID],
    );
    expect(active.rows[0]?.count).toBe(1);
  });

  it('部分唯一索引兜底：直接插入第二条 active 计划被数据库拒绝', async () => {
    const existing = await pool.query<{ id: string; plan_payload: unknown }>(
      `SELECT id, plan_payload FROM plans WHERE user_id = $1 AND status = 'active' LIMIT 1`,
      [USER_ID],
    );
    const current = existing.rows[0];
    expect(current).toBeDefined();

    await expect(
      pool.query(
        `INSERT INTO plans (
           id, user_id, profile_id, profile_version, status, generator,
           ruleset_version, prompt_version, generation_trace_id, input_digest,
           restriction_level, goal, goal_cycle_weeks, plan_payload,
           request_digest, version
         ) SELECT gen_random_uuid(), user_id, profile_id, profile_version, 'active', generator,
           ruleset_version, prompt_version, 'duplicate-active', input_digest,
           restriction_level, goal, goal_cycle_weeks, plan_payload,
           request_digest, version
           FROM plans WHERE id = $1`,
        [current?.id],
      ),
    ).rejects.toThrow(/plans_user_active_uq/);
  });
});
