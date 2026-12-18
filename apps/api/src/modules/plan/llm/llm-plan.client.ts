import { Injectable, Logger, Optional } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { createHash } from 'node:crypto';
import type { AppConfig } from '../../../config/configuration';
import type { Profile } from '../../profile/domain/profile.types';
import type { Ruleset } from '../rules/ruleset.types';
import { ACTION_LIBRARY } from '../domain/action-library';
import type { GeneratedPlan, PlanConstraints, PlanGenerationInput } from '../domain/plan.types';
import { LlmPlanPort } from './llm-plan.port';
import type { SanitizedPromptPayload } from './llm-plan.port';

/**
 * LLM 出站网关：脱敏、超时、降级。
 * - 只发送 promptOutbound.allowedSections，绝不发送 profileId/userId/自由文本/药名；
 * - 单次预算 ≤4s，超时/异常/空结果一律返回 null，由上层走规则基线；
 * - 不记录 prompt 正文，只记录 digest 与字段路径。
 */
@Injectable()
export class LlmPlanClient {
  private readonly logger = new Logger(LlmPlanClient.name);
  private readonly enabled: boolean;
  private readonly timeoutMs: number;

  constructor(
    private readonly port: LlmPlanPort,
    @Optional() config?: ConfigService<AppConfig, true>,
  ) {
    this.enabled = config?.get('planLlmEnabled', { infer: true }) ?? false;
    this.timeoutMs = config?.get('planLlmTimeoutMs', { infer: true }) ?? 4000;
  }

  async tryGenerate(
    profile: Profile,
    constraints: PlanConstraints,
    ruleset: Ruleset,
    input: PlanGenerationInput,
    promptVersion: string,
  ): Promise<GeneratedPlan | null> {
    if (!this.enabled || constraints.forceBaseline || constraints.skipLlm) {
      return null;
    }

    const prompt = buildSanitizedPrompt(profile, constraints);
    const promptJson = JSON.stringify(prompt);
    if (detectLeak(promptJson, ruleset)) {
      // 检测到可能的身份/联系方式泄露：不调用 LLM，直接降级基线并告警
      this.logger.error('LLM 出站载荷命中脱敏检测，已阻断并降级规则基线');
      return null;
    }

    try {
      const draft = await withTimeout(
        this.port.generate({
          planId: input.planId,
          traceId: input.traceId,
          generatedAt: input.generatedAt,
          inputDigest: input.inputDigest,
          rulesetVersion: ruleset.rulesetVersion,
          promptVersion,
          prompt,
        }),
        this.timeoutMs,
      );
      if (!draft) {
        return null;
      }
      this.logger.log(`LLM 生成返回 traceId=${input.traceId} promptDigest=${digest(promptJson)}`);
      return {
        ...draft,
        generator: 'llm',
        generationMeta: { ...draft.generationMeta, generator: 'llm' },
      };
    } catch (error) {
      this.logger.warn(
        `LLM 生成失败/超时，降级规则基线 traceId=${input.traceId} reason=${
          error instanceof Error ? error.name : 'unknown'
        }`,
      );
      return null;
    }
  }
}

function buildSanitizedPrompt(
  profile: Profile,
  constraints: PlanConstraints,
): SanitizedPromptPayload {
  const bmi =
    profile.body.heightCm && profile.body.weightKg
      ? profile.body.weightKg / (profile.body.heightCm / 100) ** 2
      : null;

  return {
    ageBand: ageBand(profile.demographics.birthYear),
    sexEnum:
      profile.demographics.sex === 'female' || profile.demographics.sex === 'male'
        ? profile.demographics.sex
        : 'undisclosed',
    bmiBand:
      bmi === null ? null : bmi < 18.5 ? 'under' : bmi < 24 ? 'normal' : bmi < 28 ? 'over' : 'high',
    goal: profile.goal,
    experienceLevel: profile.experienceLevel,
    sessionsPerWeek: constraints.targetTrainingDays,
    sessionMinutes: constraints.targetSessionMinutes,
    riskCodes: constraints.riskCodes,
    injuryAreas: constraints.injuryAreas.map((injury) => injury.area),
    vitalBands: {
      bloodPressure: hasHighBp(profile) ? 'elevated' : 'not_recorded_or_normal',
      fastingGlucose: hasHighGlucose(profile) ? 'elevated' : 'not_recorded_or_normal',
      restingHeartRate: hasAbnormalRestingHr(profile)
        ? 'outside_common_range'
        : 'not_recorded_or_common',
    },
    restrictionLevel: constraints.restrictionLevel,
    equipment: constraints.equipment,
    allowedExerciseIds: allowedExerciseIds(profile, constraints),
  };
}

function allowedExerciseIds(profile: Profile, constraints: PlanConstraints): string[] {
  const forbidden = new Set(constraints.forbiddenTags);
  const equipment = new Set(constraints.equipment);
  const rank: Record<string, number> = { none: 0, beginner: 1, intermediate: 2, advanced: 3 };
  const userRank = rank[profile.experienceLevel] ?? 0;
  const injuryPatterns = new Set(
    constraints.injuryAreas.flatMap((injury) => injury.forbiddenPatterns),
  );
  const injuryAreas = new Set(constraints.injuryAreas.map((injury) => injury.area));

  return ACTION_LIBRARY.filter(
    (exercise) =>
      exercise.active &&
      equipment.has(exercise.equipment) &&
      (rank[exercise.minExperience] ?? 0) <= userRank &&
      !exercise.safetyTags.some((tag) => forbidden.has(tag)) &&
      !injuryPatterns.has(exercise.pattern) &&
      !injuryAreas.has(exercise.bodyRegion),
  ).map((exercise) => exercise.exerciseId);
}

function ageBand(birthYear: number | null): string | null {
  if (birthYear === null) return null;
  const age = new Date().getFullYear() - birthYear;
  if (age < 18) return 'under_18';
  if (age < 30) return '18_29';
  if (age < 40) return '30_39';
  if (age < 50) return '40_49';
  if (age < 60) return '50_59';
  if (age < 70) return '60_69';
  return '70_plus';
}

function hasHighBp(profile: Profile): boolean {
  const { systolicBp, diastolicBp } = profile.health.vitals;
  return (systolicBp ?? 0) >= 140 || (diastolicBp ?? 0) >= 90;
}

function hasHighGlucose(profile: Profile): boolean {
  return (profile.health.vitals.fastingGlucoseMmol ?? 0) >= 7;
}

function hasAbnormalRestingHr(profile: Profile): boolean {
  const value = profile.body.restingHeartRate;
  return value !== null && (value > 150 || value < 30);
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
