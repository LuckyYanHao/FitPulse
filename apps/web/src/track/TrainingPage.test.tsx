// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { TrainingSession, WeeklyStats } from '../api/track';
import type * as TrackApiModule from '../api/track';
import {
  fetchCurrentTrainingSession,
  fetchTrainingSession,
  fetchWeeklyStats,
  finishTrainingSession,
  recordTrainingSet,
  submitTrainingFeedback,
  TrackApiError,
} from '../api/track';
import { TrainingPage } from './TrainingPage';

vi.mock('../api/track', async () => {
  const actual = await vi.importActual<typeof TrackApiModule>('../api/track');
  return {
    ...actual,
    fetchCurrentTrainingSession: vi.fn(),
    fetchTrainingSession: vi.fn(),
    recordTrainingSet: vi.fn(),
    submitTrainingFeedback: vi.fn(),
    finishTrainingSession: vi.fn(),
    fetchWeeklyStats: vi.fn(),
  };
});

const fetchCurrentMock = vi.mocked(fetchCurrentTrainingSession);
const fetchByIdMock = vi.mocked(fetchTrainingSession);
const recordMock = vi.mocked(recordTrainingSet);
const feedbackMock = vi.mocked(submitTrainingFeedback);
const finishMock = vi.mocked(finishTrainingSession);
const weeklyMock = vi.mocked(fetchWeeklyStats);

const USER_ID = '22222222-2222-4222-8222-222222222222';
const SESSION_ID = '0f1b6a3e-2a4a-4a5b-9a5a-0f1b6a3e2a4a';
const PLAN_ID = '8a1f0f4e-2d6a-4c0f-9a5e-1a2b3c4d5e6f';
const EVENT_ID = '5a4b3c2d-1e0f-4a9b-8c7d-6e5f4a3b2c1d';

const EXERCISE = {
  exerciseIndex: 0,
  exerciseId: 'ex_squat',
  name: '自重深蹲',
  sets: 2,
  reps: { min: 10, max: 15 },
  durationSec: null,
  restSec: 60,
  equipment: 'bodyweight' as const,
  pattern: 'squat' as const,
  intensity: { type: 'rpe' as const, min: 4, max: 5 },
  alternatives: [{ exerciseId: 'ex_chair_squat', name: '椅子辅助深蹲' }],
  contraindicationFlags: [],
};

function sessionFixture(overrides: Partial<TrainingSession> = {}): TrainingSession {
  return {
    id: SESSION_ID,
    sessionId: SESSION_ID,
    sessionKey: `${PLAN_ID}:1:1`,
    status: 'in_progress',
    planId: PLAN_ID,
    planVersion: 1,
    profileVersion: 3,
    rulesetVersion: 'rules-v1',
    weekIndex: 1,
    dayOfWeek: 1,
    sessionTitle: '全身力量 A',
    sessionType: 'training',
    plannedSets: 2,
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
    version: 3,
    exercises: [EXERCISE],
    sets: [],
    ...overrides,
  };
}

function weeklyFixture(): WeeklyStats {
  return {
    planId: PLAN_ID,
    planVersion: 1,
    goal: 'fat_loss',
    weekCount: 8,
    weeks: [
      {
        weekStart: '2026-12-21T00:00:00.000Z',
        weekEnd: '2026-12-28T00:00:00.000Z',
        planWeekIndex: 2,
        plannedSessions: 3,
        completedSessions: 1,
        validCompletedSessions: 1,
        completionRate: 0.3333,
        totalDurationSec: 2400,
        totalCompletedSets: 2,
        averageRpe: 7,
        hasSafetyEvent: false,
        isCurrent: true,
      },
    ],
    streak: { currentWeeks: 2, longestWeeks: 3 },
    disclaimer: '统计由服务端计算。',
  };
}

beforeEach(() => {
  window.localStorage.clear();
  window.localStorage.setItem('fitpulse.web.devUserId', USER_ID);
  window.sessionStorage.clear();
  fetchCurrentMock.mockReset();
  fetchByIdMock.mockReset();
  recordMock.mockReset();
  feedbackMock.mockReset();
  finishMock.mockReset();
  weeklyMock.mockReset();
  fetchCurrentMock.mockResolvedValue(sessionFixture());
  weeklyMock.mockResolvedValue(weeklyFixture());
});

afterEach(() => {
  cleanup();
});

describe('TrainingPage 逐组执行与休息', () => {
  it('读取当前会话并按周/训练日展示动作与组', async () => {
    render(<TrainingPage />);

    expect(await screen.findByText('全身力量 A')).toBeTruthy();
    expect(screen.getByText(/第 1 周 · 第 1 天/)).toBeTruthy();
    expect(screen.getByText('1. 自重深蹲')).toBeTruthy();
    expect(screen.getByText(/2 组 · 10–15 次 · 休息 60 秒/)).toBeTruthy();
    expect(screen.getAllByRole('button', { name: '完成本组' })).toHaveLength(2);
  });

  it('跳过原因与「跳过本组」同区、与「完成本组」分离，按所选原因提交跳过', async () => {
    recordMock.mockResolvedValue({
      set: {
        exerciseIndex: 0,
        exerciseId: 'ex_squat',
        exerciseName: '自重深蹲',
        setIndex: 1,
        status: 'skipped',
        actualReps: null,
        actualDurationSec: null,
        actualLoadKg: null,
        rpe: null,
        performedExerciseId: null,
        replacedFromExerciseId: null,
        skipReason: 'too_hard',
        recordedAt: '2026-12-21T02:10:00.000Z',
        timestampCorrected: false,
      },
      progress: { plannedSets: 2, completedSets: 0, skippedSets: 1, completionRate: 0 },
    });
    render(<TrainingPage />);

    expect(await screen.findByLabelText('第 1 组跳过原因')).toBeTruthy();
    expect(screen.getAllByText('跳过原因')).toHaveLength(2);

    fireEvent.change(screen.getByLabelText('第 1 组跳过原因'), {
      target: { value: 'too_hard' },
    });
    fireEvent.click(screen.getAllByRole('button', { name: '跳过本组' })[0] as HTMLElement);

    await waitFor(() =>
      expect(recordMock).toHaveBeenCalledWith(
        SESSION_ID,
        { exerciseIndex: 0, setIndex: 1, status: 'skipped', skipReason: 'too_hard' },
        USER_ID,
      ),
    );
  });

  it('完成一组调用组记录接口并进入按时间戳计算的休息倒计时', async () => {
    recordMock.mockResolvedValue({
      set: {
        exerciseIndex: 0,
        exerciseId: 'ex_squat',
        exerciseName: '自重深蹲',
        setIndex: 1,
        status: 'completed',
        actualReps: 12,
        actualDurationSec: null,
        actualLoadKg: null,
        rpe: null,
        performedExerciseId: null,
        replacedFromExerciseId: null,
        skipReason: null,
        recordedAt: '2026-12-21T02:10:00.000Z',
        timestampCorrected: false,
      },
      progress: { plannedSets: 2, completedSets: 1, skippedSets: 0, completionRate: 0.5 },
    });
    render(<TrainingPage />);

    fireEvent.click((await screen.findAllByRole('button', { name: '完成本组' }))[0] as HTMLElement);

    await waitFor(() =>
      expect(recordMock).toHaveBeenCalledWith(
        SESSION_ID,
        { exerciseIndex: 0, setIndex: 1, status: 'completed' },
        USER_ID,
      ),
    );
    expect(await screen.findByText('已完成')).toBeTruthy();
    expect(screen.getByText(/已完成 1 \/ 2 组/)).toBeTruthy();
    expect(screen.getByText(/计划休息 60 秒/)).toBeTruthy();
    expect(screen.getByRole('button', { name: '跳过休息' })).toBeTruthy();
    expect(screen.getByRole('button', { name: '+15 秒' })).toBeTruthy();
  });

  it('替换动作只能选择计划 alternatives，并随组记录提交', async () => {
    recordMock.mockResolvedValue({
      set: {
        exerciseIndex: 0,
        exerciseId: 'ex_squat',
        exerciseName: '自重深蹲',
        setIndex: 1,
        status: 'completed',
        actualReps: 12,
        actualDurationSec: null,
        actualLoadKg: null,
        rpe: null,
        performedExerciseId: 'ex_chair_squat',
        replacedFromExerciseId: 'ex_squat',
        skipReason: null,
        recordedAt: '2026-12-21T02:10:00.000Z',
        timestampCorrected: false,
      },
      progress: { plannedSets: 2, completedSets: 1, skippedSets: 0, completionRate: 0.5 },
    });
    render(<TrainingPage />);

    const select = (await screen.findByLabelText('自重深蹲 替换动作')) as HTMLSelectElement;
    expect(Array.from(select.options).map((option) => option.textContent)).toEqual([
      '按原动作执行',
      '椅子辅助深蹲',
    ]);
    fireEvent.change(select, { target: { value: 'ex_chair_squat' } });
    fireEvent.click((screen.getAllByRole('button', { name: '完成本组' })[0] as HTMLElement));

    await waitFor(() =>
      expect(recordMock).toHaveBeenCalledWith(
        SESSION_ID,
        {
          exerciseIndex: 0,
          setIndex: 1,
          status: 'completed',
          performedExerciseId: 'ex_chair_squat',
        },
        USER_ID,
      ),
    );
  });

  it('409 REPLACEMENT_NOT_ALLOWED 提示选择其他替代或跳过', async () => {
    recordMock.mockRejectedValue(
      new TrackApiError('REPLACEMENT_NOT_ALLOWED', '未通过复核', {
        status: 409,
        details: [{ field: 'performedExerciseId', message: '未通过复核', reason: 'RP-04' }],
      }),
    );
    render(<TrainingPage />);

    fireEvent.change((await screen.findByLabelText('自重深蹲 替换动作')) as HTMLSelectElement, {
      target: { value: 'ex_chair_squat' },
    });
    fireEvent.click((screen.getAllByRole('button', { name: '完成本组' })[0] as HTMLElement));

    expect(await screen.findByText(/409 REPLACEMENT_NOT_ALLOWED/)).toBeTruthy();
    expect(screen.getByText(/RP-04/)).toBeTruthy();
    expect(screen.getByText(/请选择其他计划内替代动作，或直接跳过该动作/)).toBeTruthy();
  });

  it('409 SESSION_STATE_CONFLICT 停止写入并读取服务端终态', async () => {
    recordMock.mockRejectedValue(
      new TrackApiError('SESSION_STATE_CONFLICT', '会话已结束', {
        status: 409,
        details: [{ field: 'sessionId', message: '上次训练已结束', reason: 'CK-03' }],
      }),
    );
    fetchByIdMock.mockResolvedValue(
      sessionFixture({ status: 'aborted', stopReason: 'red_flag', effectiveLevel: 'L3' }),
    );
    render(<TrainingPage />);

    fireEvent.click((await screen.findAllByRole('button', { name: '完成本组' }))[0] as HTMLElement);

    expect(await screen.findByText(/409 SESSION_STATE_CONFLICT/)).toBeTruthy();
    expect(await screen.findByText('本次训练已因不适终止')).toBeTruthy();
  });
});

describe('TrainingPage RPE 与疼痛/症状反馈', () => {
  it('L3 红旗立即全屏终止并展示就医文案，无继续入口', async () => {
    feedbackMock.mockResolvedValue({
      eventId: EVENT_ID,
      clientLevel: 'L3',
      serverLevel: 'L3',
      effectiveLevel: 'L3',
      levelSource: 'max',
      action: 'aborted_session',
      messageCode: 'SAFETY_STOP_HIGH_PAIN',
      message: '已为你停止本次训练。请立即停止活动。',
      emergencyAdvice: true,
      safetyTriggerVersion: 'safety-trigger-v1',
      safetyCopyVersion: 'safety-copy-v1',
      sessionStatus: 'aborted',
      recorded: true,
      sessionUpdatePending: false,
      recordedAt: '2026-12-21T02:20:00.000Z',
    });
    render(<TrainingPage />);

    fireEvent.click(await screen.findByRole('button', { name: '我不舒服' }));
    fireEvent.change(screen.getByLabelText('反馈疼痛评分'), { target: { value: '8' } });
    fireEvent.click(screen.getByRole('button', { name: '提交并立即处置' }));

    expect(await screen.findByRole('heading', { name: '已为你停止本次训练' })).toBeTruthy();
    expect(screen.getByText(/立即停止活动/)).toBeTruthy();
    expect(screen.queryByRole('button', { name: /继续训练/ })).toBeNull();
    expect(screen.getByRole('button', { name: '刷新会话状态' })).toBeTruthy();
    expect(screen.getByRole('link', { name: '返回计划' }).getAttribute('href')).toBe('#/plan');
    await waitFor(() =>
      expect(feedbackMock).toHaveBeenCalledWith(
        SESSION_ID,
        expect.objectContaining({ painScore: 8, clientLevel: 'L3' }),
        USER_ID,
      ),
    );
  });

  it('L2 提示建议停止，继续训练需要二次确认', async () => {
    feedbackMock.mockResolvedValue({
      eventId: EVENT_ID,
      clientLevel: 'L2',
      serverLevel: 'L2',
      effectiveLevel: 'L2',
      levelSource: 'max',
      action: 'stopped_exercise',
      messageCode: 'SAFETY_WARN_MODERATE_PAIN',
      message: '你上报了中度疼痛。建议停止当前动作并休息。',
      emergencyAdvice: false,
      safetyTriggerVersion: 'safety-trigger-v1',
      safetyCopyVersion: 'safety-copy-v1',
      sessionStatus: 'in_progress',
      recorded: true,
      sessionUpdatePending: false,
      recordedAt: '2026-12-21T02:20:00.000Z',
    });
    render(<TrainingPage />);

    fireEvent.click(await screen.findByRole('button', { name: '我不舒服' }));
    fireEvent.change(screen.getByLabelText('反馈疼痛评分'), { target: { value: '5' } });
    fireEvent.click(screen.getByRole('button', { name: '提交并立即处置' }));

    expect(await screen.findByText('建议停止当前动作（L2）')).toBeTruthy();
    expect(screen.getByRole('button', { name: '好，停止本次训练' })).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: '我已缓解，继续' }));
    expect(screen.getByRole('button', { name: '确认继续（二次确认）' })).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: '确认继续（二次确认）' }));
    expect(screen.getByText('已确认继续训练')).toBeTruthy();
  });

  it('L1 仅提示调整，不阻断记录', async () => {
    feedbackMock.mockResolvedValue({
      eventId: EVENT_ID,
      clientLevel: 'L1',
      serverLevel: 'L1',
      effectiveLevel: 'L1',
      levelSource: 'max',
      action: 'continued',
      messageCode: 'SAFETY_ADVICE_MILD_PAIN',
      message: '你上报了轻度疼痛。建议降低负荷。',
      emergencyAdvice: false,
      safetyTriggerVersion: 'safety-trigger-v1',
      safetyCopyVersion: 'safety-copy-v1',
      sessionStatus: 'in_progress',
      recorded: true,
      sessionUpdatePending: false,
      recordedAt: '2026-12-21T02:20:00.000Z',
    });
    render(<TrainingPage />);

    fireEvent.click(await screen.findByRole('button', { name: '我不舒服' }));
    fireEvent.change(screen.getByLabelText('反馈疼痛评分'), { target: { value: '2' } });
    fireEvent.click(screen.getByRole('button', { name: '提交并立即处置' }));

    expect(await screen.findByText(/已记录轻度不适（L1）/)).toBeTruthy();
    expect(screen.queryByText('建议停止当前动作（L2）')).toBeNull();
    expect(screen.getAllByRole('button', { name: '完成本组' })).toHaveLength(2);
  });

  it('空反馈在端侧拦截：不调用接口、不展示已记录、保留弹窗提示', async () => {
    render(<TrainingPage />);

    fireEvent.click(await screen.findByRole('button', { name: '我不舒服' }));
    fireEvent.click(screen.getByRole('button', { name: '提交并立即处置' }));

    expect(await screen.findByText('无法提交不适反馈')).toBeTruthy();
    expect(screen.getByText(/请至少填写一项后再提交/)).toBeTruthy();
    expect(feedbackMock).not.toHaveBeenCalled();
    expect(screen.queryByText('已记录本次反馈')).toBeNull();
    expect(screen.getByRole('dialog')).toBeTruthy();
  });

  it('服务端返回 recorded=false 时展示未记录，不展示已记录', async () => {
    feedbackMock.mockResolvedValue({
      eventId: EVENT_ID,
      clientLevel: 'none',
      serverLevel: 'none',
      effectiveLevel: 'none',
      levelSource: 'server',
      action: 'continued',
      messageCode: null,
      message: null,
      emergencyAdvice: false,
      safetyTriggerVersion: 'safety-trigger-v1',
      safetyCopyVersion: 'safety-copy-v1',
      sessionStatus: 'in_progress',
      recorded: false,
      sessionUpdatePending: false,
      recordedAt: '2026-12-21T02:20:00.000Z',
    });
    render(<TrainingPage />);

    fireEvent.click(await screen.findByRole('button', { name: '我不舒服' }));
    // 只有 RPE 也算有效输入，可提交；但服务端判定无可落库内容时不得假成功
    fireEvent.change(screen.getByLabelText('反馈本次整体 RPE'), { target: { value: '6' } });
    fireEvent.click(screen.getByRole('button', { name: '提交并立即处置' }));

    expect(await screen.findByText('本次不适反馈未记录')).toBeTruthy();
    expect(screen.queryByText('已记录本次反馈')).toBeNull();
    await waitFor(() =>
      expect(feedbackMock).toHaveBeenCalledWith(
        SESSION_ID,
        expect.objectContaining({ sessionRpe: 6 }),
        USER_ID,
      ),
    );
  });

  it('400 EMPTY_FEEDBACK 展示错误且不展示已记录', async () => {
    feedbackMock.mockRejectedValue(
      new TrackApiError('EMPTY_FEEDBACK', '不适反馈内容为空', {
        status: 400,
        details: [{ field: 'painScore', message: '至少提供疼痛分值、症状或 RPE 之一' }],
      }),
    );
    render(<TrainingPage />);

    fireEvent.click(await screen.findByRole('button', { name: '我不舒服' }));
    fireEvent.change(screen.getByLabelText('反馈本次整体 RPE'), { target: { value: '5' } });
    fireEvent.click(screen.getByRole('button', { name: '提交并立即处置' }));

    expect(await screen.findByText(/400 EMPTY_FEEDBACK/)).toBeTruthy();
    expect(screen.getByText(/请至少填写疼痛评分（0–10）/)).toBeTruthy();
    expect(screen.queryByText('已记录本次反馈')).toBeNull();
  });

  it('L3 终止层：焦点移入并循环，锁定滚动，底层 inert 直到卸载', async () => {
    feedbackMock.mockResolvedValue({
      eventId: EVENT_ID,
      clientLevel: 'L3',
      serverLevel: 'L3',
      effectiveLevel: 'L3',
      levelSource: 'max',
      action: 'aborted_session',
      messageCode: 'SAFETY_STOP_HIGH_PAIN',
      message: '已为你停止本次训练。请立即停止活动。',
      emergencyAdvice: true,
      safetyTriggerVersion: 'safety-trigger-v1',
      safetyCopyVersion: 'safety-copy-v1',
      sessionStatus: 'aborted',
      recorded: true,
      sessionUpdatePending: false,
      recordedAt: '2026-12-21T02:20:00.000Z',
    });
    const view = render(<TrainingPage />);

    fireEvent.click(await screen.findByRole('button', { name: '我不舒服' }));
    fireEvent.change(screen.getByLabelText('反馈疼痛评分'), { target: { value: '8' } });
    fireEvent.click(screen.getByRole('button', { name: '提交并立即处置' }));

    const dialog = await screen.findByRole('alertdialog');
    expect(dialog.getAttribute('aria-modal')).toBe('true');
    expect(document.activeElement).toBe(dialog);
    expect(document.body.style.overflow).toBe('hidden');

    const background = document.querySelector('.track-page');
    expect(background?.hasAttribute('inert')).toBe(true);

    const refresh = screen.getByRole('button', { name: '刷新会话状态' });
    const back = screen.getByRole('link', { name: '返回计划' });

    back.focus();
    expect(document.activeElement).toBe(back);
    fireEvent.keyDown(back, { key: 'Tab' });
    expect(document.activeElement).toBe(refresh);

    refresh.focus();
    fireEvent.keyDown(refresh, { key: 'Tab', shiftKey: true });
    expect(document.activeElement).toBe(back);

    view.unmount();
    expect(document.body.style.overflow).toBe('');
    expect(background?.hasAttribute('inert')).toBe(false);
  });
});

describe('TrainingPage 结束打卡', () => {
  it('打卡成功展示完成度、有效完成与周统计', async () => {
    finishMock.mockResolvedValue({
      sessionId: SESSION_ID,
      status: 'completed',
      sessionCompleted: true,
      plannedSets: 2,
      completedSets: 2,
      skippedSets: 0,
      completionRate: 1,
      validCompletion: true,
      durationSec: 1800,
      sessionRpe: 7,
      endedAt: '2026-12-21T02:30:00.000Z',
      effectiveLevel: null,
      safetyTriggered: false,
      safetyNotice: null,
      stopReason: null,
      safetyTriggerVersion: 'safety-trigger-v1',
      safetyCopyVersion: 'safety-copy-v1',
      disclaimer: '本训练记录仅用于健身参考。',
    });
    render(<TrainingPage />);

    fireEvent.change(await screen.findByLabelText('本次整体 RPE'), { target: { value: '7' } });
    fireEvent.click(screen.getByRole('button', { name: '结束并打卡' }));

    expect(await screen.findByRole('heading', { name: '本次训练已完成并打卡' })).toBeTruthy();
    expect(screen.getByText('100%')).toBeTruthy();
    expect(screen.getByText('只统计这一场：完成 2 / 计划 2 组')).toBeTruthy();
    expect(screen.getByText('计入')).toBeTruthy();
    expect(screen.getByText(/单场完成度达到 80%/)).toBeTruthy();
    // 分层口径说明：单次完成度 / 有效完成 / 周完成率三者互不矛盾
    expect(screen.getByText(/「本次完成度」是这一场训练的完成组/)).toBeTruthy();
    expect(screen.getByText(/本周完成率 = 本周「有效完成」次数 ÷ 本周计划次数/)).toBeTruthy();
    expect(screen.queryByText('打卡成功')).toBeNull();
    expect(screen.getByRole('heading', { name: '周统计' })).toBeTruthy();
    expect(await screen.findByText('本周计划')).toBeTruthy();
    expect(screen.getByText('连续活跃 2 周 · 最长 3 周')).toBeTruthy();
    expect(finishMock).toHaveBeenCalledWith(
      SESSION_ID,
      expect.objectContaining({ sessionRpe: 7, painScore: 0, version: 3, client: 'web' }),
      USER_ID,
      expect.stringMatching(/^finish-/),
    );
    expect(weeklyMock).toHaveBeenCalledWith(USER_ID);
  });

  it('finish 命中红旗返回 409 时不展示打卡成功，展示 L3 终止页', async () => {
    finishMock.mockRejectedValue(
      new TrackApiError('SESSION_STATE_CONFLICT', '本次打卡未完成', {
        status: 409,
        details: [
          {
            field: 'effectiveLevel',
            message: '本次上报触发 L3 安全终止',
            reason: 'FINISH_SAFETY_STOP',
            effectiveLevel: 'L3',
            sessionStatus: 'aborted',
            sessionCompleted: false,
          },
        ],
      }),
    );
    render(<TrainingPage />);

    fireEvent.change(await screen.findByLabelText('本次整体 RPE'), { target: { value: '7' } });
    fireEvent.change(screen.getByLabelText('疼痛评分'), { target: { value: '5' } });
    fireEvent.change(screen.getByLabelText('疼痛部位'), { target: { value: 'chest' } });
    fireEvent.click(screen.getByRole('button', { name: '结束并打卡' }));

    expect(await screen.findByRole('heading', { name: '已为你停止本次训练' })).toBeTruthy();
    expect(screen.queryByText('打卡成功')).toBeNull();
    expect(screen.queryByText('本次训练已完成')).toBeNull();
  });

  it('503 RECORDING_UNAVAILABLE 提示未保存成功且不展示打卡成功', async () => {
    finishMock.mockRejectedValue(
      new TrackApiError('RECORDING_UNAVAILABLE', '训练记录服务暂不可用', { status: 503 }),
    );
    render(<TrainingPage />);

    fireEvent.change(await screen.findByLabelText('本次整体 RPE'), { target: { value: '6' } });
    fireEvent.click(screen.getByRole('button', { name: '结束并打卡' }));

    expect(await screen.findByText(/503 RECORDING_UNAVAILABLE/)).toBeTruthy();
    expect(screen.getByText(/不展示打卡成功/)).toBeTruthy();
    expect(screen.queryByText('打卡成功')).toBeNull();
  });

  it('无进行中会话时给出返回计划入口', async () => {
    fetchCurrentMock.mockRejectedValue(
      new TrackApiError('NOT_FOUND', '当前没有进行中的训练会话', { status: 404 }),
    );
    render(<TrainingPage />);

    expect(await screen.findByText('当前没有进行中的训练')).toBeTruthy();
    expect(screen.getByRole('link', { name: '去训练计划' }).getAttribute('href')).toBe('#/plan');
  });
});
