import type { INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import request from 'supertest';
import { AppModule } from '../src/app.module';
import { configureApp } from '../src/app.setup';
import { PG_POOL, REDIS_CLIENT } from '../src/database/database.module';

interface AppStubs {
  query: jest.Mock;
  ping: jest.Mock;
}

async function createApp(stubs: AppStubs): Promise<INestApplication> {
  const moduleRef = await Test.createTestingModule({ imports: [AppModule] })
    .overrideProvider(PG_POOL)
    .useValue({ query: stubs.query, end: jest.fn().mockResolvedValue(undefined) })
    .overrideProvider(REDIS_CLIENT)
    .useValue({
      ping: stubs.ping,
      status: 'ready',
      quit: jest.fn().mockResolvedValue('OK'),
      disconnect: jest.fn(),
    })
    .compile();

  const app = moduleRef.createNestApplication();
  configureApp(app);
  await app.init();
  return app;
}

describe('健康检查 HTTP 契约 (e2e)', () => {
  const upStubs: AppStubs = {
    query: jest.fn().mockResolvedValue({ rows: [{ ok: 1 }] }),
    ping: jest.fn().mockResolvedValue('PONG'),
  };

  it('GET /api/health 返回 200 与存活信息', async () => {
    const app = await createApp(upStubs);

    const response = await request(app.getHttpServer()).get('/api/v1/health');

    expect(response.status).toBe(200);
    expect(response.headers['cache-control']).toBe('no-store');
    expect(response.body).toMatchObject({ status: 'ok', service: 'fitpulse-api' });
    await app.close();
  });

  it('GET /api/health/ready 在依赖可用时返回 200', async () => {
    const app = await createApp(upStubs);

    const response = await request(app.getHttpServer()).get('/api/v1/health/ready');

    expect(response.status).toBe(200);
    expect(response.body.status).toBe('ok');
    expect(response.body.checks).toEqual({
      postgres: expect.objectContaining({ status: 'up' }),
      redis: expect.objectContaining({ status: 'up' }),
    });
    await app.close();
  });

  it('GET /api/health/ready 在依赖不可用时返回 503 且不泄露凭据', async () => {
    const app = await createApp({
      query: jest
        .fn()
        .mockRejectedValue(
          new Error('auth failed postgresql://fitpulse:top-secret@db:5432/fitpulse'),
        ),
      ping: jest.fn().mockRejectedValue(new Error('redis down')),
    });

    const response = await request(app.getHttpServer()).get('/api/v1/health/ready');

    expect(response.status).toBe(503);
    expect(response.body.status).toBe('degraded');
    expect(response.body.checks.postgres.status).toBe('down');
    expect(JSON.stringify(response.body)).not.toContain('top-secret');
    await app.close();
  });

  it('未注册路由返回 404，避免健康检查路径被误用', async () => {
    const app = await createApp(upStubs);

    const response = await request(app.getHttpServer()).get('/health');

    expect(response.status).toBe(404);
    await app.close();
  });
});
