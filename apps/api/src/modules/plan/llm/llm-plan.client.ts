import { Injectable, Logger, Optional } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { createHash } from 'node:crypto';
import type { AppConfig } from '../../../config/configuration';
import type { Profile } from '../../profile/domain/profile.types';
import type { Ruleset } from '../rules/ruleset.types';
import { buildAllowedExercisePool } from '../domain/baseline.generator';
import type { GeneratedPlan, PlanConstraints, PlanGenerationInput } from '../domain/plan.types';
import { LlmAdapterError, LlmPlanPort } from './llm-plan.port';
import type {
  LlmDraftContext,
  LlmFallbackReason,
  LlmPlanRequest,
  SanitizedPromptPayload,
} from './llm-plan.port';

export interface LlmPlanAttempt {
  plan: GeneratedPlan | null;
  /** null 表示 LLM 生成成功；否则为稳定降级原因码 */
  fallbackReason: LlmFallbackReason | null;
}

/**
 * LLM 出站网关：脱敏、超时、降级。
 * - 只发送 SanitizedPromptPayload，绝不发送姓名、症状、病史、用药、孕产等 S3 原文；
 * - 单次预算 ≤4s，超时/异常/空结果一律返回降级原因，由上层走规则基线；
 * - 不记录 prompt 正文，只记录 digest 与稳定原因码。
 */
@Injectable()
export class LlmPlanClient {
  private readonly logger = new Logger(LlmPlanClient.name);
  private readonly enabled: boolean;
  private readonly configured: boolean;
  private readonly timeoutMs: number;

  constructor(
    private readonly port: LlmPlanPort,
    @Optional() config?: ConfigService<AppConfig, true>,
  ) {
    this.enabled = config?.get('llmEnabled', { infer: true }) ?? false;
    this.timeoutMs = config?.get('llmTimeoutMs', { infer: true }) ?? 4000;
    this.configured = Boolean(
      config?.get('llmBaseUrl', { infer: true }) &&
      config?.get('llmApiKey', { infer: true }) &&
      config?.get('llmModel', { infer: true }),
    );
  }

  async tryGenerate(
    profile: Profile,
    constraints: PlanConstraints,
    ruleset: Ruleset,
    input: PlanGenerationInput,
    promptVersion: string,
  ): Promise<LlmPlanAttempt> {
    if (!this.enabled) {
      return { plan: null, fallbackReason: 'llm_disabled' };
    }
    if (!this.configured) {
      return { plan: null, fallbackReason: 'llm_not_configured' };
    }
    if (constraints.forceBaseline || constraints.skipLlm) {
      return { plan: null, fallbackReason: 'llm_skipped_by_constraints' };
    }

    const prompt = buildSanitizedPrompt(profile, constraints);
    const promptJson = JSON.stringify(prompt);
    if (detectLeak(promptJson, ruleset)) {
      // 检测到可能的身份/联系方式泄露：不调用 LLM，直接降级基线并告警
      this.logger.error('LLM 出站载荷命中脱敏检测，已阻断并降级规则基线');
      return { plan: null, fallbackReason: 'llm_prompt_leak_blocked' };
    }

    const request: LlmPlanRequest = {
      planId: input.planId,
      traceId: input.traceId,
      generatedAt: input.generatedAt,
      inputDigest: input.inputDigest,
      rulesetVersion: ruleset.rulesetVersion,
      promptVersion,
      prompt,
      draftContext: buildDraftContext(profile, constraints),
    };

    try {
      const draft = await withTimeout(this.port.generate(request), this.timeoutMs);
      if (!draft) {
        return { plan: null, fallbackReason: 'llm_empty_result' };
      }
      this.logger.log(`LLM 生成返回 traceId=${input.traceId} promptDigest=${digest(promptJson)}`);
      return {
        plan: {
          ...draft,
          generator: 'llm',
          generationMeta: {
            ...draft.generationMeta,
            generator: 'llm',
            generationSource: 'llm',
          },
        },
        fallbackReason: null,
      };
    } catch (error) {
      const fallbackReason = classifyFailure(error);
      this.logger.warn(
        `LLM 生成失败/超时，降级规则基线 traceId=${input.traceId} reason=${fallbackReason}`,
      );
      return { plan: null, fallbackReason };
    }
  }
}

function classifyFailure(error: unknown): LlmFallbackReason {
  if (error instanceof LlmAdapterError) {
    return error.reason;
  }
  if (error instanceof Error && error.message === 'LLM_TIMEOUT') {
    return 'llm_timeout';
  }
  return 'llm_unexpected_error';
}

/**
 * 只组装允许出站的派生约束，不读取姓名、症状、病史等 S3 字段。
 * 与 rules-v1 promptOutbound 相比进一步收窄：连年龄段/性别/BMI 区间也不发送。
 */
function buildSanitizedPrompt(
  profile: Profile,
  constraints: PlanConstraints,
): SanitizedPromptPayload {
  return {
    goal: profile.goal,
    planWeeks: constraints.planWeeks,
    sessionsPerWeek: constraints.targetTrainingDays,
    sessionMinutes: constraints.targetSessionMinutes,
    experienceLevel: profile.experienceLevel,
    restrictionLevel: constraints.restrictionLevel,
    allowedExerciseIds: buildAllowedExercisePool(profile, constraints).map(
      (exercise) => exercise.exerciseId,
    ),
    safetyLimits: {
      maxRpe: constraints.maxRpe,
      maxHrPct: constraints.maxHrPct,
      maxSessionsPerWeek: constraints.maxSessionsPerWeek,
      maxSessionMinutes: constraints.maxSessionMinutes,
      forbiddenTags: [...constraints.forbiddenTags],
      percent1RMEnabled: constraints.percent1RMEnabled,
    },
  };
}

function buildDraftContext(profile: Profile, constraints: PlanConstraints): LlmDraftContext {
  return {
    allowedExercises: buildAllowedExercisePool(profile, constraints).map((exercise) => ({
      exerciseId: exercise.exerciseId,
      name: exercise.name,
      pattern: exercise.pattern,
      primaryMuscles: [...exercise.primaryMuscles],
      equipment: exercise.equipment,
      safetyTags: [...exercise.safetyTags],
      alternatives: [...exercise.alternatives],
    })),
    hasUnresolvedInjury: constraints.injuryAreas.length > 0,
  };
}

function detectLeak(payload: string, ruleset: Ruleset): boolean {
  for (const detector of ruleset.promptOutbound.detectors) {
    try {
      if (new RegExp(detector.pattern, 'u').test(payload)) {
        return true;
      }
    } catch {
      // 规则集中的正则异常不应导致业务崩溃；按未命中处理但记录由启动校验保障
    }
  }
  return false;
}

function digest(value: string): string {
  return createHash('sha256').update(value).digest('hex').slice(0, 16);
}

async function withTimeout<T>(promise: Promise<T>, timeoutMs: number): Promise<T> {
  let timer: NodeJS.Timeout | undefined;
  try {
    return await Promise.race([
      promise,
      new Promise<T>((_resolve, reject) => {
        timer = setTimeout(() => reject(new Error('LLM_TIMEOUT')), timeoutMs);
      }),
    ]);
  } finally {
    if (timer) clearTimeout(timer);
  }
}
