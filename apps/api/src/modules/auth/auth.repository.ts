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
}
