import { Injectable, Logger, Optional } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { ApiError } from '../../common/errors/api-error';
import { maskId } from '../../common/logging/redaction';
import type { AppConfig } from '../../config/configuration';
import { computeRiskDigest } from './domain/risk-digest';
import { assessRiskFreshness, riskFlagSignature } from './domain/risk-freshness';
import type { RiskFreshnessPolicy, RiskStalenessReason } from './domain/risk-freshness';
import { RISK_RULESET_VERSION } from './domain/profile.types';
import type { Profile, RiskEvaluationMetadata, RiskFlag } from './domain/profile.types';
import { evaluateRiskFlags } from './domain/risk-rules';
import { ProfileRepository } from './profile.repository';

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

export interface RiskReevaluationOutcome {
  /** 重算后的画像（未重算时即入参画像） */
  profile: Profile;
  /** 本次是否触发了服务端重算 */
  reevaluated: boolean;
  /** 触发原因（未重算为 null） */
  reason: RiskStalenessReason | null;
  /** 重算结果与旧风险标记是否不同（决定计划生成是否沿用旧计划、开始训练是否拦截） */
  riskChanged: boolean;
}

/**
 * 计划生成与训练开始前的风险元数据自动重算（R-PLAN-003）。
 *
 * 背景：历史实现把「风险评估超过 24h / 版本漂移」直接映射为 409 RISK_EVALUATION_MISSING，
 * 要求用户手动 PATCH 画像，导致隔天演示与正常隔日使用直接失败。
 *
 * 安全语义（不得放宽）：
 * - 仅在画像内容未被并发修改（version 一致）时，用**当前画像 + 当前 rules-v1**重算；
 * - 重算写回不递增 version、不改 updated_at，避免把自动重算误判为画像变更；
 * - 加密数据不可读 / 规则引擎异常 / 写回失败 → 抛 RiskReevaluationUnavailableError（调用方 503）；
 * - 并发 PATCH 导致 version 变化 → ApiError.profileChanged（409 PROFILE_CHANGED）。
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
  ): Promise<RiskReevaluationOutcome> {
    const assessment = assessRiskFreshness(profile, policy);
    if (assessment.fresh) {
      return { profile, reevaluated: false, reason: null, riskChanged: false };
    }

    if (!policy.acceptedRiskRulesetVersions.includes(RISK_RULESET_VERSION)) {
      this.logger.error(
        `风险重算被拒绝：当前规则集不接受 ${RISK_RULESET_VERSION} profileId=${maskId(profile.id)} accepted=${policy.acceptedRiskRulesetVersions.join(',')}`,
      );
      throw new RiskReevaluationUnavailableError('risk_ruleset_not_accepted');
    }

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

    let refreshed: Profile | null;
    try {
      refreshed = await this.repository.refreshRiskMetadata({
        profileId: profile.id,
        userId: profile.userId,
        expectedVersion: profile.version,
        flags,
        risk,
      });
    } catch (error) {
      this.logger.error(
        `风险重算写回失败 profileId=${maskId(profile.id)} reason=${
          error instanceof Error ? error.message : 'unknown'
        }`,
      );
      throw new RiskReevaluationUnavailableError('risk_persist_failure', error);
    }

    if (!refreshed) {
      // 读取后被并发 PATCH 或画像已删除：不得用旧画像结果继续，交给上层按画像变更处理
      this.logger.warn(
        `风险重算放弃：画像版本已变化或画像不存在 profileId=${maskId(profile.id)} version=${profile.version}`,
      );
      throw ApiError.profileChanged();
    }

    const riskChanged = riskFlagSignature(profile.riskFlags ?? []) !== riskFlagSignature(flags);
    this.logger.warn(
      `风险元数据自动重算 profileId=${maskId(profile.id)} version=${profile.version} reason=${assessment.reason} flags=${flags.length} riskChanged=${riskChanged}`,
    );

    return {
      profile: refreshed,
      reevaluated: true,
      reason: assessment.reason,
      riskChanged,
    };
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
