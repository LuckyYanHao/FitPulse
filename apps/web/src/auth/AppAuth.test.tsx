// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import App from '../App';
import { AuthProvider } from './AuthProvider';
import { resetAuthRedirectGuard } from './navigation';

const ACCESS_KEY = 'fitpulse:auth:access-token';
const REFRESH_KEY = 'fitpulse:auth:refresh-token';
const USER_KEY = 'fitpulse:auth:user';
const EMAIL = 'runner@example.com';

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

function sessionResponse(): Response {
  return jsonResponse(200, {
    user: {
      id: '22222222-2222-4222-8222-222222222222',
      email: EMAIL,
      status: 'active',
      createdAt: '2026-12-21T08:00:00.000Z',
      updatedAt: '2026-12-21T08:00:00.000Z',
    },
    tokens: tokenBundle('access-token', 'refresh-token'),
  });
}

function installSession(): void {
  window.localStorage.setItem(ACCESS_KEY, 'access-1');
  window.localStorage.setItem(REFRESH_KEY, 'refresh-1');
  window.localStorage.setItem(
    USER_KEY,
    JSON.stringify({ id: '22222222-2222-4222-8222-222222222222', email: EMAIL }),
  );
}

function renderApp() {
  return render(
    <AuthProvider>
      <App />
    </AuthProvider>,
  );
}

beforeEach(() => {
  window.localStorage.clear();
  window.location.hash = '';
  resetAuthRedirectGuard();
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  window.localStorage.clear();
  window.location.hash = '';
  resetAuthRedirectGuard();
});

describe('Web 登录守卫与会话', () => {
  it('未登录访问计划页跳登录并携带 redirect，登录后回跳', async () => {
    window.location.hash = '#/plan';
    const mock = vi.fn<typeof fetch>(async (input) => {
      const url = String(input);
      if (url === '/api/v1/auth/login') {
        return sessionResponse();
      }
      if (url === '/api/v1/plans/current') {
        return errorResponse(404, 'NOT_FOUND');
      }
      if (url === '/api/v1/profiles/me') {
        return errorResponse(404, 'PROFILE_NOT_FOUND');
      }
      return errorResponse(500, 'INTERNAL_ERROR');
    });
    vi.stubGlobal('fetch', mock);

    renderApp();

    expect(await screen.findByRole('heading', { name: '登录账号' })).toBeTruthy();
    expect(window.location.hash).toBe('#/login?redirect=%2Fplan');

    fireEvent.change(screen.getByLabelText('邮箱'), { target: { value: EMAIL } });
    fireEvent.change(screen.getByLabelText('密码'), { target: { value: 'Fitpulse!2026' } });
    fireEvent.click(screen.getByRole('button', { name: '登录' }));

    await waitFor(() => expect(window.location.hash).toBe('#/plan'));
    expect(await screen.findByRole('heading', { name: '训练计划' })).toBeTruthy();
    expect(window.localStorage.getItem(ACCESS_KEY)).toBe('access-token');
  });

  it('401 刷新成功后组件继续渲染，不跳登录', async () => {
    window.location.hash = '#/profile';
    installSession();
    const mock = vi.fn<typeof fetch>(async (input, init) => {
      const url = String(input);
      if (url === '/api/v1/auth/refresh') {
        return jsonResponse(200, tokenBundle('access-2', 'refresh-2'));
      }
      if (url === '/api/v1/profiles/me') {
        const authorization = (init?.headers as Record<string, string>).Authorization;
        if (authorization === 'Bearer access-1') {
          return errorResponse(401, 'UNAUTHENTICATED');
        }
        return errorResponse(404, 'PROFILE_NOT_FOUND');
      }
      return errorResponse(500, 'INTERNAL_ERROR');
    });
    vi.stubGlobal('fetch', mock);

    renderApp();

    expect(await screen.findByRole('heading', { name: '开始建档' })).toBeTruthy();
    expect(window.location.hash).toBe('#/profile');
    expect(window.localStorage.getItem(ACCESS_KEY)).toBe('access-2');
    expect(mock).toHaveBeenCalledTimes(3);
  });

  it('刷新失败清空令牌并跳登录页', async () => {
    window.location.hash = '#/profile';
    installSession();
    vi.stubGlobal(
      'fetch',
      vi.fn<typeof fetch>().mockResolvedValue(errorResponse(401, 'UNAUTHENTICATED')),
    );

    renderApp();

    expect(await screen.findByRole('heading', { name: '登录账号' })).toBeTruthy();
    expect(window.location.hash).toBe('#/login?redirect=%2Fprofile');
    expect(window.localStorage.getItem(ACCESS_KEY)).toBeNull();
    expect(window.localStorage.getItem(REFRESH_KEY)).toBeNull();
  });

  it('顶部展示账号邮箱，退出调用 /auth/logout 后清理令牌并回登录页', async () => {
    window.location.hash = '#/health';
    installSession();
    const mock = vi.fn<typeof fetch>(async (input) => {
      const url = String(input);
      if (url === '/api/v1/auth/logout') {
        return new Response(null, { status: 204 });
      }
      if (url === '/api/v1/health') {
        return jsonResponse(200, {
          status: 'ok',
          service: 'fitpulse-api',
          version: '0.1.0',
          environment: 'test',
          timestamp: '2026-12-21T08:00:00.000Z',
          uptimeSeconds: 120,
        });
      }
      if (url === '/api/v1/health/ready') {
        return jsonResponse(200, {
          status: 'ok',
          service: 'fitpulse-api',
          version: '0.1.0',
          environment: 'test',
          timestamp: '2026-12-21T08:00:00.000Z',
          uptimeSeconds: 120,
          checks: { postgres: { status: 'up', latencyMs: 3 } },
        });
      }
      return errorResponse(500, 'INTERNAL_ERROR');
    });
    vi.stubGlobal('fetch', mock);

    renderApp();

    expect(await screen.findByText(EMAIL)).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: '退出' }));

    await waitFor(() => expect(window.location.hash).toBe('#/login'));
    expect(mock.mock.calls.some(([url]) => String(url) === '/api/v1/auth/logout')).toBe(true);
    expect(window.localStorage.getItem(ACCESS_KEY)).toBeNull();
    expect(window.localStorage.getItem(REFRESH_KEY)).toBeNull();
    expect(window.localStorage.getItem(USER_KEY)).toBeNull();
    expect(await screen.findByRole('heading', { name: '登录账号' })).toBeTruthy();
  });
});
