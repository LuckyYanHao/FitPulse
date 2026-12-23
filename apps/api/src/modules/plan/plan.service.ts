import { Injectable, Logger, Optional } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { createHmac, randomUUID } from 'node:crypto';
import { ApiError } from '../../common/errors/api-error';
import { maskId } from '../../common/logging/redaction';
import type { AppConfig } from '../../config/configuration';
import { ProfileRepository } from '../profile/profile.repository';
import type { Profile } from '../profile/domain/profile.types';
import type { RiskFreshnessPolicy } from '../profile/domain/risk-freshness';
import {
  RiskReevaluationService,
  RiskReevaluationUnavailableError,
} from '../profile/risk-reevaluation.service';
import type { RiskReevaluationOutcome } from '../profile/risk-reevaluation.service';
import { stableStringify } from '../profile/domain/risk-digest';
import {
  evaluateConstraints,
  requiresMedicalClearanceForProfile,
} from './domain/constraint.engine';
import { generateBaselinePlan, PLAN_PROMPT_VERSION } from './domain/baseline.generator';
import { validatePlan } from './domain/plan.validator';
import {
  buildRestrictionSnapshot,
  buildRiskSnapshot,
  computeRiskSnapshotDigest,
} from './domain/risk-snapshot';
import { resolveStartGate } from './domain/start-gate';
import { sanitizeExplanations, validatePlanText } from './domain/text.validator';
import type {
  GeneratedPlan,
  PlanConstraints,
  PlanGenerationInput,
  RestrictionSnapshot,
} from './domain/plan.types';
import type { Ruleset } from './rules/ruleset.types';
import { RulesetService } from './rules/ruleset.service';
import { LlmPlanClient } from './llm/llm-plan.client';
import { PlanRepository } from './plan.repository';
import type { GeneratePlanDto } from './dto/generate-plan.dto';

const IDEMPOTENCY_PATTERN = /^[A-Za-z0-9._:-]{8,128}$/;
const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export interface GeneratedPlanResult {
  plan: GeneratedPlan;
  reused: boolean;
}

/**
 * 计划应用服务：准入 → 约束求解 → 生成（LLM/基线）→ 全量校验 → 持久化。
 *
 * fail-closed 约束：
 * - 规则集未就绪、规则引擎异常、基线校验失败 → 503，不落库、不返回未校验计划；
 * - 画像版本在生成过程中变化 → 409 PROFILE_CHANGED；
 * - 同一用户并发生成 → 409 GENERATION_IN_PROGRESS（MVP 单实例内存锁，多实例需分布式锁）。
 */
@Injectable()
export class PlanService {
  private readonly logger = new Logger(PlanService.name);
  private readonly activeGenerations = new Set<string>();

  constructor(
    private readonly profiles: ProfileRepository,
    private readonly plans: PlanRepository,
    private readonly rulesets: RulesetService,
    private readonly llm: LlmPlanClient,
    private readonly riskReevaluation: RiskReevaluationService,
    @Optional() private readonly config?: ConfigService<AppConfig, true>,
  ) {}

  async generate(
    userId: string,
    dto: GeneratePlanDto,
    idempotencyKey: string | null,
    requestId: string | null,
  ): Promise<GeneratedPlanResult> {
    const ruleset = this.rulesets.assertReady();
    assertIdempotencyKey(idempotencyKey);

    if (this.activeGenerations.has(userId)) {
      throw ApiError.generationInProgress();
    }
    this.activeGenerations.add(userId);

    try {
      let profile = await this.loadProfile(userId);
      if (!profile) {
        throw ApiError.profileNotFound();
      }
      if (dto.profileVersion !== profile.version) {
        // 画像已被用户更新：计划必须按新画像重新生成，不得用自动重算掩盖版本差
        throw ApiError.profileChanged();
      }

      // 风险元数据缺失/过期/版本漂移：用当前画像 + 当前 rules-v1 就地重算，
      // 不要求用户手动 PATCH；重算失败仍 fail-closed（503）。
      const freshness = await this.refreshRiskMetadata(profile, ruleset, requestId);
      profile = freshness.profile;
      const riskReevaluated = freshness.reevaluated;
      const riskChanged = freshness.riskChanged;

      const constraints = this.evaluate(profile, ruleset);
      const profileRequiresMedicalClearance = requiresMedicalClearanceForProfile(profile, ruleset);

      // B-07：绑定生成时的风险快照与限制快照；任一变化都不得复用旧计划
      let riskSnapshot;
      let restrictionSnapshot;
      let riskSnapshotDigest: string;
      try {
        riskSnapshot = buildRiskSnapshot(profile, ruleset.rulesetVersion);
        restrictionSnapshot = buildRestrictionSnapshot(constraints);
        riskSnapshotDigest = computeRiskSnapshotDigest(riskSnapshot, this.digestSecret());
      } catch (error) {
        this.logger.error(
          `风险快照构建失败 profileId=${maskId(profile.id)} reason=${
            error instanceof Error ? error.message : 'unknown'
          }`,
        );
        throw ApiError.planGenerationUnavailable();
      }

      const requestDigest = this.digest({
        profileId: profile.id,
        profileVersion: profile.version,
        goal: profile.goal,
        goalCycleWeeks: profile.goalCycleWeeks,
        experienceLevel: profile.experienceLevel,
        schedule: profile.schedule,
        riskSnapshotDigest,
        rulesetVersion: ruleset.rulesetVersion,
        promptVersion: PLAN_PROMPT_VERSION,
      });

      // 幂等键必须绑定风险快照：自动重算后同键重试不得返回重算前的旧计划（B-07）
      if (idempotencyKey) {
        const existing = await this.plans.findByIdempotencyKey(userId, idempotencyKey);
        if (existing) {
          if (existing.generationMeta.rulesetVersion !== ruleset.rulesetVersion) {
            await this.plans.markSuperseded(existing.id, userId);
            throw ApiError.rulesetChanged();
          }
          if (existing.profileVersion !== profile.version) {
            throw ApiError.profileChanged();
          }
          if (existing.generationMeta.riskSnapshotDigest !== riskSnapshotDigest) {
            this.logger.warn(
              `幂等键风险快照不一致，按新风险快照重新生成 planId=${existing.id} profileId=${maskId(profile.id)}`,
            );
          } else {
            this.logger.log(`幂等命中 planId=${existing.id} profileId=${maskId(profile.id)}`);
            return {
              plan: this.withStartGate(
                existing,
                profile.version,
                ruleset.rulesetVersion,
                profileRequiresMedicalClearance,
              ),
              reused: true,
            };
          }
        }
      }

      const reuseSince = new Date(
        Date.now() - ruleset.cachePolicy.sameInputReuseWindowMinutes * 60_000,
      ).toISOString();
      const reusable = await this.plans.findReusable(
        userId,
        profile.id,
        profile.version,
        ruleset.rulesetVersion,
        requestDigest,
        reuseSince,
      );
      if (reusable) {
        this.logger.log(`同输入复用 planId=${reusable.id} profileId=${maskId(profile.id)}`);
        return {
          plan: this.withStartGate(
            reusable,
            profile.version,
            ruleset.rulesetVersion,
            profileRequiresMedicalClearance,
          ),
          reused: true,
        };
      }

      const generatedAt = new Date().toISOString();
      const input: PlanGenerationInput = {
        planId: randomUUID(),
        traceId: requestId ?? randomUUID(),
        generatedAt,
        inputDigest: this.digest({
          profileId: profile.id,
          profileVersion: profile.version,
          goal: profile.goal,
          goalCycleWeeks: profile.goalCycleWeeks,
          experienceLevel: profile.experienceLevel,
          schedule: profile.schedule,
          riskCodes: constraints.riskCodes,
          riskSnapshotDigest,
          rulesetVersion: ruleset.rulesetVersion,
          promptVersion: PLAN_PROMPT_VERSION,
        }),
      };

      const llmAttempt = await this.tryLlmPlan(profile, constraints, ruleset, input);
      const generatedPlan: GeneratedPlan = llmAttempt.plan
        ? llmAttempt.plan
        : this.buildBaseline(
            profile,
            constraints,
            ruleset,
            input,
            llmAttempt.fallbackReason ?? 'llm_unexpected_error',
          );

      const plan: GeneratedPlan = {
        ...generatedPlan,
        generationMeta: {
          ...generatedPlan.generationMeta,
          riskSnapshotDigest,
          riskSnapshot,
          restrictionSnapshot,
        },
      };

      const finalProfile = await this.loadProfile(userId);
      if (!finalProfile || finalProfile.version !== profile.version) {
        throw ApiError.profileChanged();
      }

      const saved = await this.plans.save({
        userId,
        profileId: profile.id,
        profileVersion: profile.version,
        requestDigest,
        riskSnapshotDigest,
        idempotencyKey,
        plan,
      });

      if (saved.reused) {
        // 并发唯一索引冲突：另一实例已写入同一风险快照的计划，按幂等回放返回，不误报 GENERATION_IN_PROGRESS
        this.logger.warn(
          `计划并发写入冲突，按幂等回放返回 planId=${saved.plan.id} profileId=${maskId(profile.id)}`,
        );
        return {
          plan: this.withStartGate(
            saved.plan,
            profile.version,
            ruleset.rulesetVersion,
            profileRequiresMedicalClearance,
          ),
          reused: true,
        };
      }

      this.logger.log(
        `计划生成完成 planId=${plan.id} profileId=${maskId(profile.id)} version=${profile.version} generator=${plan.generator} generationSource=${plan.generationMeta.generationSource} fallbackReason=${plan.generationMeta.fallbackReason ?? '-'} level=${plan.restrictionLevel} ruleset=${ruleset.rulesetVersion} matchedRules=${constraints.matchedRuleIds.join(',')} riskReevaluated=${riskReevaluated} riskChanged=${riskChanged} riskSnapshot=${riskSnapshotDigest.slice(0, 12)}…`,
      );
      return {
        plan: this.withStartGate(
          plan,
          profile.version,
          ruleset.rulesetVersion,
          profileRequiresMedicalClearance,
        ),
        reused: false,
      };
    } finally {
      this.activeGenerations.delete(userId);
    }
  }

  async getCurrent(userId: string): Promise<GeneratedPlan> {
    const ruleset = this.rulesets.assertReady();
    const plan = await this.plans.findActiveByUserId(userId);
    if (!plan) {
      throw new ApiError('NOT_FOUND', '暂无可用训练计划', 404);
    }
    if (plan.generationMeta.rulesetVersion !== ruleset.rulesetVersion) {
      // 规则版本不一致的 active 计划不得继续作为当前计划提供（B-05/G-01）
      await this.plans.markSuperseded(plan.id, userId);
      throw ApiError.rulesetChanged();
    }

    const profile = await this.profiles.findByUserId(userId);
    const stale = !profile || profile.version !== plan.profileVersion;
    const view = stale
      ? { ...plan, executable: false, staleNotice: '画像已更新，建议重新生成' }
      : { ...plan, executable: true };
    return this.withStartGate(
      view,
      profile?.version ?? null,
      ruleset.rulesetVersion,
      profile ? requiresMedicalClearanceForProfile(profile, ruleset) : false,
    );
  }

  async getById(userId: string, planId: string): Promise<GeneratedPlan> {
    const ruleset = this.rulesets.assertReady();
    assertPlanId(planId);
    const plan = await this.plans.findByIdForOwner(planId, userId);
    if (!plan) {
      // 不存在与非本人统一 404，避免枚举计划 ID
      throw new ApiError('NOT_FOUND', '未找到可访问的训练计划', 404);
    }

    const profile = await this.profiles.findByUserId(userId);
    const view =
      !profile || profile.version !== plan.profileVersion
        ? { ...plan, executable: false, staleNotice: '画像已更新，建议重新生成' }
        : plan.generationMeta.rulesetVersion !== ruleset.rulesetVersion
          ? { ...plan, executable: false, staleNotice: '安全规则已更新，请重新生成' }
          : { ...plan, executable: true };
    return this.withStartGate(
      view,
      profile?.version ?? null,
      ruleset.rulesetVersion,
      profile ? requiresMedicalClearanceForProfile(profile, ruleset) : false,
    );
  }

  /**
   * 计算当前画像的风险快照绑定（N-11）。
   *
   * 训练开始前用该结果与计划 `generationMeta.riskSnapshotDigest` 比对；
   * 约束求解失败时 `restrictionSnapshot=null`，由 start-gate 按 fail-closed 处理。
   */
  currentRiskBinding(
    profile: Profile,
    ruleset: Ruleset,
    constraints: PlanConstraints | null,
  ): { riskSnapshotDigest: string; restrictionSnapshot: RestrictionSnapshot | null } {
    const snapshot = buildRiskSnapshot(profile, ruleset.rulesetVersion);
    return {
      riskSnapshotDigest: computeRiskSnapshotDigest(snapshot, this.digestSecret()),
      restrictionSnapshot: constraints ? buildRestrictionSnapshot(constraints) : null,
    };
  }

  /** 叠加执行准入字段（不落库，仅在响应期计算） */
  private withStartGate(
    plan: GeneratedPlan,
    profileVersion: number | null,
    rulesetVersion: string,
    profileRequiresMedicalClearance: boolean,
  ): GeneratedPlan {
    const gate = resolveStartGate(plan, {
      profileVersion,
      rulesetVersion,
      profileRequiresMedicalClearance,
    });
    return {
      ...plan,
      startAllowed: gate.startAllowed,
      startBlockReasons: gate.startBlockReasons,
    };
  }

  /**
   * 读取画像：加密数据不可读或存储异常时 fail-closed 503，
   * 不得继续以「无风险」或空画像生成计划。
   */
  private async loadProfile(userId: string): Promise<Profile | null> {
    try {
      return await this.profiles.findByUserId(userId);
    } catch (error) {
      this.logger.error(
        `画像读取失败（加密数据不可读或存储异常） userId=${maskId(userId)} reason=${
          error instanceof Error ? error.message : 'unknown'
        }`,
      );
      throw ApiError.planGenerationUnavailable();
    }
  }

  /** 风险元数据自动重算：重算不可用一律 503，禁止放行未校验计划 */
  private async refreshRiskMetadata(
    profile: Profile,
    ruleset: Ruleset,
    requestId: string | null,
  ): Promise<RiskReevaluationOutcome> {
    const policy: RiskFreshnessPolicy = {
      currentRiskRulesetVersion: ruleset.recomputePolicy.currentRiskRulesetVersion,
      acceptedRiskRulesetVersions: ruleset.riskFlagIntegrity.acceptedRiskRulesetVersions,
      ttlHours: ruleset.riskFlagIntegrity.ttlHours,
    };
    try {
      return await this.riskReevaluation.ensureFresh(profile, policy, {
        triggerSource: 'plan_generation',
        actor: 'system:risk-reevaluation',
        requestId,
      });
    } catch (error) {
      if (error instanceof RiskReevaluationUnavailableError) {
        throw ApiError.planGenerationUnavailable();
      }
      throw error;
    }
  }

  private evaluate(profile: Profile, ruleset: Ruleset): PlanConstraints {
    try {
      return evaluateConstraints(profile, ruleset);
    } catch (error) {
      if (error instanceof ApiError) {
        throw error;
      }
      // FC-30：规则引擎异常按不可用处理，禁止降级为「无约束」生成
      this.logger.error(
        `安全规则引擎异常 profileId=${maskId(profile.id)} reason=${
          error instanceof Error ? error.message : 'unknown'
        }`,
      );
      throw ApiError.planGenerationUnavailable();
    }
  }

  private async tryLlmPlan(
    profile: Profile,
    constraints: ReturnType<typeof evaluateConstraints>,
    ruleset: Ruleset,
    input: PlanGenerationInput,
  ): Promise<{ plan: GeneratedPlan | null; fallbackReason: string | null }> {
    const attempt = await this.llm.tryGenerate(
      profile,
      constraints,
      ruleset,
      input,
      PLAN_PROMPT_VERSION,
    );
    if (!attempt.plan) {
      return { plan: null, fallbackReason: attempt.fallbackReason };
    }

    const normalized: GeneratedPlan = {
      ...attempt.plan,
      id: input.planId,
      profileId: profile.id,
      profileVersion: profile.version,
      status: 'active',
      generator: 'llm',
      rulesetVersion: ruleset.rulesetVersion,
      goal: profile.goal,
      goalCycleWeeks: constraints.planWeeks,
      restrictionLevel: constraints.restrictionLevel,
      restrictions: constraints.restrictionMessages,
      disclaimer: ruleset.textValidation.requiredDisclaimer,
      executable: true,
      version: 1,
      createdAt: input.generatedAt,
      updatedAt: input.generatedAt,
      generationMeta: {
        ...attempt.plan.generationMeta,
        rulesetVersion: ruleset.rulesetVersion,
        promptVersion: PLAN_PROMPT_VERSION,
        generationTraceId: input.traceId,
        generatedAt: input.generatedAt,
        inputDigest: input.inputDigest,
        generator: 'llm',
        generationSource: 'llm',
      },
    };

    const validation = validatePlan(normalized, profile, constraints, ruleset);
    if (!validation.valid) {
      this.logger.warn(
        `LLM 计划未通过安全校验，降级规则基线 traceId=${input.traceId} violations=${validation.violations
          .map((item) => item.ruleId)
          .join(',')}`,
      );
      return { plan: null, fallbackReason: 'llm_plan_rejected' };
    }

    const sanitized = sanitizeExplanations(normalized, ruleset);
    const textViolations = validatePlanText({ ...normalized, explanations: sanitized }, ruleset);
    if (textViolations.length > 0) {
      this.logger.warn(
        `LLM 计划文案未通过校验，降级规则基线 traceId=${input.traceId} categories=${textViolations
          .map((item) => item.category)
          .join(',')}`,
      );
      return { plan: null, fallbackReason: 'llm_plan_rejected' };
    }
    return { plan: { ...normalized, explanations: sanitized }, fallbackReason: null };
  }

  private buildBaseline(
    profile: Profile,
    constraints: ReturnType<typeof evaluateConstraints>,
    ruleset: Ruleset,
    input: PlanGenerationInput,
    fallbackReason: string,
  ): GeneratedPlan {
    let plan: GeneratedPlan;
    try {
      plan = generateBaselinePlan(profile, constraints, ruleset, input);
    } catch (error) {
      this.logger.error(
        `规则基线生成失败 traceId=${input.traceId} reason=${
          error instanceof Error ? error.message : 'unknown'
        }`,
      );
      throw ApiError.planGenerationUnavailable();
    }

    const validation = validatePlan(plan, profile, constraints, ruleset);
    if (!validation.valid) {
      this.logger.error(
        `规则基线未通过安全校验（安全事件） traceId=${input.traceId} violations=${validation.violations
          .map((item) => `${item.ruleId}:${item.path}`)
          .join(',')}`,
      );
      throw ApiError.planGenerationUnavailable();
    }

    const sanitized = sanitizeExplanations(plan, ruleset);
    const finalPlan: GeneratedPlan = {
      ...plan,
      explanations: sanitized,
      generationMeta: {
        ...plan.generationMeta,
        generationSource: 'rule_baseline',
        fallbackReason,
      },
    };
    const textViolations = validatePlanText(finalPlan, ruleset);
    if (textViolations.length > 0) {
      this.logger.error(
        `规则基线文案未通过校验（安全事件） traceId=${input.traceId} categories=${textViolations
          .map((item) => item.category)
          .join(',')}`,
      );
      throw ApiError.planGenerationUnavailable();
    }
    return finalPlan;
  }

  private digest(value: unknown): string {
    return createHmac('sha256', this.digestSecret()).update(stableStringify(value)).digest('hex');
  }

  /** 摘要密钥：计划摘要优先，回退画像加密密钥（与 profile 侧 risk digest 保持独立域） */
  private digestSecret(): string {
    return (
      this.config?.get('planDigestKey', { infer: true }) ||
      process.env.PLAN_DIGEST_KEY?.trim() ||
      process.env.PROFILE_ENCRYPTION_KEY?.trim() ||
      ''
    );
  }
}

function assertIdempotencyKey(key: string | null): void {
  if (key === null) {
    return;
  }
  if (!IDEMPOTENCY_PATTERN.test(key)) {
    throw ApiError.validation([
      {
        field: 'Idempotency-Key',
        message: 'Idempotency-Key 必须是 8–128 位字母、数字或 . _ : -',
      },
    ]);
  }
}

function assertPlanId(planId: string): void {
  if (!UUID_PATTERN.test(planId)) {
    throw ApiError.validation([{ field: 'planId', message: 'planId 必须是 UUID' }]);
  }
}
