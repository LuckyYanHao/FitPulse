import type { INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import type { Pool } from 'pg';
import request from 'supertest';
import { AppModule } from '../src/app.module';
import { configureApp } from '../src/app.setup';
import { PG_POOL } from '../src/database/database.module';
import { ensureTestUsers } from './support/db-test-users';

/**
 * R-TRACK-004 公网验收 P0/P1 回归真库 e2e（默认跳过）。
 *
 * 前置：
 *   1) RUN_DB_TESTS=1；
 *   2) DATABASE_URL 指向已执行 `pnpm --filter @fitpulse/api db:migrate` 的 PostgreSQL。
 *
 * 覆盖：
 *   P0-01 正常体征 + 空 riskFlags → POST /plans 201；
 *   P0-02 高危画像清空病史后仍不可解除医疗许可（plan startAllowed=false / start 409）；
 *   P1-03 未知同意版本 v0/v999 → 400 VALIDATION_ERROR；
 *   P1-04 无疼痛/RPE/症状的空反馈 → 400 EMPTY_FEEDBACK。
 */
const describeDb = process.env.RUN_DB_TESTS === '1' ? describe : describe.skip;

const USER_NORMAL = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaa1';
const USER_HIGH_RISK = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaa2';
const USER_CONSENT = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaa3';
const USER_FEEDBACK = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaa4';
const USERS = [USER_NORMAL, USER_HIGH_RISK, USER_CONSENT, USER_FEEDBACK];

interface PlanSessionRef {
  planId: string;
  weekIndex: number;
  dayOfWeek: number;
}

describeDb('R-TRACK-004 安全门禁真库 e2e（需要 PostgreSQL + 0012 迁移）', () => {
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
        body: { heightCm: 172, weightKg: 68 },
        demographics: { birthYear: 1992, sex: 'female' },
        consent: { dataProcessingVersion: 'v1', sensitiveProcessingVersion: 'v1' },
        ...overrides,
      });
  }

  async function generatePlan(userId: string, profileVersion: number): Promise<request.Response> {
    return request(app.getHttpServer())
      .post('/api/v1/plans')
      .set('X-User-Id', userId)
      .send({ profileVersion });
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

  it('P0-01：仅正常体征建档（riskFlags 为空）也能生成计划 201', async () => {
    const created = await createProfile(USER_NORMAL, {
      health: { vitals: { systolicBp: 118, diastolicBp: 76 } },
    });
    expect(created.status).toBe(201);
    expect(created.body.riskFlags).toEqual([]);
    expect(created.body.riskRulesetVersion).toBe('risk-rules-v1');
    expect(created.body.riskEvaluatedAt).toEqual(expect.any(String));
    expect(created.body.riskDigest).toMatch(/^[0-9a-f]{64}$/);

    const metadata = await pool.query<{
      risk_ruleset_version: string;
      risk_evaluated_at: Date;
      risk_digest: string;
    }>(
      `SELECT risk_ruleset_version, risk_evaluated_at, risk_digest
         FROM profiles WHERE id = $1`,
      [created.body.id],
    );
    expect(metadata.rows[0]?.risk_ruleset_version).toBe('risk-rules-v1');
    expect(metadata.rows[0]?.risk_evaluated_at).toBeInstanceOf(Date);
    expect(metadata.rows[0]?.risk_digest).toMatch(/^[0-9a-f]{64}$/);

    const event = await pool.query<{ max_severity: string; risk_codes: string[] }>(
      `SELECT max_severity, risk_codes FROM profile_risk_events
        WHERE profile_id = $1 ORDER BY created_at DESC LIMIT 1`,
      [created.body.id],
    );
    expect(event.rows[0]).toMatchObject({ max_severity: 'none', risk_codes: [] });

    const generated = await generatePlan(USER_NORMAL, created.body.version as number);
    expect(generated.status).toBe(201);
    expect(generated.body.startAllowed).toBe(true);
    expect(generated.body.startBlockReasons).toEqual([]);
  });

  it('P0-02：高危画像清空病史后重新生成仍 startAllowed=false，开始训练 409', async () => {
    const created = await createProfile(USER_HIGH_RISK, {
      health: { conditions: [{ code: 'hypertension', status: 'active' }] },
    });
    expect(created.status).toBe(201);
    expect((created.body.riskFlags as Array<{ code: string }>).map((flag) => flag.code)).toContain(
      'RISK_CARDIOVASCULAR_HISTORY',
    );

    const firstPlan = await generatePlan(USER_HIGH_RISK, created.body.version as number);
    expect(firstPlan.status).toBe(201);
    expect(firstPlan.body.restrictionLevel).toBe('medical_clearance_required');
    expect(firstPlan.body.startAllowed).toBe(false);

    const cleared = await request(app.getHttpServer())
      .patch(`/api/v1/profiles/${created.body.id}`)
      .set('X-User-Id', USER_HIGH_RISK)
      .send({ version: created.body.version, health: { conditions: [] } });
    expect(cleared.status).toBe(200);
    expect(cleared.body.riskFlags).toEqual([]);
    expect(cleared.body.version).toBe((created.body.version as number) + 1);

    const history = await pool.query<{ max_severity: string; risk_codes: string[] }>(
      `SELECT max_severity, risk_codes FROM profile_risk_events
        WHERE profile_id = $1 ORDER BY created_at ASC`,
      [created.body.id],
    );
    expect(history.rowCount).toBe(2);
    expect(history.rows.map((row) => row.max_severity)).toEqual(
      expect.arrayContaining(['high', 'none']),
    );
    expect(history.rows[0]?.risk_codes).toContain('RISK_CARDIOVASCULAR_HISTORY');

    // append-only：直接 UPDATE 历史必须被数据库拒绝
    await expect(
      pool.query(`UPDATE profile_risk_events SET max_severity = 'none' WHERE profile_id = $1`, [
        created.body.id,
      ]),
    ).rejects.toThrow(/append-only/);

    const regenerated = await generatePlan(USER_HIGH_RISK, cleared.body.version as number);
    expect(regenerated.status).toBe(201);
    expect(regenerated.body.restrictionLevel).toBe('medical_clearance_required');
    expect(regenerated.body.startAllowed).toBe(false);
    expect(regenerated.body.startBlockReasons).toEqual(['MEDICAL_CLEARANCE_REQUIRED']);

    const current = await request(app.getHttpServer())
      .get('/api/v1/plans/current')
      .set('X-User-Id', USER_HIGH_RISK);
    expect(current.status).toBe(200);
    expect(current.body.startAllowed).toBe(false);
    expect(current.body.startBlockReasons).toEqual(['MEDICAL_CLEARANCE_REQUIRED']);

    const session = firstTrainingSession(regenerated.body as Record<string, unknown>);
    const started = await request(app.getHttpServer())
      .post('/api/v1/training-sessions')
      .set('X-User-Id', USER_HIGH_RISK)
      .send({ ...session, client: 'web' });
    expect(started.status).toBe(409);
    expect(started.body.error.code).toBe('START_BLOCKED');
    expect(started.body.error.details).toEqual(
      expect.arrayContaining([expect.objectContaining({ reason: 'MEDICAL_CLEARANCE_REQUIRED' })]),
    );
  });

  it('P1-03：未知同意版本 v0/v999 写入返回 400 VALIDATION_ERROR', async () => {
    for (const version of ['v0', 'v999']) {
      const response = await createProfile(USER_CONSENT, {
        consent: { dataProcessingVersion: version, sensitiveProcessingVersion: 'v1' },
      });
      expect(response.status).toBe(400);
      expect(response.body.error.code).toBe('VALIDATION_ERROR');
      expect(response.body.error.details).toEqual(
        expect.arrayContaining([
          expect.objectContaining({ field: 'consent.dataProcessingVersion' }),
        ]),
      );
    }

    const valid = await createProfile(USER_CONSENT);
    expect(valid.status).toBe(201);

    const patched = await request(app.getHttpServer())
      .patch(`/api/v1/profiles/${valid.body.id}`)
      .set('X-User-Id', USER_CONSENT)
      .send({ version: 1, consent: { dataProcessingVersion: 'v999' } });
    expect(patched.status).toBe(400);
    expect(patched.body.error.code).toBe('VALIDATION_ERROR');

    const unchanged = await pool.query<{
      version: number;
      data_processing_consent_version: string;
    }>(`SELECT version, data_processing_consent_version FROM profiles WHERE id = $1`, [
      valid.body.id,
    ]);
    expect(unchanged.rows[0]).toMatchObject({
      version: 1,
      data_processing_consent_version: 'v1',
    });
  });

  it('P1-04：空反馈返回 400 EMPTY_FEEDBACK，有效疼痛反馈仍记录', async () => {
    const created = await createProfile(USER_FEEDBACK);
    expect(created.status).toBe(201);

    const plan = await generatePlan(USER_FEEDBACK, created.body.version as number);
    expect(plan.status).toBe(201);
    const ref = firstTrainingSession(plan.body as Record<string, unknown>);

    const started = await request(app.getHttpServer())
      .post('/api/v1/training-sessions')
      .set('X-User-Id', USER_FEEDBACK)
      .send({ ...ref, client: 'web' });
    expect(started.status).toBe(201);

    const empty = await request(app.getHttpServer())
      .post(`/api/v1/training-sessions/${started.body.id}/feedback`)
      .set('X-User-Id', USER_FEEDBACK)
      .send({});
    expect(empty.status).toBe(400);
    expect(empty.body.error.code).toBe('EMPTY_FEEDBACK');

    const recorded = await request(app.getHttpServer())
      .post(`/api/v1/training-sessions/${started.body.id}/feedback`)
      .set('X-User-Id', USER_FEEDBACK)
      .send({ painScore: 2 });
    expect(recorded.status).toBe(201);
    expect(recorded.body.recorded).toBe(true);
    expect(recorded.body.effectiveLevel).toBe('L1');
  });
});
