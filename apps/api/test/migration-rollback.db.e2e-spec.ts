import { execFileSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import path from 'node:path';
import { Client } from 'pg';

/**
 * SEC-79：0015 up → down 2 → up 回滚演练（默认跳过）。
 *
 * 安全约束：只在**拷贝库**执行，绝不触碰主库。
 * 启用方式：
 *   RUN_ROLLBACK_DRILL=1 \
 *   ROLLBACK_DRILL_DATABASE_URL=postgresql://.../fitpulse_copy \
 *   pnpm --filter @fitpulse/api test -- migration-rollback
 *
 * 额外保护：
 * - 目标库 URL 必须与 DATABASE_URL 不同；
 * - 数据库名必须包含 copy / drill / sandbox 之一。
 */
const drillEnabled = process.env.RUN_ROLLBACK_DRILL === '1';
const describeDrill = drillEnabled ? describe : describe.skip;
const API_DIR = path.resolve(__dirname, '..');

function resolveDrillUrl(): string {
  const target = process.env.ROLLBACK_DRILL_DATABASE_URL;
  if (!target) {
    throw new Error('RUN_ROLLBACK_DRILL=1 时必须提供 ROLLBACK_DRILL_DATABASE_URL（拷贝库）');
  }
  const primary = process.env.DATABASE_URL;
  if (primary && databaseIdentity(primary) === databaseIdentity(target)) {
    throw new Error('回滚演练拒绝在 DATABASE_URL 主库执行，请提供拷贝库');
  }
  const databaseName = decodeURIComponent(new URL(target).pathname.replace(/^\//, ''));
  if (!/(^|[_-])(copy|drill|sandbox)([_-]|$)/i.test(databaseName)) {
    throw new Error(
      `回滚演练数据库名必须包含 copy/drill/sandbox 标记，当前为 ${databaseName || '(空)'}`,
    );
  }
  return target;
}

function databaseIdentity(value: string): string {
  const url = new URL(value);
  return `${url.hostname}:${url.port}${url.pathname}`.toLowerCase();
}

function runMigrate(connectionString: string, ...args: string[]): void {
  execFileSync(process.execPath, ['scripts/migrate.mjs', ...args], {
    cwd: API_DIR,
    env: { ...process.env, DATABASE_URL: connectionString },
    stdio: 'pipe',
  });
}

describeDrill('迁移回滚演练（SEC-79，仅拷贝库）', () => {
  const profileId = randomUUID();
  const userId = randomUUID();
  const eventId = randomUUID();
  let connectionString = '';
  let client: Client;

  beforeAll(async () => {
    connectionString = resolveDrillUrl();
    client = new Client({ connectionString });
    await client.connect();
    runMigrate(connectionString, 'up');
    await client.query(
      `INSERT INTO profiles (
         id, user_id, goal, experience_level, sessions_per_week, session_minutes,
         data_processing_consent_version
       ) VALUES ($1, $2, 'fat_loss', 'beginner', 3, 45, 'v1')`,
      [profileId, userId],
    );
    await client.query(
      `INSERT INTO profile_risk_events (
         id, profile_id, user_id, risk_ruleset_version, risk_evaluated_at, risk_digest,
         max_severity, requires_medical_clearance, risk_codes, source,
         trigger_reason, trigger_source, actor, request_id
       ) VALUES (
         $1, $2, $3, 'risk-rules-v1', now(), $4,
         'caution', false, ARRAY['RISK_METABOLIC_CONDITION'], 'auto_reevaluation',
         'RISK_EVALUATED_AT_EXPIRED', 'training_start', 'system:test', NULL
       )`,
      [eventId, profileId, userId, 'a'.repeat(64)],
    );
  });

  afterAll(async () => {
    if (client) {
      await client.query('DELETE FROM profiles WHERE id = $1', [profileId]).catch(() => undefined);
      await client.end();
    }
  });

  it('0015/0014 回滚成功、审计行保留、append-only 触发器仍为 O，重新 up 可恢复', async () => {
    runMigrate(connectionString, 'down', '2');

    const audit = await client.query<{ trigger_source: string }>(
      'SELECT trigger_source FROM profile_risk_events WHERE id = $1',
      [eventId],
    );
    expect(audit.rows[0]?.trigger_source).toBe('training_start');

    const trigger = await client.query<{ tgenabled: string }>(
      `SELECT tgenabled FROM pg_trigger
        WHERE tgname = 'profile_risk_events_append_only_trg' AND NOT tgisinternal`,
    );
    expect(trigger.rows[0]?.tgenabled).toBe('O');

    const dropped = await client.query<{ count: string }>(
      `SELECT count(*)::text AS count FROM information_schema.columns
        WHERE table_name = 'plans' AND column_name = 'risk_snapshot_digest'`,
    );
    expect(dropped.rows[0]?.count).toBe('0');

    runMigrate(connectionString, 'up');

    const restored = await client.query<{ count: string }>(
      `SELECT count(*)::text AS count FROM information_schema.columns
        WHERE table_name = 'plans' AND column_name = 'risk_snapshot_digest'`,
    );
    expect(restored.rows[0]?.count).toBe('1');

    const index = await client.query<{ count: string }>(
      `SELECT count(*)::text AS count FROM pg_indexes
        WHERE indexname = 'plans_user_idempotency_active_uq'`,
    );
    expect(index.rows[0]?.count).toBe('1');

    const stillThere = await client.query<{ count: string }>(
      'SELECT count(*)::text AS count FROM profile_risk_events WHERE id = $1',
      [eventId],
    );
    expect(stillThere.rows[0]?.count).toBe('1');
  });
});
