import { START_BLOCK_REASONS } from './plan.types';
import type { GeneratedPlan, RestrictionSnapshot, StartBlockReason } from './plan.types';
import { isRestrictionStricter } from './risk-snapshot';

export interface StartGateContext {
  /** 当前画像版本；null 表示画像不存在 */
  profileVersion: number | null;
  /** 当前生效的规则集版本 */
  rulesetVersion: string;
  /**
   * 当前画像（含近 90 天风险历史）是否仍需医疗许可。
   * 计划生成后用户清空病史时，仅凭 plan.restrictionLevel 会漏判，故读取/开始训练时独立复算。
   */
  profileRequiresMedicalClearance?: boolean;
  /**
   * 当前风险快照摘要（N-11）。仅训练开始入口提供；读取计划时为 undefined，不额外阻断。
   * 与计划绑定的 `generationMeta.riskSnapshotDigest` 不一致且限制更严时阻断。
   */
  currentRiskSnapshotDigest?: string | null;
  /** 当前限制快照；缺失时按「无法证明未加严」处理，fail-closed。 */
  currentRestrictionSnapshot?: RestrictionSnapshot | null;
}

export interface StartGateResult {
  startAllowed: boolean;
  startBlockReasons: StartBlockReason[];
}

/**
 * 执行准入判定（R-PLAN-002）。
 *
 * 与 `executable` 语义分离：
 * - `executable` 只回答「计划内容是否通过安全校验、画像/规则版本是否可用」；
 * - `startAllowed` 回答「用户现在能否开始训练」，必须额外叠加医疗许可门槛。
 *
 * 规则（按固定顺序输出，保证端侧可缓存/可断言）：
 * 1) `restrictionLevel=medical_clearance_required` → MEDICAL_CLEARANCE_REQUIRED，
 *    不允许用 `executable=true` 放行；
 * 2) 画像版本与计划锁定版本不一致（或画像缺失）→ PROFILE_CHANGED；
 * 3) 生成时规则集版本与当前生效版本不一致 → RULESET_CHANGED；
 * 4) 计划绑定的风险快照与当前快照不一致且限制更严 → RISK_REEVALUATED_REGENERATE。
 *
 * `caution` 等其余等级不阻断，仅在 `restrictions` 中体现强度限制；
 * 但 caution 级限制若在计划生成后加严（如 RPE 8→6），旧计划也不得继续执行（N-11）。
 */
export function resolveStartGate(
  plan: Pick<
    GeneratedPlan,
    'profileVersion' | 'restrictionLevel' | 'rulesetVersion' | 'generationMeta'
  >,
  context: StartGateContext,
): StartGateResult {
  const reasons = new Set<StartBlockReason>();

  if (
    plan.restrictionLevel === 'medical_clearance_required' ||
    context.profileRequiresMedicalClearance === true
  ) {
    reasons.add('MEDICAL_CLEARANCE_REQUIRED');
  }
  if (context.profileVersion === null || context.profileVersion !== plan.profileVersion) {
    reasons.add('PROFILE_CHANGED');
  }
  if (
    plan.generationMeta.rulesetVersion !== context.rulesetVersion ||
    plan.rulesetVersion !== context.rulesetVersion
  ) {
    reasons.add('RULESET_CHANGED');
  }
  if (isRiskSnapshotStricter(plan, context)) {
    reasons.add('RISK_REEVALUATED_REGENERATE');
  }

  const startBlockReasons = START_BLOCK_REASONS.filter((reason) => reasons.has(reason));
  return { startAllowed: startBlockReasons.length === 0, startBlockReasons };
}

/**
 * 风险快照加严判定（N-11）。
 * - 未提供当前摘要（计划读取接口）或计划为无快照的历史计划：不新增阻断；
 * - 摘要不一致且当前限制快照缺失：无法证明未加严，按 fail-closed 阻断；
 * - 摘要不一致但限制相同/更宽松：仅视为 24h 元数据刷新，不阻断执行。
 */
function isRiskSnapshotStricter(
  plan: Pick<GeneratedPlan, 'generationMeta'>,
  context: StartGateContext,
): boolean {
  const boundDigest = plan.generationMeta.riskSnapshotDigest;
  const currentDigest = context.currentRiskSnapshotDigest;
  if (!boundDigest || !currentDigest || boundDigest === currentDigest) {
    return false;
  }
  const bound = plan.generationMeta.restrictionSnapshot;
  const current = context.currentRestrictionSnapshot;
  if (!bound || !current) {
    return true;
  }
  return isRestrictionStricter(current, bound);
}
