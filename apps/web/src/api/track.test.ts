import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  createIdempotencyKey,
  fetchCurrentTrainingSession,
  fetchTrainingHistory,
  fetchWeeklyStats,
  finishTrainingSession,
  recordTrainingSet,
  startTrainingSession,
  submitTrainingFeedback,
  type TrainingSession,
} from './track';

const USER_ID = '22222222-2222-4222-8222-222222222222';
const SESSION_ID = '0f1b6a3e-2a4a-4a5b-9a5a-0f1b6a3e2a4a';
const PLAN_ID = '8a1f0f4e-2d6a-4c0f-9a5e-1a2b3c4d5e6f';
const EVENT_ID = '5a4b3c2d-1e0f-4a9b-8c7d-6e5f4a3b2c1d';

function jsonResponse(
  status: number,
  body: unknown,
  headers: Record<string, string> = {},
): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json', ...headers },
  });
}

function errorResponse(
  status: number,
  code: string,
  details: unknown[] = [],
  message = '面向用户的提示',
): Response {
  return jsonResponse(status, {
    error: { code, message, details, requestId: 'req-track' },
  });
}

function sessionFixture(): TrainingSession {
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
    plannedSets: 3,
    completedSets: 0,
    skippedSets: 0,
    completionRate: null,
    startedAt: '2026-12-21T08:00:00.000Z',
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

function fetchMock() {
  const mock = vi.fn<typeof fetch>();
  vi.stubGlobal('fetch', mock);
  return mock;
}

beforeEach(() => {
  const store = new Map<string, string>([
    ['fitpulse:auth:access-token', 'test-access-token'],
    ['fitpulse:auth:refresh-token', 'test-refresh-token'],
  ]);
  vi.stubGlobal('localStorage', {
    getItem: (key: string) => store.get(key) ?? null,
    setItem: (key: string, value: string) => void store.set(key, value),
    removeItem: (key: string) => void store.delete(key),
  });
});

afterEach(() => {
  vi.unstubAllGlobals();
});

describe('startTrainingSession', () => {
  it('POST 携带计划定位、web 端来源与 N-03 安全确认字段', async () => {
    const mock = fetchMock().mockResolvedValue(jsonResponse(201, sessionFixture()));

    await startTrainingSession(
      {
        planId: PLAN_ID,
        weekIndex: 1,
        dayOfWeek: 1,
        client: 'web',
        localDate: '2026-12-21',
        safetyStopAcknowledged: true,
        acknowledgedSafetyEventId: EVENT_ID,
      },
      USER_ID,
      'start-abc-123',
    );

    const [url, init] = mock.mock.calls[0] ?? [];
    expect(url).toBe('/api/v1/training-sessions');
    expect(init?.method).toBe('POST');
    expect(init?.cache).toBe('no-store');
    expect(JSON.parse(String(init?.body))).toEqual({
      planId: PLAN_ID,
      weekIndex: 1,
      dayOfWeek: 1,
      client: 'web',
      localDate: '2026-12-21',
      safetyStopAcknowledged: true,
      acknowledgedSafetyEventId: EVENT_ID,
    });
    const headers = init?.headers as Record<string, string>;
    expect(headers.Authorization).toBe('Bearer test-access-token');
    expect(headers['X-Request-Id']).toMatch(/^web-track-/);
    expect(headers['Idempotency-Key']).toBe('start-abc-123');
  });

  it('400 SAFETY_ACK_REQUIRED 保留事件 ID 与窗口，便于展示确认勾选', async () => {
    fetchMock().mockResolvedValue(
      errorResponse(400, 'SAFETY_ACK_REQUIRED', [
        {
          field: 'safetyStopAcknowledged',
          message: '24–72h 窗口内必须显式确认',
          window: '24_72h',
          safetyEventId: EVENT_ID,
          eventAt: '2026-12-20T10:00:00.000Z',
          reason: 'SAFETY_ACK_REQUIRED',
        },
      ]),
    );

    await expect(
      startTrainingSession({ planId: PLAN_ID, weekIndex: 1, dayOfWeek: 1 }, USER_ID),
    ).rejects.toMatchObject({
      name: 'TrackApiError',
      code: 'SAFETY_ACK_REQUIRED',
      status: 400,
      details: [
        expect.objectContaining({
          field: 'safetyStopAcknowledged',
          safetyEventId: EVENT_ID,
          window: '24_72h',
        }),
      ],
    });
  });

  it('409 SESSION_SAFETY_COOLDOWN 解析 retryAfterSec 与事件 ID', async () => {
    fetchMock().mockResolvedValue(
      errorResponse(409, 'SESSION_SAFETY_COOLDOWN', [
        {
          field: 'sessionSafetyCooldown',
          message: '冷却期内不可开始训练',
          reason: 'RECENT_SAFETY_STOP',
          safetyEventId: EVENT_ID,
          window: '0_24h',
        },
        { field: 'retryAfterSec', message: '冷却剩余秒数', retryAfterSec: 7200 },
      ]),
    );

    await expect(
      startTrainingSession({ planId: PLAN_ID, weekIndex: 1, dayOfWeek: 1 }, USER_ID),
    ).rejects.toMatchObject({
      code: 'SESSION_SAFETY_COOLDOWN',
      details: [
        expect.objectContaining({ safetyEventId: EVENT_ID }),
        expect.objectContaining({ retryAfterSec: 7200 }),
      ],
    });
  });
});

describe('组记录、反馈与打卡', () => {
  it('recordTrainingSet 按 exerciseIndex + setIndex 提交替换动作', async () => {
    const mock = fetchMock().mockResolvedValue(
      jsonResponse(201, {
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
          recordedAt: '2026-12-21T08:10:00.000Z',
          timestampCorrected: false,
        },
        progress: { plannedSets: 3, completedSets: 1, skippedSets: 0, completionRate: 0.3333 },
      }),
    );

    const result = await recordTrainingSet(
      SESSION_ID,
      {
        exerciseIndex: 0,
        setIndex: 1,
        status: 'completed',
        performedExerciseId: 'ex_chair_squat',
      },
      USER_ID,
    );

    expect(result.progress.completedSets).toBe(1);
    const [url, init] = mock.mock.calls[0] ?? [];
    expect(url).toBe(`/api/v1/training-sessions/${SESSION_ID}/sets`);
    expect(JSON.parse(String(init?.body))).toEqual({
      exerciseIndex: 0,
      setIndex: 1,
      status: 'completed',
      performedExerciseId: 'ex_chair_squat',
    });
  });

  it('REPLACEMENT_NOT_ALLOWED 保留 RP 原因码', async () => {
    fetchMock().mockResolvedValue(
      errorResponse(409, 'REPLACEMENT_NOT_ALLOWED', [
        { field: 'performedExerciseId', message: '未通过复核', reason: 'RP-04' },
      ]),
    );

    await expect(
      recordTrainingSet(
        SESSION_ID,
        { exerciseIndex: 0, setIndex: 1, status: 'completed', performedExerciseId: 'ex_unknown' },
        USER_ID,
      ),
    ).rejects.toMatchObject({
      code: 'REPLACEMENT_NOT_ALLOWED',
      details: [expect.objectContaining({ reason: 'RP-04' })],
    });
  });

  it('submitTrainingFeedback 上报疼痛与端侧等级', async () => {
    const mock = fetchMock().mockResolvedValue(
      jsonResponse(201, {
        eventId: EVENT_ID,
        clientLevel: 'L2',
        serverLevel: 'L2',
        effectiveLevel: 'L2',
        levelSource: 'max',
        action: 'stopped_exercise',
        messageCode: 'SAFETY_WARN_MODERATE_PAIN',
        message: '你上报了中度疼痛。',
        emergencyAdvice: false,
        safetyTriggerVersion: 'safety-trigger-v1',
        safetyCopyVersion: 'safety-copy-v1',
        sessionStatus: 'in_progress',
        recorded: true,
        sessionUpdatePending: false,
        recordedAt: '2026-12-21T08:20:00.000Z',
      }),
    );

    const result = await submitTrainingFeedback(
      SESSION_ID,
      {
        type: 'pain',
        painScore: 5,
        painArea: 'lower_back',
        symptomCodes: [],
        clientLevel: 'L2',
      },
      USER_ID,
    );

    expect(result.effectiveLevel).toBe('L2');
    const [url, init] = mock.mock.calls[0] ?? [];
    expect(url).toBe(`/api/v1/training-sessions/${SESSION_ID}/feedback`);
    expect(JSON.parse(String(init?.body))).toMatchObject({ painScore: 5, clientLevel: 'L2' });
  });

  it('400 EMPTY_FEEDBACK 保留错误码，便于端侧拦截空反馈', async () => {
    fetchMock().mockResolvedValue(
      errorResponse(400, 'EMPTY_FEEDBACK', [
        { field: 'painScore', message: '至少提供疼痛分值、症状或 RPE 之一' },
      ]),
    );

    await expect(
      submitTrainingFeedback(SESSION_ID, { symptomCodes: [] }, USER_ID),
    ).rejects.toMatchObject({
      name: 'TrackApiError',
      code: 'EMPTY_FEEDBACK',
      status: 400,
      details: [expect.objectContaining({ field: 'painScore' })],
    });
  });

  it('finishTrainingSession 必须携带 Idempotency-Key 与 version', async () => {
    const mock = fetchMock().mockResolvedValue(
      jsonResponse(201, {
        sessionId: SESSION_ID,
        status: 'completed',
        sessionCompleted: true,
        plannedSets: 9,
        completedSets: 8,
        skippedSets: 1,
        completionRate: 0.8889,
        validCompletion: true,
        durationSec: 2400,
        sessionRpe: 7,
        endedAt: '2026-12-21T09:00:00.000Z',
        effectiveLevel: null,
        safetyTriggered: false,
        safetyNotice: null,
        stopReason: null,
        safetyTriggerVersion: 'safety-trigger-v1',
        safetyCopyVersion: 'safety-copy-v1',
        disclaimer: '本训练记录仅用于健身参考。',
      }),
    );

    const result = await finishTrainingSession(
      SESSION_ID,
      { sessionRpe: 7, painScore: 0, client: 'web', version: 5 },
      USER_ID,
      'finish-abc-123',
    );

    expect(result.completionRate).toBe(0.8889);
    const [url, init] = mock.mock.calls[0] ?? [];
    expect(url).toBe(`/api/v1/training-sessions/${SESSION_ID}/finish`);
    expect((init?.headers as Record<string, string>)['Idempotency-Key']).toBe('finish-abc-123');
    expect(JSON.parse(String(init?.body))).toMatchObject({ sessionRpe: 7, version: 5 });
  });

  it('finish 命中 L3 返回 SESSION_STATE_CONFLICT 与 FINISH_SAFETY_STOP', async () => {
    fetchMock().mockResolvedValue(
      errorResponse(409, 'SESSION_STATE_CONFLICT', [
        {
          field: 'effectiveLevel',
          message: '本次上报触发 L3 安全终止',
          reason: 'FINISH_SAFETY_STOP',
          action: 'abort_session',
          effectiveLevel: 'L3',
          sessionStatus: 'aborted',
          sessionCompleted: false,
          safetyEventId: EVENT_ID,
          sessionUpdatePending: false,
        },
      ]),
    );

    await expect(
      finishTrainingSession(
        SESSION_ID,
        { sessionRpe: 7, painScore: 5, painArea: 'chest', version: 5 },
        USER_ID,
        'finish-abc-123',
      ),
    ).rejects.toMatchObject({
      code: 'SESSION_STATE_CONFLICT',
      details: [
        expect.objectContaining({
          reason: 'FINISH_SAFETY_STOP',
          effectiveLevel: 'L3',
          sessionCompleted: false,
        }),
      ],
    });
  });
});

describe('会话读取与周统计', () => {
  it('fetchCurrentTrainingSession 读取当前会话并携带身份头', async () => {
    const mock = fetchMock().mockResolvedValue(jsonResponse(200, sessionFixture()));

    await fetchCurrentTrainingSession(USER_ID);

    const [url, init] = mock.mock.calls[0] ?? [];
    expect(url).toBe('/api/v1/training-sessions/current');
    expect((init?.headers as Record<string, string>).Authorization).toBe(
      'Bearer test-access-token',
    );
  });

  it('fetchWeeklyStats 默认 8 周，可指定周数', async () => {
    const mock = fetchMock().mockImplementation(async () =>
      jsonResponse(200, {
        planId: PLAN_ID,
        planVersion: 1,
        goal: 'fat_loss',
        weekCount: 8,
        weeks: [],
        streak: { currentWeeks: 0, longestWeeks: 0 },
        disclaimer: '本训练记录仅用于健身参考。',
      }),
    );

    await fetchWeeklyStats(USER_ID);
    await fetchWeeklyStats(USER_ID, 4);

    expect(mock.mock.calls[0]?.[0]).toBe('/api/v1/training-stats/weekly');
    expect(mock.mock.calls[1]?.[0]).toBe('/api/v1/training-stats/weekly?weeks=4');
  });

  it('网络异常映射为 NETWORK_ERROR，不伪造成功', async () => {
    fetchMock().mockRejectedValue(new Error('offline'));

    await expect(fetchCurrentTrainingSession(USER_ID)).rejects.toMatchObject({
      code: 'NETWORK_ERROR',
    });
  });
});

describe('createIdempotencyKey', () => {
  it('生成符合 8–128 位字符与字符集约束的键', () => {
    const key = createIdempotencyKey('finish');
    expect(key).toMatch(/^[A-Za-z0-9._:-]{8,128}$/);
    expect(key.startsWith('finish-')).toBe(true);
  });
});

describe('fetchTrainingHistory', () => {
  const historyItem = {
    id: SESSION_ID,
    startedAt: '2026-12-20T02:00:00.000Z',
    endedAt: '2026-12-20T02:30:00.000Z',
    planId: PLAN_ID,
    planVersion: 1,
    weekIndex: 2,
    dayOfWeek: 3,
    sessionTitle: '全身力量 A',
    sessionType: 'training',
    status: 'aborted',
    completionRate: 0.5,
    plannedSets: 10,
    completedSets: 5,
    durationSec: 1800,
    sessionRpe: 6,
    hasSafetyEvent: true,
    effectiveLevel: 'L2',
    planSuperseded: false,
  };

  it('keyset 游标分页并原样传递 from/status 筛选', async () => {
    const mock = fetchMock().mockResolvedValue(
      jsonResponse(200, {
        items: [historyItem],
        limit: 20,
        hasMore: true,
        nextCursor: 'cursor-2',
        filters: { from: '2026-11-01T00:00:00.000Z', to: null, status: 'aborted' },
        disclaimer: '训练历史由服务端计算，不构成医疗诊断。',
      }),
    );

    const page = await fetchTrainingHistory(
      {
        cursor: 'cursor-1',
        limit: 20,
        from: '2026-11-01T00:00:00.000Z',
        status: 'aborted',
      },
      USER_ID,
    );

    const [rawUrl, init] = mock.mock.calls[0] ?? [];
    const url = new URL(String(rawUrl), 'http://localhost');
    expect(url.pathname).toBe('/api/v1/training-sessions/history');
    expect(url.searchParams.get('cursor')).toBe('cursor-1');
    expect(url.searchParams.get('limit')).toBe('20');
    expect(url.searchParams.get('from')).toBe('2026-11-01T00:00:00.000Z');
    expect(url.searchParams.get('status')).toBe('aborted');
    expect(url.searchParams.get('to')).toBeNull();
    expect(init?.method).toBe('GET');
    expect(init?.cache).toBe('no-store');
    expect((init?.headers as Record<string, string>).Authorization).toBe(
      'Bearer test-access-token',
    );
    expect(page.nextCursor).toBe('cursor-2');
    expect(page.items[0]?.status).toBe('aborted');
    expect(page.items[0]?.hasSafetyEvent).toBe(true);
  });

  it('无筛选时不带多余查询参数，400 校验错误按 code 抛出', async () => {
    const mock = fetchMock().mockResolvedValueOnce(
      jsonResponse(200, {
        items: [],
        limit: 20,
        hasMore: false,
        nextCursor: null,
        filters: { from: null, to: null, status: null },
        disclaimer: '训练历史由服务端计算，不构成医疗诊断。',
      }),
    );

    await fetchTrainingHistory({}, USER_ID);
    expect(mock.mock.calls[0]?.[0]).toBe('/api/v1/training-sessions/history');

    mock.mockResolvedValueOnce(
      errorResponse(400, 'VALIDATION_ERROR', [{ field: 'cursor', message: '非法游标' }]),
    );

    await expect(fetchTrainingHistory({ cursor: 'bad' }, USER_ID)).rejects.toMatchObject({
      code: 'VALIDATION_ERROR',
      status: 400,
    });
  });
});
