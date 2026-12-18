import { createHmac } from 'node:crypto';
import type { ProfileWritableState, RiskFlag } from './profile.types';

/**
 * 风险输入摘要（rules-v1 riskFlagIntegrity.digest）。
 * - HMAC-SHA256，密钥来自 env:RISK_DIGEST_KEY（未配置时回退画像加密密钥）；
 * - 输入为画像可写状态 + 风险码，键排序后序列化，保证同输入稳定；
 * - 只落摘要，不落明文，不可逆。
 */
export function computeRiskDigest(
  state: ProfileWritableState,
  flags: RiskFlag[],
  secret: string,
): string {
  const canonical = stableStringify({
    goal: state.goal,
    goalCycleWeeks: state.goalCycleWeeks,
    experienceLevel: state.experienceLevel,
    schedule: state.schedule,
    body: state.body,
    demographics: state.demographics,
    health: state.health,
    specialCategories: state.specialCategories,
    riskCodes: flags.map((flag) => flag.code).sort(),
  });

  return createHmac('sha256', secret).update(canonical).digest('hex');
}

/** JSON 键排序序列化；数组保持顺序，避免 digest 受对象属性顺序影响 */
export function stableStringify(value: unknown): string {
  if (value === null || typeof value !== 'object') {
    return JSON.stringify(value);
  }
  if (Array.isArray(value)) {
    return `[${value.map((item) => stableStringify(item)).join(',')}]`;
  }
  const entries = Object.entries(value as Record<string, unknown>)
    .filter(([, item]) => item !== undefined)
    .sort(([left], [right]) => left.localeCompare(right));
  return `{${entries
    .map(([key, item]) => `${JSON.stringify(key)}:${stableStringify(item)}`)
    .join(',')}}`;
}
