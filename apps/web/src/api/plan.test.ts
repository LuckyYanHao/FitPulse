import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { fetchCurrentPlan, fetchPlanById, generatePlan, type GeneratedPlan } from './plan';

const USER_ID = '22222222-2222-4222-8222-222222222222';
const PLAN_ID = '8a1f0f4e-2d6a-4c0f-9a5e-1a2b3c4d5e6f';

function planFixture(): GeneratedPlan {
  return {
    id: PLAN_ID,
    profileId: '6f1f0f4e-2d6a-4c0f-9a5e-1a2b3c4d5e6f',
    profileVersion: 3,
    status: 'active',
    generator: 'rule_baseline',
    generationMeta: {
      rulesetVersion: 'rules-v1',
      promptVersion: 'prompt-v1',
      generationTraceId: 'trace-1',
      generatedAt: '2026-12-18T08:00:00.000Z',
      inputDigest: 'a'.repeat(64),
      generator: 'rule_baseline',
    },
    rulesetVersion: 'rules-v1',
    goal: 'fat_loss',
    goalCycleWeeks: 4,
    restrictionLevel: 'none',
    restrictions: [],
    weeks: [],
    explanations: [
      { code: 'STANDARD_SAFETY_TEMPLATE', text: '已按标准安全模板安排。', source: 'fallback' },
    ],
    disclaimer: '本计划仅供健身参考，不构成医疗诊断。',
    executable: true,
    version: 1,
    createdAt: '2026-12-18T08:00:00.000Z',
    updatedAt: '2026-12-18T08:00:00.000Z',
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
  message = '面向用户的提示',
  requestId = 'server-request-id',
): Response {
  return jsonResponse(
    status,
    { error: { code, message, requestId } },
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

describe('generatePlan', () => {
  it('POST 只提交 profileVersion，并携带身份与追踪请求头', async () => {
    const mock = fetchMock().mockResolvedValue(jsonResponse(201, planFixture()));

    const plan = await generatePlan(3, USER_ID);

    expect(plan.id).toBe(PLAN_ID);
    expect(mock).toHaveBeenCalledTimes(1);
    const [url, init] = mock.mock.calls[0] ?? [];
    expect(url).toBe('/api/v1/plans');
    expect(init?.method).toBe('POST');
    expect(init?.cache).toBe('no-store');
    expect(JSON.parse(String(init?.body))).toEqual({ profileVersion: 3 });

    const headers = init?.headers as Record<string, string>;
    expect(headers.Authorization).toBe('Bearer test-access-token');
    expect(headers['X-Request-Id']).toMatch(/^web-plan-[a-z0-9-]+$/);
    expect(headers['Content-Type']).toContain('application/json');
  });

  it('409 PROFILE_CHANGED 映射为稳定错误码并保留 requestId', async () => {
    fetchMock().mockResolvedValue(errorResponse(409, 'PROFILE_CHANGED', '画像已更新', 'req-409'));

    await expect(generatePlan(2, USER_ID)).rejects.toMatchObject({
      name: 'PlanApiError',
      code: 'PROFILE_CHANGED',
      status: 409,
      requestId: 'req-409',
    });
  });

  it('503 PLAN_GENERATION_UNAVAILABLE 映射为 fail-closed 错误', async () => {
    fetchMock().mockResolvedValue(
      errorResponse(503, 'PLAN_GENERATION_UNAVAILABLE', '计划生成暂时不可用'),
    );

    await expect(generatePlan(3, USER_ID)).rejects.toMatchObject({
      name: 'PlanApiError',
      code: 'PLAN_GENERATION_UNAVAILABLE',
      status: 503,
    });
  });
});

describe('fetchCurrentPlan', () => {
  it('GET 当前计划并携带 Authorization / X-Request-Id', async () => {
    const mock = fetchMock().mockResolvedValue(jsonResponse(200, planFixture()));

    await fetchCurrentPlan(USER_ID);

    const [url, init] = mock.mock.calls[0] ?? [];
    expect(url).toBe('/api/v1/plans/current');
    expect(init?.method).toBe('GET');
    expect(init?.body).toBeUndefined();
    expect(init?.cache).toBe('no-store');
    const headers = init?.headers as Record<string, string>;
    expect(headers.Authorization).toBe('Bearer test-access-token');
    expect(headers['X-Request-Id']).toMatch(/^web-plan-/);
  });

  it('404 NOT_FOUND 映射为无当前计划', async () => {
    fetchMock().mockResolvedValue(errorResponse(404, 'NOT_FOUND', '暂无可用训练计划'));

    await expect(fetchCurrentPlan(USER_ID)).rejects.toMatchObject({
      code: 'NOT_FOUND',
      status: 404,
    });
  });

  it('响应体缺失错误码时按 HTTP 状态兜底', async () => {
    fetchMock().mockResolvedValue(jsonResponse(500, {}));

    await expect(fetchCurrentPlan(USER_ID)).rejects.toMatchObject({
      code: 'INTERNAL_ERROR',
      status: 500,
    });
  });
});

describe('fetchPlanById', () => {
  it('GET 指定计划详情（owner 校验由服务端负责）', async () => {
    const mock = fetchMock().mockResolvedValue(jsonResponse(200, planFixture()));

    await fetchPlanById(PLAN_ID, USER_ID);

    const [url, init] = mock.mock.calls[0] ?? [];
    expect(url).toBe(`/api/v1/plans/${PLAN_ID}`);
    expect(init?.method).toBe('GET');
    expect((init?.headers as Record<string, string>).Authorization).toBe(
      'Bearer test-access-token',
    );
  });
});
