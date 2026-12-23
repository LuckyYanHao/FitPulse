import type { GeneratedPlan } from '../domain/plan.types';
import type { Equipment, ExercisePattern, SafetyTag } from '../rules/ruleset.types';

/**
 * 脱敏后的 LLM 出站载荷。
 *
 * 只包含生成计划所必需的约束：目标、周期、频次、时长、经验、限制等级、
 * 允许动作白名单与安全上限。姓名、症状、病史、用药、孕产、特殊类别等
 * S3/S4 原文一律不进入本载荷（PRD 10.2 / rules-v1 promptOutbound）。
 */
export interface SanitizedPromptPayload {
  goal: string;
  planWeeks: number;
  sessionsPerWeek: number;
  sessionMinutes: number;
  experienceLevel: string;
  restrictionLevel: string;
  allowedExerciseIds: string[];
  safetyLimits: {
    maxRpe: number;
    maxHrPct: number;
    maxSessionsPerWeek: number;
    maxSessionMinutes: number;
    forbiddenTags: string[];
    percent1RMEnabled: boolean;
  };
}

/** 服务端动作库中的安全元数据，仅进程内传给适配器，不进入网络载荷 */
export interface LlmDraftExercise {
  exerciseId: string;
  name: string;
  pattern: ExercisePattern;
  primaryMuscles: string[];
  equipment: Equipment;
  safetyTags: SafetyTag[];
  alternatives: string[];
}

/**
 * 适配器回填计划时使用的服务端上下文。
 * 安全标签、替代动作、经验/器械校验均以服务端动作库为准，LLM 不得自填。
 */
export interface LlmDraftContext {
  allowedExercises: LlmDraftExercise[];
  hasUnresolvedInjury: boolean;
}

export interface LlmPlanRequest {
  planId: string;
  traceId: string;
  generatedAt: string;
  inputDigest: string;
  rulesetVersion: string;
  promptVersion: string;
  prompt: SanitizedPromptPayload;
  draftContext: LlmDraftContext;
}

/** 稳定降级原因码：写入 generationMeta.fallbackReason，便于监控与审计聚合 */
export type LlmFallbackReason =
  | 'llm_disabled'
  | 'llm_not_configured'
  | 'llm_skipped_by_constraints'
  | 'llm_prompt_leak_blocked'
  | 'llm_timeout'
  | 'llm_http_429'
  | 'llm_http_5xx'
  | 'llm_http_error'
  | 'llm_invalid_json'
  | 'llm_invalid_response'
  | 'llm_schema_invalid'
  | 'llm_empty_result'
  | 'llm_plan_rejected'
  | 'llm_unexpected_error';

/** 适配器内部异常：只携带稳定原因码，不携带响应正文/提示词 */
export class LlmAdapterError extends Error {
  constructor(
    readonly reason: LlmFallbackReason,
    message: string,
  ) {
    super(message);
    this.name = 'LlmAdapterError';
  }
}

/**
 * LLM 计划生成端口（可替换实现）。
 *
 * 端口只负责「在给定约束与允许动作库内组织计划」，不得修改周期、频次、强度上限；
 * 返回值必须经过同一套安全规则引擎校验，未通过即降级规则基线。
 * 默认使用 Stub（返回 null），不调用任何外部服务。
 */
export abstract class LlmPlanPort {
  abstract generate(request: LlmPlanRequest): Promise<GeneratedPlan | null>;
}
