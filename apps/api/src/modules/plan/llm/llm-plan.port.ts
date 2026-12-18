import type { GeneratedPlan } from '../domain/plan.types';

/** 脱敏后的 LLM 出站载荷（rules-v1 promptOutbound.allowedSections） */
export interface SanitizedPromptPayload {
  ageBand: string | null;
  sexEnum: string;
  bmiBand: string | null;
  goal: string;
  experienceLevel: string;
  sessionsPerWeek: number;
  sessionMinutes: number;
  riskCodes: string[];
  injuryAreas: string[];
  vitalBands: Record<string, string>;
  restrictionLevel: string;
  equipment: string[];
  allowedExerciseIds: string[];
}

export interface LlmPlanRequest {
  planId: string;
  traceId: string;
  generatedAt: string;
  inputDigest: string;
  rulesetVersion: string;
  promptVersion: string;
  prompt: SanitizedPromptPayload;
}

/**
 * LLM 计划生成端口（可替换实现）。
 *
 * 端口只负责「在给定约束与允许动作库内组织计划」，不得修改周期、频次、强度上限；
 * 返回值必须经过同一套安全规则引擎校验，未通过即降级规则基线。
 * MVP 默认使用 Stub（返回 null），不调用任何外部服务。
 */
export abstract class LlmPlanPort {
  abstract generate(request: LlmPlanRequest): Promise<GeneratedPlan | null>;
}
