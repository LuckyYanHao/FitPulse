// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { GeneratedPlan, PlanBlock, PlanSession } from '../api/plan';
import type * as PlanApiModule from '../api/plan';
import { PlanApiError, fetchCurrentPlan, fetchPlanById, generatePlan } from '../api/plan';
import type { ProfileView } from '../api/profile';
import type * as ProfileApiModule from '../api/profile';
import { ProfileApiError, fetchMyProfile } from '../api/profile';
import { PlanPage } from './PlanPage';

vi.mock('../api/plan', async () => {
  const actual = await vi.importActual<typeof PlanApiModule>('../api/plan');
  return {
    ...actual,
    generatePlan: vi.fn(),
    fetchCurrentPlan: vi.fn(),
    fetchPlanById: vi.fn(),
  };
});

vi.mock('../api/profile', async () => {
  const actual = await vi.importActual<typeof ProfileApiModule>('../api/profile');
  return {
    ...actual,
    fetchMyProfile: vi.fn(),
  };
});

const generatePlanMock = vi.mocked(generatePlan);
const fetchCurrentPlanMock = vi.mocked(fetchCurrentPlan);
const fetchPlanByIdMock = vi.mocked(fetchPlanById);
const fetchMyProfileMock = vi.mocked(fetchMyProfile);

const PLAN_ID = '8a1f0f4e-2d6a-4c0f-9a5e-1a2b3c4d5e6f';
const PROFILE_ID = '6f1f0f4e-2d6a-4c0f-9a5e-1a2b3c4d5e6f';
const USER_ID = '22222222-2222-4222-8222-222222222222';

const profileFixture: ProfileView = {
  id: PROFILE_ID,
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
    sensitiveProcessingVersion: 'v1',
    guardianConsentVersion: null,
    updatedAt: '2026-12-18T08:00:00.000Z',
  },
  version: 3,
  createdAt: '2026-12-18T08:00:00.000Z',
  updatedAt: '2026-12-18T08:00:00.000Z',
  disclaimer: '本画像仅用于训练计划生成与安全提示，不构成医疗诊断或治疗建议。',
};

function buildBlocks(): PlanBlock[] {
  return [
    {
      type: 'warmup',
      durationMinutes: 5,
      items: [{ name: '快走', durationSec: 300 }],
    },
    {
      type: 'main',
      durationMinutes: 30,
      exercises: [
        {
          exerciseId: 'ex_squat_bodyweight',
          name: '自重深蹲',
          pattern: 'squat',
          primaryMuscles: ['quadriceps'],
          equipment: 'bodyweight',
          sets: 3,
          reps: { min: 10, max: 15 },
          intensity: { type: 'rpe', min: 4, max: 5 },
          restSec: 60,
          alternatives: [{ exerciseId: 'ex_chair_squat', name: '椅子辅助深蹲' }],
          contraindicationFlags: [],
        },
      ],
    },
    {
      type: 'cooldown',
      durationMinutes: 5,
      items: [{ name: '小腿拉伸', durationSec: 60 }],
    },
  ];
}

function buildSession(title: string, dayOfWeek: number): PlanSession {
  return {
    dayOfWeek,
    sessionType: 'training',
    title,
    durationMinutes: 45,
    blocks: buildBlocks(),
  };
}

function planFixture(overrides: Partial<GeneratedPlan> = {}): GeneratedPlan {
  return {
    id: PLAN_ID,
    profileId: PROFILE_ID,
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
    weeks: [
      {
        weekIndex: 1,
        phase: 'adaptation',
        targetRpe: 5,
        volumeFactor: 0.75,
        sessions: [buildSession('全身力量 A', 1)],
      },
      {
        weekIndex: 2,
        phase: 'accumulation',
        targetRpe: 6,
        volumeFactor: 1,
        sessions: [buildSession('全身力量 B', 2)],
      },
      {
        weekIndex: 3,
        phase: 'accumulation',
        targetRpe: 6,
        volumeFactor: 1.1,
        sessions: [buildSession('全身力量 C', 3)],
      },
      {
        weekIndex: 4,
        phase: 'deload',
        targetRpe: 4,
        volumeFactor: 0.5,
        sessions: [buildSession('恢复周活动', 5)],
      },
    ],
    explanations: [
      {
        code: 'RISK_FREQUENCY_REDUCED',
        text: '按每周 3 次、每次 45 分钟安排，优先保留热身与冷身。',
        source: 'profile',
      },
      {
        code: 'STANDARD_SAFETY_TEMPLATE',
        text: '个性化生成暂不可用，已使用标准安全模板。',
        source: 'fallback',
      },
    ],
    disclaimer:
      '本计划基于你填写的健康信息生成，仅供健身参考，不构成医疗诊断、治疗建议或用药指导。如有疾病、伤病或不适，请咨询专业医生。',
    executable: true,
    version: 1,
    createdAt: '2026-12-18T08:00:00.000Z',
    updatedAt: '2026-12-18T08:00:00.000Z',
    ...overrides,
  };
}

beforeEach(() => {
  window.localStorage.clear();
  generatePlanMock.mockReset();
  fetchCurrentPlanMock.mockReset();
  fetchPlanByIdMock.mockReset();
  fetchMyProfileMock.mockReset();
});

afterEach(() => {
  cleanup();
});

describe('PlanPage 计划入口与空态', () => {
  it('无当前计划时读取画像版本，点击生成后展示周期、处方、依据与免责声明', async () => {
    fetchCurrentPlanMock.mockRejectedValue(
      new PlanApiError('NOT_FOUND', '暂无可用训练计划', { status: 404 }),
    );
    fetchMyProfileMock.mockResolvedValue(profileFixture);
    generatePlanMock.mockResolvedValue(planFixture());

    render(<PlanPage />);

    expect(await screen.findByRole('heading', { name: '还没有训练计划' })).toBeTruthy();
    expect(screen.getByText(/健康画像 v3/)).toBeTruthy();
    expect(screen.getByText(/减脂 · 8 周/)).toBeTruthy();

    fireEvent.click(screen.getByRole('button', { name: '生成训练计划' }));

    expect(await screen.findByRole('heading', { name: '减脂训练计划' })).toBeTruthy();
    expect(generatePlanMock).toHaveBeenCalledWith(3, expect.any(String));

    expect(screen.getByLabelText('计划周期 4 周')).toBeTruthy();
    expect(screen.getAllByText('rules-v1').length).toBeGreaterThan(0);
    expect(screen.getByText('全身力量 A')).toBeTruthy();
    expect(screen.getByText('3 组')).toBeTruthy();
    expect(screen.getByText('10–15 次')).toBeTruthy();
    expect(screen.getByText('RPE 4–5')).toBeTruthy();
    expect(screen.getByText('60 秒')).toBeTruthy();
    expect(screen.getByText('替代动作：椅子辅助深蹲')).toBeTruthy();
    // 周切换条给出可滑动提示，并在窄屏保持当前周可见
    expect(screen.getByText(/周切换条可左右滑动/)).toBeTruthy();
    expect(screen.getByRole('group', { name: '选择计划周' })).toBeTruthy();
    // 处方单元格带 data-label，移动端卡片化后仍能看清组数 / 次数 / 强度 / 休息
    const labels = Array.from(
      document.querySelectorAll('.exercise-table td[data-label]'),
    ).map((node) => node.getAttribute('data-label'));
    expect(labels).toEqual(
      expect.arrayContaining(['组数', '次数 / 时长', '强度', '休息']),
    );
    expect(screen.getByText('按每周 3 次、每次 45 分钟安排，优先保留热身与冷身。')).toBeTruthy();
    expect(screen.getAllByRole('note').some((node) => node.textContent?.includes('不构成医疗诊断'))).toBe(
      true,
    );
    expect(screen.getAllByText('标准安全模板').length).toBeGreaterThan(0);
  });

  it('切换周标签只渲染当前周的安排', async () => {
    fetchCurrentPlanMock.mockResolvedValue(planFixture());

    render(<PlanPage />);

    expect(await screen.findByText('全身力量 A')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: /第 2 周/ }));

    expect(screen.getByText('全身力量 B')).toBeTruthy();
    expect(screen.queryByText('全身力量 A')).toBeNull();
    expect(screen.getByRole('button', { name: /第 2 周/ }).getAttribute('aria-pressed')).toBe(
      'true',
    );
  });

  it('画像尚未完成时给出 404 提示与去建档入口', async () => {
    fetchCurrentPlanMock.mockRejectedValue(
      new PlanApiError('NOT_FOUND', '暂无可用训练计划', { status: 404 }),
    );
    fetchMyProfileMock.mockRejectedValue(
      new ProfileApiError('PROFILE_NOT_FOUND', '未找到可访问的健康画像', { status: 404 }),
    );

    render(<PlanPage />);

    expect(await screen.findByText(/尚未完成健康画像（404 PROFILE_NOT_FOUND）/)).toBeTruthy();
    expect(screen.getByRole('heading', { name: '无法加载训练计划' })).toBeTruthy();
    expect(screen.getByRole('link', { name: '去健康画像' }).getAttribute('href')).toBe('#/profile');
  });
});

describe('PlanPage 已有计划与过期', () => {
  it('已有计划时读取当前计划，刷新详情调用 GET /plans/{id} 并展示过期提示', async () => {
    fetchCurrentPlanMock.mockResolvedValue(planFixture());
    fetchPlanByIdMock.mockResolvedValue(
      planFixture({ executable: false, staleNotice: '画像已更新，建议重新生成' }),
    );

    render(<PlanPage />);

    expect(await screen.findByRole('heading', { name: '减脂训练计划' })).toBeTruthy();
    expect(screen.queryByRole('button', { name: '生成训练计划' })).toBeNull();

    fireEvent.click(screen.getByRole('button', { name: '刷新计划' }));

    expect(await screen.findByText('此计划不可直接执行')).toBeTruthy();
    expect(screen.getByText('画像已更新，建议重新生成')).toBeTruthy();
    expect(fetchPlanByIdMock).toHaveBeenCalledWith(PLAN_ID, expect.any(String));
    expect(screen.getByText('需重新生成')).toBeTruthy();
  });

  it('过期计划可重新读取画像版本并生成新计划', async () => {
    fetchCurrentPlanMock.mockResolvedValue(
      planFixture({ executable: false, staleNotice: '画像已更新，建议重新生成' }),
    );
    fetchMyProfileMock.mockResolvedValue(profileFixture);
    generatePlanMock.mockResolvedValue(planFixture({ version: 2 }));

    render(<PlanPage />);

    expect(await screen.findByText('此计划不可直接执行')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: '重新生成计划' }));

    expect(await screen.findByText('已生成标准安全模板计划')).toBeTruthy();
    expect(fetchMyProfileMock).toHaveBeenCalled();
    expect(generatePlanMock).toHaveBeenCalledWith(3, expect.any(String));
  });
});

describe('PlanPage 错误处理与重试路径', () => {
  it('409 PROFILE_CHANGED 提示重读画像并生成', async () => {
    fetchCurrentPlanMock.mockRejectedValue(
      new PlanApiError('NOT_FOUND', '暂无可用训练计划', { status: 404 }),
    );
    fetchMyProfileMock.mockResolvedValue(profileFixture);
    generatePlanMock.mockRejectedValueOnce(
      new PlanApiError('PROFILE_CHANGED', '画像已更新，请刷新后重新生成', { status: 409 }),
    );

    render(<PlanPage />);

    fireEvent.click(await screen.findByRole('button', { name: '生成训练计划' }));

    expect(await screen.findByText(/画像已更新，请重新生成（409 PROFILE_CHANGED）/)).toBeTruthy();
    const retryButton = screen.getByRole('button', { name: '重新读取画像并生成' });
    expect(screen.getByRole('link', { name: '去健康画像' }).getAttribute('href')).toBe('#/profile');

    generatePlanMock.mockResolvedValue(planFixture());
    fireEvent.click(retryButton);

    expect(await screen.findByRole('heading', { name: '减脂训练计划' })).toBeTruthy();
    expect(fetchMyProfileMock).toHaveBeenCalledTimes(2);
  });

  it('409 RULESET_CHANGED 在读取当前计划时提示重新生成', async () => {
    fetchCurrentPlanMock.mockRejectedValue(
      new PlanApiError('RULESET_CHANGED', '安全规则已更新，请重新生成计划', { status: 409 }),
    );
    fetchMyProfileMock.mockResolvedValue(profileFixture);

    render(<PlanPage />);

    expect(await screen.findByText(/安全规则已更新（409 RULESET_CHANGED）/)).toBeTruthy();
    expect(screen.getByRole('heading', { name: '还没有训练计划' })).toBeTruthy();
    expect(screen.getByRole('button', { name: '生成训练计划' })).toBeTruthy();
  });

  it('409 RISK_BLOCKED 明确拒绝生成且不提供绕过入口', async () => {
    fetchCurrentPlanMock.mockRejectedValue(
      new PlanApiError('NOT_FOUND', '暂无可用训练计划', { status: 404 }),
    );
    fetchMyProfileMock.mockResolvedValue(profileFixture);
    generatePlanMock.mockRejectedValue(
      new PlanApiError('RISK_BLOCKED', '因记录医生限制运动标记，暂不生成训练计划', {
        status: 409,
      }),
    );

    render(<PlanPage />);

    fireEvent.click(await screen.findByRole('button', { name: '生成训练计划' }));

    expect(await screen.findByText(/当前情况暂不支持生成计划（409 RISK_BLOCKED）/)).toBeTruthy();
    expect(screen.getByText(/因记录医生限制运动标记/)).toBeTruthy();
    expect(screen.queryByRole('button', { name: '重试生成' })).toBeNull();
    expect(screen.getByRole('link', { name: '去健康画像' })).toBeTruthy();
  });

  it('503 PLAN_GENERATION_UNAVAILABLE 可重试且不展示未校验计划', async () => {
    fetchCurrentPlanMock.mockRejectedValue(
      new PlanApiError('NOT_FOUND', '暂无可用训练计划', { status: 404 }),
    );
    fetchMyProfileMock.mockResolvedValue(profileFixture);
    generatePlanMock.mockRejectedValueOnce(
      new PlanApiError('PLAN_GENERATION_UNAVAILABLE', '计划生成暂时不可用，请稍后重试', {
        status: 503,
      }),
    );

    render(<PlanPage />);

    fireEvent.click(await screen.findByRole('button', { name: '生成训练计划' }));

    expect(
      await screen.findByText(/计划生成暂时不可用（503 PLAN_GENERATION_UNAVAILABLE）/),
    ).toBeTruthy();
    expect(screen.queryByRole('heading', { name: '减脂训练计划' })).toBeNull();

    generatePlanMock.mockResolvedValue(planFixture());
    fireEvent.click(screen.getByRole('button', { name: '重试生成' }));

    expect(await screen.findByRole('heading', { name: '减脂训练计划' })).toBeTruthy();
  });
});
