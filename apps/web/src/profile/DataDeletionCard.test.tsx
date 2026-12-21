// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { ProfileErasureReceipt } from '../api/profile';
import type * as ProfileApiModule from '../api/profile';
import { ProfileApiError, eraseMyProfile } from '../api/profile';
import { DataDeletionCard, ERASURE_CONFIRM_PHRASE } from './DataDeletionCard';

vi.mock('../api/profile', async () => {
  const actual = await vi.importActual<typeof ProfileApiModule>('../api/profile');
  return {
    ...actual,
    eraseMyProfile: vi.fn(),
  };
});

const eraseMock = vi.mocked(eraseMyProfile);

const USER_ID = '22222222-2222-4222-8222-222222222222';
const RECEIPT_ID = '5f0c1d3e-8b1a-4a54-9a4e-1c2f3d4e5a6b';

function receiptFixture(overrides: Partial<ProfileErasureReceipt> = {}): ProfileErasureReceipt {
  return {
    receiptId: RECEIPT_ID,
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
    ...overrides,
  };
}

beforeEach(() => {
  eraseMock.mockReset();
});

afterEach(() => {
  cleanup();
});

describe('DataDeletionCard 危险区', () => {
  it('必须逐字输入确认文案才能提交，成功后回调删除回执', async () => {
    const onErased = vi.fn();
    eraseMock.mockResolvedValue(receiptFixture());

    render(<DataDeletionCard userId={USER_ID} onErased={onErased} />);

    expect(screen.getByRole('heading', { name: '危险区 · 删除我的健康数据' })).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: '删除我的健康数据' }));

    const dialog = screen.getByRole('dialog');
    expect(dialog).toBeTruthy();
    const confirmButton = screen.getByRole('button', { name: '确认删除' }) as HTMLButtonElement;
    expect(confirmButton.disabled).toBe(true);

    fireEvent.change(screen.getByLabelText('删除确认文案'), { target: { value: '删除' } });
    expect(confirmButton.disabled).toBe(true);

    fireEvent.change(screen.getByLabelText('删除确认文案'), {
      target: { value: ERASURE_CONFIRM_PHRASE },
    });
    expect(confirmButton.disabled).toBe(false);

    fireEvent.click(confirmButton);

    await waitFor(() => expect(eraseMock).toHaveBeenCalledWith(USER_ID));
    await waitFor(() => expect(onErased).toHaveBeenCalledWith(receiptFixture()));
    expect(eraseMock).toHaveBeenCalledTimes(1);
  });

  it('重复删除按幂等回执提示，不再次回调清理', async () => {
    const onErased = vi.fn();
    eraseMock.mockResolvedValue(receiptFixture({ erased: false, alreadyErased: true }));

    render(<DataDeletionCard userId={USER_ID} onErased={onErased} />);

    fireEvent.click(screen.getByRole('button', { name: '删除我的健康数据' }));
    fireEvent.change(screen.getByLabelText('删除确认文案'), {
      target: { value: ERASURE_CONFIRM_PHRASE },
    });
    fireEvent.click(screen.getByRole('button', { name: '确认删除' }));

    expect(
      await screen.findByText('此前已删除：本次未再次删除任何数据（幂等回放）'),
    ).toBeTruthy();
    expect(screen.getByText(new RegExp(`回执 ID：${RECEIPT_ID}`))).toBeTruthy();
    expect(onErased).not.toHaveBeenCalled();
  });

  it('删除失败保留弹层、提示数据未删除并提供重试', async () => {
    const onErased = vi.fn();
    eraseMock
      .mockRejectedValueOnce(new ProfileApiError('INTERNAL_ERROR', '服务暂时不可用', { status: 500 }))
      .mockResolvedValueOnce(receiptFixture());

    render(<DataDeletionCard userId={USER_ID} onErased={onErased} />);

    fireEvent.click(screen.getByRole('button', { name: '删除我的健康数据' }));
    fireEvent.change(screen.getByLabelText('删除确认文案'), {
      target: { value: ERASURE_CONFIRM_PHRASE },
    });
    fireEvent.click(screen.getByRole('button', { name: '确认删除' }));

    expect(await screen.findByText(/数据尚未删除，请稍后重试/)).toBeTruthy();
    expect(screen.getByRole('dialog')).toBeTruthy();

    fireEvent.click(screen.getByRole('button', { name: '重试删除' }));

    await waitFor(() => expect(onErased).toHaveBeenCalledWith(receiptFixture()));
    expect(eraseMock).toHaveBeenCalledTimes(2);
  });
});
