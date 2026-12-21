// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { GeneratedPlan } from '../api/plan';
import type { TrainingSession } from '../api/track';
import type * as TrackApiModule from '../api/track';
import { startTrainingSession, TrackApiError } from '../api/track';
import { StartTrainingCard } from './StartTrainingCard';

vi.mock('../api/track', async () => {
  const actual = await vi.importActual<typeof TrackApiModule>('../api/track');
  return { ...actual, startTrainingSession: vi.fn() };
});

const startMock = vi.mocked(startTrainingSession);
const USER_ID = '22222222-2222-4222-8222-222222222222';
const PLAN_ID = '8a1f0f4e-2d6a-4c0f-9a5e-1a2b3c4d5e6f';
const SESSION_ID = '0f1b6a3e-2a4a-4a5b-9a5a-0f1b6a3e2a4a';
const EVENT_ID = '5a4b3c2d-1e0f-4a9b-8c7d-6e5f4a3b2c1d';
const NOW = new Date('2026-12-21T02:00:00.000Z');

function planFixture(overrides: Partial<GeneratedPlan> = {}): GeneratedPlan {
  const session = {
    dayOfWeek: 1,
    sessionType: 'training' as const,
    title: '全身力量 A',
    durationMinutes: 45,
    blocks: [
      {
        type: 'main' as const,
        durationMinutes: 30,
        exercises: [],
      },
    ],
  };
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
      generatedAt: '2026-12-14T00:00:00.000Z',
      inputDigest: 'a'.repeat(64),
      generator: 'rule_baseline',
    },
    rulesetVersion: 'rules-v1',
    goal: 'fat_loss',
    goalCycleWeeks: 2,
    restrictionLevel: 'none',
    restrictions: [],
    weeks: [
      {
        weekIndex: 1,
        phase: 'adaptation',
        targetRpe: 5,
        volumeFactor: 0.75,
        sessions: [session],
      },
      {
        weekIndex: 2,
        phase: 'accumulation',
        targetRpe: 6,
        volumeFactor: 1,
        sessions: [{ ...session, title: '全身力量 B' }],
      },
    ],
    explanations: [],
    disclaimer: '本计划仅供健身参考。',
    executable: true,
    startAllowed: true,
    startBlockReasons: [],
    version: 1,
    createdAt: '2026-12-14T00:00:00.000Z',
    updatedAt: '2026-12-14T00:00:00.000Z',
    ...overrides,
  };
}

function sessionFixture(): TrainingSession {
  return {
    id: SESSION_ID,
    sessionId: SESSION_ID,
    sessionKey: `${PLAN_ID}:2:1`,
    status: 'in_progress',
    planId: PLAN_ID,
    planVersion: 1,
    profileVersion: 3,
    rulesetVersion: 'rules-v1',
    weekIndex: 2,
    dayOfWeek: 1,
    sessionTitle: '全身力量 B',
    sessionType: 'training',
    plannedSets: 3,
    completedSets: 0,
    skippedSets: 0,
    completionRate: null,
    startedAt: '2026-12-21T02:00:00.000Z',
    endedAt: null,
    durationSec: null,
    sessionRpe: null,
    painScore: null,
    painArea: null,
    symptomCodes: [],
    stopReason: null,
    staleDuringSession: false,
    profileChangedDuring: false,
    rulesetChangedDuring: false,
    planSuperseded: false,
    client: 'web',
    disclaimer: '本训练记录仅用于健身参考。',
    disclaimerVersion: 'disclaimer-v1',
    safetyTriggerVersion: 'safety-trigger-v1',
    safetyCopyVersion: 'safety-copy-v1',
    safetyTriggerManifest: {},
    sessionCompleted: false,
    effectiveLevel: null,
    levelSource: null,
    continuedAfterSafetyStop: false,
    safetyCooldownNotice: false,
    safetyStopAcknowledgedAt: null,
    acknowledgedSafetyEventId: null,
    latestSafetyEvent: null,
    safetyCooldown: { window: 'none', eventId: null, retryAfterSec: 0 },
    recoveryTrimmed: false,
    recoveryPolicyVersion: null,
    trimmedExerciseIds: [],
    version: 1,
    exercises: [],
    sets: [],
  };
}

beforeEach(() => {
  window.sessionStorage.clear();
  startMock.mockReset();
});

afterEach(() => {
  cleanup();
});

describe('StartTrainingCard 执行准入', () => {
  it('startAllowed=false 时禁用开始并展示 startBlockReasons', () => {
    render(
      <StartTrainingCard
        plan={planFixture({
          startAllowed: false,
          startBlockReasons: ['MEDICAL_CLEARANCE_REQUIRED'],
        })}
        userId={USER_ID}
        now={NOW}
      />,
    );

    expect(screen.getByRole('heading', { name: '开始训练' })).toBeTruthy();
    expect(screen.getByText(/当前画像需要先取得医疗许可/)).toBeTruthy();
    const button = screen.getByRole('button', { name: '开始训练' }) as HTMLButtonElement;
    expect(button.disabled).toBe(true);
    expect(startMock).not.toHaveBeenCalled();
  });

  it('正常开始训练携带计划周/训练日、web 来源与本地日期', async () => {
    startMock.mockResolvedValue(sessionFixture());
    const onStarted = vi.fn();
    render(
      <StartTrainingCard plan={planFixture()} userId={USER_ID} now={NOW} onStarted={onStarted} />,
    );

    fireEvent.click(screen.getByRole('button', { name: '开始训练' }));

    await waitFor(() => expect(onStarted).toHaveBeenCalledWith(expect.objectContaining({ id: SESSION_ID })));
    expect(startMock).toHaveBeenCalledWith(
      expect.objectContaining({
        planId: PLAN_ID,
        weekIndex: 2,
        dayOfWeek: 1,
        client: 'web',
        localDate: '2026-12-21',
      }),
      USER_ID,
      expect.stringMatching(/^start-/),
    );
  });

  it('409 START_BLOCKED 展示服务端复算原因并禁用入口', async () => {
    startMock.mockRejectedValue(
      new TrackApiError('START_BLOCKED', '当前计划不允许开始训练', {
        status: 409,
        details: [
          {
            field: 'startBlockReasons',
            message: '画像已更新',
            reason: 'PROFILE_CHANGED',
          },
        ],
      }),
    );
    render(<StartTrainingCard plan={planFixture()} userId={USER_ID} now={NOW} />);

    fireEvent.click(screen.getByRole('button', { name: '开始训练' }));

    expect(await screen.findByText(/409 START_BLOCKED/)).toBeTruthy();
    expect(screen.getByText(/健康画像已更新，请重新生成计划后再开始/)).toBeTruthy();
    expect((screen.getByRole('button', { name: '开始训练' }) as HTMLButtonElement).disabled).toBe(
      true,
    );
  });
});

describe('StartTrainingCard 安全冷却与 24–72h 确认', () => {
  it('409 SESSION_SAFETY_COOLDOWN 只保留一条用户提示、技术码折叠并禁用开始', async () => {
    startMock.mockRejectedValue(
      new TrackApiError('SESSION_SAFETY_COOLDOWN', '冷却中', {
        status: 409,
        requestId: 'req-cooldown-1',
        details: [
          {
            field: 'sessionSafetyCooldown',
            message: '冷却期内不可开始训练',
            safetyEventId: EVENT_ID,
            window: '0_24h',
          },
          { field: 'retryAfterSec', message: '冷却剩余秒数', retryAfterSec: 7200 },
        ],
      }),
    );
    render(<StartTrainingCard plan={planFixture()} userId={USER_ID} now={NOW} />);

    fireEvent.click(screen.getByRole('button', { name: '开始训练' }));

    expect(await screen.findByText(/安全冷却中/)).toBeTruthy();
    // 只有一条面向用户的安全提示，不再出现重复告警
    expect(screen.getAllByText(/安全冷却中/)).toHaveLength(1);
    expect(screen.getByText(/剩余约 120 分钟/)).toBeTruthy();
    // 技术码与请求 ID 收进默认折叠的「技术详情」
    const technical = screen.getByText(/409 SESSION_SAFETY_COOLDOWN/);
    const details = technical.closest('details');
    expect(details).toBeTruthy();
    expect(details?.open).toBe(false);
    expect(technical.textContent).toContain('req-cooldown-1');
    // 冷却期间不得显示「可开始」，开始按钮禁用
    expect(screen.queryByText('可开始')).toBeNull();
    expect(screen.getByText('不可开始')).toBeTruthy();
    expect((screen.getByRole('button', { name: '开始训练' }) as HTMLButtonElement).disabled).toBe(
      true,
    );
  });

  it('400 SAFETY_ACK_REQUIRED 展示默认不勾选确认，确认后携带事件 ID 重试', async () => {
    startMock
      .mockRejectedValueOnce(
        new TrackApiError('SAFETY_ACK_REQUIRED', '需要确认', {
          status: 400,
          details: [
            {
              field: 'safetyStopAcknowledged',
              message: '24–72h 窗口内必须显式确认',
              window: '24_72h',
              safetyEventId: EVENT_ID,
              eventAt: '2026-12-20T10:00:00.000Z',
            },
          ],
        }),
      )
      .mockResolvedValueOnce(sessionFixture());
    const onStarted = vi.fn();
    render(
      <StartTrainingCard plan={planFixture()} userId={USER_ID} now={NOW} onStarted={onStarted} />,
    );

    fireEvent.click(screen.getByRole('button', { name: '开始训练' }));

    expect(await screen.findByText(/400 SAFETY_ACK_REQUIRED/)).toBeTruthy();
    const checkbox = screen.getByRole('checkbox', {
      name: /我已了解风险，确认开始低强度训练/,
    }) as HTMLInputElement;
    expect(checkbox.checked).toBe(false);
    const confirm = screen.getByRole('button', { name: '确认并开始低强度训练' }) as HTMLButtonElement;
    expect(confirm.disabled).toBe(true);

    fireEvent.click(checkbox);
    expect(confirm.disabled).toBe(false);
    fireEvent.click(confirm);

    await waitFor(() => expect(onStarted).toHaveBeenCalled());
    expect(startMock).toHaveBeenLastCalledWith(
      expect.objectContaining({
        safetyStopAcknowledged: true,
        acknowledgedSafetyEventId: EVENT_ID,
      }),
      USER_ID,
      expect.any(String),
    );
  });

  it('409 SAFETY_EVENT_CHANGED 清空确认并要求重新勾选', async () => {
    startMock.mockRejectedValue(
      new TrackApiError('SAFETY_EVENT_CHANGED', '安全事件已更新', {
        status: 409,
        details: [
          {
            field: 'acknowledgedSafetyEventId',
            message: '确认绑定的事件已不是最近 L3 事件',
            latestSafetyEventId: '7c6d1e2f-3a4b-4c5d-8e9f-0a1b2c3d4e5f',
          },
        ],
      }),
    );
    render(<StartTrainingCard plan={planFixture()} userId={USER_ID} now={NOW} />);

    fireEvent.click(screen.getByRole('button', { name: '开始训练' }));

    expect(await screen.findByText(/409 SAFETY_EVENT_CHANGED/)).toBeTruthy();
    expect(screen.getByText(/最新事件/)).toBeTruthy();
    expect(screen.queryByRole('checkbox')).toBeNull();
  });

  it('409 RECOVERY_PLAN_UNAVAILABLE 仅建议休息，不回退原训练', async () => {
    startMock.mockRejectedValue(
      new TrackApiError('RECOVERY_PLAN_UNAVAILABLE', '今日仅建议休息', { status: 409 }),
    );
    render(<StartTrainingCard plan={planFixture()} userId={USER_ID} now={NOW} />);

    fireEvent.click(screen.getByRole('button', { name: '开始训练' }));

    expect(await screen.findByText(/409 RECOVERY_PLAN_UNAVAILABLE/)).toBeTruthy();
    expect(screen.getByText(/不会回退到原训练/)).toBeTruthy();
  });
});
