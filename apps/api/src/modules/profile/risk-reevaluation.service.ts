import { Injectable, Logger, Optional } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { ApiError } from '../../common/errors/api-error';
import { maskId } from '../../common/logging/redaction';
import type { AppConfig } from '../../config/configuration';
import { computeRiskDigest } from '../profile/domain/risk-digest';
import { assessRiskFreshness, riskFlagSignature } from '../profile/domain/risk-freshness';
import type { RiskFreshnessPolicy, RiskStalenessReason } from '../profile/domain/risk-freshness';
import { summarizeRiskFlags } from '../profile/domain/risk-history';
import { RISK_RULESET_VERSION } from '../profile/domain/profile.types';
import type {
  Profile,
  RiskEvaluationMetadata,
  RiskEventTriggerSource,
  RiskFlag,
} from '../profile/domain/profile.types';
import { evaluateRiskFlags } from '../profile/domain/risk-rules';
import type { RiskMetadataRefreshResult } from '../profile/profile.repository';
import { ProfileRepository } from '../profile/profile.repository';

/**
 * 风险重算不可用（加密数据不可读、风险规则引擎异常、写回失败、当前规则集不接受
 * 应用实现的风险规则版本）。调用方必须映射为 503，禁止放行。
 */
export class RiskReevaluationUnavailableError extends Error {
  constructor(
    readonly reason: string,
    override readonly cause?: unknown,
  ) {
    super(`risk reevaluation unavailable: ${reason}`);
    this.name = 'RiskReevaluationUnavailableError';
  }
}

export interface RiskReevaluationContext {
  /** 触发入口：计划生成 / 训练开始（B-08 审计字段） */
  triggerSource: Extract<RiskEventTriggerSource, 'plan_generation' | 'training_start'>;
  /** 审计 actor；默认 system:risk-reevaluation */
  actor?: string;
  /** 关联请求 ID（训练开始可能为空） */
  requestId?: string | null;
}

export interface RiskReevaluationOutcome {
  /** 重算后的画像（未重算时即入参画像） */
  profile: Profile;
  /** 本次是否触发了服务端重算（含 CAS 冲突后采用其他实例的新快照） */
  reevaluated: boolean;
  /** 触发原因（未重算为 null） */
  reason: RiskStalenessReason | null;
  /** 重算结果与旧风险标记是否不同（决定计划生成是否沿用旧计划、开始训练是否拦截） */
  riskChanged: boolean;
}

const DEFAULT_CONTEXT: RiskReevaluationContext = {
  triggerSource: 'plan_generation',
  actor: 'system:risk-reevaluation',
  requestId: null,
};

/**
 * 计划生成与训练开始前的风险元数据自动重算（R-PLAN-003 / 安全评审 v1.2）。
 *
 * 安全语义（不得放宽）：
 * - 判定必须包含摘要内容校验（H-12）：用当前画像 + 现存风险码重算 HMAC，与落库摘要不一致即失效；
 * - 风险规则版本只接受「当前实现版本」，多版本白名单不得把旧版本当作新鲜（H-14）；
 * - 仅在画像内容未被并发修改（version 一致）时，用**当前画像 + 当前 rules-v1**重算；
 * - 重算写回使用 version + riskEvaluatedAt + riskDigest 三重 CAS（H-15），
 *   滚动发布或多实例并发时不允许 last-writer-wins；
 * - 重算写回不递增 version、不改 updated_at，避免把自动重算误判为画像变更；
 * - 加密数据不可读 / 规则引擎异常 / 写回失败 / 无法确认新快照 → 503；
 * - 并发 PATCH 导致 version 变化 → 409 PROFILE_CHANGED。
 */
@Injectable()
export class RiskReevaluationService {
  private readonly logger = new Logger(RiskReevaluationService.name);

  constructor(
    private readonly repository: ProfileRepository,
    @Optional() private readonly config?: ConfigService<AppConfig, true>,
  ) {}

  async ensureFresh(
    profile: Profile,
    policy: RiskFreshnessPolicy,
    context: RiskReevaluationContext = DEFAULT_CONTEXT,
  ): Promise<RiskReevaluationOutcome> {
    const expectedDigest = this.expectedRiskDigest(profile);
    const assessment = assessRiskFreshness(profile, policy, Date.now(), expectedDigest);
    if (assessment.fresh) {
      return { profile, reevaluated: false, reason: null, riskChanged: false };
    }

    this.assertRecomputeVersion(policy, profile.id);

    let flags: RiskFlag[];
    let risk: RiskEvaluationMetadata;
    try {
      flags = evaluateRiskFlags({
        birthYear: profile.demographics.birthYear,
        heightCm: profile.body.heightCm,
        weightKg: profile.body.weightKg,
        experienceLevel: profile.experienceLevel,
        sessionsPerWeek: profile.schedule.sessionsPerWeek,
        health: profile.health,
        specialCategories: profile.specialCategories,
      });
      risk = {
        riskRulesetVersion: RISK_RULESET_VERSION,
        riskEvaluatedAt: new Date().toISOString(),
        riskDigest: computeRiskDigest(profile, flags, this.digestSecret()),
      };
    } catch (error) {
      this.logger.error(
        `风险重算失败（规则引擎） profileId=${maskId(profile.id)} reason=${
          error instanceof Error ? error.message : 'unknown'
        }`,
      );
      throw new RiskReevaluationUnavailableError('risk_engine_failure', error);
    }

    const previous = summarizeRiskFlags(profile.riskFlags ?? []);
    let result: RiskMetadataRefreshResult;
    try {
      result = await this.repository.refreshRiskMetadata({
        profileId: profile.id,
        userId: profile.userId,
        expectedVersion: profile.version,
        expectedRiskEvaluatedAt: profile.riskEvaluatedAt,
        expectedRiskDigest: profile.riskDigest,
        flags,
        risk,
        audit: {
          triggerReason: assessment.reason ?? 'RISK_METADATA_STALE',
          triggerSource: context.triggerSource,
          previousRiskCodes: previous.riskCodes,
          previousMaxSeverity: previous.maxSeverity,
          previousRiskDigest: profile.riskDigest,
          actor: context.actor ?? DEFAULT_CONTEXT.actor!,
          requestId: context.requestId ?? null,
        },
      });
    } catch (error) {
      this.logger.error(
        `风险重算写回失败 profileId=${maskId(profile.id)} reason=${
          error instanceof Error ? error.message : 'unknown'
        }`,
      );
      throw new RiskReevaluationUnavailableError('risk_persist_failure', error);
    }

    if (result.status === 'cas_conflict') {
      return this.resolveCasConflict(profile, policy, assessment.reason, context);
    }
    if (result.status === 'not_found') {
      // 读取后被并发 PATCH 或画像已删除：不得用旧画像结果继续，交给上层按画像变更处理
      await this.assertProfileVersionUnchanged(profile);
      throw new RiskReevaluationUnavailableError('risk_write_conflict');
    }

    const riskChanged =
      riskFlagSignature(profile.riskFlags ?? []) !== riskFlagSignature(result.profile.riskFlags);
    this.logger.warn(
      `风险元数据自动重算 profileId=${maskId(profile.id)} version=${profile.version} reason=${assessment.reason} trigger=${context.triggerSource} flags=${flags.length} riskChanged=${riskChanged}`,
    );

    return {
      profile: result.profile,
      reevaluated: true,
      reason: assessment.reason,
      riskChanged,
    };
  }

  /**
   * CAS 冲突：另一个实例已经写入新的风险元数据（可能是滚动发布中的不同实现版本）。
   * 只接受「版本未变且在新规则版本下内容校验通过」的快照；否则 fail-closed，
   * 绝不回退到本地旧结果覆盖对方。
   */
  private async resolveCasConflict(
    profile: Profile,
    policy: RiskFreshnessPolicy,
    reason: RiskStalenessReason | null,
    context: RiskReevaluationContext,
  ): Promise<RiskReevaluationOutcome> {
    const latest = await this.reloadProfile(profile);
    if (latest.version !== profile.version) {
      throw ApiError.profileChanged();
    }

    const latestDigest = this.expectedRiskDigest(latest);
    const fresh = assessRiskFreshness(latest, policy, Date.now(), latestDigest);
    if (!fresh.fresh) {
      this.logger.error(
        `风险重算 CAS 冲突后仍不可消费 profileId=${maskId(profile.id)} reason=${fresh.reason}`,
      );
      throw new RiskReevaluationUnavailableError('risk_write_conflict');
    }

    const riskChanged =
      riskFlagSignature(profile.riskFlags ?? []) !== riskFlagSignature(latest.riskFlags ?? []);
    this.logger.warn(
      `风险重算 CAS 冲突：采用其他实例写入的新风险快照 profileId=${maskId(profile.id)} version=${profile.version} trigger=${context.triggerSource} riskChanged=${riskChanged}`,
    );
    return { profile: latest, reevaluated: true, reason, riskChanged };
  }

  private async reloadProfile(profile: Profile): Promise<Profile> {
    try {
      const latest = await this.repository.findByUserId(profile.userId);
      if (!latest) {
        throw ApiError.profileChanged();
      }
      return latest;
    } catch (error) {
      if (error instanceof ApiError) {
        throw error;
      }
      this.logger.error(
        `风险重算 CAS 冲突后读取画像失败 profileId=${maskId(profile.id)} reason=${
          error instanceof Error ? error.message : 'unknown'
        }`,
      );
      throw new RiskReevaluationUnavailableError('risk_read_failure', error);
    }
  }

  private async assertProfileVersionUnchanged(profile: Profile): Promise<void> {
    const latest = await this.reloadProfile(profile);
    if (latest.version !== profile.version) {
      throw ApiError.profileChanged();
    }
  }

  /** H-14：重算必须使用当前实现版本，且当前规则集必须接受该版本 */
  private assertRecomputeVersion(policy: RiskFreshnessPolicy, profileId: string): void {
    if (policy.currentRiskRulesetVersion !== RISK_RULESET_VERSION) {
      this.logger.error(
        `风险重算被拒绝：规则集要求 ${policy.currentRiskRulesetVersion}，实现版本 ${RISK_RULESET_VERSION} profileId=${maskId(profileId)}`,
      );
      throw new RiskReevaluationUnavailableError('risk_ruleset_implementation_mismatch');
    }
    if (
      policy.acceptedRiskRulesetVersions &&
      !policy.acceptedRiskRulesetVersions.includes(RISK_RULESET_VERSION)
    ) {
      this.logger.error(
        `风险重算被拒绝：当前规则集不接受 ${RISK_RULESET_VERSION} profileId=${maskId(profileId)} accepted=${policy.acceptedRiskRulesetVersions.join(',')}`,
      );
      throw new RiskReevaluationUnavailableError('risk_ruleset_not_accepted');
    }
  }

  /** 用当前画像内容 + 现存风险码重算摘要，供 H-12 内容校验 */
  private expectedRiskDigest(profile: Profile): string {
    return computeRiskDigest(profile, profile.riskFlags ?? [], this.digestSecret());
  }

  /** 与画像写入保持一致：优先 RISK_DIGEST_KEY，其次画像加密密钥 */
  private digestSecret(): string {
    return (
      this.config?.get('riskDigestKey', { infer: true }) ||
      process.env.RISK_DIGEST_KEY?.trim() ||
      process.env.PROFILE_ENCRYPTION_KEY?.trim() ||
      ''
    );
  }
}
