import type {
  AuthUserRecord,
  CreateRefreshTokenInput,
  CreateUserInput,
  RefreshTokenRecord,
  RotateRefreshTokenInput,
} from '../../src/modules/auth/auth.repository';
import { AuthRepository } from '../../src/modules/auth/auth.repository';

interface StoredRefreshToken {
  record: RefreshTokenRecord;
  tokenHash: string;
}

/**
 * 账号仓储内存替身：与 PgAuthRepository 语义一致（邮箱唯一、旋转原子性、吊销可重放检测），
 * 用于不依赖数据库的单元/HTTP 契约测试。
 */
export class InMemoryAuthRepository extends AuthRepository {
  private readonly users = new Map<string, AuthUserRecord>();

  private readonly refreshTokens = new Map<string, StoredRefreshToken>();

  async createUser(input: CreateUserInput): Promise<AuthUserRecord | null> {
    for (const user of this.users.values()) {
      if (user.email === input.email) {
        return null;
      }
    }
    const now = new Date();
    const user: AuthUserRecord = {
      id: input.id,
      email: input.email,
      passwordHash: input.passwordHash,
      status: 'active',
      createdAt: now,
      updatedAt: now,
    };
    this.users.set(user.id, user);
    return user;
  }

  async findUserByEmail(email: string): Promise<AuthUserRecord | null> {
    for (const user of this.users.values()) {
      if (user.email === email) {
        return user;
      }
    }
    return null;
  }

  async findUserById(userId: string): Promise<AuthUserRecord | null> {
    return this.users.get(userId) ?? null;
  }

  async createRefreshToken(input: CreateRefreshTokenInput): Promise<void> {
    this.refreshTokens.set(input.id, {
      tokenHash: input.tokenHash,
      record: {
        id: input.id,
        userId: input.userId,
        expiresAt: input.expiresAt,
        revokedAt: null,
        rotatedFrom: null,
      },
    });
  }

  async findRefreshTokenByHash(tokenHash: string): Promise<RefreshTokenRecord | null> {
    for (const stored of this.refreshTokens.values()) {
      if (stored.tokenHash === tokenHash) {
        return stored.record;
      }
    }
    return null;
  }

  async rotateRefreshToken(input: RotateRefreshTokenInput): Promise<boolean> {
    const current = [...this.refreshTokens.values()].find(
      (stored) => stored.record.id === input.currentId,
    );
    if (!current || current.record.revokedAt || current.record.expiresAt.getTime() <= Date.now()) {
      return false;
    }

    current.record.revokedAt = new Date();
    this.refreshTokens.set(input.nextId, {
      tokenHash: input.nextTokenHash,
      record: {
        id: input.nextId,
        userId: current.record.userId,
        expiresAt: input.nextExpiresAt,
        revokedAt: null,
        rotatedFrom: current.record.id,
      },
    });
    return true;
  }

  async revokeRefreshToken(tokenId: string, revokedAt: Date): Promise<void> {
    const stored = this.refreshTokens.get(tokenId);
    if (stored && !stored.record.revokedAt) {
      stored.record.revokedAt = revokedAt;
    }
  }

  async revokeAllRefreshTokens(userId: string, revokedAt: Date): Promise<number> {
    let count = 0;
    for (const stored of this.refreshTokens.values()) {
      if (stored.record.userId === userId && !stored.record.revokedAt) {
        stored.record.revokedAt = revokedAt;
        count += 1;
      }
    }
    return count;
  }
}
