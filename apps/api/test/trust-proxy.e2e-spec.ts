import type { INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import request from 'supertest';
import { AppModule } from '../src/app.module';
import { configureApp } from '../src/app.setup';
import { AuthRepository } from '../src/modules/auth/auth.repository';
import { ProfileRepository } from '../src/modules/profile/profile.repository';
import { InMemoryAuthRepository } from './support/in-memory-auth.repository';
import { InMemoryProfileRepository } from './support/in-memory-profile.repository';

/**
 * 可信代理与限流键（复评-N-03）。
 * 部署形态：nginx 单跳反代到 127.0.0.1:3000，应用缺省信任回环，
 * 因此 supertest 直连回环 + 携带 X-Forwarded-For 等价于真实部署链路。
 */
describe('可信代理：限流键取真实客户端 IP (e2e)', () => {
  const password = 'Fitpulse!2026';
  const clientA = '203.0.113.10';
  const clientB = '198.51.100.20';
  let app: INestApplication;
  const originalAuthMode = process.env.AUTH_MODE;

  beforeAll(() => {
    process.env.AUTH_MODE = 'jwt';
  });

  afterAll(() => {
    process.env.AUTH_MODE = originalAuthMode;
  });

  beforeEach(async () => {
    const profileRepository = new InMemoryProfileRepository();
    const authRepository = new InMemoryAuthRepository(profileRepository);
    const moduleRef = await Test.createTestingModule({ imports: [AppModule] })
      .overrideProvider(AuthRepository)
      .useValue(authRepository)
      .overrideProvider(ProfileRepository)
      .useValue(profileRepository)
      .compile();

    app = moduleRef.createNestApplication();
    configureApp(app);
    await app.init();
  });

  afterEach(async () => {
    await app.close();
  });

  function register(email: string) {
    return request(app.getHttpServer()).post('/api/v1/auth/register').send({ email, password });
  }

  function loginFrom(email: string, forwardedFor: string) {
    return request(app.getHttpServer())
      .post('/api/v1/auth/login')
      .set('X-Forwarded-For', forwardedFor)
      .send({ email, password: 'WrongPass123' });
  }

  function eraseFrom(accessToken: string, forwardedFor: string) {
    return request(app.getHttpServer())
      .delete('/api/v1/auth/me')
      .set('Authorization', `Bearer ${accessToken}`)
      .set('X-Forwarded-For', forwardedFor);
  }

  /** 同一 IP 的登录失败上限为 20 次（账号维度上限 5 次，故分散到 4 个账号） */
  async function exhaustLoginIpQuota(prefix: string, forwardedFor: string): Promise<void> {
    for (let index = 0; index < 4; index += 1) {
      const email = `${prefix}-${index}@fitpulse.test`;
      expect((await register(email)).status).toBe(201);
      for (let attempt = 0; attempt < 5; attempt += 1) {
        expect((await loginFrom(email, forwardedFor)).status).toBe(401);
      }
    }
  }

  it('单个客户端 IP 耗尽配额后，其他客户端仍可正常登录', async () => {
    await exhaustLoginIpQuota('xff-a', clientA);
    const probe = 'xff-probe@fitpulse.test';
    await register(probe);

    const blocked = await loginFrom(probe, clientA);
    expect(blocked.status).toBe(429);
    expect(blocked.body.error.code).toBe('RATE_LIMITED');

    // 修复前 req.ip 恒为反代地址，这里同样会被 429（N-03 的核心回归点）
    expect((await loginFrom(probe, clientB)).status).toBe(401);
  });

  it('伪造 X-Forwarded-For 左端不能绕过真实 IP 配额', async () => {
    // 每次请求轮换伪造的前缀，真实客户端仍是 nginx 追加的 clientA
    for (let index = 0; index < 4; index += 1) {
      const email = `xff-spoof-${index}@fitpulse.test`;
      expect((await register(email)).status).toBe(201);
      for (let attempt = 0; attempt < 5; attempt += 1) {
        const forged = `10.9.${index}.${attempt}, ${clientA}`;
        expect((await loginFrom(email, forged)).status).toBe(401);
      }
    }

    const probe = 'xff-spoof-probe@fitpulse.test';
    await register(probe);
    expect((await loginFrom(probe, `8.8.8.8, ${clientA}`)).status).toBe(429);
    expect((await loginFrom(probe, `8.8.8.8, ${clientB}`)).status).toBe(401);
  });

  it('注销配额与登录失败配额互不挤占，且同样按真实 IP 取键', async () => {
    await exhaustLoginIpQuota('xff-erase', clientA);

    const first = await register('xff-erase-owner@fitpulse.test');
    const second = await register('xff-erase-other@fitpulse.test');

    // 登录 IP 桶已满，但注销是独立键空间（erase:ip:），不应被连带 429
    const erasedA = await eraseFrom(first.body.tokens.accessToken, clientA);
    expect(erasedA.status).toBe(200);
    expect(erasedA.body).toMatchObject({ erased: true, alreadyErased: false });

    const erasedB = await eraseFrom(second.body.tokens.accessToken, clientB);
    expect(erasedB.status).toBe(200);
    expect(erasedB.body).toMatchObject({ erased: true, alreadyErased: false });
  });
});
