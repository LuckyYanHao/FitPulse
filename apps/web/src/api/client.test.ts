// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { resetAuthRedirectGuard } from '../auth/navigation';
import { ApiRequestError, apiRequest } from './client';

const ACCESS_KEY = 'fitpulse:auth:access-token';
const REFRESH_KEY = 'fitpulse:auth:refresh-token';

function jsonResponse(status: number, body: unknown): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json' },
  });
}

function errorResponse(status: number, code: string): Response {
  return jsonResponse(status, { error: { code, message: '服务返回错误' } });
}

function tokenBundle(accessToken: string, refreshToken: string) {
  return {
    tokenType: 'Bearer',
    accessToken,
    accessTokenExpiresAt: '2026-12-21T08:15:00.000Z',
    expiresInSec: 900,
    refreshToken,
    refreshTokenExpiresAt: '2026-12-28T08:00:00.000Z',
  };
}

function installTokens(access = 'access-1', refresh = 'refresh-1'): void {
  window.localStorage.setItem(ACCESS_KEY, access);
  window.localStorage.setItem(REFRESH_KEY, refresh);
}

function headersOf(init: RequestInit | undefined): Record<string, string> {
  return (init?.headers ?? {}) as Record<string, string>;
}

beforeEach(() => {
  window.localStorage.clear();
  window.location.hash = '';
  resetAuthRedirectGuard();
});

afterEach(() => {
  vi.unstubAllGlobals();
  window.localStorage.clear();
  window.location.hash = '';
  resetAuthRedirectGuard();
});

describe('apiRequest 登录态', () => {
  it('统一附带 Authorization，401 时单飞刷新并续传一次', async () => {
    installTokens();
    const mock = vi.fn<typeof fetch>();
    vi.stubGlobal('fetch', mock);
    mock.mockImplementation(async (input, init) => {
      const url = String(input);
      if (url === '/api/v1/auth/refresh') {
        return jsonResponse(200, tokenBundle('access-2', 'refresh-2'));
      }
      if (headersOf(init).Authorization === 'Bearer access-1') {
        return errorResponse(401, 'UNAUTHENTICATED');
      }
      return jsonResponse(200, { ok: true });
    });

    const result = await apiRequest<{ ok: boolean }>('/api/v1/profiles/me');

    expect(result.ok).toBe(true);
    expect(mock).toHaveBeenCalledTimes(3);
    expect(headersOf(mock.mock.calls[0]?.[1]).Authorization).toBe('Bearer access-1');
    // 未显式开启 dev 身份时不再发送 X-User-Id
    expect(headersOf(mock.mock.calls[0]?.[1])['X-User-Id']).toBeUndefined();
    expect(mock.mock.calls[1]?.[0]).toBe('/api/v1/auth/refresh');
    expect(JSON.parse(String(mock.mock.calls[1]?.[1]?.body))).toEqual({
      refreshToken: 'refresh-1',
    });
    expect(headersOf(mock.mock.calls[2]?.[1]).Authorization).toBe('Bearer access-2');
    expect(window.localStorage.getItem(ACCESS_KEY)).toBe('access-2');
    expect(window.localStorage.getItem(REFRESH_KEY)).toBe('refresh-2');
  });

  it('并发 401 只发一次 refresh，其余请求共享结果后续传', async () => {
    installTokens();
    let refreshCalls = 0;
    const mock = vi.fn<typeof fetch>();
    vi.stubGlobal('fetch', mock);
    mock.mockImplementation(async (input, init) => {
      const url = String(input);
      if (url === '/api/v1/auth/refresh') {
        refreshCalls += 1;
        await new Promise((resolve) => setTimeout(resolve, 5));
        return jsonResponse(200, tokenBundle('access-2', 'refresh-2'));
      }
      if (headersOf(init).Authorization === 'Bearer access-1') {
        return errorResponse(401, 'UNAUTHENTICATED');
      }
      return jsonResponse(200, { url });
    });

    const [profile, plan] = await Promise.all([
      apiRequest<{ url: string }>('/api/v1/profiles/me'),
      apiRequest<{ url: string }>('/api/v1/plans/current'),
    ]);

    expect(refreshCalls).toBe(1);
    expect(profile.url).toBe('/api/v1/profiles/me');
    expect(plan.url).toBe('/api/v1/plans/current');
    expect(mock).toHaveBeenCalledTimes(5);
  });

  it('刷新失败清空令牌并跳登录页，携带当前站内路径', async () => {
    window.location.hash = '#/profile';
    installTokens();
    const mock = vi.fn<typeof fetch>();
    vi.stubGlobal('fetch', mock);
    mock.mockImplementation(async (input) => {
      if (String(input) === '/api/v1/auth/refresh') {
        return errorResponse(401, 'UNAUTHENTICATED');
      }
      return errorResponse(401, 'UNAUTHENTICATED');
    });

    const error = await apiRequest('/api/v1/profiles/me').catch((caught: unknown) => caught);

    expect(error).toBeInstanceOf(ApiRequestError);
    expect((error as ApiRequestError).code).toBe('UNAUTHENTICATED');
    expect(window.localStorage.getItem(ACCESS_KEY)).toBeNull();
    expect(window.localStorage.getItem(REFRESH_KEY)).toBeNull();
    expect(window.location.hash).toBe('#/login?redirect=%2Fprofile');
    expect(mock).toHaveBeenCalledTimes(2);
  });

  it('登录/注册等 auth 请求的 401 不触发刷新', async () => {
    installTokens();
    const mock = vi.fn<typeof fetch>();
    vi.stubGlobal('fetch', mock);
    mock.mockResolvedValue(errorResponse(401, 'INVALID_CREDENTIALS'));

    const error = await apiRequest('/api/v1/auth/login', {
      method: 'POST',
      body: { email: 'user@example.com', password: 'not-a-real-password' },
      withAuth: false,
    }).catch((caught: unknown) => caught);

    expect((error as ApiRequestError).code).toBe('INVALID_CREDENTIALS');
    expect(mock).toHaveBeenCalledTimes(1);
    expect(window.localStorage.getItem(ACCESS_KEY)).toBe('access-1');
  });
});
