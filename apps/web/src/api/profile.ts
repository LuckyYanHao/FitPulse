/**
 * 健康画像 API 客户端。
 * 契约：docs/tech/R-PROFILE-001-profile-api.openapi.yaml（前端不修改契约，仅按 code 分支）。
 *
 * - 身份：统一客户端附加 `Authorization: Bearer`，401 自动单飞刷新并续传一次。
 * - 错误：统一 `ErrorResponse`，前端只消费 `error.code` / `error.details`，不解析 message 文案。
 * - 健康数据禁止缓存，请求固定 `cache: 'no-store'`。
 */

import { ApiRequestError, apiRequest } from './client';

export const GOALS = [
  'fat_loss',
  'muscle_gain',
  'endurance',
  'general_fitness',
  'rehabilitation',
] as const;
export type Goal = (typeof GOALS)[number];

export const EXPERIENCE_LEVELS = ['none', 'beginner', 'intermediate', 'advanced'] as const;
export type ExperienceLevel = (typeof EXPERIENCE_LEVELS)[number];

export const SEXES = ['female', 'male', 'other', 'undisclosed'] as const;
export type Sex = (typeof SEXES)[number];

export const CONDITION_STATUSES = ['active', 'history', 'resolved'] as const;
export type ConditionStatus = (typeof CONDITION_STATUSES)[number];

export const INJURY_STATUSES = ['active', 'recovering', 'resolved'] as const;
export type InjuryStatus = (typeof INJURY_STATUSES)[number];

export const PREGNANCY_STATUSES = [
  'not_applicable',
  'pregnant',
  'postpartum',
  'breastfeeding',
] as const;
export type PregnancyStatus = (typeof PREGNANCY_STATUSES)[number];

/** PRD F-HEALTH-03 心血管症状（S3 多选）；命中任一项触发高危风险标记 */
export const CARDIOVASCULAR_SYMPTOMS = [
  'chest_pain',
  'chest_tightness',
  'palpitations',
  'syncope',
  'exertional_dyspnea',
] as const;
export type CardiovascularSymptom = (typeof CARDIOVASCULAR_SYMPTOMS)[number];

/** PRD F-GOAL-03 目标周期（周） */
export const GOAL_CYCLE_WEEKS = [4, 8, 12] as const;
export type GoalCycleWeeks = (typeof GOAL_CYCLE_WEEKS)[number];

export type RiskSeverity = 'info' | 'caution' | 'high';

export type RiskCode =
  | 'RISK_CARDIOVASCULAR_HISTORY'
  | 'RISK_METABOLIC_CONDITION'
  | 'RISK_RESPIRATORY_CONDITION'
  | 'RISK_MUSCULOSKELETAL_INJURY'
  | 'RISK_POST_SURGERY'
  | 'RISK_MEDICAL_RESTRICTION'
  | 'RISK_PREGNANCY_OR_POSTPARTUM'
  | 'RISK_EATING_BEHAVIOR_SELF_REPORTED'
  | 'RISK_SPECIAL_CATEGORY_PRESENT'
  | 'RISK_UNDERAGE'
  | 'RISK_EXTREME_BMI'
  | 'RISK_HIGH_FREQUENCY_LOW_EXPERIENCE';

export interface RiskFlag {
  code: RiskCode;
  severity: RiskSeverity;
  message: string;
  requiresMedicalClearance: boolean;
  requiresGuardianConsent: boolean;
  sourceFields: string[];
}

export interface Schedule {
  sessionsPerWeek: number;
  sessionMinutes: number;
}

export interface BodyMetrics {
  heightCm: number | null;
  weightKg: number | null;
  bodyFatPct: number | null;
  waistCm: number | null;
  restingHeartRate: number | null;
}

export interface Demographics {
  birthYear: number | null;
  sex: Sex | null;
}

export interface Condition {
  code: string;
  status: ConditionStatus;
  sinceYear: number | null;
  note: string | null;
}

export interface Medication {
  name: string;
  note: string | null;
}

export interface Injury {
  area: string;
  code: string;
  status: InjuryStatus;
  sinceYear: number | null;
}

export interface Vitals {
  systolicBp: number | null;
  diastolicBp: number | null;
  fastingGlucoseMmol: number | null;
}

export interface Reproductive {
  pregnancyStatus: PregnancyStatus | null;
}

export interface EatingBehavior {
  selfReportedDisorder: boolean | null;
}

/** PRD F-HEALTH-08 医生限制运动（S3）：restricted=true 时 note 必填 */
export interface DoctorRestriction {
  restricted: boolean | null;
  note: string | null;
}

export interface DoctorRestrictionInput {
  restricted: boolean;
  note?: string | null;
}

export interface HealthRevealed {
  conditions: Condition[];
  medications: Medication[];
  injuries: Injury[];
  vitals: Vitals;
  reproductive: Reproductive;
  eatingBehavior: EatingBehavior;
  cardiovascularSymptoms: CardiovascularSymptom[];
  doctorRestriction: DoctorRestriction;
  surgeryRecencyWeeks: number | null;
}

export interface SensitiveCount {
  present: boolean;
  count?: number;
}

export interface SensitivePresence {
  present: boolean;
}

/** `includeSensitive=false` 时的 S3 掩码视图 */
export interface HealthMasked {
  conditions: SensitiveCount;
  medications: SensitiveCount;
  injuries: SensitiveCount;
  vitals: SensitivePresence;
  reproductive: SensitivePresence;
  eatingBehavior: SensitivePresence;
  cardiovascularSymptoms: SensitiveCount;
  doctorRestriction: SensitivePresence;
  surgeryRecencyWeeks: SensitivePresence;
}

export type HealthView = HealthMasked | HealthRevealed;

export interface ConsentRecord {
  dataProcessingVersion: string;
  sensitiveProcessingVersion: string | null;
  guardianConsentVersion: string | null;
  updatedAt?: string;
}

export interface ProfileView {
  id: string;
  userId: string;
  status: 'active' | 'archived';
  goal: Goal;
  goalCycleWeeks: GoalCycleWeeks | null;
  experienceLevel: ExperienceLevel;
  schedule: Schedule;
  body: BodyMetrics;
  demographics: Demographics;
  health: HealthView;
  specialCategories: SensitivePresence;
  riskFlags: RiskFlag[];
  consent: ConsentRecord;
  version: number;
  createdAt: string;
  updatedAt: string;
  disclaimer: string;
}

export interface ConditionInput {
  code: string;
  status: ConditionStatus;
  sinceYear?: number | null;
  note?: string | null;
}

export interface MedicationInput {
  name: string;
  note?: string | null;
}

export interface InjuryInput {
  area: string;
  code: string;
  status: InjuryStatus;
  sinceYear?: number | null;
}

export interface VitalsInput {
  systolicBp?: number | null;
  diastolicBp?: number | null;
  fastingGlucoseMmol?: number | null;
}

export interface HealthInput {
  conditions?: ConditionInput[] | null;
  medications?: MedicationInput[] | null;
  injuries?: InjuryInput[] | null;
  vitals?: VitalsInput | null;
  reproductive?: Reproductive | null;
  eatingBehavior?: EatingBehavior | null;
  cardiovascularSymptoms?: CardiovascularSymptom[] | null;
  doctorRestriction?: DoctorRestrictionInput | null;
  surgeryRecencyWeeks?: number | null;
}

export interface BodyMetricsInput {
  heightCm?: number | null;
  weightKg?: number | null;
  bodyFatPct?: number | null;
  waistCm?: number | null;
  restingHeartRate?: number | null;
}

export interface DemographicsInput {
  birthYear?: number | null;
  sex?: Sex | null;
}

export interface ConsentInput {
  dataProcessingVersion: string;
  sensitiveProcessingVersion?: string | null;
  guardianConsentVersion?: string | null;
}

export interface ProfileCreateInput {
  goal: Goal;
  /** v1.2 起 POST 必填 */
  goalCycleWeeks: GoalCycleWeeks;
  experienceLevel: ExperienceLevel;
  schedule: Schedule;
  body?: BodyMetricsInput;
  demographics?: DemographicsInput;
  health?: HealthInput;
  consent: ConsentInput;
}

/** PATCH 为局部更新：未出现的区块保持原值，区块内键为 null 表示清空，数组整体替换 */
export interface ProfileUpdateInput {
  version: number;
  goal?: Goal;
  /** v1.2 起允许补填，但不可清空为 null */
  goalCycleWeeks?: GoalCycleWeeks;
  experienceLevel?: ExperienceLevel;
  schedule?: Schedule;
  body?: BodyMetricsInput | null;
  demographics?: DemographicsInput | null;
  health?: HealthInput | null;
  consent?: ConsentInput;
}

export interface ValidationErrorDetail {
  field: string;
  message: string;
  currentVersion?: number;
}

/** 画像删除回执（PRD F-11 / AC-10）：只含删除范围与行数，不含任何健康字段值 */
export interface ProfileErasureReceipt {
  /** 从未建档且无历史回执时为 null */
  receiptId: string | null;
  /** 被删除的画像 ID；从未建档时为 null */
  profileId: string | null;
  /** 本次是否实际执行了物理删除 */
  erased: boolean;
  /** 幂等重放或从未建档（上次已删除） */
  alreadyErased: boolean;
  /** 首次删除申请时间；重放时为原回执时间 */
  requestedAt: string;
  completedAt: string;
  scope: string[];
  deleted: {
    profiles: number;
    plans: number;
    workoutSessions: number;
    workoutSetLogs: number;
    workoutSafetyEvents: number;
  };
}

export const API_ERROR_CODES = [
  'VALIDATION_ERROR',
  'CONSENT_REQUIRED',
  'UNAUTHENTICATED',
  'SENSITIVE_CONSENT_REQUIRED',
  'PROFILE_NOT_FOUND',
  'PROFILE_ALREADY_EXISTS',
  'VERSION_CONFLICT',
  'NOT_FOUND',
  'FORBIDDEN',
  'CONFLICT',
  'INTERNAL_ERROR',
] as const;
export type ApiErrorCode = (typeof API_ERROR_CODES)[number];

export type ProfileErrorCode = ApiErrorCode | 'NETWORK_ERROR' | 'TIMEOUT' | 'UNKNOWN_ERROR';

export class ProfileApiError extends Error {
  readonly code: ProfileErrorCode;
  readonly status: number;
  readonly details: ValidationErrorDetail[];
  readonly requestId: string | null;

  constructor(
    code: ProfileErrorCode,
    message: string,
    options: { status?: number; details?: ValidationErrorDetail[]; requestId?: string | null } = {},
  ) {
    super(message);
    this.name = 'ProfileApiError';
    this.code = code;
    this.status = options.status ?? 0;
    this.details = options.details ?? [];
    this.requestId = options.requestId ?? null;
  }
}

interface RequestOptions {
  method: 'GET' | 'POST' | 'PATCH' | 'DELETE';
  userId: string;
  body?: unknown;
  timeoutMs?: number;
}

function isApiErrorCode(value: string): value is ApiErrorCode {
  return (API_ERROR_CODES as readonly string[]).includes(value);
}

const STATUS_FALLBACK_CODE: Record<number, ApiErrorCode> = {
  400: 'VALIDATION_ERROR',
  401: 'UNAUTHENTICATED',
  403: 'FORBIDDEN',
  404: 'NOT_FOUND',
  409: 'CONFLICT',
  500: 'INTERNAL_ERROR',
};

function toProfileApiError(error: unknown): ProfileApiError {
  if (!(error instanceof ApiRequestError)) {
    return new ProfileApiError('UNKNOWN_ERROR', '发生未知错误，请稍后重试');
  }
  if (error.code === 'TIMEOUT') {
    return new ProfileApiError('TIMEOUT', '请求超时，请检查网络后重试', {
      requestId: error.requestId,
    });
  }
  if (error.code === 'NETWORK_ERROR') {
    return new ProfileApiError('NETWORK_ERROR', `无法访问画像服务：${error.message}`, {
      requestId: error.requestId,
    });
  }
  const code: ProfileErrorCode = isApiErrorCode(error.code)
    ? error.code
    : (STATUS_FALLBACK_CODE[error.status] ?? 'UNKNOWN_ERROR');
  return new ProfileApiError(code, error.message || '画像服务返回错误', {
    status: error.status,
    details: error.details,
    requestId: error.requestId,
  });
}

async function request<T>(path: string, options: RequestOptions): Promise<T> {
  try {
    return await apiRequest<T>(path, {
      method: options.method,
      body: options.body,
      timeoutMs: options.timeoutMs,
      requestIdPrefix: 'web',
      devUserId: options.userId,
    });
  } catch (error) {
    throw toProfileApiError(error);
  }
}

export async function createProfile(
  input: ProfileCreateInput,
  userId: string,
): Promise<ProfileView> {
  return request<ProfileView>('/api/v1/profiles', { method: 'POST', userId, body: input });
}

export async function fetchMyProfile(
  userId: string,
  options: { includeSensitive?: boolean } = {},
): Promise<ProfileView> {
  const query = options.includeSensitive ? '?includeSensitive=true' : '';
  return request<ProfileView>(`/api/v1/profiles/me${query}`, { method: 'GET', userId });
}

export async function updateProfile(
  profileId: string,
  input: ProfileUpdateInput,
  userId: string,
): Promise<ProfileView> {
  return request<ProfileView>(`/api/v1/profiles/${profileId}`, {
    method: 'PATCH',
    userId,
    body: input,
  });
}

/**
 * 撤回授权并删除当前用户画像数据（PRD F-11）。
 *
 * 服务端物理删除画像并级联删除风险标记、访问审计、计划、训练会话与安全事件；
 * 幂等：重复调用返回同一 `receiptId`（`erased=false`、`alreadyErased=true`），
 * 从未建档也返回 200，前端按回执字段区分「本次删除」与「此前已删除」。
 */
export async function eraseMyProfile(userId: string): Promise<ProfileErasureReceipt> {
  return request<ProfileErasureReceipt>('/api/v1/profiles/me', { method: 'DELETE', userId });
}

/** S3 视图类型守卫：`includeSensitive=false` 时是掩码视图，不含明文 */
export function isHealthRevealed(health: HealthView): health is HealthRevealed {
  return Array.isArray((health as HealthRevealed).conditions);
}
