import { ApiError } from '../../../common/errors/api-error';
import {
  ERASURE_ACCOUNT_PREFIX,
  ERASURE_IP_PREFIX,
  LoginRateLimiter,
  RATE_LIMIT_IP_PREFIX,
} from './login-rate-limiter.service';

/**
 * 键空间隔离（复评-N-03）：登录失败与账号注销共用同一滑动窗口实现，
 * 但键前缀不同（`ip:` / `account:` vs `erase:ip:` / `erase:account:`），
 * 任一侧配额耗尽都不得挤占另一侧。
 */
describe('LoginRateLimiter 键空间隔离', () => {
  const clientIp = '203.0.113.10';
  const loginIpKey = `${RATE_LIMIT_IP_PREFIX}${clientIp}`;
  const erasureIpKey = `${ERASURE_IP_PREFIX}${clientIp}`;

  function expectRateLimited(work: () => void): void {
    try {
      work();
    } catch (error) {
      expect(error).toBeInstanceOf(ApiError);
      expect((error as ApiError).code).toBe('RATE_LIMITED');
      expect((error as ApiError).getStatus()).toBe(429);
      return;
    }
    throw new Error('期望抛出 429 RATE_LIMITED，但调用通过');
  }

  it('登录 IP 配额耗尽后，同一 IP 的注销配额仍然可用', () => {
    const limiter = new LoginRateLimiter();
    for (let attempt = 0; attempt < 20; attempt += 1) {
      limiter.recordFailure([`account:attacker${attempt}@fitpulse.test`, loginIpKey]);
    }

    expectRateLimited(() => limiter.assertAllowed([`account:other@fitpulse.test`, loginIpKey]));
    expect(() =>
      limiter.assertErasureAllowed([`${ERASURE_ACCOUNT_PREFIX}u-1`, erasureIpKey]),
    ).not.toThrow();
  });

  it('注销 IP 配额耗尽后，同一 IP 的登录配额不受影响', () => {
    const limiter = new LoginRateLimiter();
    for (let attempt = 0; attempt < 20; attempt += 1) {
      limiter.recordErasure([`${ERASURE_ACCOUNT_PREFIX}u-${attempt}`, erasureIpKey]);
    }

    expectRateLimited(() =>
      limiter.assertErasureAllowed([`${ERASURE_ACCOUNT_PREFIX}u-next`, erasureIpKey]),
    );
    expect(() => limiter.assertAllowed([`account:user@fitpulse.test`, loginIpKey])).not.toThrow();
  });

  it('登录成功清零只作用于登录键，不清除注销配额', () => {
    const limiter = new LoginRateLimiter();
    limiter.recordFailure([`account:user@fitpulse.test`, loginIpKey]);
    limiter.recordErasure([`${ERASURE_ACCOUNT_PREFIX}u-1`, erasureIpKey]);

    limiter.reset([`account:user@fitpulse.test`, loginIpKey]);

    expect(() => limiter.assertAllowed([`account:user@fitpulse.test`, loginIpKey])).not.toThrow();
    // 注销键仍在窗口内：配额 5 次，本轮已记录 1 次，再记录 4 次后应触发 429
    for (let attempt = 0; attempt < 4; attempt += 1) {
      limiter.recordErasure([`${ERASURE_ACCOUNT_PREFIX}u-1`, erasureIpKey]);
    }
    expectRateLimited(() =>
      limiter.assertErasureAllowed([`${ERASURE_ACCOUNT_PREFIX}u-1`, erasureIpKey]),
    );
  });
});
