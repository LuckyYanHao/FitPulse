// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { AuthProvider } from './AuthProvider';
import { LoginPage } from './LoginPage';
import { resetAuthRedirectGuard } from './navigation';

const ACCESS_KEY = 'fitpulse:auth:access-token';
const REFRESH_KEY = 'fitpulse:auth:refresh-token';
const USER_KEY = 'fitpulse:auth:user';

function sessionResponse() {
  return new Response(
    JSON.stringify({
      user: {
        id: '22222222-2222-4222-8222-222222222222',
        email: 'runner@example.com',
        status: 'active',
        createdAt: '2026-12-21T08:00:00.000Z',
        updatedAt: '2026-12-21T08:00:00.000Z',
      },
      tokens: {
        tokenType: 'Bearer',
        accessToken: 'access-token',
        accessTokenExpiresAt: '2026-12-21T08:15:00.000Z',
        expiresInSec: 900,
        refreshToken: 'refresh-token',
        refreshTokenExpiresAt: '2026-12-28T08:00:00.000Z',
      },
    }),
    { status: 200, headers: { 'Content-Type': 'application/json' } },
  );
}

function errorResponse(
  status: number,
  code: string,
  message: string,
  details?: Array<Record<string, unknown>>,
): Response {
  return new Response(JSON.stringify({ error: { code, message, details } }), {
    status,
    headers: { 'Content-Type': 'application/json' },
  });
}

function renderLogin() {
  return render(
    <AuthProvider>
      <LoginPage />
    </AuthProvider>,
  );
}

function fillLogin(email = 'runner@example.com', password = 'Fitpulse!2026') {
  fireEvent.change(screen.getByLabelText('邮箱'), { target: { value: email } });
  fireEvent.change(screen.getByLabelText('密码'), { target: { value: password } });
}

beforeEach(() => {
  window.localStorage.clear();
  window.location.hash = '#/login?redirect=%2Fprofile';
  resetAuthRedirectGuard();
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  window.localStorage.clear();
  window.location.hash = '';
  resetAuthRedirectGuard();
});

describe('登录 / 注册页', () => {
  it('登录成功后保存令牌并回跳守卫记录的站内路径', async () => {
    const mock = vi.fn<typeof fetch>().mockResolvedValue(sessionResponse());
    vi.stubGlobal('fetch', mock);

    renderLogin();
    fillLogin();
    fireEvent.click(screen.getByRole('button', { name: '登录' }));

    await waitFor(() => expect(window.location.hash).toBe('#/profile'));
    expect(mock).toHaveBeenCalledTimes(1);
    expect(mock.mock.calls[0]?.[0]).toBe('/api/v1/auth/login');
    expect(JSON.parse(String(mock.mock.calls[0]?.[1]?.body))).toEqual({
      email: 'runner@example.com',
      password: 'Fitpulse!2026',
    });
    expect(window.localStorage.getItem(ACCESS_KEY)).toBe('access-token');
    expect(window.localStorage.getItem(REFRESH_KEY)).toBe('refresh-token');
    expect(JSON.parse(window.localStorage.getItem(USER_KEY) ?? '{}')).toMatchObject({
      email: 'runner@example.com',
    });
  });

  it('拒绝站外 redirect，登录后只回跳站内默认页', async () => {
    window.location.hash = '#/login?redirect=%2F%2Fevil.example%2Fprofile';
    vi.stubGlobal('fetch', vi.fn<typeof fetch>().mockResolvedValue(sessionResponse()));

    renderLogin();
    fillLogin();
    fireEvent.click(screen.getByRole('button', { name: '登录' }));

    await waitFor(() => expect(window.location.hash).toBe('#/health'));
  });

  it('注册要求确认密码一致，不通过时不会发起请求', async () => {
    const mock = vi.fn<typeof fetch>();
    vi.stubGlobal('fetch', mock);

    renderLogin();
    fireEvent.click(screen.getByRole('tab', { name: '注册' }));
    fillLogin();
    fireEvent.change(screen.getByLabelText('确认密码'), { target: { value: 'mismatch-1234' } });
    fireEvent.click(screen.getByRole('button', { name: '注册并登录' }));

    expect(await screen.findByText('两次输入的密码不一致')).toBeTruthy();
    expect(mock).not.toHaveBeenCalled();
  });

  it('400 校验按 details[].field 定位到邮箱与密码输入框', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn<typeof fetch>().mockResolvedValue(
        errorResponse(400, 'VALIDATION_ERROR', '请求参数校验失败', [
          { field: 'body.email', message: '邮箱格式不正确' },
          { field: 'body.password', message: '密码至少需要 10 位' },
        ]),
      ),
    );

    renderLogin();
    fillLogin('bad-email', '123');
    fireEvent.click(screen.getByRole('button', { name: '登录' }));

    expect(await screen.findByText('邮箱格式不正确')).toBeTruthy();
    expect(screen.getByText('密码至少需要 10 位')).toBeTruthy();
    expect(screen.getByLabelText('邮箱').getAttribute('aria-invalid')).toBe('true');
    expect(screen.getByLabelText('密码').getAttribute('aria-invalid')).toBe('true');
  });

  it('401 提示邮箱或密码不正确', async () => {
    vi.stubGlobal(
      'fetch',
      vi
        .fn<typeof fetch>()
        .mockResolvedValue(errorResponse(401, 'INVALID_CREDENTIALS', '邮箱或密码不正确')),
    );

    renderLogin();
    fillLogin();
    fireEvent.click(screen.getByRole('button', { name: '登录' }));

    expect(await screen.findByRole('alert')).toHaveProperty('textContent', '邮箱或密码不正确');
    expect(window.location.hash).toBe('#/login?redirect=%2Fprofile');
  });

  it('409 提示邮箱已注册', async () => {
    vi.stubGlobal(
      'fetch',
      vi
        .fn<typeof fetch>()
        .mockResolvedValue(
          errorResponse(409, 'EMAIL_ALREADY_REGISTERED', '该邮箱已注册，请直接登录或使用其他邮箱'),
        ),
    );

    renderLogin();
    fireEvent.click(screen.getByRole('tab', { name: '注册' }));
    fillLogin();
    fireEvent.change(screen.getByLabelText('确认密码'), {
      target: { value: 'Fitpulse!2026' },
    });
    fireEvent.click(screen.getByRole('button', { name: '注册并登录' }));

    expect(await screen.findByText('该邮箱已注册，请直接登录或使用其他邮箱')).toBeTruthy();
  });

  it('429 提示剩余等待秒数', async () => {
    vi.stubGlobal(
      'fetch',
      vi
        .fn<typeof fetch>()
        .mockResolvedValue(
          errorResponse(429, 'RATE_LIMITED', '尝试过于频繁，请稍后再试', [
            { field: 'retryAfterSec', message: '距离可再次尝试的剩余秒数', retryAfterSec: 42 },
          ]),
        ),
    );

    renderLogin();
    fillLogin();
    fireEvent.click(screen.getByRole('button', { name: '登录' }));

    const alert = await screen.findByRole('alert');
    expect(alert.textContent).toContain('尝试过于频繁');
    expect(alert.textContent).toContain('42');
  });
});
