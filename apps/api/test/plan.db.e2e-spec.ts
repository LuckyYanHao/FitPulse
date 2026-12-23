import type { INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import type { Pool } from 'pg';
import request from 'supertest';
import { AppModule } from '../src/app.module';
import { configureApp } from '../src/app.setup';
import { PG_POOL } from '../src/database/database.module';
import { ensureTestUsers } from './support/db-test-users';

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
/** 高危画像用户：用于真库验证医疗许可阻断 */
const HIGH_RISK_USER_ID = '66666666-6666-4666-8666-666666666666';

describeDb('训练计划真库 e2e（需要 PostgreSQL + 迁移）', () => {
  let app: INestApplication;
  let pool: Pool;
  let profileId = '';
  let stalePlanId = '';

  beforeAll(async () => {
    const moduleRef = await Test.createTestingModule({ imports: [AppModule] }).compile();
    app = moduleRef.createNestApplication();
    configureApp(app);
    await app.init();
    pool = app.get<Pool>(PG_POOL);
    // 0017 起 profiles.user_id 有 users 外键：header 鉴权用例需先补齐账号行
    await ensureTestUsers(pool, [USER_ID, HIGH_RISK_USER_ID]);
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
    for (const userId of [USER_ID, HIGH_RISK_USER_ID]) {
      await pool.query('DELETE FROM plans WHERE user_id = $1', [userId]);
      await pool.query('DELETE FROM profiles WHERE user_id = $1', [userId]);
    }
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
    expect(generated.body.startAllowed).toBe(true);
    expect(generated.body.startBlockReasons).toEqual([]);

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
    stalePlanId = first.body.id as string;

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

  it('画像版本过期：历史计划详情 startAllowed=false，阻断码 PROFILE_CHANGED', async () => {
    const stale = await request(app.getHttpServer())
      .get(`/api/v1/plans/${stalePlanId}`)
      .set('X-User-Id', USER_ID);
    expect(stale.status).toBe(200);
    expect(stale.body.executable).toBe(false);
    expect(stale.body.startAllowed).toBe(false);
    expect(stale.body.startBlockReasons).toEqual(['PROFILE_CHANGED']);
  });

  it('高危画像：executable=true 但 startAllowed=false（MEDICAL_CLEARANCE_REQUIRED）', async () => {
    const profile = await request(app.getHttpServer())
      .post('/api/v1/profiles')
      .set('X-User-Id', HIGH_RISK_USER_ID)
      .send({
        goal: 'fat_loss',
        goalCycleWeeks: 8,
        experienceLevel: 'beginner',
        schedule: { sessionsPerWeek: 3, sessionMinutes: 40 },
        body: { heightCm: 175, weightKg: 82 },
        demographics: { birthYear: 1968, sex: 'male' },
        health: {
          vitals: { systolicBp: 150, diastolicBp: 95 },
          cardiovascularSymptoms: ['chest_pain'],
        },
        consent: { dataProcessingVersion: 'v1', sensitiveProcessingVersion: 'v1' },
      });
    expect(profile.status).toBe(201);

    const generated = await request(app.getHttpServer())
      .post('/api/v1/plans')
      .set('X-User-Id', HIGH_RISK_USER_ID)
      .send({ profileVersion: profile.body.version });
    expect(generated.status).toBe(201);
    expect(generated.body.restrictionLevel).toBe('medical_clearance_required');
    expect(generated.body.executable).toBe(true);
    expect(generated.body.startAllowed).toBe(false);
    expect(generated.body.startBlockReasons).toEqual(['MEDICAL_CLEARANCE_REQUIRED']);

    const current = await request(app.getHttpServer())
      .get('/api/v1/plans/current')
      .set('X-User-Id', HIGH_RISK_USER_ID);
    expect(current.status).toBe(200);
    expect(current.body.startAllowed).toBe(false);
    expect(current.body.startBlockReasons).toEqual(['MEDICAL_CLEARANCE_REQUIRED']);

    // 准入字段是读取期派生值，不写入 JSONB payload
    const row = await pool.query<{ plan_payload: Record<string, unknown> }>(
      'SELECT plan_payload FROM plans WHERE id = $1 AND user_id = $2',
      [generated.body.id, HIGH_RISK_USER_ID],
    );
    expect(row.rows[0]?.plan_payload.startAllowed).toBeUndefined();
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
