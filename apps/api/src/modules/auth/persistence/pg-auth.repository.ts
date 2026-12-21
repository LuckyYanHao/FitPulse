import { Inject, Injectable, Logger } from '@nestjs/common';
import { Pool } from 'pg';
import { PG_POOL } from '../../../database/database.module';
import type {
  AuthUserRecord,
  CreateRefreshTokenInput,
  CreateUserInput,
  RefreshTokenRecord,
  RotateRefreshTokenInput,
  UserStatus,
} from '../auth.repository';
import { AuthRepository } from '../auth.repository';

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

function maskUserId(userId: string): string {
  return `${userId.slice(0, 8)}…`;
}
