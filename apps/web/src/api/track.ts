/**
 * 训练执行与记录 API 客户端（R-TRACK-001）。
 * 契约：docs/tech/R-TRACK-001-training-api.openapi.yaml v2.1.0。
 *
 * - 端侧只上报执行事实：组记录、不适反馈、打卡；完成度、安全等级由服务端计算，端侧不复算。
 * - 错误统一按 `error.code` 分支，不解析 message；`details` 里的原因码用于安全引导。
 * - 训练记录含健康数据，请求固定 `cache: 'no-store'`，响应不落地缓存。
 */

import type { Equipment, ExercisePattern, PlanIntensity } from './plan';
import type { Goal, ValidationErrorDetail } from './profile';

export type SessionStatus = 'in_progress' | 'completed' | 'aborted' | 'skipped' | 'auto_closed';
export type SessionType = 'training' | 'active_recovery';
export type SetStatus = 'completed' | 'skipped';
export type SkipReason = 'too_hard' | 'equipment_unavailable' | 'pain' | 'no_time' | 'other';
export type TrackClient = 'web' | 'mini' | 'unknown';
export type SafetyLevel = 'none' | 'L1' | 'L2' | 'L3';
export type SafetyLevelSource = 'client' | 'server' | 'max';
export type SafetyAction = 'continued' | 'stopped_exercise' | 'aborted_session';

/** 疼痛部位（PRD FB-12，不采集自由描述） */
export const PAIN_AREAS = [
  'chest',
  'head',
  'neck',
  'shoulder',
  'lower_back',
  'elbow',
  'wrist',
  'hip',
  'knee',
  'ankle',
  'abdomen',
  'other',
] as const;
export type PainArea = (typeof PAIN_AREAS)[number];

/** 异常症状（PRD FB-13；未知码服务端按 L3 处理） */
export const SYMPTOM_CODES = [
  'chest_pain',
  'syncope',
  'severe_dyspnea',
  'palpitations',
  'stroke_signs',
  'severe_headache',
  'vision_change',
  'severe_bleeding',
  'anaphylaxis',
  'nausea',
  'numbness',
  'pregnancy_red_flag',
  'wound_red_flag',
  'other',
] as const;
export type SymptomCode = (typeof SYMPTOM_CODES)[number];

export interface SessionExercise {
  exerciseIndex: number;
  exerciseId: string;
  name: string;
  sets: number;
  reps: { min: number; max: number } | null;
  durationSec: number | null;
  restSec: number;
  equipment: Equipment;
  pattern: ExercisePattern;
  intensity: PlanIntensity;
  alternatives: Array<{ exerciseId: string; name: string }>;
  contraindicationFlags: string[];
}

export interface TrainingSet {
  exerciseIndex: number;
  exerciseId: string;
  exerciseName: string;
  setIndex: number;
  status: SetStatus;
  actualReps: number | null;
  actualDurationSec: number | null;
  actualLoadKg: number | null;
  rpe: number | null;
  performedExerciseId: string | null;
  replacedFromExerciseId: string | null;
  skipReason: SkipReason | null;
  recordedAt: string;
  timestampCorrected: boolean;
}

export interface LatestSafetyEvent {
  id: string;
  effectiveLevel: SafetyLevel;
  serverRecordedAt: string;
}

export interface SafetyCooldown {
  window: 'none' | '0_24h' | '24_72h';
  eventId: string | null;
  retryAfterSec: number;
}

export interface TrainingSession {
  id: string;
  sessionId: string;
  sessionKey: string;
  status: SessionStatus;
  planId: string;
  planVersion: number;
  profileVersion: number;
  rulesetVersion: string;
  weekIndex: number;
  dayOfWeek: number;
  sessionTitle: string;
  sessionType: SessionType;
  plannedSets: number;
  completedSets: number;
  skippedSets: number;
  completionRate: number | null;
  startedAt: string;
  endedAt: string | null;
  durationSec: number | null;
  sessionRpe: number | null;
  painScore: number | null;
  painArea: PainArea | null;
  symptomCodes: SymptomCode[];
  stopReason: 'red_flag' | 'user_quit' | 'timeout' | 'plan_stale' | null;
  staleDuringSession: boolean;
  profileChangedDuring: boolean;
  rulesetChangedDuring: boolean;
  planSuperseded: boolean;
  client: TrackClient;
  disclaimer: string;
  disclaimerVersion: string;
  safetyTriggerVersion: string;
  safetyCopyVersion: string;
  safetyTriggerManifest: unknown;
  sessionCompleted: boolean;
  effectiveLevel: SafetyLevel | null;
  levelSource: SafetyLevelSource | null;
  continuedAfterSafetyStop: boolean;
  safetyCooldownNotice: boolean;
  safetyStopAcknowledgedAt: string | null;
  acknowledgedSafetyEventId: string | null;
  latestSafetyEvent: LatestSafetyEvent | null;
  safetyCooldown: SafetyCooldown;
  recoveryTrimmed: boolean;
  recoveryPolicyVersion: string | null;
  trimmedExerciseIds: string[];
  version: number;
  exercises: SessionExercise[];
  sets?: TrainingSet[];
}

export interface TrainingProgress {
  plannedSets: number;
  completedSets: number;
  skippedSets: number;
  completionRate: number | null;
}

export interface RecordSetRequest {
  exerciseIndex: number;
  setIndex: number;
  status: SetStatus;
  actualReps?: number;
  actualLoadKg?: number;
  actualDurationSec?: number;
  rpe?: number;
  /** 仅允许计划 alternatives；服务端按动作库标签重新复核 */
  performedExerciseId?: string;
  skipReason?: SkipReason;
  recordedAt?: string;
  clientSeq?: string;
}

export interface RecordSetResult {
  set: TrainingSet;
  progress: TrainingProgress;
}

export interface FeedbackRequest {
  type?: 'pain' | 'symptom';
  painScore?: number;
  painArea?: PainArea;
  symptomCodes?: string[];
  clientLevel?: SafetyLevel;
  sessionRpe?: number;
  continuedAfterWarning?: boolean;
  occurredAt?: string;
  eventId?: string;
  symptomDetailLost?: boolean;
  reasonCategory?: string;
  clientSeq?: string;
}

export interface FeedbackResult {
  eventId: string;
  clientLevel: SafetyLevel | null;
  serverLevel: SafetyLevel;
  effectiveLevel: SafetyLevel;
  levelSource: SafetyLevelSource | null;
  action: SafetyAction;
  messageCode: string | null;
  message: string | null;
  emergencyAdvice: boolean;
  safetyTriggerVersion: string;
  safetyCopyVersion: string;
  sessionStatus: SessionStatus;
  recorded: boolean;
  sessionUpdatePending: boolean;
  recordedAt: string;
}

export interface FinishRequest {
  sessionRpe: number;
  painScore: number;
  painArea?: PainArea;
  symptomCodes?: string[];
  client?: TrackClient;
  version: number;
}

export interface FinishResult {
  sessionId: string;
  status: SessionStatus;
  sessionCompleted: boolean;
  plannedSets: number;
  completedSets: number;
  skippedSets: number;
  completionRate: number | null;
  validCompletion: boolean;
  durationSec: number;
  sessionRpe: number;
  endedAt: string;
  effectiveLevel: SafetyLevel | null;
  safetyTriggered: boolean;
  safetyNotice: string | null;
  stopReason: 'red_flag' | 'user_quit' | 'timeout' | 'plan_stale' | null;
  safetyTriggerVersion: string;
  safetyCopyVersion: string;
  disclaimer: string;
}

/** 历史列表允许的已结束状态（进行中会话不在历史列表） */
export type TrainingHistoryStatus = 'completed' | 'aborted' | 'skipped' | 'auto_closed';

/** 历史摘要：不含疼痛/症状明细，详情复用 GET /training-sessions/{id} */
export interface TrainingHistoryItem {
  id: string;
  startedAt: string;
  endedAt: string | null;
  planId: string;
  planVersion: number;
  weekIndex: number;
  dayOfWeek: number;
  sessionTitle: string;
  sessionType: SessionType;
  status: TrainingHistoryStatus;
  completionRate: number | null;
  plannedSets: number;
  completedSets: number;
  durationSec: number | null;
  sessionRpe: number | null;
  hasSafetyEvent: boolean;
  effectiveLevel: SafetyLevel | null;
  /** 所属计划已被重新生成替代（PRD HI-04，展示「旧计划 vX」） */
  planSuperseded: boolean;
}

export interface TrainingHistoryFilters {
  from: string | null;
  to: string | null;
  status: TrainingHistoryStatus | null;
}

/** keyset 游标分页：倒序 startedAt DESC, id DESC，不使用 offset */
export interface TrainingHistoryPage {
  items: TrainingHistoryItem[];
  limit: number;
  hasMore: boolean;
  nextCursor: string | null;
  filters: TrainingHistoryFilters;
  disclaimer: string;
}

export interface TrainingHistoryQuery {
  /** 上一页返回的 nextCursor（不透明字符串） */
  cursor?: string;
  limit?: number;
  /** 起始时间（含），ISO 8601 */
  from?: string;
  /** 结束时间（不含），ISO 8601 */
  to?: string;
  status?: TrainingHistoryStatus;
}

export interface WeeklySessionStat {
  weekStart: string;
  weekEnd: string;
  planWeekIndex: number | null;
  plannedSessions: number;
  completedSessions: number;
  validCompletedSessions: number;
  completionRate: number | null;
  totalDurationSec: number;
  totalCompletedSets: number;
  averageRpe: number | null;
  hasSafetyEvent: boolean;
  isCurrent: boolean;
}

export interface WeeklyStats {
  planId: string | null;
  planVersion: number | null;
  goal: Goal | null;
  weekCount: number;
  weeks: WeeklySessionStat[];
  streak: { currentWeeks: number; longestWeeks: number };
  disclaimer: string;
}

/** 错误明细：在通用 field/message 之外携带安全引导所需的稳定原因码 */
export interface TrackErrorDetail extends ValidationErrorDetail {
  reason?: string;
  sessionId?: string;
  retryAfterSec?: number;
  lastSafetyStopAt?: string | null;
  effectiveLevel?: SafetyLevel | null;
  sessionStatus?: SessionStatus;
  safetyEventId?: string;
  window?: '0_24h' | '24_72h';
  eventAt?: string;
  latestSafetyEventId?: string | null;
  requestedSafetyEventId?: string;
  action?: string;
  sessionCompleted?: boolean;
  sessionUpdatePending?: boolean;
}

export const TRACK_ERROR_CODES = [
  'VALIDATION_ERROR',
  /** 不适反馈未携带疼痛分值、症状或 RPE，服务端拒绝落库（R-TRACK-005） */
  'EMPTY_FEEDBACK',
  'UNAUTHENTICATED',
  'NOT_FOUND',
  'FORBIDDEN',
  'CONFLICT',
  'VERSION_CONFLICT',
  'START_BLOCKED',
  'SESSION_IN_PROGRESS',
  'SESSION_STATE_CONFLICT',
  'SESSION_SAFETY_COOLDOWN',
  'SAFETY_ACK_REQUIRED',
  'SAFETY_EVENT_CHANGED',
  'RECOVERY_PLAN_UNAVAILABLE',
  'REPLACEMENT_NOT_ALLOWED',
  'CLIENT_PAYLOAD_INVALID',
  'RECORDING_UNAVAILABLE',
  'RULESET_CHANGED',
  'PLAN_GENERATION_UNAVAILABLE',
  'INTERNAL_ERROR',
] as const;
export type TrackApiErrorCode = (typeof TRACK_ERROR_CODES)[number];
export type TrackErrorCode = TrackApiErrorCode | 'NETWORK_ERROR' | 'TIMEOUT' | 'UNKNOWN_ERROR';

export class TrackApiError extends Error {
  readonly code: TrackErrorCode;
  readonly status: number;
  readonly details: TrackErrorDetail[];
  readonly requestId: string | null;

  constructor(
    code: TrackErrorCode,
    message: string,
    options: {
      status?: number;
      details?: TrackErrorDetail[];
      requestId?: string | null;
    } = {},
  ) {
    super(message);
    this.name = 'TrackApiError';
    this.code = code;
    this.status = options.status ?? 0;
    this.details = options.details ?? [];
    this.requestId = options.requestId ?? null;
  }
}

const API_BASE_URL = (import.meta.env.VITE_API_BASE_URL ?? '').replace(/\/+$/, '');
const DEFAULT_TIMEOUT_MS = 10_000;

interface ErrorBody {
  error?: {
    code?: string;
    message?: string;
    details?: TrackErrorDetail[];
    requestId?: string;
  };
}

interface RequestOptions {
  method: 'GET' | 'POST';
  userId: string;
  body?: unknown;
  timeoutMs?: number;
  idempotencyKey?: string;
}

function isTrackApiErrorCode(value: string): value is TrackApiErrorCode {
  return (TRACK_ERROR_CODES as readonly string[]).includes(value);
}

function createRequestId(): string {
  return `web-track-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`;
}

const STATUS_FALLBACK_CODE: Record<number, TrackApiErrorCode> = {
  400: 'VALIDATION_ERROR',
  401: 'UNAUTHENTICATED',
  403: 'FORBIDDEN',
  404: 'NOT_FOUND',
  409: 'CONFLICT',
  503: 'RECORDING_UNAVAILABLE',
  500: 'INTERNAL_ERROR',
};

function toApiError(
  status: number,
  payload: unknown,
  headerRequestId: string | null,
): TrackApiError {
  const body = (payload ?? {}) as ErrorBody;
  const rawCode = body.error?.code ?? '';
  const code: TrackErrorCode = isTrackApiErrorCode(rawCode)
    ? rawCode
    : (STATUS_FALLBACK_CODE[status] ?? 'UNKNOWN_ERROR');
  return new TrackApiError(code, body.error?.message ?? '训练记录服务返回错误', {
    status,
    details: body.error?.details ?? [],
    requestId: body.error?.requestId ?? headerRequestId,
  });
}

async function request<T>(path: string, options: RequestOptions): Promise<T> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), options.timeoutMs ?? DEFAULT_TIMEOUT_MS);
  const headers: Record<string, string> = {
    Accept: 'application/json',
    'X-User-Id': options.userId,
    'X-Request-Id': createRequestId(),
  };
  if (options.body !== undefined) {
    headers['Content-Type'] = 'application/json; charset=utf-8';
  }
  if (options.idempotencyKey) {
    headers['Idempotency-Key'] = options.idempotencyKey;
  }

  try {
    const response = await fetch(`${API_BASE_URL}${path}`, {
      method: options.method,
      headers,
      body: options.body === undefined ? undefined : JSON.stringify(options.body),
      cache: 'no-store',
      signal: controller.signal,
    });

    const raw = await response.text();
    let payload: unknown = null;
    if (raw) {
      try {
        payload = JSON.parse(raw) as unknown;
      } catch {
        payload = null;
      }
    }

    if (!response.ok) {
      throw toApiError(response.status, payload, response.headers.get('x-request-id'));
    }
    if (payload === null) {
      throw new TrackApiError('UNKNOWN_ERROR', '服务响应为空或不是合法 JSON', {
        status: response.status,
      });
    }
    return payload as T;
  } catch (error) {
    if (error instanceof TrackApiError) {
      throw error;
    }
    if (error instanceof DOMException && error.name === 'AbortError') {
      throw new TrackApiError('TIMEOUT', '训练记录请求超时，请检查网络后重试');
    }
    throw new TrackApiError(
      'NETWORK_ERROR',
      `无法访问训练记录服务：${error instanceof Error ? error.message : '未知网络错误'}`,
    );
  } finally {
    clearTimeout(timer);
  }
}

export interface StartSessionInput {
  planId: string;
  weekIndex: number;
  dayOfWeek: number;
  client?: TrackClient;
  localDate?: string;
  /** N-03：24–72h 窗口必须显式为 true */
  safetyStopAcknowledged?: boolean;
  /** N-03：绑定已确认的最近 L3 事件 */
  acknowledgedSafetyEventId?: string;
}

/** 开始训练：服务端独立复算 startAllowed 与冷却窗口 */
export async function startTrainingSession(
  input: StartSessionInput,
  userId: string,
  idempotencyKey?: string,
): Promise<TrainingSession> {
  return request<TrainingSession>('/api/v1/training-sessions', {
    method: 'POST',
    userId,
    body: input,
    idempotencyKey,
  });
}

/** 当前进行中的会话（多端续训）；无会话返回 404 NOT_FOUND */
export async function fetchCurrentTrainingSession(userId: string): Promise<TrainingSession> {
  return request<TrainingSession>('/api/v1/training-sessions/current', { method: 'GET', userId });
}

export async function fetchTrainingSession(
  sessionId: string,
  userId: string,
): Promise<TrainingSession> {
  return request<TrainingSession>(
    `/api/v1/training-sessions/${encodeURIComponent(sessionId)}`,
    { method: 'GET', userId },
  );
}

/** 记录一组：按 exerciseIndex + setIndex 幂等覆盖 */
export async function recordTrainingSet(
  sessionId: string,
  input: RecordSetRequest,
  userId: string,
): Promise<RecordSetResult> {
  return request<RecordSetResult>(
    `/api/v1/training-sessions/${encodeURIComponent(sessionId)}/sets`,
    { method: 'POST', userId, body: input },
  );
}

/** 不适上报：红旗/疼痛≥7 服务端置 aborted（事件独立事务先落库） */
export async function submitTrainingFeedback(
  sessionId: string,
  input: FeedbackRequest,
  userId: string,
): Promise<FeedbackResult> {
  return request<FeedbackResult>(
    `/api/v1/training-sessions/${encodeURIComponent(sessionId)}/feedback`,
    { method: 'POST', userId, body: input },
  );
}

/** 结束打卡：Idempotency-Key 必填；命中 L3 返回 409 且不得 completed */
export async function finishTrainingSession(
  sessionId: string,
  input: FinishRequest,
  userId: string,
  idempotencyKey: string,
): Promise<FinishResult> {
  return request<FinishResult>(
    `/api/v1/training-sessions/${encodeURIComponent(sessionId)}/finish`,
    { method: 'POST', userId, body: input, idempotencyKey },
  );
}

/** 训练历史列表：keyset 游标分页，筛选 from/to/status 原样回传服务端 */
export async function fetchTrainingHistory(
  query: TrainingHistoryQuery,
  userId: string,
): Promise<TrainingHistoryPage> {
  const search = new URLSearchParams();
  if (query.cursor) {
    search.set('cursor', query.cursor);
  }
  if (query.limit !== undefined) {
    search.set('limit', String(query.limit));
  }
  if (query.from) {
    search.set('from', query.from);
  }
  if (query.to) {
    search.set('to', query.to);
  }
  if (query.status) {
    search.set('status', query.status);
  }
  const suffix = search.toString();
  return request<TrainingHistoryPage>(
    `/api/v1/training-sessions/history${suffix ? `?${suffix}` : ''}`,
    { method: 'GET', userId },
  );
}

/** 周训练统计（默认最近 8 个自然周，服务端按 Asia/Shanghai 计算） */
export async function fetchWeeklyStats(userId: string, weeks = 8): Promise<WeeklyStats> {
  const query = weeks === 8 ? '' : `?weeks=${weeks}`;
  return request<WeeklyStats>(`/api/v1/training-stats/weekly${query}`, {
    method: 'GET',
    userId,
  });
}

/** 生成符合契约的幂等键（8–128 位字母数字与 . _ : -） */
export function createIdempotencyKey(prefix: string): string {
  const random = Math.random().toString(36).slice(2, 10);
  return `${prefix}-${Date.now().toString(36)}-${random}`;
}
