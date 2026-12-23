import { ConfigService } from '@nestjs/config';
import { createHash, randomUUID } from 'node:crypto';
import { ApiError } from '../../common/errors/api-error';
import type { AppConfig } from '../../config/configuration';
import { InMemoryAuthRepository } from '../../../test/support/in-memory-auth.repository';
import { AuthService } from './auth.service';
import { AccessTokenService } from './security/access-token.service';
import { LoginRateLimiter } from './security/login-rate-limiter.service';
import { PasswordHasher } from './security/password-hasher.service';

const SECRET = 'unit-test-only-jwt-secret-32chars-min';
const PASSWORD = 'Fitpulse!2026';

function configStub(): ConfigService<AppConfig, true> {
  const values: Partial<AppConfig> = {
    authJwtSecret: SECRET,
    authAccessTokenTtlSec: 900,
    authRefreshTokenTtlSec: 604_800,
  };
  return {
    get: (key: keyof AppConfig) => {
      const value = values[key];
      if (value === undefined) {
        throw new Error(`unexpected config key: ${String(key)}`);
      }
      return value;
    },
  } as unknown as ConfigService<AppConfig, true>;
}

interface TestContext {
  service: AuthService;
  repository: InMemoryAuthRepository;
}

async function captureError(work: Promise<unknown>): Promise<ApiError> {
  try {
    await work;
  } catch (error) {
    if (error instanceof ApiError) {
      return error;
    }
    throw error;
  }
  throw new Error('期望抛出 ApiError，但调用成功');
}

function sha256(value: string): string {
  return createHash('sha256').update(value).digest('hex');
}

describe('AuthService', () => {
  let context: TestContext;

  beforeEach(() => {
    const repository = new InMemoryAuthRepository();
    const config = configStub();
    context = {
      service: new AuthService(
        repository,
        new PasswordHasher(),
        new AccessTokenService(config),
        new LoginRateLimiter(),
        config,
      ),
      repository,
    };
  });

  it('注册成功：密码只落 argon2id 哈希，邮箱统一小写', async () => {
    const session = await context.service.register({
      email: '  User@FitPulse.Test ',
      password: PASSWORD,
    });

    expect(session.user.email).toBe('user@fitpulse.test');
    expect(session.user.status).toBe('active');
    expect(session.tokens.tokenType).toBe('Bearer');
    expect(session.tokens.accessToken.split('.')).toHaveLength(3);
    expect(session.tokens.refreshToken).not.toContain('.');

    const stored = await context.repository.findUserByEmail('user@fitpulse.test');
    expect(stored?.passwordHash.startsWith('$argon2id$')).toBe(true);
    expect(stored?.passwordHash).not.toContain(PASSWORD);
    expect(session).not.toHaveProperty('passwordHash');
  });

  it('重复注册（大小写不同）返回 409 EMAIL_ALREADY_REGISTERED', async () => {
    await context.service.register({ email: 'dup@fitpulse.test', password: PASSWORD });

    const error = await captureError(
      context.service.register({ email: 'DUP@fitpulse.test', password: PASSWORD }),
    );

    expect(error.code).toBe('EMAIL_ALREADY_REGISTERED');
    expect(error.getStatus()).toBe(409);
  });

  it('弱密码注册返回 400 且明细定位到 body.password', async () => {
    const error = await captureError(
      context.service.register({ email: 'weak@fitpulse.test', password: 'password1' }),
    );

    expect(error.code).toBe('VALIDATION_ERROR');
    expect(error.getStatus()).toBe(400);
    expect(error.details?.map((detail) => detail.field)).toContain('body.password');
  });

  it('邮箱格式非法返回 400', async () => {
    const error = await captureError(
      context.service.register({ email: 'not-an-email', password: PASSWORD }),
    );

    expect(error.code).toBe('VALIDATION_ERROR');
    expect(error.details?.[0]?.field).toBe('body.email');
  });

  it('登录成功返回新的令牌对', async () => {
    await context.service.register({ email: 'login@fitpulse.test', password: PASSWORD });

    const session = await context.service.login(
      { email: 'LOGIN@fitpulse.test', password: PASSWORD },
      { ip: '127.0.0.1' },
    );

    expect(session.user.email).toBe('login@fitpulse.test');
    expect(session.tokens.accessToken).toEqual(expect.any(String));
  });

  it('密码错误与邮箱不存在返回完全一致的文案与错误码', async () => {
    await context.service.register({ email: 'known@fitpulse.test', password: PASSWORD });

    const wrongPassword = await captureError(
      context.service.login(
        { email: 'known@fitpulse.test', password: 'WrongPass123' },
        { ip: '127.0.0.1' },
      ),
    );
    const unknownEmail = await captureError(
      context.service.login(
        { email: 'nobody@fitpulse.test', password: PASSWORD },
        { ip: '127.0.0.1' },
      ),
    );

    expect(wrongPassword.code).toBe('INVALID_CREDENTIALS');
    expect(unknownEmail.code).toBe('INVALID_CREDENTIALS');
    expect(wrongPassword.message).toBe(unknownEmail.message);
  });

  it('停用账号无法登录，且文案与密码错误一致', async () => {
    const session = await context.service.register({
      email: 'disabled@fitpulse.test',
      password: PASSWORD,
    });
    const stored = await context.repository.findUserById(session.user.id);
    if (stored) {
      stored.status = 'disabled';
    }

    const error = await captureError(
      context.service.login(
        { email: 'disabled@fitpulse.test', password: PASSWORD },
        { ip: '127.0.0.1' },
      ),
    );

    expect(error.code).toBe('INVALID_CREDENTIALS');
  });

  it('连续登录失败触发 429 RATE_LIMITED', async () => {
    await context.service.register({ email: 'limited@fitpulse.test', password: PASSWORD });

    let lastError: ApiError | null = null;
    for (let attempt = 0; attempt < 6; attempt += 1) {
      lastError = await captureError(
        context.service.login(
          { email: 'limited@fitpulse.test', password: 'WrongPass123' },
          { ip: '10.0.0.1' },
        ),
      );
    }

    expect(lastError?.code).toBe('RATE_LIMITED');
    expect(lastError?.getStatus()).toBe(429);
    expect(lastError?.details?.[0]?.retryAfterSec).toBeGreaterThan(0);
  });

  it('refresh 旋转：旧令牌失效，新令牌只能使用一次', async () => {
    const session = await context.service.register({
      email: 'rotate@fitpulse.test',
      password: PASSWORD,
    });
    const firstRefresh = session.tokens.refreshToken;

    const rotated = await context.service.refresh(firstRefresh);
    expect(rotated.refreshToken).not.toBe(firstRefresh);

    const replay = await captureError(context.service.refresh(firstRefresh));
    expect(replay.code).toBe('UNAUTHENTICATED');
  });

  it('refresh 重放会吊销该用户全部有效令牌', async () => {
    const session = await context.service.register({
      email: 'replay@fitpulse.test',
      password: PASSWORD,
    });
    const rotated = await context.service.refresh(session.tokens.refreshToken);

    await captureError(context.service.refresh(session.tokens.refreshToken));
    const afterReplay = await captureError(context.service.refresh(rotated.refreshToken));

    expect(afterReplay.getStatus()).toBe(401);
  });

  it('过期 refresh token 返回 401', async () => {
    const session = await context.service.register({
      email: 'expired@fitpulse.test',
      password: PASSWORD,
    });
    const raw = 'expired-refresh-token-for-test-0001';
    await context.repository.createRefreshToken({
      id: randomUUID(),
      tokenHash: sha256(raw),
      userId: session.user.id,
      expiresAt: new Date(Date.now() - 60_000),
    });

    const error = await captureError(context.service.refresh(raw));

    expect(error.getStatus()).toBe(401);
  });

  it('logout 后 refresh 失效，且重复登出保持幂等', async () => {
    const session = await context.service.register({
      email: 'logout@fitpulse.test',
      password: PASSWORD,
    });

    await context.service.logout(session.tokens.refreshToken);
    await context.service.logout(session.tokens.refreshToken);

    const error = await captureError(context.service.refresh(session.tokens.refreshToken));
    expect(error.getStatus()).toBe(401);
  });

  it('未知 refresh token 登出不报错', async () => {
    await expect(
      context.service.logout('not-a-real-refresh-token-000000'),
    ).resolves.toBeUndefined();
  });

  it('停用账号的 refresh 与 me 均失效', async () => {
    const session = await context.service.register({
      email: 'disabled-refresh@fitpulse.test',
      password: PASSWORD,
    });
    const stored = await context.repository.findUserById(session.user.id);
    if (stored) {
      stored.status = 'disabled';
    }

    const refreshError = await captureError(context.service.refresh(session.tokens.refreshToken));
    const meError = await captureError(context.service.getCurrentUser(session.user.id));

    expect(refreshError.getStatus()).toBe(401);
    expect(meError.getStatus()).toBe(401);
  });

  it('me 返回脱敏后的账号信息（不含 passwordHash）', async () => {
    const session = await context.service.register({
      email: 'me@fitpulse.test',
      password: PASSWORD,
    });

    const user = await context.service.getCurrentUser(session.user.id);

    expect(user).toMatchObject({ id: session.user.id, email: 'me@fitpulse.test' });
    expect(user).not.toHaveProperty('passwordHash');
  });

  it('注销账号：吊销全部令牌并删除账号，重复调用返回同一回执', async () => {
    const session = await context.service.register({
      email: 'erase@fitpulse.test',
      password: PASSWORD,
    });
    // 再登录一次，确保注销要吊销多个刷新令牌
    await context.service.login(
      { email: 'erase@fitpulse.test', password: PASSWORD },
      { ip: '127.0.0.1' },
    );

    const receipt = await context.service.eraseAccount(session.user.id, 'erase-trace-001', {
      ip: '127.0.0.1',
    });

    expect(receipt).toMatchObject({
      userId: session.user.id,
      erased: true,
      alreadyErased: false,
      profileId: null,
    });
    expect(receipt.receiptId).toEqual(expect.any(String));
    expect(receipt.deleted).toMatchObject({ users: 1, profiles: 0, refreshTokens: 2 });
    expect(receipt.scope).toEqual(
      expect.arrayContaining(['profile', 'plans', 'refresh_tokens', 'users']),
    );

    await expect(context.repository.findUserById(session.user.id)).resolves.toBeNull();
    await expect(context.repository.findUserByEmail('erase@fitpulse.test')).resolves.toBeNull();
    const refreshError = await captureError(context.service.refresh(session.tokens.refreshToken));
    expect(refreshError.getStatus()).toBe(401);
    const meError = await captureError(context.service.getCurrentUser(session.user.id));
    expect(meError.getStatus()).toBe(401);

    const replay = await context.service.eraseAccount(session.user.id, null, {
      ip: '127.0.0.1',
    });
    expect(replay).toMatchObject({
      receiptId: receipt.receiptId,
      erased: false,
      alreadyErased: true,
    });
    expect(context.repository.accountErasures.size).toBe(1);
  });

  it('从未存在的账号注销返回 alreadyErased 且不写审计', async () => {
    const receipt = await context.service.eraseAccount(randomUUID(), null, { ip: '127.0.0.1' });

    expect(receipt).toMatchObject({ receiptId: null, erased: false, alreadyErased: true });
    expect(context.repository.accountErasures.size).toBe(0);
  });

  it('同一账号短时间内重复注销触发 429 RATE_LIMITED，不再进入级联删除事务', async () => {
    const session = await context.service.register({
      email: 'erase-limited@fitpulse.test',
      password: PASSWORD,
    });
    const eraseContext = { ip: '10.0.0.9' };

    for (let attempt = 0; attempt < 5; attempt += 1) {
      await context.service.eraseAccount(session.user.id, null, eraseContext);
    }
    const error = await captureError(
      context.service.eraseAccount(session.user.id, null, eraseContext),
    );

    expect(error.code).toBe('RATE_LIMITED');
    expect(error.getStatus()).toBe(429);
    expect(error.details?.[0]?.retryAfterSec).toBeGreaterThan(0);
  });
});
