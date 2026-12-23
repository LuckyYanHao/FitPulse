import { Injectable } from '@nestjs/common';
import { ApiError } from '../../../common/errors/api-error';

/** 15 分钟内同一「IP + 邮箱」最多 5 次失败 */
const WINDOW_MS = 15 * 60 * 1000;
const MAX_FAILURES_PER_ACCOUNT = 5;
/** 同一 IP 在窗口内的失败总上限，防止撞库扫描 */
const MAX_FAILURES_PER_IP = 20;
/** 注销接口配额：同一账号 10 分钟内最多 5 次，避免短时间重复触发级联删除事务 */
const ERASURE_WINDOW_MS = 10 * 60 * 1000;
const MAX_ERASURE_PER_ACCOUNT = 5;
const MAX_ERASURE_PER_IP = 20;
/** 超过该键数量触发一次全量清理，避免内存无界增长 */
const MAX_TRACKED_KEYS = 10_000;
/** 清理时按最长窗口判断，避免把仍在窗口内的注销计数误删 */
const SWEEP_WINDOW_MS = Math.max(WINDOW_MS, ERASURE_WINDOW_MS);

export const RATE_LIMIT_IP_PREFIX = 'ip:';
/** 注销配额键前缀：与登录失败键隔离，互不影响 */
export const ERASURE_ACCOUNT_PREFIX = 'erase:account:';
export const ERASURE_IP_PREFIX = 'erase:ip:';

/**
 * 认证相关限流（进程内滑动窗口）。
 * 取舍：MVP 单实例部署，进程内足够；多实例需换成 Redis 计数（接口保持不变）。
 * - 登录：只记录失败，登录成功即清零，避免正常用户被误伤；
 * - 注销（R-USER-002）：每次调用都计数，命中配额直接 429，防止刷注销事务。
 */
@Injectable()
export class LoginRateLimiter {
  private readonly failures = new Map<string, number[]>();

  /** 命中限流直接抛 429 RATE_LIMITED；返回剩余等待秒数由错误体携带 */
  assertAllowed(keys: string[]): void {
    this.assertWithinLimit(keys, WINDOW_MS, (key) =>
      key.startsWith(RATE_LIMIT_IP_PREFIX) ? MAX_FAILURES_PER_IP : MAX_FAILURES_PER_ACCOUNT,
    );
  }

  recordFailure(keys: string[]): void {
    this.record(keys, WINDOW_MS);
  }

  reset(keys: string[]): void {
    for (const key of keys) {
      this.failures.delete(key);
    }
  }

  /** 注销配额校验：每次请求前调用，超限即 429 */
  assertErasureAllowed(keys: string[]): void {
    this.assertWithinLimit(keys, ERASURE_WINDOW_MS, (key) =>
      key.startsWith(ERASURE_IP_PREFIX) ? MAX_ERASURE_PER_IP : MAX_ERASURE_PER_ACCOUNT,
    );
  }

  /** 注销配额计数：校验通过后立即计数，避免并发请求同时穿过配额 */
  recordErasure(keys: string[]): void {
    this.record(keys, ERASURE_WINDOW_MS);
  }

  private assertWithinLimit(
    keys: string[],
    windowMs: number,
    limitFor: (key: string) => number,
  ): void {
    const now = Date.now();
    let retryAfterMs = 0;

    for (const key of keys) {
      const recent = this.recentHits(key, now, windowMs);
      if (recent.length >= limitFor(key)) {
        const oldest = recent[0];
        if (oldest !== undefined) {
          retryAfterMs = Math.max(retryAfterMs, oldest + windowMs - now);
        }
      }
    }

    if (retryAfterMs > 0) {
      throw ApiError.rateLimited(Math.max(1, Math.ceil(retryAfterMs / 1000)));
    }
  }

  private record(keys: string[], windowMs: number): void {
    const now = Date.now();
    this.sweepIfNeeded(now);

    for (const key of keys) {
      const recent = this.recentHits(key, now, windowMs);
      recent.push(now);
      this.failures.set(key, recent);
    }
  }

  private recentHits(key: string, now: number, windowMs: number): number[] {
    const stored = this.failures.get(key);
    if (!stored) {
      return [];
    }
    const recent = stored.filter((at) => now - at < windowMs);
    if (recent.length === 0) {
      this.failures.delete(key);
    } else {
      this.failures.set(key, recent);
    }
    return recent;
  }

  private sweepIfNeeded(now: number): void {
    if (this.failures.size < MAX_TRACKED_KEYS) {
      return;
    }
    for (const key of [...this.failures.keys()]) {
      this.recentHits(key, now, SWEEP_WINDOW_MS);
    }
  }
}
