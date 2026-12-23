import { ERASURE_SCOPE } from '../profile/profile.repository';

export type UserStatus = 'active' | 'disabled';

/** 账号记录（仅仓储层可见 passwordHash，禁止出现在任何 HTTP 响应或日志中） */
export interface AuthUserRecord {
  id: string;
  email: string;
  passwordHash: string;
  status: UserStatus;
  createdAt: Date;
  updatedAt: Date;
}

export interface RefreshTokenRecord {
  id: string;
  userId: string;
  expiresAt: Date;
  revokedAt: Date | null;
  rotatedFrom: string | null;
}

export interface CreateUserInput {
  id: string;
  email: string;
  passwordHash: string;
}

export interface CreateRefreshTokenInput {
  id: string;
  tokenHash: string;
  userId: string;
  expiresAt: Date;
}

export interface RotateRefreshTokenInput {
  /** 待作废的旧令牌 ID */
  currentId: string;
  nextId: string;
  nextTokenHash: string;
  nextExpiresAt: Date;
}

/** 账号注销范围：复用画像删除范围，并追加登录凭据与账号本身 */
export const ACCOUNT_ERASURE_SCOPE = [...ERASURE_SCOPE, 'refresh_tokens', 'users'] as const;

export interface AccountErasureCounts {
  users: number;
  profiles: number;
  plans: number;
  workoutSessions: number;
  workoutSetLogs: number;
  workoutSafetyEvents: number;
  /** 注销时吊销的 refresh token 行数（只记数量，不记摘要） */
  refreshTokens: number;
}

/**
 * 账号注销回执（R-USER-002 / BUG-004）。
 * 与 `DELETE /profiles/me` 保持同一擦除语义：重复调用返回同一 receiptId，
 * `erased=false` 且 `alreadyErased=true`，保证端侧重试安全。
 */
export interface AccountErasureReceipt {
  receiptId: string | null;
  userId: string;
  /** 被删除的画像 ID；账号从未建档时为 null */
  profileId: string | null;
  erased: boolean;
  alreadyErased: boolean;
  requestedAt: string;
  completedAt: string;
  scope: string[];
  deleted: AccountErasureCounts;
}

/**
 * 账号与刷新令牌仓储端口。
 * 并发安全由仓储层保证：旋转必须用「条件更新 + 插入」单事务完成，
 * 更新到 0 行说明旧令牌已被并发消费（重放），调用方需吊销整条链路。
 */
export abstract class AuthRepository {
  /** 邮箱冲突时返回 null（不抛数据库细节，避免泄露约束名/SQL） */
  abstract createUser(input: CreateUserInput): Promise<AuthUserRecord | null>;

  abstract findUserByEmail(email: string): Promise<AuthUserRecord | null>;

  abstract findUserById(userId: string): Promise<AuthUserRecord | null>;

  abstract createRefreshToken(input: CreateRefreshTokenInput): Promise<void>;

  abstract findRefreshTokenByHash(tokenHash: string): Promise<RefreshTokenRecord | null>;

  /** 原子旋转：旧令牌 revoke + 新令牌插入；旧令牌已失效时返回 false */
  abstract rotateRefreshToken(input: RotateRefreshTokenInput): Promise<boolean>;

  abstract revokeRefreshToken(tokenId: string, revokedAt: Date): Promise<void>;

  /** 吊销某用户全部未失效令牌（重放检测/停用账号时使用），返回影响行数 */
  abstract revokeAllRefreshTokens(userId: string, revokedAt: Date): Promise<number>;

  /**
   * 注销账号（R-USER-002）：单事务内吊销全部刷新令牌、级联删除画像/计划/训练数据，
   * 物理删除账号并写 append-only 审计（不含邮箱、密码哈希与任何健康字段值）。
   * 幂等：账号已不存在时返回最近一次回执（`alreadyErased=true`），不抛 404。
   */
  abstract eraseAccount(userId: string, requestId: string | null): Promise<AccountErasureReceipt>;
}
