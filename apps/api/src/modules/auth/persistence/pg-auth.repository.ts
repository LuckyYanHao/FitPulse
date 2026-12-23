import { Inject, Injectable, Logger } from '@nestjs/common';
import { randomUUID } from 'node:crypto';
import { Pool } from 'pg';
import type { PoolClient } from 'pg';
import { PG_POOL } from '../../../database/database.module';
import { maskId } from '../../../common/logging/redaction';
import { ERASURE_SCOPE } from '../../profile/profile.repository';
import type {
  AccountErasureCounts,
  AccountErasureReceipt,
  AuthUserRecord,
  CreateRefreshTokenInput,
  CreateUserInput,
  RefreshTokenRecord,
  RotateRefreshTokenInput,
  UserStatus,
} from '../auth.repository';
import { ACCOUNT_ERASURE_SCOPE, AuthRepository } from '../auth.repository';

const USER_COLUMNS = 'id, email, password_hash, status, created_at, updated_at';

interface UserRow {
  id: string;
  email: string;
  password_hash: string;
  status: UserStatus;
  created_at: Date;
  updated_at: Date;
}

interface RefreshTokenRow {
  id: string;
  user_id: string;
  expires_at: Date;
  revoked_at: Date | null;
  rotated_from: string | null;
}

interface AccountErasureRow {
  id: string;
  profile_id: string | null;
  scope: string[];
  deleted_users: number;
  deleted_profiles: number;
  deleted_plans: number;
  deleted_sessions: number;
  deleted_set_logs: number;
  deleted_safety_events: number;
  revoked_refresh_tokens: number;
  created_at: Date;
}

const UNIQUE_VIOLATION = '23505';

@Injectable()
export class PgAuthRepository extends AuthRepository {
  private readonly logger = new Logger(PgAuthRepository.name);

  constructor(@Inject(PG_POOL) private readonly pool: Pool) {
    super();
  }

  async createUser(input: CreateUserInput): Promise<AuthUserRecord | null> {
    try {
      const result = await this.pool.query<UserRow>(
        `INSERT INTO users (id, email, password_hash, status)
         VALUES ($1, $2, $3, 'active')
         RETURNING ${USER_COLUMNS}`,
        [input.id, input.email, input.passwordHash],
      );
      const row = result.rows[0];
      if (!row) {
        throw new Error('[auth] 创建账号未返回记录');
      }
      return mapUser(row);
    } catch (error) {
      if (isUniqueViolation(error)) {
        // 并发注册同一邮箱：交给上层映射为 409，不暴露约束名
        return null;
      }
      throw error;
    }
  }

  async findUserByEmail(email: string): Promise<AuthUserRecord | null> {
    const result = await this.pool.query<UserRow>(
      `SELECT ${USER_COLUMNS} FROM users WHERE email = $1`,
      [email],
    );
    return result.rows[0] ? mapUser(result.rows[0]) : null;
  }

  async findUserById(userId: string): Promise<AuthUserRecord | null> {
    const result = await this.pool.query<UserRow>(
      `SELECT ${USER_COLUMNS} FROM users WHERE id = $1`,
      [userId],
    );
    return result.rows[0] ? mapUser(result.rows[0]) : null;
  }

  async createRefreshToken(input: CreateRefreshTokenInput): Promise<void> {
    await this.pool.query(
      `INSERT INTO refresh_tokens (id, token_hash, user_id, expires_at)
       VALUES ($1, $2, $3, $4)`,
      [input.id, input.tokenHash, input.userId, input.expiresAt],
    );
  }

  async findRefreshTokenByHash(tokenHash: string): Promise<RefreshTokenRecord | null> {
    const result = await this.pool.query<RefreshTokenRow>(
      `SELECT id, user_id, expires_at, revoked_at, rotated_from
         FROM refresh_tokens
        WHERE token_hash = $1`,
      [tokenHash],
    );
    return result.rows[0] ? mapRefreshToken(result.rows[0]) : null;
  }

  async rotateRefreshToken(input: RotateRefreshTokenInput): Promise<boolean> {
    // 单条语句保证「旧令牌作废」与「新令牌落库」原子生效：
    // 并发两次刷新时只有一次能拿到 revoked_at IS NULL 的旧行，另一次返回 0 行。
    const result = await this.pool.query(
      `WITH revoked AS (
         UPDATE refresh_tokens
            SET revoked_at = now()
          WHERE id = $1
            AND revoked_at IS NULL
            AND expires_at > now()
          RETURNING id, user_id
       )
       INSERT INTO refresh_tokens (id, token_hash, user_id, expires_at, rotated_from)
       SELECT $2, $3, user_id, $4, id FROM revoked
       RETURNING id`,
      [input.currentId, input.nextId, input.nextTokenHash, input.nextExpiresAt],
    );
    return (result.rowCount ?? 0) > 0;
  }

  async revokeRefreshToken(tokenId: string, revokedAt: Date): Promise<void> {
    await this.pool.query(
      `UPDATE refresh_tokens SET revoked_at = $2 WHERE id = $1 AND revoked_at IS NULL`,
      [tokenId, revokedAt],
    );
  }

  async revokeAllRefreshTokens(userId: string, revokedAt: Date): Promise<number> {
    const result = await this.pool.query(
      `UPDATE refresh_tokens
          SET revoked_at = $2
        WHERE user_id = $1 AND revoked_at IS NULL`,
      [userId, revokedAt],
    );
    const count = result.rowCount ?? 0;
    if (count > 0) {
      // 只记录数量与用户掩码，不记录 token 摘要
      this.logger.warn(`已吊销用户 ${maskUserId(userId)} 的 ${count} 个刷新令牌`);
    }
    return count;
  }

  /**
   * 账号注销（R-USER-002）：
   * - 按 user_id 加事务级 advisory lock，串行化同一账号的并发注销，保证只写一条注销审计；
   * - 先统计**全部**画像（含历史软删行）/计划/会话/组记录/安全事件行数，再物理删除画像，
   *   由外键 CASCADE 清理训练数据；
   * - 显式吊销全部 refresh token（计数入审计），随后物理删除 users（CASCADE 清空令牌行）；
   * - 画像删除沿用 `profile_erasure_log` 审计，账号级范围另写 `account_erasure_log`；
   * - 两张审计表都只含范围/计数/追踪 ID，不含邮箱、密码哈希、令牌摘要与健康明文。
   */
  async eraseAccount(userId: string, requestId: string | null): Promise<AccountErasureReceipt> {
    const client = await this.pool.connect();
    try {
      await client.query('BEGIN');
      await client.query('SELECT pg_advisory_xact_lock(hashtext($1)::bigint)', [userId]);

      const owned = await client.query<{ id: string }>(
        `SELECT id FROM users WHERE id = $1 FOR UPDATE`,
        [userId],
      );
      const requestedAt = new Date().toISOString();

      if (!owned.rows[0]) {
        const prior = await client.query<AccountErasureRow>(
          `SELECT id, profile_id, scope, deleted_users, deleted_profiles, deleted_plans,
                  deleted_sessions, deleted_set_logs, deleted_safety_events,
                  revoked_refresh_tokens, created_at
             FROM account_erasure_log
            WHERE user_id = $1
            ORDER BY created_at DESC
            LIMIT 1`,
          [userId],
        );
        await client.query('COMMIT');
        const row = prior.rows[0];
        if (!row) {
          const completedAt = new Date().toISOString();
          return {
            receiptId: null,
            userId,
            profileId: null,
            erased: false,
            alreadyErased: true,
            requestedAt,
            completedAt,
            scope: [...ACCOUNT_ERASURE_SCOPE],
            deleted: emptyAccountErasureCounts(),
          };
        }
        return {
          receiptId: row.id,
          userId,
          profileId: row.profile_id,
          erased: false,
          alreadyErased: true,
          requestedAt: row.created_at.toISOString(),
          completedAt: row.created_at.toISOString(),
          scope: row.scope,
          deleted: {
            users: row.deleted_users,
            profiles: row.deleted_profiles,
            plans: row.deleted_plans,
            workoutSessions: row.deleted_sessions,
            workoutSetLogs: row.deleted_set_logs,
            workoutSafetyEvents: row.deleted_safety_events,
            refreshTokens: row.revoked_refresh_tokens,
          },
        };
      }

      // B-01：按 user_id 取出**全部**画像（含历史软删行），避免软删画像与派生训练数据残留
      const ownedProfiles = await client.query<{ id: string; deleted_at: Date | null }>(
        `SELECT id, deleted_at FROM profiles WHERE user_id = $1 FOR UPDATE`,
        [userId],
      );
      const profileIds = ownedProfiles.rows.map((row) => row.id);
      // 回执中的 profileId 优先取当前有效画像，便于前端定位；无有效画像时退回任一画像 ID
      const profileId =
        ownedProfiles.rows.find((row) => row.deleted_at === null)?.id ?? profileIds[0] ?? null;
      const counted =
        profileIds.length > 0
          ? await client.query<{
              plans: string;
              sessions: string;
              set_logs: string;
              safety_events: string;
            }>(
              `SELECT
                 (SELECT count(*) FROM plans WHERE profile_id = ANY($1::uuid[])) AS plans,
                 (SELECT count(*) FROM workout_sessions WHERE profile_id = ANY($1::uuid[])) AS sessions,
                 (SELECT count(*) FROM workout_set_logs l
                    JOIN workout_sessions s ON s.id = l.session_id
                   WHERE s.profile_id = ANY($1::uuid[])) AS set_logs,
                 (SELECT count(*) FROM workout_safety_events e
                    JOIN workout_sessions s ON s.id = e.session_id
                   WHERE s.profile_id = ANY($1::uuid[])) AS safety_events`,
              [profileIds],
            )
          : null;
      const countedRow = counted?.rows[0];
      const deleted: AccountErasureCounts = {
        users: 1,
        profiles: profileIds.length,
        plans: Number(countedRow?.plans ?? 0),
        workoutSessions: Number(countedRow?.sessions ?? 0),
        workoutSetLogs: Number(countedRow?.set_logs ?? 0),
        workoutSafetyEvents: Number(countedRow?.safety_events ?? 0),
        refreshTokens: 0,
      };

      const receiptId = randomUUID();

      // 画像删除沿用 R-PROFILE-001 F-11 的审计模式（同一回执 ID，便于跨表追溯）
      if (profileIds.length > 0) {
        await client.query(
          `INSERT INTO profile_erasure_log (
             id, user_id, profile_id, request_id, scope,
             deleted_profiles, deleted_plans, deleted_sessions, deleted_set_logs,
             deleted_safety_events, source
           ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, 'api')`,
          [
            receiptId,
            userId,
            profileId,
            requestId,
            [...ERASURE_SCOPE],
            deleted.profiles,
            deleted.plans,
            deleted.workoutSessions,
            deleted.workoutSetLogs,
            deleted.workoutSafetyEvents,
          ],
        );
        // 不区分 deleted_at：软删画像同样可能挂着计划/训练数据，
        // 授权撤回后必须整体物理删除，不能只删「当前有效」那一条。
        await client.query(`DELETE FROM profiles WHERE user_id = $1`, [userId]);
      }

      const revoked = await client.query(
        `UPDATE refresh_tokens
            SET revoked_at = $2
          WHERE user_id = $1 AND revoked_at IS NULL`,
        [userId, new Date()],
      );
      deleted.refreshTokens = revoked.rowCount ?? 0;

      const removedUsers = await client.query(`DELETE FROM users WHERE id = $1`, [userId]);
      deleted.users = removedUsers.rowCount ?? 0;

      await client.query(
        `INSERT INTO account_erasure_log (
           id, user_id, profile_id, request_id, scope,
           deleted_users, deleted_profiles, deleted_plans, deleted_sessions,
           deleted_set_logs, deleted_safety_events, revoked_refresh_tokens, source
         ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, 'api')`,
        [
          receiptId,
          userId,
          profileId,
          requestId,
          [...ACCOUNT_ERASURE_SCOPE],
          deleted.users,
          deleted.profiles,
          deleted.plans,
          deleted.workoutSessions,
          deleted.workoutSetLogs,
          deleted.workoutSafetyEvents,
          deleted.refreshTokens,
        ],
      );

      await client.query('COMMIT');

      this.logger.log(
        `账号已注销 userId=${maskId(userId)} receiptId=${receiptId} users=${deleted.users} profiles=${deleted.profiles} refreshTokens=${deleted.refreshTokens}`,
      );
      return {
        receiptId,
        userId,
        profileId,
        erased: true,
        alreadyErased: false,
        requestedAt,
        completedAt: new Date().toISOString(),
        scope: [...ACCOUNT_ERASURE_SCOPE],
        deleted,
      };
    } catch (error) {
      await safeRollback(client);
      throw error;
    } finally {
      client.release();
    }
  }
}

function mapUser(row: UserRow): AuthUserRecord {
  return {
    id: row.id,
    email: row.email,
    passwordHash: row.password_hash,
    status: row.status,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

function mapRefreshToken(row: RefreshTokenRow): RefreshTokenRecord {
  return {
    id: row.id,
    userId: row.user_id,
    expiresAt: row.expires_at,
    revokedAt: row.revoked_at,
    rotatedFrom: row.rotated_from,
  };
}

function isUniqueViolation(error: unknown): boolean {
  return (
    typeof error === 'object' &&
    error !== null &&
    'code' in error &&
    (error as { code?: unknown }).code === UNIQUE_VIOLATION
  );
}

function emptyAccountErasureCounts(): AccountErasureCounts {
  return {
    users: 0,
    profiles: 0,
    plans: 0,
    workoutSessions: 0,
    workoutSetLogs: 0,
    workoutSafetyEvents: 0,
    refreshTokens: 0,
  };
}

async function safeRollback(client: PoolClient): Promise<void> {
  try {
    await client.query('ROLLBACK');
  } catch {
    // 连接已断开时回滚会失败，忽略即可（事务已由数据库自动回滚）
  }
}

function maskUserId(userId: string): string {
  return `${userId.slice(0, 8)}…`;
}
