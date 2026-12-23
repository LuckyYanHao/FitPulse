import type { Profile, RiskFlag } from './profile.types';

/**
 * 风险元数据时效判定（rules-v1 riskFlagIntegrity，R-PLAN-003）。
 *
 * 判定与 `constraint.engine` 的 fail-closed 检查保持同一口径：
 * 版本缺失/不受支持、评估时间缺失/非法、摘要缺失/格式非法、超过 TTL、早于画像更新时间，
 * 任一命中即视为「不可消费」，需由服务端按当前画像重算后再进入原流程。
 * 该函数只做判定，不做任何 IO，便于单测与审计。
 */

/**
 * 画像「更新时间」与风险评估时间存在毫秒级写入顺序差：
 * riskEvaluatedAt 在应用层生成，updated_at 由数据库事务 now() 写入，后者必然略晚。
 * 为避免把正常写入误判为「风险早于画像更新」，比较时留 60s 容差；
 * 超过容差仍视为过期（fail-closed）。该容差为实现细节，不改变 24h TTL。
 */
export const RISK_CLOCK_TOLERANCE_MS = 60_000;

const RISK_DIGEST_PATTERN = /^[0-9a-f]{64}$/;

export interface RiskFreshnessPolicy {
  /** 当前规则集接受的画像风险规则集版本（rules-v1 riskFlagIntegrity） */
  acceptedRiskRulesetVersions: string[];
  /** 风险标记有效期（小时） */
  ttlHours: number;
}

export type RiskStalenessReason =
  | 'RISK_RULESET_VERSION_MISSING'
  | 'RISK_RULESET_VERSION_UNSUPPORTED'
  | 'RISK_EVALUATED_AT_MISSING'
  | 'RISK_EVALUATED_AT_INVALID'
  | 'RISK_EVALUATED_AT_EXPIRED'
  | 'RISK_EVALUATED_BEFORE_PROFILE_UPDATE'
  | 'RISK_DIGEST_MISSING'
  | 'RISK_DIGEST_INVALID';

export interface RiskFreshnessAssessment {
  fresh: boolean;
  /** 非新鲜时的具体原因，供日志与重算审计使用 */
  reason: RiskStalenessReason | null;
}

type RiskMetadataView = Pick<
  Profile,
  'riskRulesetVersion' | 'riskEvaluatedAt' | 'riskDigest' | 'updatedAt'
>;

export function assessRiskFreshness(
  profile: RiskMetadataView,
  policy: RiskFreshnessPolicy,
  now: number = Date.now(),
): RiskFreshnessAssessment {
  if (profile.riskRulesetVersion === null || profile.riskRulesetVersion === '') {
    return stale('RISK_RULESET_VERSION_MISSING');
  }
  if (!policy.acceptedRiskRulesetVersions.includes(profile.riskRulesetVersion)) {
    return stale('RISK_RULESET_VERSION_UNSUPPORTED');
  }
  if (profile.riskEvaluatedAt === null) {
    return stale('RISK_EVALUATED_AT_MISSING');
  }
  if (profile.riskDigest === null) {
    return stale('RISK_DIGEST_MISSING');
  }
  if (!RISK_DIGEST_PATTERN.test(profile.riskDigest)) {
    return stale('RISK_DIGEST_INVALID');
  }

  const evaluatedAt = Date.parse(profile.riskEvaluatedAt);
  if (!Number.isFinite(evaluatedAt)) {
    return stale('RISK_EVALUATED_AT_INVALID');
  }
  if (now - evaluatedAt > policy.ttlHours * 3_600_000) {
    return stale('RISK_EVALUATED_AT_EXPIRED');
  }

  const updatedAt = Date.parse(profile.updatedAt);
  if (Number.isFinite(updatedAt) && evaluatedAt < updatedAt - RISK_CLOCK_TOLERANCE_MS) {
    return stale('RISK_EVALUATED_BEFORE_PROFILE_UPDATE');
  }

  return { fresh: true, reason: null };
}

function stale(reason: RiskStalenessReason): RiskFreshnessAssessment {
  return { fresh: false, reason };
}

/**
 * 风险评估结果指纹：只包含影响安全判定的字段（风险码 / 严重度 / 门槛），
 * 用于判断自动重算结果是否与旧标记不同，从而决定是否沿用旧计划或立即拦截开始训练。
 */
export function riskFlagSignature(flags: RiskFlag[]): string {
  return flags
    .map(
      (flag) =>
        `${flag.code}:${flag.severity}:${flag.requiresMedicalClearance ? 1 : 0}:${
          flag.requiresGuardianConsent ? 1 : 0
        }`,
    )
    .sort()
    .join('|');
}
