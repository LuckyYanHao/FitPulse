import { execFileSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import path from 'node:path';
import { Client } from 'pg';

/**
 * SEC-79：0017 → 0016 → 0015 → 0014 回滚演练（默认跳过）。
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
 *
 * 覆盖（R-USER-002 B-04）：
 * - 0017 回滚：撤销 profiles 外键与审计触发器，审计行保留；
 * - 0016 回滚：有注销审计时必须**拒绝**（避免销毁不可恢复的注销留痕），
 *   归档清空后才允许回滚；
 * - 0015/0014 回滚与重新 up 可恢复，append-only 触发器不被误关。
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

/** 期望迁移失败：返回 stderr，供断言拒绝原因（迁移失败必须能被脚本感知） */
function runMigrateExpectFailure(connectionString: string, ...args: string[]): string {
  try {
    runMigrate(connectionString, ...args);
  } catch (error) {
    const stderr = (error as { stderr?: Buffer }).stderr?.toString('utf8') ?? '';
    return stderr || (error instanceof Error ? error.message : String(error));
  }
  throw new Error(`预期迁移失败但执行成功：db:migrate ${args.join(' ')}`);
}

describeDrill('迁移回滚演练（SEC-79，仅拷贝库）', () => {
  const profileId = randomUUID();
  const userId = randomUUID();
  const eventId = randomUUID();
  const erasureId = randomUUID();
  let connectionString = '';
  let client: Client;

  beforeAll(async () => {
    connectionString = resolveDrillUrl();
    client = new Client({ connectionString });
    await client.connect();
    runMigrate(connectionString, 'up');
    // 0017 起 profiles.user_id 有 users 外键，演练数据必须有归属账号
    await client.query(
      `INSERT INTO users (id, email, password_hash, status)
       VALUES ($1, $2, $3, 'active')
       ON CONFLICT (id) DO NOTHING`,
      [
        userId,
        `rollback-drill-${userId}@fitpulse.test`,
        '$argon2id$v=19$m=65536,t=3,p=4$ZHJpbGw$ZHJpbGw',
      ],
    );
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
    // 0016 回滚守卫的前置数据：写一条注销审计（append-only 只禁改删，不禁插入）
    await client.query(
      `INSERT INTO account_erasure_log (id, user_id, profile_id, scope, deleted_users)
       VALUES ($1, $2, NULL, ARRAY['profile', 'users'], 1)`,
      [erasureId, randomUUID()],
    );
  });

  afterAll(async () => {
    if (client) {
      await client.query('DELETE FROM profiles WHERE id = $1', [profileId]).catch(() => undefined);
      await client.query('DELETE FROM users WHERE id = $1', [userId]).catch(() => undefined);
      await client.end();
    }
  });

  it('0017 回滚撤销外键与审计触发器，0016 有数据时拒绝回滚，归档后可回滚且 0015/0014 可恢复', async () => {
    // 1) 回滚 0017：外键/触发器撤销，审计行保留
    runMigrate(connectionString, 'down');

    const fk = await client.query<{ count: string }>(
      `SELECT count(*)::text AS count FROM pg_constraint WHERE conname = 'profiles_user_fk'`,
    );
    expect(fk.rows[0]?.count).toBe('0');

    const truncateTrigger = await client.query<{ count: string }>(
      `SELECT count(*)::text AS count FROM pg_trigger
        WHERE tgname IN ('account_erasure_log_no_truncate_trg', 'profile_erasure_log_no_truncate_trg')
          AND NOT tgisinternal`,
    );
    expect(truncateTrigger.rows[0]?.count).toBe('0');

    const keptAudit = await client.query<{ count: string }>(
      'SELECT count(*)::text AS count FROM account_erasure_log WHERE id = $1',
      [erasureId],
    );
    expect(keptAudit.rows[0]?.count).toBe('1');

    // 2) 回滚 0016：有注销审计必须被拒绝（B-04）
    const refusal = runMigrateExpectFailure(connectionString, 'down');
    expect(refusal).toMatch(/拒绝回滚 0016/);

    const stillThere = await client.query<{ count: string }>(
      `SELECT count(*)::text AS count FROM information_schema.tables
        WHERE table_name = 'account_erasure_log'`,
    );
    expect(stillThere.rows[0]?.count).toBe('1');

    // 3) 按归档流程清空审计（临时禁用 append-only，等价于「归档后授权清空」）后再回滚
    await client.query(
      'ALTER TABLE account_erasure_log DISABLE TRIGGER account_erasure_log_append_only_trg',
    );
    await client.query('DELETE FROM account_erasure_log WHERE id = $1', [erasureId]);
    await client.query(
      'ALTER TABLE account_erasure_log ENABLE TRIGGER account_erasure_log_append_only_trg',
    );

    runMigrate(connectionString, 'down', '3');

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

    const accountTable = await client.query<{ count: string }>(
      `SELECT count(*)::text AS count FROM information_schema.tables
        WHERE table_name = 'account_erasure_log'`,
    );
    expect(accountTable.rows[0]?.count).toBe('0');

    // 4) 重新 up：结构恢复，历史审计事件仍在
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

    const stillThereEvent = await client.query<{ count: string }>(
      'SELECT count(*)::text AS count FROM profile_risk_events WHERE id = $1',
      [eventId],
    );
    expect(stillThereEvent.rows[0]?.count).toBe('1');

    const restoredFk = await client.query<{ count: string }>(
      `SELECT count(*)::text AS count FROM pg_constraint WHERE conname = 'profiles_user_fk'`,
    );
    expect(restoredFk.rows[0]?.count).toBe('1');
  });
});
