import { createHmac } from 'node:crypto';
import { stableStringify } from '../../profile/domain/risk-digest';
import { summarizeRiskFlags } from '../../profile/domain/risk-history';
import type { Profile } from '../../profile/domain/profile.types';
import type { PlanConstraints, RestrictionSnapshot, RiskSnapshot } from './plan.types';

/**
 * 计划生成时的风险快照（B-07）。
 *
 * 与 `profile.riskDigest`（画像 + 风险码的内容摘要）不同，快照摘要额外包含：
 * - 风险评估时间 `riskEvaluatedAt`：自动重算后即使风险码不变，也视为新快照；
 * - 风险规则版本与计划规则集版本：滚动发布/规则漂移时旧计划不可被同键复用。
 *
 * 因此「重算后同键重试」不会命中重算前生成的旧计划（B-07 阻断项）。
 */
export function buildRiskSnapshot(profile: Profile, planRulesetVersion: string): RiskSnapshot {
  if (
    !profile.riskRulesetVersion ||
    !profile.riskEvaluatedAt ||
    !profile.riskDigest
  ) {
    throw new Error('风险元数据不完整，无法生成风险快照');
  }
  const summary = summarizeRiskFlags(profile.riskFlags ?? []);
  return {
    riskRulesetVersion: profile.riskRulesetVersion,
    riskEvaluatedAt: profile.riskEvaluatedAt,
    riskDigest: profile.riskDigest,
    riskCodes: summary.riskCodes,
    maxSeverity: summary.maxSeverity,
    requiresMedicalClearance: summary.requiresMedicalClearance,
    planRulesetVersion,
  };
}

export function buildRestrictionSnapshot(constraints: PlanConstraints): RestrictionSnapshot {
  return {
    restrictionLevel: constraints.restrictionLevel,
    maxRpe: constraints.maxRpe,
    maxHrPct: constraints.maxHrPct,
    maxSessionsPerWeek: constraints.maxSessionsPerWeek,
    maxSessionMinutes: constraints.maxSessionMinutes,
    volumeFactor: constraints.volumeFactor,
    forbiddenTags: [...constraints.forbiddenTags].sort(),
    matchedRuleIds: [...constraints.matchedRuleIds].sort(),
    riskCodes: [...constraints.riskCodes].sort(),
    requiresMedicalClearance: constraints.requiresMedicalClearance,
  };
}

/** 快照摘要：HMAC-SHA256，密钥复用计划摘要密钥；不可逆、不含健康明文 */
export function computeRiskSnapshotDigest(snapshot: RiskSnapshot, secret: string): string {
  return createHmac('sha256', secret).update(stableStringify(snapshot)).digest('hex');
}

const RESTRICTION_LEVEL_RANK: Record<RestrictionSnapshot['restrictionLevel'], number> = {
  none: 0,
  caution: 1,
  medical_clearance_required: 2,
};

/**
 * 当前限制是否比计划生成时更严（N-11）。
 *
 * 风险快照摘要包含 `riskEvaluatedAt`，自动重算后即使风险码不变摘要也会变化；
 * 因此不能仅凭摘要不一致就阻断，必须同时判断限制是否加严，避免正常的 24h 刷新
 * 让所有旧计划不可执行。任一上限降低、禁令增加或等级提升即视为更严（fail-closed）。
 */
export function isRestrictionStricter(
  current: RestrictionSnapshot,
  bound: RestrictionSnapshot,
): boolean {
  if (
    RESTRICTION_LEVEL_RANK[current.restrictionLevel] >
    RESTRICTION_LEVEL_RANK[bound.restrictionLevel]
  ) {
    return true;
  }
  if (
    current.maxRpe < bound.maxRpe ||
    current.maxHrPct < bound.maxHrPct ||
    current.maxSessionsPerWeek < bound.maxSessionsPerWeek ||
    current.maxSessionMinutes < bound.maxSessionMinutes ||
    current.volumeFactor < bound.volumeFactor
  ) {
    return true;
  }
  if (current.forbiddenTags.some((tag) => !bound.forbiddenTags.includes(tag))) {
    return true;
  }
  return current.requiresMedicalClearance && !bound.requiresMedicalClearance;
}
