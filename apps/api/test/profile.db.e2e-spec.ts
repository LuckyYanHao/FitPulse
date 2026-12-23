import type { INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import type { Pool } from 'pg';
import request from 'supertest';
import { AppModule } from '../src/app.module';
import { configureApp } from '../src/app.setup';
import { PG_POOL } from '../src/database/database.module';
import { ensureTestUsers } from './support/db-test-users';

/**
 * 真库联调 e2e（默认跳过）。
 *
 * 运行前置：
 *   1) 有可用的 PostgreSQL；
 *   2) 已执行 `pnpm --filter @fitpulse/api db:migrate`；
 *   3) 环境变量 RUN_DB_TESTS=1，且 DATABASE_URL 指向该库。
 *
 * 用途：验证迁移后的真实 SQL、加密落库、唯一约束、审计与乐观锁，而不是内存替身。
 */
const describeDb = process.env.RUN_DB_TESTS === '1' ? describe : describe.skip;

const USER_ID = '44444444-4444-4444-8444-444444444444';

describeDb('健康画像真库 e2e（需要 PostgreSQL + 迁移）', () => {
  let app: INestApplication;
  let pool: Pool;
  let profileId = '';

  beforeAll(async () => {
    const moduleRef = await Test.createTestingModule({ imports: [AppModule] }).compile();
    app = moduleRef.createNestApplication();
    configureApp(app);
    await app.init();
    pool = app.get<Pool>(PG_POOL);
    // 0017 起 profiles.user_id 有 users 外键：header 鉴权用例需先补齐账号行
    await ensureTestUsers(pool, [USER_ID]);

    const tables = await pool.query<{ exists: boolean }>(
      `SELECT to_regclass('public.profiles') IS NOT NULL AS exists`,
    );
    if (!tables.rows[0]?.exists) {
      throw new Error('profiles 表不存在，请先执行 db:migrate 再运行真库 e2e');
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
    await pool.query('DELETE FROM profiles WHERE user_id = $1', [USER_ID]);
  }

  it('创建画像：S3/S4 密文落库，风险标记与审计可查', async () => {
    const created = await request(app.getHttpServer())
      .post('/api/v1/profiles')
      .set('X-User-Id', USER_ID)
      .send({
        goal: 'rehabilitation',
        goalCycleWeeks: 8,
        experienceLevel: 'none',
        schedule: { sessionsPerWeek: 2, sessionMinutes: 30 },
        body: { heightCm: 175, weightKg: 82, restingHeartRate: 78 },
        demographics: { birthYear: 1979, sex: 'male' },
        health: {
          cardiovascularSymptoms: ['chest_pain', 'palpitations'],
          injuries: [{ area: 'knee', code: 'meniscus_tear', status: 'recovering' }],
        },
        specialCategories: { mentalHealthCodes: ['anxiety'] },
        consent: { dataProcessingVersion: 'v1', sensitiveProcessingVersion: 'v1' },
      });

    expect(created.status).toBe(201);
    profileId = created.body.id as string;
    expect(created.body.goalCycleWeeks).toBe(8);

    const row = await pool.query<{
      sensitive_payload: string;
      sensitive_key_version: number;
      sensitive_schema_version: number;
      goal_cycle_weeks: number | null;
    }>(
      `SELECT sensitive_payload, sensitive_key_version, sensitive_schema_version, goal_cycle_weeks
         FROM profiles WHERE id = $1`,
      [profileId],
    );
    expect(row.rows[0]?.sensitive_key_version).toBe(1);
    expect(row.rows[0]?.sensitive_schema_version).toBe(3);
    expect(row.rows[0]?.sensitive_payload).toMatch(/^v1\.1\./);
    expect(row.rows[0]?.sensitive_payload).not.toContain('chest_pain');
    expect(row.rows[0]?.sensitive_payload).not.toContain('anxiety');
    expect(row.rows[0]?.goal_cycle_weeks).toBe(8);

    const flags = await pool.query<{ code: string }>(
      'SELECT code FROM profile_risk_flags WHERE profile_id = $1 ORDER BY code',
      [profileId],
    );
    expect(flags.rows.map((flag) => flag.code)).toEqual([
      'RISK_CARDIOVASCULAR_HISTORY',
      'RISK_MUSCULOSKELETAL_INJURY',
      'RISK_SPECIAL_CATEGORY_PRESENT',
    ]);

    const audit = await pool.query<{ action: string }>(
      'SELECT action FROM profile_access_log WHERE profile_id = $1',
      [profileId],
    );
    expect(audit.rows.map((entry) => entry.action)).toContain('profile.created');
  });

  it('重复建档命中唯一约束返回 409', async () => {
    const duplicated = await request(app.getHttpServer())
      .post('/api/v1/profiles')
      .set('X-User-Id', USER_ID)
      .send({
        goal: 'fat_loss',
        goalCycleWeeks: 8,
        experienceLevel: 'beginner',
        schedule: { sessionsPerWeek: 3, sessionMinutes: 45 },
        consent: { dataProcessingVersion: 'v1' },
      });

    expect(duplicated.status).toBe(409);
    expect(duplicated.body.error.code).toBe('PROFILE_ALREADY_EXISTS');
  });

  it('读取明文会写 read_sensitive 审计；乐观锁更新版本递增', async () => {
    const revealed = await request(app.getHttpServer())
      .get('/api/v1/profiles/me?includeSensitive=true')
      .set('X-User-Id', USER_ID);
    expect(revealed.status).toBe(200);
    expect(revealed.body.health.cardiovascularSymptoms).toEqual(['chest_pain', 'palpitations']);

    const sensitiveReads = await pool.query(
      `SELECT 1 FROM profile_access_log
        WHERE profile_id = $1 AND action = 'profile.read_sensitive'`,
      [profileId],
    );
    expect(sensitiveReads.rowCount).toBe(1);

    const updated = await request(app.getHttpServer())
      .patch(`/api/v1/profiles/${profileId}`)
      .set('X-User-Id', USER_ID)
      .send({ version: 1, schedule: { sessionsPerWeek: 3, sessionMinutes: 35 } });
    expect(updated.status).toBe(200);
    expect(updated.body.version).toBe(2);
    expect(updated.body.schedule.sessionsPerWeek).toBe(3);
  });

  it('清空 S3 后密文列置空，避免残留', async () => {
    const cleared = await request(app.getHttpServer())
      .patch(`/api/v1/profiles/${profileId}`)
      .set('X-User-Id', USER_ID)
      .send({ version: 2, health: null, specialCategories: null });
    expect(cleared.status).toBe(200);

    const row = await pool.query<{ sensitive_payload: string | null }>(
      'SELECT sensitive_payload FROM profiles WHERE id = $1',
      [profileId],
    );
    expect(row.rows[0]?.sensitive_payload).toBeNull();
  });

  it('PRD F-HEALTH-03：仅有症状也会在真实约束下触发高危标记', async () => {
    const updated = await request(app.getHttpServer())
      .patch(`/api/v1/profiles/${profileId}`)
      .set('X-User-Id', USER_ID)
      .send({
        version: 3,
        goalCycleWeeks: 12,
        health: {
          cardiovascularSymptoms: ['syncope'],
          doctorRestriction: { restricted: true, note: '医生要求暂缓负重训练' },
          surgeryRecencyWeeks: 4,
        },
      });
    expect(updated.status).toBe(200);
    expect(updated.body.goalCycleWeeks).toBe(12);
    expect(updated.body.health.doctorRestriction).toEqual({ present: true });
    expect(updated.body.riskFlags).toEqual([
      expect.objectContaining({
        code: 'RISK_CARDIOVASCULAR_HISTORY',
        requiresMedicalClearance: true,
      }),
      expect.objectContaining({
        code: 'RISK_MEDICAL_RESTRICTION',
        severity: 'high',
        requiresMedicalClearance: true,
      }),
      expect.objectContaining({
        code: 'RISK_POST_SURGERY',
        severity: 'high',
      }),
    ]);

    const flags = await pool.query<{ code: string; source_fields: string[]; severity: string }>(
      'SELECT code, source_fields, severity FROM profile_risk_flags WHERE profile_id = $1 ORDER BY code',
      [profileId],
    );
    expect(flags.rows).toEqual([
      expect.objectContaining({
        code: 'RISK_CARDIOVASCULAR_HISTORY',
        source_fields: ['health.cardiovascularSymptoms'],
      }),
      expect.objectContaining({
        code: 'RISK_MEDICAL_RESTRICTION',
        source_fields: ['health.doctorRestriction.restricted'],
      }),
      expect.objectContaining({
        code: 'RISK_POST_SURGERY',
        severity: 'high',
        source_fields: ['health.surgeryRecencyWeeks'],
      }),
    ]);

    // 目标周期越界由数据库 CHECK 约束兜底
    await expect(
      pool.query('UPDATE profiles SET goal_cycle_weeks = 5 WHERE id = $1', [profileId]),
    ).rejects.toThrow(/profiles_goal_cycle_chk/);
  });
});
