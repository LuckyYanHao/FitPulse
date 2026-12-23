import type { INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import type { Pool } from 'pg';
import request from 'supertest';
import { AppModule } from '../src/app.module';
import { configureApp } from '../src/app.setup';
import { PG_POOL } from '../src/database/database.module';
import { ensureTestUsers } from './support/db-test-users';
import {
  FieldCipherService,
  sensitivePayloadAad,
} from '../src/modules/profile/crypto/field-cipher.service';
import {
  createEmptyHealth,
  createEmptySpecialCategories,
} from '../src/modules/profile/domain/profile.types';

/**
 * R-PLAN-003 风险元数据自动重算真库 e2e（默认跳过）。
 *
 * 前置：
 *   1) RUN_DB_TESTS=1；
 *   2) DATABASE_URL 指向已执行 `pnpm --filter @fitpulse/api db:migrate`（含 0014）的 PostgreSQL。
 *
 * 覆盖：
 *   1) 元数据过期（>24h）→ 自动重算后继续，version 不变，追加 auto_reevaluation 历史；
 *   2) 画像版本已变化 → 计划生成与开始训练仍按 PROFILE_CHANGED 拒绝；
 *   3) 重算失败（敏感数据不可读）→ 503 fail-closed，不放行；
 *   4) 自动重算结果变为受限 → 开始训练立即 409 START_BLOCKED。
 */
const describeDb = process.env.RUN_DB_TESTS === '1' ? describe : describe.skip;

const USER_EXPIRED = 'bbbbbbbb-bbbb-4bbb-8bbb-000000000001';
const USER_CHANGED = 'bbbbbbbb-bbbb-4bbb-8bbb-000000000002';
const USER_UNREADABLE = 'bbbbbbbb-bbbb-4bbb-8bbb-000000000003';
const USER_RESTRICTED = 'bbbbbbbb-bbbb-4bbb-8bbb-000000000004';
const USER_TAMPERED = 'bbbbbbbb-bbbb-4bbb-8bbb-000000000005';
const USER_IDEM = 'bbbbbbbb-bbbb-4bbb-8bbb-000000000006';
const USERS = [
  USER_EXPIRED,
  USER_CHANGED,
  USER_UNREADABLE,
  USER_RESTRICTED,
  USER_TAMPERED,
  USER_IDEM,
];

interface PlanSessionRef {
  planId: string;
  weekIndex: number;
  dayOfWeek: number;
}

describeDb('风险元数据自动重算真库 e2e（需要 PostgreSQL + 0014 迁移）', () => {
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
  ): Promise<request.Response> {
    return request(app.getHttpServer())
      .post('/api/v1/profiles')
      .set('X-User-Id', userId)
      .send({
        goal: 'fat_loss',
        goalCycleWeeks: 8,
        experienceLevel: 'beginner',
        schedule: { sessionsPerWeek: 3, sessionMinutes: 45 },
        body: { heightCm: 170, weightKg: 66 },
        demographics: { birthYear: 1993, sex: 'female' },
        health: { vitals: { systolicBp: 118, diastolicBp: 76 } },
        consent: { dataProcessingVersion: 'v1', sensitiveProcessingVersion: 'v1' },
        ...overrides,
      });
  }

  async function generatePlan(
    userId: string,
    profileVersion: number,
    idempotencyKey?: string,
  ): Promise<request.Response> {
    const req = request(app.getHttpServer())
      .post('/api/v1/plans')
      .set('X-User-Id', userId)
      .send({ profileVersion });
    if (idempotencyKey) {
      req.set('Idempotency-Key', idempotencyKey);
    }
    return req;
  }

  function firstTrainingSession(plan: Record<string, unknown>): PlanSessionRef {
    const weeks = plan.weeks as Array<{
      weekIndex: number;
      sessions: Array<{ dayOfWeek: number; sessionType: string }>;
    }>;
    for (const week of weeks) {
      const session = week.sessions.find((item) => item.sessionType === 'training');
      if (session) {
        return {
          planId: plan.id as string,
          weekIndex: week.weekIndex,
          dayOfWeek: session.dayOfWeek,
        };
      }
    }
    throw new Error('计划中未找到训练日');
  }

  async function startSession(ref: PlanSessionRef, userId: string): Promise<request.Response> {
    return request(app.getHttpServer())
      .post('/api/v1/training-sessions')
      .set('X-User-Id', userId)
      .send({ ...ref, client: 'web' });
  }

  /** 模拟隔天使用：评估时间 >24h，画像更新时间更早 */
  async function expireRiskMetadata(profileId: string): Promise<void> {
    await pool.query(
      `UPDATE profiles
          SET risk_evaluated_at = now() - interval '25 hours',
              updated_at = now() - interval '26 hours'
        WHERE id = $1`,
      [profileId],
    );
  }

  async function readRiskMetadata(profileId: string): Promise<{
    version: number;
    risk_ruleset_version: string;
    risk_evaluated_at: Date;
    risk_digest: string;
  }> {
    const result = await pool.query<{
      version: number;
      risk_ruleset_version: string;
      risk_evaluated_at: Date;
      risk_digest: string;
    }>(
      `SELECT version, risk_ruleset_version, risk_evaluated_at, risk_digest
         FROM profiles WHERE id = $1`,
      [profileId],
    );
    const row = result.rows[0];
    if (!row) throw new Error('profile row missing');
    return row;
  }

  it('过期（>24h）：POST /plans 自动重算后 201，version 不变并写回审计', async () => {
    const created = await createProfile(USER_EXPIRED);
    expect(created.status).toBe(201);
    const profileId = created.body.id as string;
    await expireRiskMetadata(profileId);
    const before = await readRiskMetadata(profileId);

    const generated = await generatePlan(USER_EXPIRED, created.body.version as number);
    expect(generated.status).toBe(201);
    expect(generated.body.startAllowed).toBe(true);
    expect(generated.body.rulesetVersion).toBe('rules-v1');

    const after = await readRiskMetadata(profileId);
    expect(after.version).toBe(before.version);
    expect(after.risk_ruleset_version).toBe('risk-rules-v1');
    expect(after.risk_digest).toMatch(/^[0-9a-f]{64}$/);
    expect(after.risk_evaluated_at.getTime()).toBeGreaterThan(before.risk_evaluated_at.getTime());

    const event = await pool.query<{
      source: string;
      trigger_reason: string;
      trigger_source: string;
      previous_risk_codes: string[];
      previous_max_severity: string;
      previous_risk_digest: string | null;
      actor: string;
      request_id: string | null;
    }>(
      `SELECT source, trigger_reason, trigger_source, previous_risk_codes,
              previous_max_severity, previous_risk_digest, actor, request_id
         FROM profile_risk_events
        WHERE profile_id = $1 ORDER BY created_at DESC, id DESC LIMIT 1`,
      [profileId],
    );
    expect(event.rows[0]).toMatchObject({
      source: 'auto_reevaluation',
      trigger_reason: 'RISK_EVALUATED_AT_EXPIRED',
      trigger_source: 'plan_generation',
      previous_risk_codes: [],
      previous_max_severity: 'none',
      previous_risk_digest: before.risk_digest,
      actor: 'system:risk-reevaluation',
    });
  });

  it('riskDigest 内容被篡改（时间仍新鲜）：按 H-12 判为失效并重算，不消费旧结论', async () => {
    const created = await createProfile(USER_TAMPERED);
    expect(created.status).toBe(201);
    const profileId = created.body.id as string;

    await pool.query(
      `UPDATE profiles
          SET risk_digest = $2,
              risk_evaluated_at = now(),
              updated_at = now() - interval '1 hour'
        WHERE id = $1`,
      [profileId, 'f'.repeat(64)],
    );

    const generated = await generatePlan(USER_TAMPERED, created.body.version as number);
    expect(generated.status).toBe(201);

    const after = await readRiskMetadata(profileId);
    expect(after.risk_digest).not.toBe('f'.repeat(64));
    expect(after.risk_digest).toMatch(/^[0-9a-f]{64}$/);

    const event = await pool.query<{ trigger_reason: string; trigger_source: string }>(
      `SELECT trigger_reason, trigger_source FROM profile_risk_events
        WHERE profile_id = $1 ORDER BY created_at DESC, id DESC LIMIT 1`,
      [profileId],
    );
    expect(event.rows[0]).toEqual({
      trigger_reason: 'RISK_DIGEST_MISMATCH',
      trigger_source: 'plan_generation',
    });
  });

  it('自动重算后同键重试：生成新计划并绑定新风险快照，不回放旧计划（B-07）', async () => {
    const created = await createProfile(USER_IDEM);
    expect(created.status).toBe(201);
    const profileId = created.body.id as string;

    const first = await generatePlan(
      USER_IDEM,
      created.body.version as number,
      'db-idem-recompute-0001',
    );
    expect(first.status).toBe(201);
    const firstSnapshot = first.body.generationMeta.riskSnapshotDigest as string;
    expect(firstSnapshot).toMatch(/^[0-9a-f]{64}$/);

    const firstRow = await pool.query<{
      risk_snapshot_digest: string;
      restriction_snapshot: Record<string, unknown>;
    }>(`SELECT risk_snapshot_digest, restriction_snapshot FROM plans WHERE id = $1`, [
      first.body.id,
    ]);
    expect(firstRow.rows[0]?.risk_snapshot_digest).toBe(firstSnapshot);
    expect(firstRow.rows[0]?.restriction_snapshot).toMatchObject({
      restrictionLevel: first.body.restrictionLevel,
    });

    await expireRiskMetadata(profileId);

    const second = await generatePlan(
      USER_IDEM,
      created.body.version as number,
      'db-idem-recompute-0001',
    );
    expect(second.status).toBe(201);
    expect(second.body.id).not.toBe(first.body.id);
    expect(second.body.generationMeta.riskSnapshotDigest).not.toBe(firstSnapshot);

    const statuses = await pool.query<{ id: string; status: string }>(
      `SELECT id, status FROM plans WHERE user_id = $1 ORDER BY created_at`,
      [USER_IDEM],
    );
    expect(statuses.rows.find((row) => row.id === first.body.id)?.status).toBe('superseded');
    expect(statuses.rows.find((row) => row.id === second.body.id)?.status).toBe('active');

    const third = await generatePlan(
      USER_IDEM,
      created.body.version as number,
      'db-idem-recompute-0001',
    );
    expect(third.status).toBe(200);
    expect(third.body.id).toBe(second.body.id);
  });

  it('画像版本已变化：计划生成与开始训练仍按 PROFILE_CHANGED 拒绝', async () => {
    const created = await createProfile(USER_CHANGED);
    expect(created.status).toBe(201);
    const profileId = created.body.id as string;
    const plan = await generatePlan(USER_CHANGED, created.body.version as number);
    expect(plan.status).toBe(201);
    const ref = firstTrainingSession(plan.body as Record<string, unknown>);

    const patched = await request(app.getHttpServer())
      .patch(`/api/v1/profiles/${profileId}`)
      .set('X-User-Id', USER_CHANGED)
      .send({
        version: created.body.version,
        schedule: { sessionsPerWeek: 4, sessionMinutes: 50 },
      });
    expect(patched.status).toBe(200);
    expect(patched.body.version).toBe((created.body.version as number) + 1);

    // 即使元数据已过期（本可自动重算），客户端持有的旧画像版本也必须被拒绝
    await expireRiskMetadata(profileId);

    const stalePost = await generatePlan(USER_CHANGED, created.body.version as number);
    expect(stalePost.status).toBe(409);
    expect(stalePost.body.error.code).toBe('PROFILE_CHANGED');

    const started = await startSession(ref, USER_CHANGED);
    expect(started.status).toBe(409);
    expect(started.body.error.code).toBe('START_BLOCKED');
    expect(started.body.error.details).toEqual(
      expect.arrayContaining([expect.objectContaining({ reason: 'PROFILE_CHANGED' })]),
    );

    const activePlans = await pool.query<{ count: number }>(
      `SELECT count(*)::int AS count FROM plans WHERE user_id = $1 AND status = 'active'`,
      [USER_CHANGED],
    );
    expect(activePlans.rows[0]?.count).toBe(1);
  });

  it('重算失败（敏感数据不可读）：计划生成与开始训练均 503 fail-closed', async () => {
    const created = await createProfile(USER_UNREADABLE);
    expect(created.status).toBe(201);
    const profileId = created.body.id as string;
    const plan = await generatePlan(USER_UNREADABLE, created.body.version as number);
    expect(plan.status).toBe(201);
    const ref = firstTrainingSession(plan.body as Record<string, unknown>);

    // 模拟密钥轮换错误/密文被篡改：读取画像即解密失败
    await pool.query(
      `UPDATE profiles SET sensitive_payload = 'v1.1.invalid.invalid.invalid' WHERE id = $1`,
      [profileId],
    );
    await expireRiskMetadata(profileId);

    const post = await generatePlan(USER_UNREADABLE, created.body.version as number);
    expect(post.status).toBe(503);
    expect(post.body.error.code).toBe('PLAN_GENERATION_UNAVAILABLE');

    const started = await startSession(ref, USER_UNREADABLE);
    expect(started.status).toBe(503);
    expect(started.body.error.code).toBe('RECORDING_UNAVAILABLE');

    const sessions = await pool.query<{ count: number }>(
      `SELECT count(*)::int AS count FROM workout_sessions WHERE user_id = $1`,
      [USER_UNREADABLE],
    );
    expect(sessions.rows[0]?.count).toBe(0);
  });

  it('自动重算结果变为受限：开始训练立即 409 START_BLOCKED', async () => {
    const created = await createProfile(USER_RESTRICTED);
    expect(created.status).toBe(201);
    const profileId = created.body.id as string;
    const plan = await generatePlan(USER_RESTRICTED, created.body.version as number);
    expect(plan.status).toBe(201);
    expect(plan.body.startAllowed).toBe(true);
    const ref = firstTrainingSession(plan.body as Record<string, unknown>);

    // 模拟上游健康数据漂移（无用户 PATCH、画像 version 不变）：
    // 直接写入含心血管病史的加密 payload，并清空旧风险标记、让元数据过期。
    const cipher = app.get(FieldCipherService);
    const payload = {
      health: {
        ...createEmptyHealth(),
        conditions: [{ code: 'hypertension', status: 'active', sinceYear: null, note: null }],
      },
      specialCategories: createEmptySpecialCategories(),
    };
    const encrypted = cipher.encrypt(JSON.stringify(payload), sensitivePayloadAad(profileId));
    await pool.query(
      `UPDATE profiles
          SET sensitive_payload = $2,
              sensitive_key_version = $3,
              sensitive_schema_version = 3
        WHERE id = $1`,
      [profileId, encrypted, cipher.keyVersion],
    );
    await pool.query(`DELETE FROM profile_risk_flags WHERE profile_id = $1`, [profileId]);
    await expireRiskMetadata(profileId);

    const started = await startSession(ref, USER_RESTRICTED);
    expect(started.status).toBe(409);
    expect(started.body.error.code).toBe('START_BLOCKED');
    expect(started.body.error.details).toEqual(
      expect.arrayContaining([expect.objectContaining({ reason: 'MEDICAL_CLEARANCE_REQUIRED' })]),
    );

    const flags = await pool.query<{ code: string }>(
      `SELECT code FROM profile_risk_flags WHERE profile_id = $1`,
      [profileId],
    );
    expect(flags.rows.map((row) => row.code)).toContain('RISK_CARDIOVASCULAR_HISTORY');

    const sessions = await pool.query<{ count: number }>(
      `SELECT count(*)::int AS count FROM workout_sessions WHERE user_id = $1`,
      [USER_RESTRICTED],
    );
    expect(sessions.rows[0]?.count).toBe(0);
  });
});
