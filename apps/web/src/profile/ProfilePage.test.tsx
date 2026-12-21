// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { ProfileErasureReceipt, ProfileView } from '../api/profile';
import type * as ProfileApiModule from '../api/profile';
import { ProfileApiError, eraseMyProfile, fetchMyProfile, updateProfile } from '../api/profile';
import { ERASURE_CONFIRM_PHRASE } from './DataDeletionCard';
import { ProfilePage } from './ProfilePage';

vi.mock('../api/profile', async () => {
  const actual = await vi.importActual<typeof ProfileApiModule>('../api/profile');
  return {
    ...actual,
    fetchMyProfile: vi.fn(),
    createProfile: vi.fn(),
    updateProfile: vi.fn(),
    eraseMyProfile: vi.fn(),
  };
});

const fetchMyProfileMock = vi.mocked(fetchMyProfile);
const updateProfileMock = vi.mocked(updateProfile);
const eraseMyProfileMock = vi.mocked(eraseMyProfile);

const maskedProfile: ProfileView = {
  id: '6f1f0f4e-2d6a-4c0f-9a5e-1a2b3c4d5e6f',
  userId: '22222222-2222-4222-8222-222222222222',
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
    conditions: { present: true, count: 1 },
    medications: { present: false, count: 0 },
    injuries: { present: false, count: 0 },
    vitals: { present: false },
    reproductive: { present: false },
    eatingBehavior: { present: false },
    cardiovascularSymptoms: { present: true, count: 1 },
    doctorRestriction: { present: true },
    surgeryRecencyWeeks: { present: false },
  },
  specialCategories: { present: false },
  riskFlags: [
    {
      code: 'RISK_CARDIOVASCULAR_HISTORY',
      severity: 'high',
      message: '已记录心血管相关健康标记；在开始或加强训练前，请由专业人员评估许可。',
      requiresMedicalClearance: true,
      requiresGuardianConsent: false,
      sourceFields: ['health.conditions'],
    },
  ],
  consent: {
    dataProcessingVersion: 'v1',
    sensitiveProcessingVersion: 'v1',
    guardianConsentVersion: null,
    updatedAt: '2026-12-18T08:00:00.000Z',
  },
  version: 3,
  createdAt: '2026-12-18T08:00:00.000Z',
  updatedAt: '2026-12-18T08:00:00.000Z',
  disclaimer: '本画像仅用于训练计划生成与安全提示，不构成医疗诊断或治疗建议。',
};

const revealedProfile: ProfileView = {
  ...maskedProfile,
  health: {
    conditions: [{ code: 'hypertension', status: 'active', sinceYear: 2021, note: null }],
    medications: [],
    injuries: [],
    vitals: { systolicBp: null, diastolicBp: null, fastingGlucoseMmol: null },
    reproductive: { pregnancyStatus: null },
    eatingBehavior: { selfReportedDisorder: null },
    cardiovascularSymptoms: ['chest_pain'],
    doctorRestriction: { restricted: true, note: '避免高强度间歇' },
    surgeryRecencyWeeks: 24,
  },
};

beforeEach(() => {
  window.scrollTo = vi.fn() as unknown as typeof window.scrollTo;
  window.localStorage.clear();
  window.sessionStorage.clear();
  window.location.hash = '';
  fetchMyProfileMock.mockReset();
  updateProfileMock.mockReset();
  eraseMyProfileMock.mockReset();
});

afterEach(() => {
  cleanup();
});

describe('ProfilePage 页面态', () => {
  it('未建档（404）时进入三步建档', async () => {
    fetchMyProfileMock.mockRejectedValue(
      new ProfileApiError('PROFILE_NOT_FOUND', '未找到可访问的健康画像', { status: 404 }),
    );

    render(<ProfilePage />);

    expect(await screen.findByRole('heading', { name: '开始建档' })).toBeTruthy();
    expect(screen.getByRole('heading', { name: '开始前，请完成必要同意' })).toBeTruthy();
  });

  it('401 时展示身份校验失败与重试入口', async () => {
    fetchMyProfileMock.mockRejectedValue(
      new ProfileApiError('UNAUTHENTICATED', '缺少有效的身份信息', { status: 401 }),
    );

    render(<ProfilePage />);

    expect(await screen.findByText(/身份校验失败（401 UNAUTHENTICATED）/)).toBeTruthy();
    expect(screen.getByRole('button', { name: '重试' })).toBeTruthy();
  });

  it('已建档时展示摘要，并可进入复用表单的编辑态', async () => {
    fetchMyProfileMock.mockImplementation(async (_userId, options) =>
      options?.includeSensitive ? revealedProfile : maskedProfile,
    );

    render(<ProfilePage />);

    expect(await screen.findByRole('button', { name: '编辑画像' })).toBeTruthy();
    expect(screen.getByText(/已记录心血管相关健康标记/)).toBeTruthy();
    expect(screen.getByRole('link', { name: '训练计划' }).getAttribute('href')).toBe('#/plan');

    fireEvent.click(screen.getByRole('button', { name: '编辑画像' }));

    expect(await screen.findByRole('heading', { name: '基础信息' })).toBeTruthy();
    expect((screen.getByLabelText(/身高/) as HTMLInputElement).value).toBe('168');
    expect(fetchMyProfileMock).toHaveBeenLastCalledWith(expect.any(String), {
      includeSensitive: true,
    });
  });

  it('保存冲突（409 VERSION_CONFLICT）提示最新版本并可重新加载', async () => {
    fetchMyProfileMock.mockImplementation(async (_userId, options) =>
      options?.includeSensitive ? revealedProfile : maskedProfile,
    );
    updateProfileMock.mockRejectedValue(
      new ProfileApiError('VERSION_CONFLICT', '画像已被其他端更新，请重新读取后再提交', {
        status: 409,
        details: [{ field: 'version', message: '版本不一致', currentVersion: 5 }],
      }),
    );

    render(<ProfilePage />);
    fireEvent.click(await screen.findByRole('button', { name: '编辑画像' }));
    await screen.findByRole('heading', { name: '基础信息' });

    fireEvent.click(screen.getByRole('button', { name: '下一步' }));
    fireEvent.click(screen.getByRole('button', { name: '下一步' }));
    fireEvent.click(screen.getByRole('button', { name: '保存修改' }));

    expect(await screen.findByText(/409 VERSION_CONFLICT/)).toBeTruthy();
    expect(screen.getByText(/服务端当前版本为 v5/)).toBeTruthy();
    expect(screen.getByRole('button', { name: '重新加载最新画像' })).toBeTruthy();
  });
});

describe('ProfilePage 删除健康数据', () => {
  it('危险区二次确认后调用删除接口，清理本地状态并回首页', async () => {
    fetchMyProfileMock.mockResolvedValue(maskedProfile);
    window.sessionStorage.setItem('fitpulse.track.session.v1', 'session-to-clear');
    const receipt: ProfileErasureReceipt = {
      receiptId: '5f0c1d3e-8b1a-4a54-9a4e-1c2f3d4e5a6b',
      profileId: maskedProfile.id,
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
    eraseMyProfileMock.mockResolvedValue(receipt);

    render(<ProfilePage />);
    expect(await screen.findByRole('button', { name: '编辑画像' })).toBeTruthy();

    fireEvent.click(screen.getByRole('button', { name: '删除我的健康数据' }));
    fireEvent.change(screen.getByLabelText('删除确认文案'), {
      target: { value: ERASURE_CONFIRM_PHRASE },
    });
    fireEvent.click(screen.getByRole('button', { name: '确认删除' }));

    await waitFor(() => expect(window.location.hash).toBe('#/health'));
    expect(eraseMyProfileMock).toHaveBeenCalledWith(expect.any(String));
    expect(window.localStorage.getItem('fitpulse.web.devUserId')).toBeNull();
    expect(window.sessionStorage.getItem('fitpulse.track.session.v1')).toBeNull();
    expect(window.sessionStorage.getItem('fitpulse.web.flash.v1')).toContain(
      '5f0c1d3e-8b1a-4a54-9a4e-1c2f3d4e5a6b',
    );
  });
});
