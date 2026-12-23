import type { Pool } from 'pg';

/**
 * 真库测试账号预置（0017 起 `profiles.user_id` 有 `users(id)` 外键）。
 *
 * 只用 `X-User-Id` 走 header 鉴权的用例不经过注册接口，库里没有对应 users 行，
 * 加外键后建画像会直接 23503。这里按 user_id 预插占位账号：
 * - 密码哈希用占位 argon2id 编码串，仅满足 users_password_hash_chk，测试不校验密码；
 * - 邮箱由 user_id 派生并保持小写，避免多文件复用同一 UUID 时撞唯一约束；
 * - ON CONFLICT (id) DO NOTHING 保证 beforeAll 可重复执行。
 */
const PLACEHOLDER_HASH = '$argon2id$v=19$m=65536,t=3,p=4$dGVzdHNhbHQ$dGVzdGhhc2g';

export async function ensureTestUsers(pool: Pool, userIds: string[]): Promise<void> {
  for (const userId of userIds) {
    await pool.query(
      `INSERT INTO users (id, email, password_hash, status)
       VALUES ($1, $2, $3, 'active')
       ON CONFLICT (id) DO NOTHING`,
      [userId, `db-test-${userId}@fitpulse.test`, PLACEHOLDER_HASH],
    );
  }
}
