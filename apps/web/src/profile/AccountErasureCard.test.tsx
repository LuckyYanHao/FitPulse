// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { AccountErasureReceipt } from '../api/auth';
import type * as AuthApiModule from '../api/auth';
import { AuthApiError, eraseMyAccount } from '../api/auth';
import { AuthProvider, useAuth } from '../auth/AuthProvider';
import { resetAuthRedirectGuard } from '../auth/navigation';
import { ACCOUNT_ERASURE_CONFIRM_PHRASE, AccountErasureCard } from './AccountErasureCard';

vi.mock('../api/auth', async () => {
  const actual = await vi.importActual<typeof AuthApiModule>('../api/auth');
  return {
    ...actual,
    eraseMyAccount: vi.fn(),
  };
});

const eraseMock = vi.mocked(eraseMyAccount);

const ACCESS_KEY = 'fitpulse:auth:access-token';
const REFRESH_KEY = 'fitpulse:auth:refresh-token';
const USER_KEY = 'fitpulse:auth:user';
const USER_ID = '22222222-2222-4222-8222-222222222222';
const RECEIPT_ID = '7a2b3c4d-5e6f-4a7b-8c9d-0e1f2a3b4c5d';

function receiptFixture(overrides: Partial<AccountErasureReceipt> = {}): AccountErasureReceipt {
  return {
    receiptId: RECEIPT_ID,
    userId: USER_ID,
    profileId: '6f1f0f4e-2d6a-4c0f-9a5e-1a2b3c4d5e6f',
    erased: true,
    alreadyErased: false,
    requestedAt: '2026-12-22T08:00:00.000Z',
    completedAt: '2026-12-22T08:00:00.180Z',
    scope: ['users', 'refresh_tokens', 'profile', 'plans', 'workout_sessions'],
    deleted: {
      users: 1,
      profiles: 1,
      plans: 2,
      workoutSessions: 9,
      workoutSetLogs: 72,
      workoutSafetyEvents: 1,
      refreshTokens: 2,
    },
    ...overrides,
  };
}

function installSession(): void {
  window.localStorage.setItem(ACCESS_KEY, 'access-1');
  window.localStorage.setItem(REFRESH_KEY, 'refresh-1');
  window.localStorage.setItem(
    USER_KEY,
    JSON.stringify({ id: USER_ID, email: 'runner@example.com' }),
  );
}

async function confirmErasure(): Promise<void> {
  fireEvent.click(screen.getByRole('button', { name: '注销账号' }));
  fireEvent.click(screen.getByRole('checkbox', { name: /我已知晓/ }));
  fireEvent.change(screen.getByLabelText('注销确认文案'), {
    target: { value: ACCOUNT_ERASURE_CONFIRM_PHRASE },
  });
  fireEvent.click(screen.getByRole('button', { name: '确认注销' }));
}

beforeEach(() => {
  eraseMock.mockReset();
  window.localStorage.clear();
  window.location.hash = '';
  resetAuthRedirectGuard();
});

afterEach(() => {
  cleanup();
  window.localStorage.clear();
  window.location.hash = '';
  resetAuthRedirectGuard();
});

describe('AccountErasureCard 账号注销危险区', () => {
  it('必须勾选不可恢复并逐字输入确认文案才能提交，成功后清理令牌并跳登录页', async () => {
    installSession();
    eraseMock.mockResolvedValue(receiptFixture());

    render(<AccountErasureCard />);

    expect(screen.getByRole('heading', { name: '危险区 · 注销账号' })).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: '注销账号' }));

    expect(screen.getByRole('dialog')).toBeTruthy();
    const confirmButton = screen.getByRole('button', { name: '确认注销' }) as HTMLButtonElement;
    expect(confirmButton.disabled).toBe(true);

    // 仅勾选仍不可提交：还需要逐字输入确认文案
    fireEvent.click(screen.getByRole('checkbox', { name: /我已知晓/ }));
    expect(confirmButton.disabled).toBe(true);

    fireEvent.change(screen.getByLabelText('注销确认文案'), { target: { value: '注销' } });
    expect(confirmButton.disabled).toBe(true);

    fireEvent.change(screen.getByLabelText('注销确认文案'), {
      target: { value: ACCOUNT_ERASURE_CONFIRM_PHRASE },
    });
    expect(confirmButton.disabled).toBe(false);

    fireEvent.click(confirmButton);

    await waitFor(() => expect(eraseMock).toHaveBeenCalledTimes(1));
    await waitFor(() => expect(window.location.hash).toBe('#/login'));
    expect(window.localStorage.getItem(ACCESS_KEY)).toBeNull();
    expect(window.localStorage.getItem(REFRESH_KEY)).toBeNull();
    expect(window.localStorage.getItem(USER_KEY)).toBeNull();
  });

  it('alreadyErased=true 的幂等回执同样清理本地登录态并跳登录页', async () => {
    installSession();
    eraseMock.mockResolvedValue(receiptFixture({ erased: false, alreadyErased: true }));

    render(<AccountErasureCard />);
    await confirmErasure();

    await waitFor(() => expect(window.location.hash).toBe('#/login'));
    expect(eraseMock).toHaveBeenCalledTimes(1);
    expect(window.localStorage.getItem(ACCESS_KEY)).toBeNull();
    expect(window.localStorage.getItem(REFRESH_KEY)).toBeNull();
    expect(window.localStorage.getItem(USER_KEY)).toBeNull();
  });

  it('注销成功后 AuthProvider 同步为未登录态', async () => {
    installSession();
    eraseMock.mockResolvedValue(receiptFixture());

    function SessionProbe() {
      const { authenticated } = useAuth();
      return <p>登录态：{authenticated ? '已登录' : '已退出'}</p>;
    }

    render(
      <AuthProvider>
        <SessionProbe />
        <AccountErasureCard />
      </AuthProvider>,
    );

    expect(screen.getByText('登录态：已登录')).toBeTruthy();
    await confirmErasure();

    await waitFor(() => expect(screen.getByText('登录态：已退出')).toBeTruthy());
    expect(window.location.hash).toBe('#/login');
  });

  it('注销失败保留弹层、展示可读错误并提供重试，且不清理本地令牌', async () => {
    installSession();
    eraseMock
      .mockRejectedValueOnce(new AuthApiError('INTERNAL_ERROR', '服务暂时不可用', { status: 500 }))
      .mockResolvedValueOnce(receiptFixture());

    render(<AccountErasureCard />);
    await confirmErasure();

    expect(await screen.findByText(/账号尚未注销/)).toBeTruthy();
    expect(screen.getByRole('dialog')).toBeTruthy();
    expect(window.localStorage.getItem(ACCESS_KEY)).toBe('access-1');
    expect(window.location.hash).toBe('');

    fireEvent.click(screen.getByRole('button', { name: '重试注销' }));

    await waitFor(() => expect(window.location.hash).toBe('#/login'));
    expect(eraseMock).toHaveBeenCalledTimes(2);
    expect(window.localStorage.getItem(ACCESS_KEY)).toBeNull();
  });

  it('401 时提示重新登录，保留本地状态等待用户处理', async () => {
    installSession();
    eraseMock.mockRejectedValue(
      new AuthApiError('UNAUTHENTICATED', '登录状态已失效', { status: 401 }),
    );

    render(<AccountErasureCard />);
    await confirmErasure();

    expect(await screen.findByText(/身份校验失败（401 UNAUTHENTICATED）/)).toBeTruthy();
    expect(window.localStorage.getItem(ACCESS_KEY)).toBe('access-1');
    expect(window.location.hash).toBe('');
  });
});
