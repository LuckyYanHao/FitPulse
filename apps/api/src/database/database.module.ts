import { Global, Inject, Logger, Module } from '@nestjs/common';
import type { OnApplicationShutdown } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { Redis } from 'ioredis';
import { Pool } from 'pg';
import type { AppConfig } from '../config/configuration';

export const PG_POOL = Symbol('PG_POOL');
export const REDIS_CLIENT = Symbol('REDIS_CLIENT');

/**
 * 数据依赖连接池。连接为惰性建立：启动阶段不会因数据库暂不可用而失败，
 * 依赖健康状况统一由 /api/health/ready 暴露，便于编排系统做就绪判定。
 */
@Global()
@Module({
  providers: [
    {
      provide: PG_POOL,
      inject: [ConfigService],
      useFactory: (config: ConfigService<AppConfig, true>): Pool =>
        new Pool({
          connectionString: config.get('databaseUrl', { infer: true }),
          max: 10,
          connectionTimeoutMillis: config.get('dependencyTimeoutMs', { infer: true }),
          query_timeout: config.get('dependencyTimeoutMs', { infer: true }),
          idleTimeoutMillis: 30_000,
          application_name: 'fitpulse-api',
        }),
    },
    {
      provide: REDIS_CLIENT,
      inject: [ConfigService],
      useFactory: (config: ConfigService<AppConfig, true>): Redis => {
        const client = new Redis(config.get('redisUrl', { infer: true }), {
          lazyConnect: true,
          connectTimeout: config.get('dependencyTimeoutMs', { infer: true }),
          commandTimeout: config.get('dependencyTimeoutMs', { infer: true }),
          maxRetriesPerRequest: 1,
          enableOfflineQueue: false,
          retryStrategy: () => null,
        });
        // 连接失败由 /api/health/ready 统一暴露；此处兜住 error 事件，避免未处理事件刷屏
        client.on('error', () => undefined);
        return client;
      },
    },
  ],
  exports: [PG_POOL, REDIS_CLIENT],
})
export class DatabaseModule implements OnApplicationShutdown {
  private readonly logger = new Logger(DatabaseModule.name);

  constructor(
    @Inject(PG_POOL) private readonly pool: Pool,
    @Inject(REDIS_CLIENT) private readonly redis: Redis,
  ) {}

  async onApplicationShutdown(): Promise<void> {
    const results = await Promise.allSettled([this.pool.end(), this.closeRedis()]);
    for (const result of results) {
      if (result.status === 'rejected') {
        this.logger.warn('关闭数据连接时出现异常（已忽略，不影响进程退出）');
      }
    }
  }

  private async closeRedis(): Promise<void> {
    if (this.redis.status === 'ready') {
      await this.redis.quit();
      return;
    }
    this.redis.disconnect();
  }
}
