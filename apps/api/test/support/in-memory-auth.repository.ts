import type {
  AccountErasureCounts,
  AccountErasureReceipt,
  AuthUserRecord,
  CreateRefreshTokenInput,
  CreateUserInput,
  RefreshTokenRecord,
  RotateRefreshTokenInput,
} from '../../src/modules/auth/auth.repository';
import { ACCOUNT_ERASURE_SCOPE, AuthRepository } from '../../src/modules/auth/auth.repository';

interface StoredRefreshToken {
  record: RefreshTokenRecord;
  tokenHash: string;
}

/** 注销时委托清理画像/计划/训练数据，避免内存替身直接依赖画像仓储实现 */
export interface ProfileErasureDelegate {
  eraseByUserId(
    userId: string,
    requestId: string | null,
  ): Promise<{
    profileId: string | null;
    deleted: Omit<AccountErasureCounts, 'users' | 'refreshTokens'>;
  }>;
}

/**
 * 账号仓储内存替身：与 PgAuthRepository 语义一致（邮箱唯一、旋转原子性、吊销可重放检测），
 * 用于不依赖数据库的单元/HTTP 契约测试。
 */
export class InMemoryAuthRepository extends AuthRepository {
  private readonly users = new Map<string, AuthUserRecord>();

  private readonly refreshTokens = new Map<string, StoredRefreshToken>();

  /** 注销回执，按用户保留最近一次，供幂等重放 */
  readonly accountErasures = new Map<string, AccountErasureReceipt>();

  constructor(private readonly profileErasure?: ProfileErasureDelegate) {
    super();
  }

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

  /** 内存版注销：委托画像替身清理画像/计划/训练数据，吊销并删除令牌，最后删除账号 */
  async eraseAccount(userId: string, requestId: string | null): Promise<AccountErasureReceipt> {
    const prior = this.accountErasures.get(userId);
    if (!this.users.has(userId)) {
      if (prior) {
        return { ...structuredClone(prior), erased: false, alreadyErased: true };
      }
      const now = new Date().toISOString();
      return {
        receiptId: null,
        userId,
        profileId: null,
        erased: false,
        alreadyErased: true,
        requestedAt: now,
        completedAt: now,
        scope: [...ACCOUNT_ERASURE_SCOPE],
        deleted: emptyCounts(),
      };
    }

    const profileReceipt = this.profileErasure
      ? await this.profileErasure.eraseByUserId(userId, requestId)
      : null;
    const refreshTokens = await this.revokeAllRefreshTokens(userId, new Date());
    for (const [id, stored] of [...this.refreshTokens]) {
      if (stored.record.userId === userId) {
        this.refreshTokens.delete(id);
      }
    }
    this.users.delete(userId);

    const now = new Date().toISOString();
    const receipt: AccountErasureReceipt = {
      receiptId: `00000000-0000-4000-8000-${String(this.accountErasures.size + 1).padStart(12, '0')}`,
      userId,
      profileId: profileReceipt?.profileId ?? null,
      erased: true,
      alreadyErased: false,
      requestedAt: now,
      completedAt: now,
      scope: [...ACCOUNT_ERASURE_SCOPE],
      deleted: {
        users: 1,
        profiles: profileReceipt?.deleted.profiles ?? 0,
        plans: profileReceipt?.deleted.plans ?? 0,
        workoutSessions: profileReceipt?.deleted.workoutSessions ?? 0,
        workoutSetLogs: profileReceipt?.deleted.workoutSetLogs ?? 0,
        workoutSafetyEvents: profileReceipt?.deleted.workoutSafetyEvents ?? 0,
        refreshTokens,
      },
    };
    this.accountErasures.set(userId, receipt);
    return structuredClone(receipt);
  }
}

function emptyCounts(): AccountErasureCounts {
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
