import { Inject, Injectable, Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import type { Redis } from 'ioredis';
import type { Pool } from 'pg';
import type { AppConfig } from '../../config/configuration';
import { PG_POOL, REDIS_CLIENT } from '../../database/database.module';
import type {
  DependencyCheck,
  LivenessReport,
  ReadinessReport,
  ServiceHealthMeta,
} from './health.types';

const SERVICE_NAME = 'fitpulse-api';

@Injectable()
export class HealthService {
  private readonly logger = new Logger(HealthService.name);
  private readonly timeoutMs: number;
  private readonly version: string;
  private readonly environment: string;

  constructor(
    @Inject(PG_POOL) private readonly pool: Pool,
    @Inject(REDIS_CLIENT) private readonly redis: Redis,
    config: ConfigService<AppConfig, true>,
  ) {
    this.timeoutMs = config.get('dependencyTimeoutMs', { infer: true });
    this.version = config.get('appVersion', { infer: true });
    this.environment = config.get('nodeEnv', { infer: true });
  }

  liveness(): LivenessReport {
    return { ...this.meta(), status: 'ok' };
  }

  async readiness(): Promise<ReadinessReport> {
    const [postgres, redis] = await Promise.all([this.checkPostgres(), this.checkRedis()]);
    const status = postgres.status === 'up' && redis.status === 'up' ? 'ok' : 'degraded';
    return { ...this.meta(), status, checks: { postgres, redis } };
  }

  private meta(): ServiceHealthMeta {
    return {
      service: SERVICE_NAME,
      version: this.version,
      environment: this.environment,
      timestamp: new Date().toISOString(),
      uptimeSeconds: Math.round(process.uptime()),
    };
  }

  private checkPostgres(): Promise<DependencyCheck> {
    return this.measure('postgres', async () => {
      const result = await this.pool.query<{ ok: number }>('SELECT 1 AS ok');
      if (result.rows.length === 0) {
        throw new Error('探针查询返回空结果');
      }
    });
  }

  private checkRedis(): Promise<DependencyCheck> {
    return this.measure('redis', async () => {
      const pong = await this.redis.ping();
      if (pong !== 'PONG') {
        throw new Error('PING 返回非预期响应');
      }
    });
  }

  /** 统一探针包装：限时 + 计时 + 失败降级，绝不向上抛错影响存活判断 */
  private async measure(name: string, probe: () => Promise<void>): Promise<DependencyCheck> {
    const startedAt = Date.now();
    try {
      await withTimeout(probe(), this.timeoutMs);
      return { status: 'up', latencyMs: Date.now() - startedAt };
    } catch (error) {
      const detail = sanitizeErrorDetail(error);
      this.logger.warn(`依赖探针失败: ${name} (${detail})`);
      return { status: 'down', latencyMs: Date.now() - startedAt, detail };
    }
  }
}

function withTimeout<T>(task: Promise<T>, timeoutMs: number): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const timer = setTimeout(() => {
      reject(new Error(`探针超时（>${timeoutMs}ms）`));
    }, timeoutMs);
    timer.unref?.();
    task.then(
      (value) => {
        clearTimeout(timer);
        resolve(value);
      },
      (error: unknown) => {
        clearTimeout(timer);
        reject(error);
      },
    );
  });
}

/** 健康检查输出会被外部读取，必须脱敏：移除连接串中的账号与密码 */
export function sanitizeErrorDetail(error: unknown, maxLength = 300): string {
  return extractErrorMessage(error)
    .replace(/(postgres(?:ql)?:\/\/)[^\s]+/gi, '$1***')
    .replace(/(rediss?:\/\/)[^\s]+/gi, '$1***')
    .slice(0, maxLength);
}

/**
 * pg 在双栈环境下会抛出 message 为空的 AggregateError，
 * 需要下钻 errors 数组才能拿到 ECONNREFUSED 等有效线索。
 */
function extractErrorMessage(error: unknown): string {
  if (error instanceof Error) {
    if (error.message.trim()) {
      return error.message;
    }
    const nested = (error as Error & { errors?: unknown[] }).errors;
    if (Array.isArray(nested) && nested.length > 0) {
      return nested.map(extractErrorMessage).filter(Boolean).join('; ') || error.name;
    }
    return error.name || '未知错误';
  }
  return String(error) || '未知错误';
}
