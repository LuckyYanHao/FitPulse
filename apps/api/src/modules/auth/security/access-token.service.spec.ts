import { ConfigService } from '@nestjs/config';
import jwt from 'jsonwebtoken';
import { ApiError } from '../../../common/errors/api-error';
import type { AppConfig } from '../../../config/configuration';
import { AccessTokenService } from './access-token.service';

const SECRET = 'unit-test-only-jwt-secret-32chars-min';
const OTHER_SECRET = 'another-unit-test-jwt-secret-32chars-x';
const USER_ID = '11111111-1111-4111-8111-111111111111';

function createService(secret = SECRET, ttlSec = 900): AccessTokenService {
  const config = {
    get: (key: keyof AppConfig) => {
      if (key === 'authJwtSecret') return secret;
      if (key === 'authAccessTokenTtlSec') return ttlSec;
      throw new Error(`unexpected config key: ${String(key)}`);
    },
  } as unknown as ConfigService<AppConfig, true>;

  return new AccessTokenService(config);
}

function expectUnauthenticated(work: () => unknown): void {
  try {
    work();
  } catch (error) {
    expect(error).toBeInstanceOf(ApiError);
    expect((error as ApiError).code).toBe('UNAUTHENTICATED');
    expect((error as ApiError).getStatus()).toBe(401);
    return;
  }
  throw new Error('期望抛出 401，但未抛出');
}

describe('AccessTokenService', () => {
  it('签发的 token 可校验并解析出用户与 jti', () => {
    const service = createService();
    const issued = service.issue(USER_ID);

    const verified = service.verify(issued.token);

    expect(verified.userId).toBe(USER_ID);
    expect(verified.tokenId).toEqual(expect.any(String));
    expect(verified.expiresAt.getTime()).toBe(issued.expiresAt.getTime());
    expect(issued.expiresInSec).toBe(900);
  });

  it('过期 token 校验失败', () => {
    const service = createService();
    const expired = jwt.sign({ typ: 'access' }, SECRET, {
      algorithm: 'HS256',
      subject: USER_ID,
      jwtid: 'expired-token',
      issuer: 'fitpulse-api',
      audience: 'fitpulse-client',
      expiresIn: -10,
    });

    expectUnauthenticated(() => service.verify(expired));
  });

  it('被篡改的 token 校验失败', () => {
    const service = createService();
    const issued = service.issue(USER_ID);
    const parts = issued.token.split('.');
    const signature = parts[2] ?? '';
    const tampered = `${parts[0]}.${parts[1]}.${signature.slice(0, -2)}aa`;

    expectUnauthenticated(() => service.verify(tampered));
  });

  it('拒绝 alg=none 的伪造 token', () => {
    const service = createService();
    // 攻击者把 alg 改为 none 并去掉签名：服务端固定算法白名单必须拒绝
    const forged = jwt.sign({ typ: 'access', sub: USER_ID }, SECRET, {
      algorithm: 'none',
      expiresIn: 60,
    } as jwt.SignOptions);

    expectUnauthenticated(() => service.verify(forged));
  });

  it('使用其它密钥签发的 token 校验失败', () => {
    const service = createService();
    const foreign = createService(OTHER_SECRET).issue(USER_ID);

    expectUnauthenticated(() => service.verify(foreign.token));
  });

  it('缺少 access 类型标记的 token 校验失败', () => {
    const service = createService();
    const wrongType = jwt.sign({ typ: 'refresh' }, SECRET, {
      algorithm: 'HS256',
      subject: USER_ID,
      jwtid: 'wrong-type',
      issuer: 'fitpulse-api',
      audience: 'fitpulse-client',
      expiresIn: 60,
    });

    expectUnauthenticated(() => service.verify(wrongType));
  });
});
