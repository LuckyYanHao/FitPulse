import { Injectable, Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { createHash, randomBytes, randomUUID } from 'node:crypto';
import { ApiError } from '../../common/errors/api-error';
import type { AppConfig } from '../../config/configuration';
import type { AccountErasureReceipt, AuthUserRecord } from './auth.repository';
import { AuthRepository } from './auth.repository';
import { isValidEmail, normalizeEmail } from './domain/email';
import { checkPasswordPolicy } from './domain/password-policy';
import { AccessTokenService } from './security/access-token.service';
import type { IssuedAccessToken } from './security/access-token.service';
import {
  ERASURE_ACCOUNT_PREFIX,
  ERASURE_IP_PREFIX,
  LoginRateLimiter,
  RATE_LIMIT_IP_PREFIX,
} from './security/login-rate-limiter.service';
import { PasswordHasher } from './security/password-hasher.service';

export const TOKEN_TYPE = 'Bearer' as const;

export interface AuthUserView {
  id: string;
  email: string;
  status: string;
  createdAt: string;
  updatedAt: string;
}

export interface TokenBundle {
  tokenType: typeof TOKEN_TYPE;
  accessToken: string;
  accessTokenExpiresAt: string;
  expiresInSec: number;
  refreshToken: string;
  refreshTokenExpiresAt: string;
}

export interface AuthSession {
  user: AuthUserView;
  tokens: TokenBundle;
}

export interface LoginRequest {
  email: string;
  password: string;
}

export interface AuthRequestContext {
  /** 客户端 IP，仅用于限流键，不写日志 */
  ip: string;
}

interface RefreshTokenSecret {
  id: string;
  /** 明文令牌，仅在签发响应中出现一次 */
  token: string;
  /** 落库摘要（SHA-256），不可逆 */
  tokenHash: string;
  expiresAt: Date;
}

@Injectable()
export class AuthService {
  private readonly logger = new Logger(AuthService.name);
  private readonly refreshTokenTtlSec: number;

  constructor(
    private readonly repository: AuthRepository,
    private readonly hasher: PasswordHasher,
    private readonly accessTokens: AccessTokenService,
    private readonly rateLimiter: LoginRateLimiter,
    config: ConfigService<AppConfig, true>,
  ) {
    this.refreshTokenTtlSec = config.get('authRefreshTokenTtlSec', { infer: true });
  }

  async register(input: LoginRequest): Promise<AuthSession> {
    const email = normalizeEmail(input.email);
    if (!isValidEmail(email)) {
      throw ApiError.validation([{ field: 'body.email', message: '邮箱格式不正确' }]);
    }

    const policyIssues = checkPasswordPolicy(input.password, email);
    if (policyIssues.length > 0) {
      throw ApiError.validation(policyIssues);
    }

    if (await this.repository.findUserByEmail(email)) {
      throw ApiError.emailAlreadyRegistered();
    }

    const passwordHash = await this.hasher.hash(input.password);
    const user = await this.repository.createUser({ id: randomUUID(), email, passwordHash });
    if (!user) {
      // 并发注册撞唯一约束：与前置检查返回同一错误码
      throw ApiError.emailAlreadyRegistered();
    }

    const tokens = await this.issueTokens(user.id);
    this.logger.log(`账号注册成功 userId=${maskUserId(user.id)}`);
    return { user: toUserView(user), tokens };
  }

  async login(input: LoginRequest, context: AuthRequestContext): Promise<AuthSession> {
    const email = normalizeEmail(input.email);
    const limitKeys = this.limitKeys(email, context.ip);
    this.rateLimiter.assertAllowed(limitKeys);

    const user = await this.repository.findUserByEmail(email);
    if (!user) {
      // 未知邮箱也执行一次慢哈希，避免通过响应时间枚举账号
      await this.hasher.verifyAgainstDummy(input.password);
      this.rateLimiter.recordFailure(limitKeys);
      throw ApiError.invalidCredentials();
    }

    const passwordMatches = await this.hasher.verify(user.passwordHash, input.password);
    if (!passwordMatches || user.status !== 'active') {
      this.rateLimiter.recordFailure(limitKeys);
      throw ApiError.invalidCredentials();
    }

    this.rateLimiter.reset(limitKeys);
    const tokens = await this.issueTokens(user.id);
    return { user: toUserView(user), tokens };
  }

  /**
   * 刷新并旋转 refresh token。
   * 旧令牌立即失效；检测到已吊销令牌被再次使用（重放）时，
   * 吊销该用户全部有效令牌并统一返回 401，强制重新登录。
   */
  async refresh(refreshToken: string): Promise<TokenBundle> {
    const record = await this.repository.findRefreshTokenByHash(hashRefreshToken(refreshToken));
    if (!record) {
      throw ApiError.tokenInvalid();
    }

    const now = new Date();
    if (record.revokedAt) {
      await this.repository.revokeAllRefreshTokens(record.userId, now);
      this.logger.warn(`检测到刷新令牌重放，已吊销 userId=${maskUserId(record.userId)} 的全部令牌`);
      throw ApiError.tokenInvalid();
    }

    if (record.expiresAt.getTime() <= now.getTime()) {
      await this.repository.revokeRefreshToken(record.id, now);
      throw ApiError.tokenInvalid();
    }

    const user = await this.repository.findUserById(record.userId);
    if (!user || user.status !== 'active') {
      await this.repository.revokeAllRefreshTokens(record.userId, now);
      throw ApiError.tokenInvalid();
    }

    const next = this.buildRefreshToken();
    const rotated = await this.repository.rotateRefreshToken({
      currentId: record.id,
      nextId: next.id,
      nextTokenHash: next.tokenHash,
      nextExpiresAt: next.expiresAt,
    });
    if (!rotated) {
      // 并发刷新竞争失败：按重放处理，吊销全部令牌
      await this.repository.revokeAllRefreshTokens(record.userId, now);
      this.logger.warn(
        `刷新令牌并发旋转失败，已吊销 userId=${maskUserId(record.userId)} 的全部令牌`,
      );
      throw ApiError.tokenInvalid();
    }

    return this.bundle(this.accessTokens.issue(user.id), next);
  }

  /** 登出幂等：令牌不存在或已吊销同样返回成功，避免被用来探测令牌有效性 */
  async logout(refreshToken: string): Promise<void> {
    const record = await this.repository.findRefreshTokenByHash(hashRefreshToken(refreshToken));
    if (record && !record.revokedAt) {
      await this.repository.revokeRefreshToken(record.id, new Date());
    }
  }

  async getCurrentUser(userId: string): Promise<AuthUserView> {
    const user = await this.repository.findUserById(userId);
    if (!user || user.status !== 'active') {
      // 令牌有效但账号已停用/删除：按登录态失效处理
      throw ApiError.tokenInvalid();
    }
    return toUserView(user);
  }

  /**
   * 注销账号（R-USER-002 / BUG-004）：撤回授权后级联删除画像/计划/训练数据与登录凭据。
   * - 注销是重事务（单事务级联删除 + 双审计），按「账号 + IP」双重配额限流，
   *   只拦短时间重复发起，不影响首次注销与幂等重试；
   * - 幂等：账号已删除时返回最近一次回执；日志只输出掩码后的 ID 与计数，不含邮箱或健康数据。
   */
  async eraseAccount(
    userId: string,
    requestId: string | null,
    context: AuthRequestContext,
  ): Promise<AccountErasureReceipt> {
    const limitKeys = [`${ERASURE_ACCOUNT_PREFIX}${userId}`, `${ERASURE_IP_PREFIX}${context.ip}`];
    this.rateLimiter.assertErasureAllowed(limitKeys);
    this.rateLimiter.recordErasure(limitKeys);

    const receipt = await this.repository.eraseAccount(userId, requestId);
    this.logger.log(
      `账号注销 userId=${maskUserId(userId)} erased=${receipt.erased} alreadyErased=${receipt.alreadyErased} receiptId=${receipt.receiptId ?? 'none'}`,
    );
    return receipt;
  }

  private async issueTokens(userId: string): Promise<TokenBundle> {
    const access = this.accessTokens.issue(userId);
    const refresh = this.buildRefreshToken();
    await this.repository.createRefreshToken({
      id: refresh.id,
      tokenHash: refresh.tokenHash,
      userId,
      expiresAt: refresh.expiresAt,
    });
    return this.bundle(access, refresh);
  }

  private buildRefreshToken(): RefreshTokenSecret {
    const token = randomBytes(32).toString('base64url');
    return {
      id: randomUUID(),
      token,
      tokenHash: hashRefreshToken(token),
      expiresAt: new Date(Date.now() + this.refreshTokenTtlSec * 1000),
    };
  }

  private bundle(access: IssuedAccessToken, refresh: RefreshTokenSecret): TokenBundle {
    return {
      tokenType: TOKEN_TYPE,
      accessToken: access.token,
      accessTokenExpiresAt: access.expiresAt.toISOString(),
      expiresInSec: access.expiresInSec,
      refreshToken: refresh.token,
      refreshTokenExpiresAt: refresh.expiresAt.toISOString(),
    };
  }

  private limitKeys(email: string, ip: string): string[] {
    return [`account:${email}`, `${RATE_LIMIT_IP_PREFIX}${ip}`];
  }
}

function hashRefreshToken(token: string): string {
  return createHash('sha256').update(token).digest('hex');
}

function toUserView(user: AuthUserRecord): AuthUserView {
  return {
    id: user.id,
    email: user.email,
    status: user.status,
    createdAt: user.createdAt.toISOString(),
    updatedAt: user.updatedAt.toISOString(),
  };
}

function maskUserId(userId: string): string {
  return `${userId.slice(0, 8)}…`;
}
