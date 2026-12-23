import type {
  ContentRestriction,
  Equipment,
  ExercisePattern,
  ExplanationCode,
  ExplanationSource,
  Goal,
  GoalPolicy,
  RestrictionLevel,
  SafetyTag,
} from '../rules/ruleset.types';

export type PlanStatus = 'active' | 'superseded';

/**
 * 执行准入阻断码（稳定契约，端侧按码分支，不解析文案）。
 * - MEDICAL_CLEARANCE_REQUIRED：规则等级为需医疗许可，未取得许可不得开始；
 * - PROFILE_CHANGED：计划锁定的画像版本已过期；
 * - RULESET_CHANGED：计划生成时的安全规则集版本已过期；
 * - RISK_REEVALUATED_REGENERATE：计划绑定的风险快照已过期，且当前限制更严，需重新生成。
 */
export const START_BLOCK_REASONS = [
  'MEDICAL_CLEARANCE_REQUIRED',
  'PROFILE_CHANGED',
  'RULESET_CHANGED',
  'RISK_REEVALUATED_REGENERATE',
] as const;

export type StartBlockReason = (typeof START_BLOCK_REASONS)[number];
export type PlanGenerator = 'llm' | 'rule_baseline';
export type PlanPhase = 'adaptation' | 'accumulation' | 'deload';
export type SessionType = 'training' | 'active_recovery';

export interface PlanGenerationMeta {
  rulesetVersion: string;
  promptVersion: string;
  generationTraceId: string;
  generatedAt: string;
  inputDigest: string;
  generator: PlanGenerator;
  /** 与 generator 一致，显式记录生成来源：llm | rule_baseline */
  generationSource: PlanGenerator;
  /** 降级到规则基线时的稳定原因码（如 llm_timeout / llm_schema_invalid） */
  fallbackReason?: string;
  llmModel?: string;
  /**
   * 生成时绑定的风险快照摘要（B-07）。包含风险规则版本、评估时间、内容摘要与风险码；
   * 幂等键/同输入复用必须与之一致，风险被自动重算后旧计划不得再被当作同键结果返回。
   */
  riskSnapshotDigest?: string;
  /** 生成时风险快照（审计用，仅码/等级/摘要，不含健康明文） */
  riskSnapshot?: RiskSnapshot;
  /** 生成时限制快照：安全约束求解结果，供审计与端侧展示一致的受限依据 */
  restrictionSnapshot?: RestrictionSnapshot;
}

/** 生成时风险快照（B-07） */
export interface RiskSnapshot {
  riskRulesetVersion: string;
  riskEvaluatedAt: string;
  riskDigest: string;
  riskCodes: string[];
  maxSeverity: 'none' | 'info' | 'caution' | 'high';
  requiresMedicalClearance: boolean;
  /** 生成时生效的计划规则集版本，与 rulesetVersion 一致 */
  planRulesetVersion: string;
}

/** 生成时安全限制快照（B-07） */
export interface RestrictionSnapshot {
  restrictionLevel: RestrictionLevel;
  maxRpe: number;
  maxHrPct: number;
  maxSessionsPerWeek: number;
  maxSessionMinutes: number;
  volumeFactor: number;
  forbiddenTags: SafetyTag[];
  matchedRuleIds: string[];
  riskCodes: string[];
  requiresMedicalClearance: boolean;
}

export interface PlanRestriction {
  code: string;
  action: string;
  maxRpe?: number;
  maxHrPct?: number;
  message: string;
}

export interface PlanIntensity {
  type: 'rpe' | 'percent_1rm' | 'hr_zone';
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

export interface WarmupItem {
  name: string;
  durationSec: number;
}

export interface PlanBlock {
  type: 'warmup' | 'main' | 'cooldown';
  durationMinutes: number;
  items?: WarmupItem[];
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
  code: ExplanationCode;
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
  /** 规则集版本同时进入顶层响应，便于端侧直接判定计划是否过期 */
  rulesetVersion: string;
  goal: Goal;
  goalCycleWeeks: number;
  restrictionLevel: RestrictionLevel;
  restrictions: PlanRestriction[];
  weeks: PlanWeek[];
  explanations: PlanExplanation[];
  disclaimer: string;
  /** 读取时计算：画像/规则版本是否仍匹配；false 时前端不得直接执行 */
  executable?: boolean;
  /**
   * 读取/生成时计算：是否允许「开始训练」。
   * 与 `executable` 解耦——executable 只表示内容通过安全校验且版本可用，
   * 高危画像（medical_clearance_required）即使 executable=true 也不得开始。
   */
  startAllowed?: boolean;
  /** 读取/生成时计算：准入阻断码，空数组表示可开始 */
  startBlockReasons?: StartBlockReason[];
  /** 读取时计算：画像已更新等提示，存库 payload 不含该动态字段 */
  staleNotice?: string;
  version: number;
  createdAt: string;
  updatedAt: string;
}

/** 动作库条目：安全标签全部由服务端维护，LLM 不得自填 */
export interface ActionLibraryExercise {
  exerciseId: string;
  name: string;
  pattern: ExercisePattern;
  primaryMuscles: string[];
  equipment: Equipment;
  bodyRegion: string;
  safetyTags: SafetyTag[];
  loaded: boolean;
  impact: 'low' | 'moderate' | 'high';
  supine: boolean;
  abdominalPressure: boolean;
  valsalva: boolean;
  overheadPress: boolean;
  deepKneeFlexion: boolean;
  unstableSupport: boolean;
  wristExtensionLoad: boolean;
  minExperience: 'none' | 'beginner' | 'intermediate' | 'advanced';
  alternatives: string[];
  active: boolean;
  notes?: string;
  /** 种子数据标记：待产品与安全复核（OI-01） */
  reviewStatus: 'pending_product_and_safety_review' | 'reviewed';
}

export interface PlanConstraints {
  restrictionLevel: RestrictionLevel;
  maxRpe: number;
  maxHrPct: number;
  maxSessionsPerWeek: number;
  maxSessionMinutes: number;
  volumeFactor: number;
  forbiddenTags: SafetyTag[];
  contentRestrictions: ContentRestriction[];
  goalPolicy: GoalPolicy;
  percent1RMEnabled: boolean;
  requiresMedicalClearance: boolean;
  forceBaseline: boolean;
  skipLlm: boolean;
  equipment: Equipment[];
  injuryAreas: Array<{
    area: string;
    status: string;
    forbiddenTags: SafetyTag[];
    forbiddenPatterns: ExercisePattern[];
    maxRpe: number;
  }>;
  targetTrainingDays: number;
  targetSessionMinutes: number;
  plannedSessionCount: number;
  planWeeks: number;
  planWeeksDefaulted: boolean;
  riskCodes: string[];
  matchedRuleIds: string[];
  explanations: PlanExplanation[];
  /** 受限/降级原因的机器可读摘要，用于 restrictions 与审计 */
  restrictionMessages: PlanRestriction[];
  unknownSex: boolean;
  limitedInfo: boolean;
}

export interface PlanGenerationInput {
  planId: string;
  traceId: string;
  generatedAt: string;
  inputDigest: string;
}
