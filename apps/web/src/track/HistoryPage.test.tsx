// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type {
  TrainingHistoryItem,
  TrainingHistoryPage,
  TrainingSession,
} from '../api/track';
import type * as TrackApiModule from '../api/track';
import { TrackApiError, fetchTrainingHistory, fetchTrainingSession } from '../api/track';
import { HistoryPage } from './HistoryPage';

vi.mock('../api/track', async () => {
  const actual = await vi.importActual<typeof TrackApiModule>('../api/track');
  return {
    ...actual,
    fetchTrainingHistory: vi.fn(),
    fetchTrainingSession: vi.fn(),
  };
});

const historyMock = vi.mocked(fetchTrainingHistory);
const sessionMock = vi.mocked(fetchTrainingSession);

const USER_ID = '22222222-2222-4222-8222-222222222222';
const SESSION_ID = '0f1b6a3e-2a4a-4a5b-9a5a-0f1b6a3e2a4a';
const SECOND_SESSION_ID = '1a2b3c4d-5e6f-4a7b-8c9d-0e1f2a3b4c5d';
const PLAN_ID = '8a1f0f4e-2d6a-4c0f-9a5e-1a2b3c4d5e6f';

function itemFixture(overrides: Partial<TrainingHistoryItem> = {}): TrainingHistoryItem {
  return {
    id: SESSION_ID,
    startedAt: '2026-12-20T02:00:00.000Z',
    endedAt: '2026-12-20T02:30:00.000Z',
    planId: PLAN_ID,
    planVersion: 1,
    weekIndex: 2,
    dayOfWeek: 3,
    sessionTitle: '全身力量 A',
    sessionType: 'training',
    status: 'completed',
    completionRate: 0.85,
    plannedSets: 10,
    completedSets: 8,
    durationSec: 1800,
    sessionRpe: 7,
    hasSafetyEvent: false,
    effectiveLevel: null,
    planSuperseded: false,
    ...overrides,
  };
}

function pageFixture(
  items: TrainingHistoryItem[],
  overrides: Partial<TrainingHistoryPage> = {},
): TrainingHistoryPage {
  return {
    items,
    limit: 20,
    hasMore: false,
    nextCursor: null,
    filters: { from: null, to: null, status: null },
    disclaimer: '训练历史由服务端计算，仅用于健身参考，不构成医疗诊断。',
    ...overrides,
  };
}

function sessionFixture(overrides: Partial<TrainingSession> = {}): TrainingSession {
  return {
    id: SESSION_ID,
    sessionId: SESSION_ID,
    sessionKey: `${PLAN_ID}:2:3`,
    status: 'aborted',
    planId: PLAN_ID,
    planVersion: 2,
    profileVersion: 4,
    rulesetVersion: 'rules-v1',
    weekIndex: 2,
    dayOfWeek: 3,
    sessionTitle: '全身力量 A',
    sessionType: 'training',
    plannedSets: 2,
    completedSets: 1,
    skippedSets: 1,
    completionRate: 0.5,
    startedAt: '2026-12-20T02:00:00.000Z',
    endedAt: '2026-12-20T02:20:00.000Z',
    durationSec: 1200,
    sessionRpe: 6,
    painScore: 4,
    painArea: 'knee',
    symptomCodes: ['nausea'],
    stopReason: 'red_flag',
    staleDuringSession: false,
    profileChangedDuring: false,
    rulesetChangedDuring: false,
    planSuperseded: true,
    client: 'web',
    disclaimer: '本训练记录仅用于健身参考，不构成医疗诊断。',
    disclaimerVersion: 'disclaimer-v1',
    safetyTriggerVersion: 'safety-trigger-v1',
    safetyCopyVersion: 'safety-copy-v1',
    safetyTriggerManifest: {},
    sessionCompleted: false,
    effectiveLevel: 'L2',
    levelSource: 'max',
    continuedAfterSafetyStop: false,
    safetyCooldownNotice: false,
    safetyStopAcknowledgedAt: null,
    acknowledgedSafetyEventId: null,
    latestSafetyEvent: {
      id: '5a4b3c2d-1e0f-4a9b-8c7d-6e5f4a3b2c1d',
      effectiveLevel: 'L2',
      serverRecordedAt: '2026-12-20T02:15:00.000Z',
    },
    safetyCooldown: { window: 'none', eventId: null, retryAfterSec: 0 },
    recoveryTrimmed: false,
    recoveryPolicyVersion: null,
    trimmedExerciseIds: [],
    version: 5,
    exercises: [
      {
        exerciseIndex: 0,
        exerciseId: 'ex_squat',
        name: '自重深蹲',
        sets: 2,
        reps: { min: 10, max: 15 },
        durationSec: null,
        restSec: 60,
        equipment: 'bodyweight',
        pattern: 'squat',
        intensity: { type: 'rpe', min: 4, max: 5 },
        alternatives: [],
        contraindicationFlags: [],
      },
    ],
    sets: [
      {
        exerciseIndex: 0,
        exerciseId: 'ex_squat',
        exerciseName: '自重深蹲',
        setIndex: 1,
        status: 'completed',
        actualReps: 12,
        actualDurationSec: null,
        actualLoadKg: null,
        rpe: 6,
        performedExerciseId: null,
        replacedFromExerciseId: null,
        skipReason: null,
        recordedAt: '2026-12-20T02:05:00.000Z',
        timestampCorrected: false,
      },
      {
        exerciseIndex: 0,
        exerciseId: 'ex_squat',
        exerciseName: '自重深蹲',
        setIndex: 2,
        status: 'skipped',
        actualReps: null,
        actualDurationSec: null,
        actualLoadKg: null,
        rpe: null,
        performedExerciseId: null,
        replacedFromExerciseId: null,
        skipReason: 'too_hard',
        recordedAt: '2026-12-20T02:06:00.000Z',
        timestampCorrected: false,
      },
    ],
    ...overrides,
  };
}

beforeEach(() => {
  window.localStorage.clear();
  window.localStorage.setItem('fitpulse.web.devUserId', USER_ID);
  historyMock.mockReset();
  sessionMock.mockReset();
});

afterEach(() => {
  cleanup();
});

describe('HistoryPage 历史列表', () => {
  it('按契约读取历史并展示日期、周/日、状态、完成度、时长与安全标记', async () => {
    historyMock.mockResolvedValue(
      pageFixture([
        itemFixture(),
        itemFixture({
          id: SECOND_SESSION_ID,
          sessionTitle: '下肢力量 B',
          status: 'aborted',
          completionRate: 0.4,
          durationSec: 900,
          hasSafetyEvent: true,
          effectiveLevel: 'L3',
          planSuperseded: true,
          planVersion: 2,
        }),
      ]),
    );

    render(<HistoryPage />);

    expect(await screen.findByText('全身力量 A')).toBeTruthy();
    expect(screen.getByText('下肢力量 B')).toBeTruthy();
    const list = within(screen.getByRole('region', { name: '训练历史列表' }));
    expect(list.getByText('已完成')).toBeTruthy();
    expect(list.getByText('因不适终止')).toBeTruthy();
    expect(list.getByText('完成度 85%')).toBeTruthy();
    expect(list.getByText('完成度 40%')).toBeTruthy();
    expect(list.getAllByText(/第 2 周 · 第 3 天/)).toHaveLength(2);
    expect(list.getByText(/时长 30 分 0 秒/)).toBeTruthy();
    expect(list.getByText('无安全事件')).toBeTruthy();
    expect(list.getByText('安全事件 · L3 · 强制终止')).toBeTruthy();
    expect(list.getByText('旧计划 v2')).toBeTruthy();
    expect(list.getByText(/已加载 2 条 · 已到底/)).toBeTruthy();

    expect(historyMock).toHaveBeenCalledWith(
      expect.objectContaining({ limit: 20, status: undefined }),
      USER_ID,
    );
  });

  it('加载更多携带 nextCursor 并追加去重，到底后隐藏按钮', async () => {
    historyMock
      .mockResolvedValueOnce(
        pageFixture([itemFixture()], { hasMore: true, nextCursor: 'cursor-1' }),
      )
      .mockResolvedValueOnce(
        pageFixture([itemFixture({ id: SECOND_SESSION_ID, sessionTitle: '下肢力量 B' })], {
          hasMore: false,
          nextCursor: null,
        }),
      );

    render(<HistoryPage />);

    fireEvent.click(await screen.findByRole('button', { name: '加载更多' }));

    expect(await screen.findByText('下肢力量 B')).toBeTruthy();
    expect(historyMock).toHaveBeenLastCalledWith(
      expect.objectContaining({ cursor: 'cursor-1', limit: 20 }),
      USER_ID,
    );
    expect(screen.queryByRole('button', { name: '加载更多' })).toBeNull();
    expect(screen.getByText(/已加载 2 条 · 已到底/)).toBeTruthy();
  });

  it('无记录时展示空态并引导去训练，不展示示例数据', async () => {
    historyMock.mockResolvedValue(pageFixture([]));

    render(<HistoryPage />);

    expect(await screen.findByRole('heading', { name: '还没有训练历史' })).toBeTruthy();
    const link = screen.getByRole('link', { name: '去训练' });
    expect(link.getAttribute('href')).toBe('#/plan');
    expect(screen.queryByText('全身力量 A')).toBeNull();
  });

  it('加载失败展示错误与重试，重试成功后渲染列表', async () => {
    historyMock
      .mockRejectedValueOnce(new TrackApiError('NETWORK_ERROR', '无法访问训练记录服务'))
      .mockResolvedValueOnce(pageFixture([itemFixture()]));

    render(<HistoryPage />);

    expect(await screen.findByRole('heading', { name: '无法加载训练历史' })).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: '重试' }));

    expect(await screen.findByText('全身力量 A')).toBeTruthy();
    expect(historyMock).toHaveBeenCalledTimes(2);
  });

  it('切换时间范围与状态时重置分页并原样传递筛选参数', async () => {
    historyMock.mockResolvedValue(pageFixture([itemFixture()]));

    render(<HistoryPage />);
    await screen.findByText('全身力量 A');

    fireEvent.change(screen.getByLabelText('历史时间范围'), { target: { value: '12w' } });

    await waitFor(() => {
      const args = historyMock.mock.calls.at(-1)?.[0];
      expect(args?.cursor).toBeUndefined();
      const from = args?.from ? new Date(args.from).getTime() : NaN;
      expect(Math.round((Date.now() - from) / 86_400_000)).toBe(84);
    });

    fireEvent.change(screen.getByLabelText('历史状态筛选'), { target: { value: 'aborted' } });

    await waitFor(() =>
      expect(historyMock).toHaveBeenLastCalledWith(
        expect.objectContaining({ status: 'aborted' }),
        USER_ID,
      ),
    );
    expect(historyMock.mock.calls.at(-1)?.[0]?.cursor).toBeUndefined();
  });
});

describe('HistoryPage 历史详情', () => {
  it('点击条目复用会话详情接口，只读展示组记录、安全事件与免责声明', async () => {
    historyMock.mockResolvedValue(
      pageFixture([
        itemFixture({
          status: 'aborted',
          hasSafetyEvent: true,
          effectiveLevel: 'L2',
        }),
      ]),
    );
    sessionMock.mockResolvedValue(sessionFixture());

    render(<HistoryPage />);

    fireEvent.click(await screen.findByRole('button', { name: '查看「全身力量 A」详情' }));

    expect(await screen.findByRole('heading', { name: '训练历史 · 详情' })).toBeTruthy();
    expect(sessionMock).toHaveBeenCalledWith(SESSION_ID, USER_ID);

    expect(screen.getByText('本次训练因你上报的不适而终止，已记录的组已保存。')).toBeTruthy();
    expect(screen.getByText('4 / 10 · 膝部')).toBeTruthy();
    expect(screen.getByText('恶心或反复呕吐')).toBeTruthy();
    expect(screen.getByText('1. 自重深蹲')).toBeTruthy();
    expect(screen.getByText('12 次 · RPE 6')).toBeTruthy();
    expect(screen.getByText('难度过大')).toBeTruthy();
    expect(screen.getByText('规则集版本')).toBeTruthy();
    expect(screen.getAllByText(/不构成医疗诊断/).length).toBeGreaterThan(0);
    expect(screen.getByRole('button', { name: '返回历史列表' })).toBeTruthy();
    expect(screen.queryByRole('button', { name: '完成本组' })).toBeNull();

    fireEvent.click(screen.getByRole('button', { name: '返回历史列表' }));
    expect(await screen.findByRole('button', { name: '查看「全身力量 A」详情' })).toBeTruthy();
    expect(historyMock).toHaveBeenCalledTimes(1);
  });

  it('详情读取失败展示错误与重试入口', async () => {
    historyMock.mockResolvedValue(pageFixture([itemFixture()]));
    sessionMock
      .mockRejectedValueOnce(new TrackApiError('NOT_FOUND', '会话不存在或非本人', { status: 404 }))
      .mockResolvedValueOnce(
        sessionFixture({ status: 'completed', effectiveLevel: null, latestSafetyEvent: null }),
      );

    render(<HistoryPage />);

    fireEvent.click(await screen.findByRole('button', { name: '查看「全身力量 A」详情' }));

    expect(await screen.findByRole('heading', { name: '无法加载会话详情' })).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: '重试' }));

    expect(await screen.findByText('本次训练未记录安全事件。')).toBeTruthy();
    expect(sessionMock).toHaveBeenCalledTimes(2);
  });
});
