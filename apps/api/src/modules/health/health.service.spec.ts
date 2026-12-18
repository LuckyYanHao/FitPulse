import { ConfigService } from '@nestjs/config';
import { Test } from '@nestjs/testing';
import { PG_POOL, REDIS_CLIENT } from '../../database/database.module';
import type { AppConfig } from '../../config/configuration';
import { HealthService, sanitizeErrorDetail } from './health.service';

interface ProbeStubs {
  query?: jest.Mock;
  ping?: jest.Mock;
}

async function createService(stubs: ProbeStubs = {}, timeoutMs = 50): Promise<HealthService> {
  const moduleRef = await Test.createTestingModule({
    providers: [
      HealthService,
      {
        provide: PG_POOL,
        useValue: { query: stubs.query ?? jest.fn().mockResolvedValue({ rows: [{ ok: 1 }] }) },
      },
      {
        provide: REDIS_CLIENT,
        useValue: { ping: stubs.ping ?? jest.fn().mockResolvedValue('PONG') },
      },
      {
        provide: ConfigService,
        useValue: new ConfigService<AppConfig>({
          dependencyTimeoutMs: timeoutMs,
          appVersion: '0.1.0',
          nodeEnv: 'test',
        }),
      },
    ],
  }).compile();

  return moduleRef.get(HealthService);
}

describe('HealthService', () => {
  it('存活探针只反映进程状态', async () => {
    const service = await createService();
    const report = service.liveness();

    expect(report.status).toBe('ok');
    expect(report.service).toBe('fitpulse-api');
    expect(report.version).toBe('0.1.0');
    expect(report.uptimeSeconds).toBeGreaterThanOrEqual(0);
    expect(report).not.toHaveProperty('checks');
  });

  it('依赖全部可用时就绪探针为 ok', async () => {
    const service = await createService();
    const report = await service.readiness();

    expect(report.status).toBe('ok');
    expect(report.checks.postgres.status).toBe('up');
    expect(report.checks.redis.status).toBe('up');
    expect(report.checks.redis.latencyMs).toBeGreaterThanOrEqual(0);
  });

  it('PostgreSQL 不可用时就绪探针降级且错误信息脱敏', async () => {
    const query = jest
      .fn()
      .mockRejectedValue(
        new Error('connect ECONNREFUSED postgresql://fitpulse:top-secret@127.0.0.1:5432/fitpulse'),
      );
    const service = await createService({ query });
    const report = await service.readiness();

    expect(report.status).toBe('degraded');
    expect(report.checks.postgres.status).toBe('down');
    expect(report.checks.postgres.detail).toContain('***');
    expect(report.checks.postgres.detail).not.toContain('top-secret');
    expect(report.checks.redis.status).toBe('up');
  });

  it('依赖响应超时时按不可用处理，不阻塞存活探针', async () => {
    const ping = jest.fn().mockImplementation(() => new Promise(() => undefined));
    const service = await createService({ ping }, 50);
    const report = await service.readiness();

    expect(report.status).toBe('degraded');
    expect(report.checks.redis.status).toBe('down');
    expect(report.checks.redis.detail).toContain('超时');
    expect(service.liveness().status).toBe('ok');
  });
});

describe('sanitizeErrorDetail', () => {
  it('移除连接串中的凭据并截断长度', () => {
    const detail = sanitizeErrorDetail(
      new Error('failed postgresql://user:password@db:5432/fitpulse and redis://:pwd@cache:6379'),
      30,
    );

    expect(detail).not.toContain('password');
    expect(detail).not.toContain('pwd');
    expect(detail.length).toBeLessThanOrEqual(30);
  });

  it('下钻 AggregateError 的空消息，保留可诊断的错误线索', () => {
    const aggregate = new AggregateError([new Error('connect ECONNREFUSED 127.0.0.1:5432')], '');

    expect(sanitizeErrorDetail(aggregate)).toContain('ECONNREFUSED');
  });
});
