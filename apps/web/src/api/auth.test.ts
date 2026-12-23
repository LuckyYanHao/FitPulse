// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { AuthApiError, eraseMyAccount, type AccountErasureReceipt } from './auth';

const ACCESS_KEY = 'fitpulse:auth:access-token';
const REFRESH_KEY = 'fitpulse:auth:refresh-token';

const RECEIPT: AccountErasureReceipt = {
  receiptId: '7a2b3c4d-5e6f-4a7b-8c9d-0e1f2a3b4c5d',
  userId: '22222222-2222-4222-8222-222222222222',
  profileId: null,
  erased: true,
  alreadyErased: false,
  requestedAt: '2026-12-22T08:00:00.000Z',
  completedAt: '2026-12-22T08:00:00.180Z',
  scope: ['users', 'refresh_tokens'],
  deleted: {
    users: 1,
    profiles: 0,
    plans: 0,
    workoutSessions: 0,
    workoutSetLogs: 0,
    workoutSafetyEvents: 0,
    refreshTokens: 1,
  },
};

function jsonResponse(status: number, body: unknown): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json' },
  });
}

beforeEach(() => {
  window.localStorage.setItem(ACCESS_KEY, 'access-1');
  window.localStorage.setItem(REFRESH_KEY, 'refresh-1');
});

afterEach(() => {
  vi.unstubAllGlobals();
  window.localStorage.clear();
});

describe('eraseMyAccount 账号注销接口', () => {
  it('以 DELETE 调用 /api/v1/auth/me 并附带 Bearer 令牌', async () => {
    const mock = vi.fn<typeof fetch>().mockResolvedValue(jsonResponse(200, RECEIPT));
    vi.stubGlobal('fetch', mock);

    const receipt = await eraseMyAccount();

    expect(receipt).toEqual(RECEIPT);
    expect(mock).toHaveBeenCalledTimes(1);
    const [url, init] = mock.mock.calls[0] ?? [];
    expect(url).toBe('/api/v1/auth/me');
    expect(init?.method).toBe('DELETE');
    expect((init?.headers as Record<string, string>).Authorization).toBe('Bearer access-1');
  });

  it('401 映射为 AuthApiError，交由页面提示重新登录', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn<typeof fetch>().mockImplementation(async () =>
        jsonResponse(401, {
          error: { code: 'UNAUTHENTICATED', message: '登录状态已失效' },
        }),
      ),
    );

    const caught = await eraseMyAccount().catch((error: unknown) => error);

    expect(caught).toBeInstanceOf(AuthApiError);
    expect(caught).toMatchObject({ code: 'UNAUTHENTICATED', status: 401 });
  });
});
