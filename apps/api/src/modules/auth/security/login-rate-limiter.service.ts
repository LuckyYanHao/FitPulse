import { Injectable } from '@nestjs/common';
import { ApiError } from '../../../common/errors/api-error';

/** 15 分钟内同一「IP + 邮箱」最多 5 次失败 */
const WINDOW_MS = 15 * 60 * 1000;
const MAX_FAILURES_PER_ACCOUNT = 5;
/** 同一 IP 在窗口内的失败总上限，防止撞库扫描 */
const MAX_FAILURES_PER_IP = 20;
/** 超过该键数量触发一次全量清理，避免内存无界增长 */
const MAX_TRACKED_KEYS = 10_000;

export const RATE_LIMIT_IP_PREFIX = 'ip:';

/**
 * 登录失败限流（进程内滑动窗口）。
 * 取舍：MVP 单实例部署，进程内足够；多实例需换成 Redis 计数（接口保持不变）。
 * 只记录失败，登录成功即清零，避免正常用户被误伤。
 */
@Injectable()
export class LoginRateLimiter {
  private readonly failures = new Map<string, number[]>();

  /** 命中限流直接抛 429 RATE_LIMITED；返回剩余等待秒数由错误体携带 */
  assertAllowed(keys: string[]): void {
    const now = Date.now();
    let retryAfterMs = 0;

    for (const key of keys) {
      const recent = this.recentFailures(key, now);
      const limit = key.startsWith(RATE_LIMIT_IP_PREFIX)
        ? MAX_FAILURES_PER_IP
        : MAX_FAILURES_PER_ACCOUNT;
      if (recent.length >= limit) {
        const oldest = recent[0];
        if (oldest !== undefined) {
          retryAfterMs = Math.max(retryAfterMs, oldest + WINDOW_MS - now);
        }
      }
    }

    if (retryAfterMs > 0) {
      throw ApiError.rateLimited(Math.max(1, Math.ceil(retryAfterMs / 1000)));
    }
  }

  recordFailure(keys: string[]): void {
    const now = Date.now();
    this.sweepIfNeeded(now);

    for (const key of keys) {
      const recent = this.recentFailures(key, now);
      recent.push(now);
      this.failures.set(key, recent);
    }
  }

  reset(keys: string[]): void {
    for (const key of keys) {
      this.failures.delete(key);
    }
  }

  private recentFailures(key: string, now: number): number[] {
    const stored = this.failures.get(key);
    if (!stored) {
      return [];
    }
    const recent = stored.filter((at) => now - at < WINDOW_MS);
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
      this.recentFailures(key, now);
    }
  }
}
