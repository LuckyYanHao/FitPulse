import type { INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import jwt from 'jsonwebtoken';
import request from 'supertest';
import { AppModule } from '../src/app.module';
import { configureApp } from '../src/app.setup';
import { AuthRepository } from '../src/modules/auth/auth.repository';
import { ProfileRepository } from '../src/modules/profile/profile.repository';
import { InMemoryAuthRepository } from './support/in-memory-auth.repository';
import { InMemoryProfileRepository } from './support/in-memory-profile.repository';

/**
 * 真实鉴权 HTTP 契约（AUTH_MODE=jwt，仓储用内存替身）。
 * 覆盖：注册/重复注册/弱密码、登录成功失败、me、header 头失效、
 * 过期与篡改 token、refresh 旋转与重放、logout、跨用户 404。
 */
describe('账号与会话 HTTP 契约 (e2e)', () => {
  let app: INestApplication;
  let authRepository: InMemoryAuthRepository;
  let profileRepository: InMemoryProfileRepository;
  const originalAuthMode = process.env.AUTH_MODE;

  beforeAll(() => {
    process.env.AUTH_MODE = 'jwt';
  });

  afterAll(() => {
    process.env.AUTH_MODE = originalAuthMode;
  });

  beforeEach(async () => {
    profileRepository = new InMemoryProfileRepository();
    // 注销账号需要级联清理画像数据：内存账号仓储委托内存画像仓储执行同一擦除语义
    authRepository = new InMemoryAuthRepository(profileRepository);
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

  const password = 'Fitpulse!2026';

  function register(email: string) {
    return request(app.getHttpServer()).post('/api/v1/auth/register').send({ email, password });
  }

  function login(email: string, candidate = password) {
    return request(app.getHttpServer())
      .post('/api/v1/auth/login')
      .send({ email, password: candidate });
  }

  function refresh(token: string) {
    return request(app.getHttpServer()).post('/api/v1/auth/refresh').send({ refreshToken: token });
  }

  function validProfilePayload(): Record<string, unknown> {
    return {
      goal: 'fat_loss',
      goalCycleWeeks: 8,
      experienceLevel: 'beginner',
      schedule: { sessionsPerWeek: 3, sessionMinutes: 45 },
      body: { heightCm: 168, weightKg: 62.5 },
      demographics: { birthYear: 1996, sex: 'female' },
      consent: { dataProcessingVersion: 'v1' },
    };
  }

  it('注册成功返回 201、令牌对与 no-store', async () => {
    const response = await register('Demo.User@FitPulse.Test');

    expect(response.status).toBe(201);
    expect(response.headers['cache-control']).toBe('no-store');
    expect(response.body.user).toMatchObject({
      email: 'demo.user@fitpulse.test',
      status: 'active',
    });
    expect(response.body.user).not.toHaveProperty('passwordHash');
    expect(response.body.tokens.tokenType).toBe('Bearer');
    expect(response.body.tokens.accessToken.split('.')).toHaveLength(3);
    expect(response.body.tokens.expiresInSec).toBe(900);
    expect(response.body.tokens.refreshToken).toEqual(expect.any(String));
  });

  it('重复注册返回 409 EMAIL_ALREADY_REGISTERED', async () => {
    await register('dup@fitpulse.test');
    const response = await register('DUP@fitpulse.test');

    expect(response.status).toBe(409);
    expect(response.body.error.code).toBe('EMAIL_ALREADY_REGISTERED');
    expect(response.body.error.requestId).toBe(response.headers['x-request-id']);
  });

  it('弱密码注册返回 400 且指明字段', async () => {
    const response = await request(app.getHttpServer())
      .post('/api/v1/auth/register')
      .send({ email: 'weak@fitpulse.test', password: 'password1' });

    expect(response.status).toBe(400);
    expect(response.body.error.code).toBe('VALIDATION_ERROR');
    expect(response.body.error.details.map((detail: { field: string }) => detail.field)).toContain(
      'body.password',
    );
  });

  it('登录成功 / 失败文案一致', async () => {
    await register('login@fitpulse.test');

    const ok = await login('LOGIN@fitpulse.test');
    const wrong = await login('login@fitpulse.test', 'WrongPass123');
    const unknown = await login('nobody@fitpulse.test');

    expect(ok.status).toBe(200);
    expect(ok.body.tokens.accessToken).toEqual(expect.any(String));

    expect(wrong.status).toBe(401);
    expect(unknown.status).toBe(401);
    expect(wrong.body.error.code).toBe('INVALID_CREDENTIALS');
    expect(wrong.body.error.message).toBe(unknown.body.error.message);
  });

  it('jwt 模式下 X-User-Id 不再被采信', async () => {
    const response = await request(app.getHttpServer())
      .get('/api/v1/auth/me')
      .set('X-User-Id', '22222222-2222-4222-8222-222222222222');

    expect(response.status).toBe(401);
    expect(response.body.error.code).toBe('UNAUTHENTICATED');
  });

  it('Bearer access token 可访问 me，且不含敏感字段', async () => {
    const registered = await register('me@fitpulse.test');
    const response = await request(app.getHttpServer())
      .get('/api/v1/auth/me')
      .set('Authorization', `Bearer ${registered.body.tokens.accessToken}`);

    expect(response.status).toBe(200);
    expect(response.headers['cache-control']).toBe('no-store');
    expect(response.body).toMatchObject({ email: 'me@fitpulse.test', status: 'active' });
    expect(response.body).not.toHaveProperty('passwordHash');
  });

  it('篡改与过期的 access token 均返回 401', async () => {
    const registered = await register('tamper@fitpulse.test');
    const token: string = registered.body.tokens.accessToken;
    const parts = token.split('.');
    const tampered = `${parts[0]}.${parts[1]}.${(parts[2] ?? '').slice(0, -2)}aa`;

    const tamperedResponse = await request(app.getHttpServer())
      .get('/api/v1/auth/me')
      .set('Authorization', `Bearer ${tampered}`);
    expect(tamperedResponse.status).toBe(401);

    const expired = jwt.sign({ typ: 'access' }, process.env.AUTH_JWT_SECRET ?? '', {
      algorithm: 'HS256',
      subject: registered.body.user.id,
      jwtid: 'expired-token',
      issuer: 'fitpulse-api',
      audience: 'fitpulse-client',
      expiresIn: -10,
    });
    const expiredResponse = await request(app.getHttpServer())
      .get('/api/v1/auth/me')
      .set('Authorization', `Bearer ${expired}`);
    expect(expiredResponse.status).toBe(401);
    expect(expiredResponse.body.error.message).toBe(tamperedResponse.body.error.message);
  });

  it('refresh 旋转：旧令牌立即失效，重放会吊销新令牌', async () => {
    const registered = await register('rotate@fitpulse.test');
    const firstRefresh: string = registered.body.tokens.refreshToken;

    const rotated = await refresh(firstRefresh);
    expect(rotated.status).toBe(200);
    expect(rotated.body.refreshToken).not.toBe(firstRefresh);
    expect(rotated.body.accessToken).toEqual(expect.any(String));

    const replay = await refresh(firstRefresh);
    expect(replay.status).toBe(401);

    const afterReplay = await refresh(rotated.body.refreshToken);
    expect(afterReplay.status).toBe(401);
  });

  it('logout 后 refresh 失效', async () => {
    const registered = await register('logout@fitpulse.test');
    const refreshToken: string = registered.body.tokens.refreshToken;

    const loggedOut = await request(app.getHttpServer())
      .post('/api/v1/auth/logout')
      .send({ refreshToken });
    expect(loggedOut.status).toBe(204);

    const afterLogout = await refresh(refreshToken);
    expect(afterLogout.status).toBe(401);
  });

  it('跨用户读取画像统一返回 404', async () => {
    const userA = await register('a@fitpulse.test');
    const userB = await register('b@fitpulse.test');

    const created = await request(app.getHttpServer())
      .post('/api/v1/profiles')
      .set('Authorization', `Bearer ${userA.body.tokens.accessToken}`)
      .send(validProfilePayload());
    expect(created.status).toBe(201);

    const ownRead = await request(app.getHttpServer())
      .get(`/api/v1/profiles/${created.body.id}`)
      .set('Authorization', `Bearer ${userA.body.tokens.accessToken}`);
    expect(ownRead.status).toBe(200);

    const crossRead = await request(app.getHttpServer())
      .get(`/api/v1/profiles/${created.body.id}`)
      .set('Authorization', `Bearer ${userB.body.tokens.accessToken}`);
    expect(crossRead.status).toBe(404);
    expect(crossRead.body.error.code).toBe('PROFILE_NOT_FOUND');
  });

  it('注销账号：级联擦除数据、令牌立即失效、重复调用幂等', async () => {
    const registered = await register('erase@fitpulse.test');
    const accessToken: string = registered.body.tokens.accessToken;
    const refreshToken: string = registered.body.tokens.refreshToken;
    const userId: string = registered.body.user.id;

    const created = await request(app.getHttpServer())
      .post('/api/v1/profiles')
      .set('Authorization', `Bearer ${accessToken}`)
      .send(validProfilePayload());
    expect(created.status).toBe(201);

    const erased = await request(app.getHttpServer())
      .delete('/api/v1/auth/me')
      .set('Authorization', `Bearer ${accessToken}`)
      .set('X-Request-Id', 'erase-account-001');
    expect(erased.status).toBe(200);
    expect(erased.headers['cache-control']).toBe('no-store');
    expect(erased.body).toMatchObject({
      userId,
      profileId: created.body.id,
      erased: true,
      alreadyErased: false,
    });
    expect(erased.body.receiptId).toMatch(/^[0-9a-f-]{36}$/);
    expect(erased.body.deleted).toMatchObject({ users: 1, profiles: 1, refreshTokens: 1 });
    expect(erased.body.scope).toEqual(
      expect.arrayContaining(['profile', 'plans', 'workout_sessions', 'refresh_tokens', 'users']),
    );

    // 画像数据已擦除，且旧 token 不能再读取/新建任何数据（账号不存在 → 401）
    await expect(profileRepository.findByUserId(userId)).resolves.toBeNull();
    const me = await request(app.getHttpServer())
      .get('/api/v1/auth/me')
      .set('Authorization', `Bearer ${accessToken}`);
    expect(me.status).toBe(401);
    const profileRead = await request(app.getHttpServer())
      .get('/api/v1/profiles/me')
      .set('Authorization', `Bearer ${accessToken}`);
    expect(profileRead.status).toBe(401);
    const recreate = await request(app.getHttpServer())
      .post('/api/v1/profiles')
      .set('Authorization', `Bearer ${accessToken}`)
      .send(validProfilePayload());
    expect(recreate.status).toBe(401);
    const refreshed = await refresh(refreshToken);
    expect(refreshed.status).toBe(401);
    const relogin = await login('erase@fitpulse.test');
    expect(relogin.status).toBe(401);

    // 幂等重放：同一回执，不再新增审计
    const replay = await request(app.getHttpServer())
      .delete('/api/v1/auth/me')
      .set('Authorization', `Bearer ${accessToken}`);
    expect(replay.status).toBe(200);
    expect(replay.body).toMatchObject({
      receiptId: erased.body.receiptId,
      erased: false,
      alreadyErased: true,
    });
    expect(authRepository.accountErasures.size).toBe(1);
  });
});
