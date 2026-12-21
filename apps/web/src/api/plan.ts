/**
 * 训练计划 API 客户端（R-PLAN-001）。
 * 契约：docs/tech/R-PLAN-001-plan-api.openapi.yaml（前端不修改契约，仅按 error.code 分支）。
 *
 * - 生成：POST /api/v1/plans，请求体仅 `{ profileVersion }`；健康/风险/同意字段由服务端读取画像。
 * - 当前计划：GET /api/v1/plans/current（无 active 计划返回 404 NOT_FOUND）。
 * - 计划详情：GET /api/v1/plans/{planId}（owner 校验，非本人同样 404）。
 * - 身份与追踪：`X-User-Id`（ADR-001 D4 过渡方案）与 `X-Request-Id`。
 * - 健康相关响应禁止缓存，请求固定 `cache: 'no-store'`。
 */

import type { Goal, ValidationErrorDetail } from './profile';

export type PlanStatus = 'active' | 'superseded';
/** 执行准入阻断码（R-PLAN-001 v1.4）：端侧只按码引导，不解析文案 */
export type StartBlockReason =
  | 'MEDICAL_CLEARANCE_REQUIRED'
  | 'PROFILE_CHANGED'
  | 'RULESET_CHANGED';
export type PlanGenerator = 'llm' | 'rule_baseline';
export type PlanPhase = 'adaptation' | 'accumulation' | 'deload';
export type SessionType = 'training' | 'active_recovery';
export type RestrictionLevel = 'none' | 'caution' | 'medical_clearance_required';
export type ExercisePattern = 'squat' | 'hinge' | 'push' | 'pull' | 'core' | 'aerobic' | 'mobility';
export type Equipment =
  'bodyweight' | 'band' | 'dumbbell' | 'machine' | 'barbell' | 'kettlebell' | 'cardio_machine';

export type IntensityType = 'rpe' | 'hr_zone' | 'percent_1rm';
export type ExplanationSource = 'risk' | 'profile' | 'progression' | 'fallback';

export interface PlanGenerationMeta {
  rulesetVersion: string;
  promptVersion: string;
  generationTraceId: string;
  generatedAt: string;
  inputDigest: string;
  generator: PlanGenerator;
  llmModel?: string;
}

export interface PlanRestriction {
  code: string;
  action: string;
  maxRpe?: number;
  maxHrPct?: number;
  message: string;
}

export interface PlanIntensity {
  type: IntensityType;
  min: number;
  max: number;
}

export interface PlanExerciseAlternative {
  exerciseId: string;
  name: string;
}

export interface PlanExercise {
  exerciseId: string;
  name: string;
  pattern: ExercisePattern;
  primaryMuscles: string[];
  equipment: Equipment;
  sets: number;
  reps?: { min: number; max: number };
  durationSec?: number;
  intensity: PlanIntensity;
  restSec: number;
  tempo?: string;
  alternatives: PlanExerciseAlternative[];
  contraindicationFlags: string[];
  notes?: string;
}

export interface PlanBlock {
  type: 'warmup' | 'main' | 'cooldown';
  durationMinutes: number;
  items?: Array<{ name: string; durationSec: number }>;
  exercises?: PlanExercise[];
}

export interface PlanSession {
  dayOfWeek: number;
  sessionType: SessionType;
  title: string;
  durationMinutes: number;
  blocks: PlanBlock[];
}

export interface PlanWeek {
  weekIndex: number;
  phase: PlanPhase;
  targetRpe: number;
  volumeFactor: number;
  sessions: PlanSession[];
}

export interface PlanExplanation {
  code: string;
  text: string;
  source: ExplanationSource;
}

export interface GeneratedPlan {
  id: string;
  profileId: string;
  profileVersion: number;
  status: PlanStatus;
  generator: PlanGenerator;
  generationMeta: PlanGenerationMeta;
  rulesetVersion: string;
  goal: Goal;
  goalCycleWeeks: number;
  restrictionLevel: RestrictionLevel;
  restrictions: PlanRestriction[];
  weeks: PlanWeek[];
  explanations: PlanExplanation[];
  disclaimer: string;
  /** 契约要求返回；缺失时按可执行处理（服务端读取时才动态计算） */
  executable?: boolean;
  /** 执行准入：只有 true 才允许开始训练；与 executable 解耦 */
  startAllowed?: boolean;
  startBlockReasons?: StartBlockReason[];
  staleNotice?: string;
  version: number;
  createdAt: string;
  updatedAt: string;
}

export const PLAN_ERROR_CODES = [
  'VALIDATION_ERROR',
  'UNAUTHENTICATED',
  'PROFILE_NOT_FOUND',
  'NOT_FOUND',
  'PROFILE_INACTIVE',
  'PROFILE_INCOMPLETE',
  'CONSENT_REQUIRED',
  'GUARDIAN_CONSENT_REQUIRED',
  'AGE_NOT_SUPPORTED',
  'PROFILE_CHANGED',
  'RISK_EVALUATION_MISSING',
  'GENERATION_IN_PROGRESS',
  'RISK_BLOCKED',
  'RULESET_CHANGED',
  'PLAN_GENERATION_UNAVAILABLE',
  'INTERNAL_ERROR',
] as const;
export type PlanApiErrorCode = (typeof PLAN_ERROR_CODES)[number];

export type PlanErrorCode = PlanApiErrorCode | 'NETWORK_ERROR' | 'TIMEOUT' | 'UNKNOWN_ERROR';

export class PlanApiError extends Error {
  readonly code: PlanErrorCode;
  readonly status: number;
  readonly details: ValidationErrorDetail[];
  readonly requestId: string | null;

  constructor(
    code: PlanErrorCode,
    message: string,
    options: { status?: number; details?: ValidationErrorDetail[]; requestId?: string | null } = {},
  ) {
    super(message);
    this.name = 'PlanApiError';
    this.code = code;
    this.status = options.status ?? 0;
    this.details = options.details ?? [];
    this.requestId = options.requestId ?? null;
  }
}

const API_BASE_URL = (import.meta.env.VITE_API_BASE_URL ?? '').replace(/\/+$/, '');
const READ_TIMEOUT_MS = 10_000;
/** 生成包含规则校验与持久化，契约目标 P95 < 5s，这里留出重试余量 */
const GENERATE_TIMEOUT_MS = 15_000;

interface ErrorBody {
  error?: {
    code?: string;
    message?: string;
    details?: ValidationErrorDetail[];
    requestId?: string;
  };
}

interface RequestOptions {
  method: 'GET' | 'POST';
  userId: string;
  body?: unknown;
  timeoutMs?: number;
}

function isPlanApiErrorCode(value: string): value is PlanApiErrorCode {
  return (PLAN_ERROR_CODES as readonly string[]).includes(value);
}

function createRequestId(): string {
  return `web-plan-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`;
}

const STATUS_FALLBACK_CODE: Record<number, PlanApiErrorCode> = {
  400: 'VALIDATION_ERROR',
  401: 'UNAUTHENTICATED',
  404: 'NOT_FOUND',
  503: 'PLAN_GENERATION_UNAVAILABLE',
  500: 'INTERNAL_ERROR',
};

function toApiError(
  status: number,
  payload: unknown,
  headerRequestId: string | null,
): PlanApiError {
  const body = (payload ?? {}) as ErrorBody;
  const rawCode = body.error?.code ?? '';
  const code: PlanErrorCode = isPlanApiErrorCode(rawCode)
    ? rawCode
    : (STATUS_FALLBACK_CODE[status] ?? 'UNKNOWN_ERROR');
  return new PlanApiError(code, body.error?.message ?? '训练计划服务返回错误', {
    status,
    details: body.error?.details ?? [],
    requestId: body.error?.requestId ?? headerRequestId,
  });
}

async function request<T>(path: string, options: RequestOptions): Promise<T> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), options.timeoutMs ?? READ_TIMEOUT_MS);
  const headers: Record<string, string> = {
    Accept: 'application/json',
    'X-User-Id': options.userId,
    'X-Request-Id': createRequestId(),
  };
  if (options.body !== undefined) {
    headers['Content-Type'] = 'application/json; charset=utf-8';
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
      throw new PlanApiError('UNKNOWN_ERROR', '服务响应为空或不是合法 JSON', {
        status: response.status,
      });
    }
    return payload as T;
  } catch (error) {
    if (error instanceof PlanApiError) {
      throw error;
    }
    if (error instanceof DOMException && error.name === 'AbortError') {
      throw new PlanApiError('TIMEOUT', '计划请求超时，请检查网络后重试');
    }
    throw new PlanApiError(
      'NETWORK_ERROR',
      `无法访问计划服务：${error instanceof Error ? error.message : '未知网络错误'}`,
    );
  } finally {
    clearTimeout(timer);
  }
}

/** 生成或复用当前用户训练计划：请求体只允许 profileVersion（FC-25） */
export async function generatePlan(profileVersion: number, userId: string): Promise<GeneratedPlan> {
  return request<GeneratedPlan>('/api/v1/plans', {
    method: 'POST',
    userId,
    body: { profileVersion },
    timeoutMs: GENERATE_TIMEOUT_MS,
  });
}

/** 读取当前 active 计划；无计划返回 404 NOT_FOUND */
export async function fetchCurrentPlan(userId: string): Promise<GeneratedPlan> {
  return request<GeneratedPlan>('/api/v1/plans/current', { method: 'GET', userId });
}

/** 按 ID 读取本人计划；不存在与非本人统一 404 */
export async function fetchPlanById(planId: string, userId: string): Promise<GeneratedPlan> {
  return request<GeneratedPlan>(`/api/v1/plans/${encodeURIComponent(planId)}`, {
    method: 'GET',
    userId,
  });
}
