import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  ProfileApiError,
  createProfile,
  eraseMyProfile,
  fetchMyProfile,
  updateProfile,
  type ProfileView,
} from './profile';

const USER_ID = '22222222-2222-4222-8222-222222222222';

function profileFixture(): ProfileView {
  return {
    id: '6f1f0f4e-2d6a-4c0f-9a5e-1a2b3c4d5e6f',
    userId: USER_ID,
    status: 'active',
    goal: 'fat_loss',
    goalCycleWeeks: 8,
    experienceLevel: 'beginner',
    schedule: { sessionsPerWeek: 3, sessionMinutes: 45 },
    body: {
      heightCm: 168,
      weightKg: 62.5,
      bodyFatPct: null,
      waistCm: null,
      restingHeartRate: null,
    },
    demographics: { birthYear: 1996, sex: 'female' },
    health: {
      conditions: { present: false, count: 0 },
      medications: { present: false, count: 0 },
      injuries: { present: false, count: 0 },
      vitals: { present: false },
      reproductive: { present: false },
      eatingBehavior: { present: false },
      cardiovascularSymptoms: { present: false, count: 0 },
      doctorRestriction: { present: false },
      surgeryRecencyWeeks: { present: false },
    },
    specialCategories: { present: false },
    riskFlags: [],
    consent: {
      dataProcessingVersion: 'v1',
      sensitiveProcessingVersion: null,
      guardianConsentVersion: null,
      updatedAt: '2026-12-18T08:00:00.000Z',
    },
    version: 1,
    createdAt: '2026-12-18T08:00:00.000Z',
    updatedAt: '2026-12-18T08:00:00.000Z',
    disclaimer: '本画像仅用于训练计划生成与安全提示，不构成医疗诊断或治疗建议。',
  };
}

function jsonResponse(
  status: number,
  body: unknown,
  headers: Record<string, string> = {},
): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json', ...headers },
  });
}

function errorResponse(
  status: number,
  code: string,
  details?: Array<Record<string, unknown>>,
  requestId = 'server-request-id',
): Response {
  return jsonResponse(
    status,
    {
      error: {
        code,
        message: '面向用户的提示',
        ...(details ? { details } : {}),
        requestId,
      },
    },
    { 'x-request-id': requestId },
  );
}

function fetchMock() {
  const mock = vi.fn<typeof fetch>();
  vi.stubGlobal('fetch', mock);
  return mock;
}

beforeEach(() => {
  const store = new Map<string, string>([
    ['fitpulse:auth:access-token', 'test-access-token'],
    ['fitpulse:auth:refresh-token', 'test-refresh-token'],
  ]);
  vi.stubGlobal('localStorage', {
    getItem: (key: string) => store.get(key) ?? null,
    setItem: (key: string, value: string) => void store.set(key, value),
    removeItem: (key: string) => void store.delete(key),
  });
});

afterEach(() => {
  vi.unstubAllGlobals();
});

describe('createProfile', () => {
  it('携带 Authorization 提交 POST，并返回画像', async () => {
    const mock = fetchMock().mockResolvedValue(jsonResponse(201, profileFixture()));

    const input = {
      goal: 'fat_loss' as const,
      goalCycleWeeks: 8 as const,
      experienceLevel: 'beginner' as const,
      schedule: { sessionsPerWeek: 3, sessionMinutes: 45 },
      body: { heightCm: 168, weightKg: 62.5 },
      demographics: { birthYear: 1996, sex: 'female' as const },
      consent: { dataProcessingVersion: 'v1', sensitiveProcessingVersion: 'v1' },
    };

    const result = await createProfile(input, USER_ID);

    expect(mock).toHaveBeenCalledTimes(1);
    const [url, init] = mock.mock.calls[0] ?? [];
    expect(url).toBe('/api/v1/profiles');
    expect(init?.method).toBe('POST');
    expect((init?.headers as Record<string, string>).Authorization).toBe(
      'Bearer test-access-token',
    );
    expect(JSON.parse(String(init?.body))).toMatchObject({
      goal: 'fat_loss',
      goalCycleWeeks: 8,
      schedule: { sessionsPerWeek: 3 },
    });
    expect(result.version).toBe(1);
  });

  it('409 重复建档映射为 PROFILE_ALREADY_EXISTS', async () => {
    fetchMock().mockResolvedValue(errorResponse(409, 'PROFILE_ALREADY_EXISTS'));

    await expect(
      createProfile(
        {
          goal: 'fat_loss',
          goalCycleWeeks: 8,
          experienceLevel: 'beginner',
          schedule: { sessionsPerWeek: 3, sessionMinutes: 45 },
          consent: { dataProcessingVersion: 'v1' },
        },
        USER_ID,
      ),
    ).rejects.toMatchObject({
      code: 'PROFILE_ALREADY_EXISTS',
      status: 409,
    });
  });

  it('400 校验错误保留字段级明细', async () => {
    fetchMock().mockResolvedValue(
      errorResponse(400, 'VALIDATION_ERROR', [
        { field: 'body.heightCm', message: 'heightCm 必须在 120 到 230 之间' },
      ]),
    );

    const error = await createProfile(
      {
        goal: 'fat_loss',
        goalCycleWeeks: 12,
        experienceLevel: 'beginner',
        schedule: { sessionsPerWeek: 3, sessionMinutes: 45 },
        consent: { dataProcessingVersion: 'v1' },
      },
      USER_ID,
    ).catch((caught: unknown) => caught);

    expect(error).toBeInstanceOf(ProfileApiError);
    expect((error as ProfileApiError).code).toBe('VALIDATION_ERROR');
    expect((error as ProfileApiError).details[0]?.field).toBe('body.heightCm');
  });
});

describe('updateProfile', () => {
  it('PATCH 携带 version 乐观锁', async () => {
    const mock = fetchMock().mockResolvedValue(
      jsonResponse(200, { ...profileFixture(), version: 2 }),
    );

    await updateProfile(
      '6f1f0f4e-2d6a-4c0f-9a5e-1a2b3c4d5e6f',
      { version: 1, schedule: { sessionsPerWeek: 4, sessionMinutes: 50 } },
      USER_ID,
    );

    const [url, init] = mock.mock.calls[0] ?? [];
    expect(url).toBe('/api/v1/profiles/6f1f0f4e-2d6a-4c0f-9a5e-1a2b3c4d5e6f');
    expect(init?.method).toBe('PATCH');
    expect(JSON.parse(String(init?.body))).toMatchObject({
      version: 1,
      schedule: { sessionsPerWeek: 4, sessionMinutes: 50 },
    });
  });

  it('409 版本冲突回传 currentVersion', async () => {
    fetchMock().mockResolvedValue(
      errorResponse(409, 'VERSION_CONFLICT', [
        { field: 'version', message: '版本不一致', currentVersion: 5 },
      ]),
    );

    const error = await updateProfile(
      '6f1f0f4e-2d6a-4c0f-9a5e-1a2b3c4d5e6f',
      { version: 1 },
      USER_ID,
    ).catch((caught: unknown) => caught);

    expect(error).toBeInstanceOf(ProfileApiError);
    expect((error as ProfileApiError).code).toBe('VERSION_CONFLICT');
    expect((error as ProfileApiError).details[0]?.currentVersion).toBe(5);
  });
});

describe('fetchMyProfile', () => {
  it('默认读取掩码视图；includeSensitive 时追加查询参数', async () => {
    const mock = fetchMock()
      .mockResolvedValueOnce(jsonResponse(200, profileFixture()))
      .mockResolvedValueOnce(jsonResponse(200, profileFixture()));

    await fetchMyProfile(USER_ID);
    await fetchMyProfile(USER_ID, { includeSensitive: true });

    expect(mock.mock.calls[0]?.[0]).toBe('/api/v1/profiles/me');
    expect(mock.mock.calls[1]?.[0]).toBe('/api/v1/profiles/me?includeSensitive=true');
  });

  it('401 映射为 UNAUTHENTICATED', async () => {
    fetchMock().mockResolvedValue(errorResponse(401, 'UNAUTHENTICATED'));

    const error = await fetchMyProfile(USER_ID).catch((caught: unknown) => caught);

    expect(error).toBeInstanceOf(ProfileApiError);
    expect((error as ProfileApiError).code).toBe('UNAUTHENTICATED');
  });
});

describe('eraseMyProfile', () => {
  const receipt = {
    receiptId: '5f0c1d3e-8b1a-4a54-9a4e-1c2f3d4e5a6b',
    profileId: '6f1f0f4e-2d6a-4c0f-9a5e-1a2b3c4d5e6f',
    erased: true,
    alreadyErased: false,
    requestedAt: '2026-12-21T08:00:00.000Z',
    completedAt: '2026-12-21T08:00:00.120Z',
    scope: ['profile', 'plans', 'workout_sessions'],
    deleted: {
      profiles: 1,
      plans: 1,
      workoutSessions: 12,
      workoutSetLogs: 96,
      workoutSafetyEvents: 1,
    },
  };

  it('DELETE /profiles/me 携带身份头并返回删除回执', async () => {
    const mock = fetchMock().mockResolvedValue(jsonResponse(200, receipt));

    const result = await eraseMyProfile(USER_ID);

    const [url, init] = mock.mock.calls[0] ?? [];
    expect(url).toBe('/api/v1/profiles/me');
    expect(init?.method).toBe('DELETE');
    expect(init?.body).toBeUndefined();
    expect(init?.cache).toBe('no-store');
    expect((init?.headers as Record<string, string>).Authorization).toBe(
      'Bearer test-access-token',
    );
    expect(result.erased).toBe(true);
    expect(result.receiptId).toBe(receipt.receiptId);
  });

  it('幂等重放保留 alreadyErased 与同一回执 ID', async () => {
    fetchMock().mockResolvedValue(
      jsonResponse(200, { ...receipt, erased: false, alreadyErased: true }),
    );

    const result = await eraseMyProfile(USER_ID);

    expect(result.erased).toBe(false);
    expect(result.alreadyErased).toBe(true);
    expect(result.receiptId).toBe(receipt.receiptId);
  });

  it('401 映射为 UNAUTHENTICATED，不伪造删除成功', async () => {
    fetchMock().mockResolvedValue(errorResponse(401, 'UNAUTHENTICATED'));

    await expect(eraseMyProfile(USER_ID)).rejects.toMatchObject({
      code: 'UNAUTHENTICATED',
      status: 401,
    });
  });
});

describe('网络异常', () => {
  it('fetch 抛错时映射为 NETWORK_ERROR，不泄露原始堆栈', async () => {
    vi.stubGlobal('fetch', vi.fn().mockRejectedValue(new TypeError('Failed to fetch')));

    const error = await fetchMyProfile(USER_ID).catch((caught: unknown) => caught);

    expect(error).toBeInstanceOf(ProfileApiError);
    expect((error as ProfileApiError).code).toBe('NETWORK_ERROR');
    expect((error as ProfileApiError).message).toContain('无法访问画像服务');
  });

  it('错误体缺少稳定 code 时按 HTTP 状态兜底', async () => {
    fetchMock().mockResolvedValue(jsonResponse(428, { error: { message: 'precondition' } }));

    const error = await fetchMyProfile(USER_ID).catch((caught: unknown) => caught);

    expect((error as ProfileApiError).code).toBe('UNKNOWN_ERROR');
    expect((error as ProfileApiError).status).toBe(428);
  });
});
