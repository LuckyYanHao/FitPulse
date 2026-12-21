import { Logger } from '@nestjs/common';
import { ApiError } from '../../../common/errors/api-error';
import { maskId } from '../../../common/logging/redaction';
import type { Profile, RiskFlag } from '../../profile/domain/profile.types';
import { collectRiskCodes, recentRiskHistory } from '../../profile/domain/risk-history';
import { hasSensitiveHealthData, hasSpecialCategoryData } from '../../profile/domain/sensitivity';
import type {
  ContentRestriction,
  Equipment,
  ExercisePattern,
  ExplanationCode,
  GoalPolicy,
  RestrictionLevel,
  RiskCodeRule,
  RuleCondition,
  Ruleset,
  SafetyTag,
} from '../rules/ruleset.types';
import type { PlanConstraints, PlanExplanation, PlanRestriction } from './plan.types';

const logger = new Logger('PlanConstraintEngine');

const RESTRICTION_RANK: Record<RestrictionLevel, number> = {
  none: 0,
  caution: 1,
  medical_clearance_required: 2,
};

const GOAL_POLICY_RANK: Record<GoalPolicy, number> = {
  normal: 0,
  safety_template: 1,
  rehab_template: 2,
};

const SEVERITY_RANK: Record<string, number> = {
  info: 0,
  caution: 1,
  high: 2,
};

/**
 * 画像「更新时间」与风险评估时间存在毫秒级写入顺序差：
 * riskEvaluatedAt 在应用层生成，updated_at 由数据库事务 now() 写入，后者必然略晚。
 * 为避免把正常写入误判为「风险早于画像更新」，比较时留 60s 容差；
 * 超过容差仍视为过期（fail-closed）。该容差为实现细节，不改变 24h TTL。
 */
const RISK_CLOCK_TOLERANCE_MS = 60_000;

/** 医生限制运动：画像契约中的高危红线，未获许可前不生成计划 */
const MEDICAL_RESTRICTION_CODE = 'RISK_MEDICAL_RESTRICTION';

/**
 * 安全约束求解器（rules-v1 semantics.evaluationOrder 2–7）。
 *
 * 纯函数式：输入画像 + 规则集，输出合并后的约束或抛出 ApiError。
 * 安全硬约束 > 用户偏好 > 目标配比；多规则取最严格一档。
 */
export function evaluateConstraints(profile: Profile, ruleset: Ruleset): PlanConstraints {
  const riskFlags = profile.riskFlags ?? [];
  const ageYears = resolveAge(profile.demographics.birthYear);
  const now = Date.now();

  assertAdmission(profile, ageYears, ruleset, now);

  const constraint = new MutableConstraints(ruleset);

  // 1) 经验规则
  const experienceRule = ruleset.experienceRules.find(
    (rule) => rule.experienceLevel === profile.experienceLevel,
  );
  if (!experienceRule) {
    throw ApiError.validation([{ field: 'experienceLevel', message: '运动基础不在受控枚举内' }]);
  }
  constraint.apply({
    id: `experience:${experienceRule.experienceLevel}`,
    maxRpe: experienceRule.maxRpe,
    maxHrPct: experienceRule.maxHrPct,
    maxSessionsPerWeek: experienceRule.maxSessionsPerWeek,
    maxSessionMinutes: experienceRule.maxSessionMinutes,
    volumeFactor: experienceRule.volumeFactor,
    restrictionLevel: experienceRule.restrictionLevel,
    goalPolicy: experienceRule.goalPolicy,
    forbiddenTags: experienceRule.forbiddenTags,
    contentRestrictions: experienceRule.contentRestrictions,
  });

  // 2) 目标规则
  const goalRule = ruleset.goalRules.find((rule) => rule.goal === profile.goal);
  if (!goalRule) {
    throw ApiError.validation([{ field: 'goal', message: '训练目标不在受控枚举内' }]);
  }
  constraint.apply({
    id: `goal:${goalRule.goal}`,
    maxRpe: goalRule.maxRpe,
    maxHrPct: goalRule.maxHrPct,
    maxSessionsPerWeek: goalRule.maxSessionsPerWeek,
    restrictionLevel: goalRule.restrictionLevel ?? 'none',
    goalPolicy: goalRule.goalPolicy,
    forbiddenTags: goalRule.extraForbiddenTags,
    contentRestrictions: goalRule.contentRestrictions,
  });
  if (
    goalRule.goal === 'endurance' &&
    (goalRule.thresholdEligibility?.forbidWhenAnyRiskCode ?? false) &&
    riskFlags.length > 0
  ) {
    constraint.addContentRestriction('no_threshold_training');
  }
  if (goalRule.goalPolicy === 'rehab_template') {
    constraint.addContentRestriction('bodyweight_light_only');
  }

  // 3) 风险码规则
  const knownRiskCodes = new Set(ruleset.riskCodeRules.map((rule) => rule.code));
  const effectiveRiskFlags = riskFlags.filter((flag) => {
    if (flag.code === 'RISK_PREGNANCY_OR_POSTPARTUM' && profile.demographics.sex === 'male') {
      // SR-PR-04 / FC-33：男性画像含孕产数据 → 忽略并审计，不向用户暴露数据异常
      logger.warn(
        `画像数据异常已忽略 profileId=${maskId(profile.id)} code=RISK_PREGNANCY_OR_POSTPARTUM`,
      );
      return false;
    }
    return true;
  });

  if (
    riskFlags.some(
      (flag) =>
        !flag.severity ||
        !Array.isArray(flag.sourceFields) ||
        typeof flag.requiresMedicalClearance !== 'boolean',
    )
  ) {
    // FC-20：风险标记结构不完整 → 按最保守画像处理，不直接放行
    constraint.applyUnknownRiskCode('FC-20');
  }

  for (const flag of effectiveRiskFlags) {
    if (flag.code === MEDICAL_RESTRICTION_CODE) {
      throw ApiError.riskBlocked(
        '因记录医生限制运动标记，暂不生成训练计划；请在获得医生许可并更新画像后重试',
      );
    }
    const rule = ruleset.riskCodeRules.find((item) => item.code === flag.code);
    if (!rule || !knownRiskCodes.has(flag.code)) {
      constraint.applyUnknownRiskCode('FC-19');
      continue;
    }
    constraint.applyRiskRule(rule, flag, profile, ageYears);
  }

  // P0-02：追加式风险历史重放。编辑只能加严，不能通过清空画像字段自行解除医疗许可；
  // 近 90 天窗口内的历史风险码按当前规则集重新施加限制。
  const currentRiskCodes = new Set(effectiveRiskFlags.map((flag) => flag.code));
  const historicalEvents = recentRiskHistory(profile.riskHistory, now);
  const historicalRiskCodes = collectRiskCodes([], profile.riskHistory, now).filter(
    (code) => !isIgnoredRiskCode(code, profile),
  );
  for (const code of historicalRiskCodes) {
    if (currentRiskCodes.has(code)) {
      continue;
    }
    if (code === MEDICAL_RESTRICTION_CODE) {
      throw ApiError.riskBlocked(
        '近 90 天内记录过医生限制运动标记，暂不生成训练计划；请在获得医生许可并更新画像后重试',
      );
    }
    const rule = ruleset.riskCodeRules.find((item) => item.code === code);
    if (!rule) {
      constraint.applyUnknownRiskCode('riskHistory.unknownCode');
      continue;
    }
    constraint.applyRiskRule(
      rule,
      {
        code,
        severity: rule.contractSeverity,
        message: rule.message,
        requiresMedicalClearance: rule.contractRequiresMedicalClearance,
        requiresGuardianConsent: false,
        sourceFields: ['riskHistory'],
      },
      profile,
      ageYears,
    );
  }
  if (historicalEvents.length > 0) {
    constraint.matchedRuleIds.add('risk_history:window');
  }

  if (ageYears !== null && ageYears < 18) {
    const underage = ruleset.riskCodeRules.find((rule) => rule.code === 'RISK_UNDERAGE');
    if (underage && !effectiveRiskFlags.some((flag) => flag.code === 'RISK_UNDERAGE')) {
      constraint.applyRiskRule(
        underage,
        {
          code: 'RISK_UNDERAGE',
          severity: 'high',
          message: underage.message,
          requiresMedicalClearance: false,
          requiresGuardianConsent: true,
          sourceFields: ['demographics.birthYear'],
        },
        profile,
        ageYears,
      );
      constraint.alert('FC-05 防御性补充：年龄 <18 但风险标记缺失');
    }
  }

  // 4) 体征与症状专项
  for (const rule of ruleset.vitalsRules) {
    if (matches(rule.when, profile, ageYears)) {
      constraint.apply({
        id: rule.id,
        maxRpe: rule.maxRpe ?? null,
        maxHrPct: rule.maxHrPct ?? null,
        forbiddenTags: rule.forbiddenTags ?? [],
        contentRestrictions: rule.contentRestrictions ?? [],
      });
      constraint.addVitalsExplanation(rule.explanationCode, rule.message, rule.id);
    }
  }

  for (const rule of ruleset.symptomRules) {
    if (matches(rule.when, profile, ageYears)) {
      constraint.apply({
        id: rule.id,
        maxRpe: rule.maxRpe,
        maxHrPct: rule.maxHrPct,
        forbiddenTags: rule.forbiddenTags,
        contentRestrictions: rule.contentRestrictions,
      });
      constraint.addRiskExplanation('RISK_CARDIO_LIMIT');
    }
  }

  // 5) 伤病部位规则
  applyInjuryConstraints(profile, ruleset, constraint);

  // FC-35：历史画像缺少 doctorRestriction 字段 → 按康复模板处理，不视为无限制
  if (!profile.health.doctorRestriction) {
    const rehab = ruleset.goalRules.find((rule) => rule.goal === 'rehabilitation');
    if (rehab) {
      constraint.apply({
        id: 'FC-35:doctor_restriction_unavailable',
        maxRpe: rehab.maxRpe,
        maxHrPct: rehab.maxHrPct,
        maxSessionsPerWeek: rehab.maxSessionsPerWeek,
        restrictionLevel: rehab.restrictionLevel ?? 'medical_clearance_required',
        goalPolicy: rehab.goalPolicy,
        forbiddenTags: rehab.extraForbiddenTags,
        contentRestrictions: [...rehab.contentRestrictions, 'bodyweight_light_only'],
      });
      constraint.forceBaseline = true;
      constraint.alert('FC-35 医生限制运动字段不可用，按康复模板降级');
    }
  }

  // 6) 缺失字段的保守兜底
  if (ageYears === null) {
    const unknownAge = ruleset.unknownProfiles.unknown_age;
    constraint.apply({
      id: 'unknown_age',
      maxRpe: unknownAge.maxRpe,
      maxHrPct: unknownAge.maxHrPct,
      maxSessionsPerWeek: unknownAge.maxSessionsPerWeek,
      maxSessionMinutes: unknownAge.maxSessionMinutes,
      volumeFactor: unknownAge.volumeFactor,
      restrictionLevel: unknownAge.restrictionLevel,
      forbiddenTags: unknownAge.forbiddenTags,
      contentRestrictions: unknownAge.contentRestrictions,
    });
    constraint.addExplanation(unknownAge.explanationCode, unknownAge.message, 'risk');
    constraint.limitedInfo = true;
  }

  const sex = profile.demographics.sex;
  if (sex !== 'female' && sex !== 'male') {
    const unknownSex = ruleset.unknownProfiles.unknown_sex;
    constraint.apply({
      id: 'unknown_sex',
      maxRpe: unknownSex.maxRpe,
      maxHrPct: unknownSex.maxHrPct,
      contentRestrictions: unknownSex.contentRestrictions,
    });
    constraint.unknownSex = true;
    constraint.addExplanation(
      'LIMITATION_NOTICE',
      '部分建议精度下降：性别信息缺失或未披露，本计划使用通用心率公式且不生成孕产相关建议。',
      'fallback',
    );
  }

  const specialPresent = hasSpecialCategoryData(profile.specialCategories);
  if (specialPresent) {
    const rule = ruleset.riskCodeRules.find(
      (item) => item.code === 'RISK_SPECIAL_CATEGORY_PRESENT',
    );
    if (rule) {
      constraint.applyRiskRule(
        rule,
        {
          code: 'RISK_SPECIAL_CATEGORY_PRESENT',
          severity: 'high',
          message: rule.message,
          requiresMedicalClearance: true,
          requiresGuardianConsent: false,
          sourceFields: ['specialCategories'],
        },
        profile,
        ageYears,
      );
    }
  }

  const hasHealth = hasSensitiveHealthData(profile.health);
  if (!hasHealth && effectiveRiskFlags.length === 0 && !specialPresent) {
    const missingS3 = ruleset.unknownProfiles.missing_s3;
    constraint.apply({
      id: 'missing_s3',
      maxRpe: missingS3.maxRpe,
      maxHrPct: missingS3.maxHrPct,
      restrictionLevel: missingS3.restrictionLevel,
      contentRestrictions: missingS3.contentRestrictions,
    });
    constraint.limitedInfo = true;
    constraint.addExplanation(
      'LIMITATION_NOTICE',
      '基于有限信息生成，补全健康画像后可重新生成更贴合的计划。',
      'fallback',
    );
  }

  if (profile.riskRulesetVersion === null) {
    throw ApiError.riskEvaluationMissing('缺少风险规则集版本，无法确认风险标记有效性');
  }
  if (!ruleset.riskFlagIntegrity.acceptedRiskRulesetVersions.includes(profile.riskRulesetVersion)) {
    // 上游规则漂移：不按无风险处理，按最保守画像降级
    constraint.applyUnknownRiskCode('riskFlagIntegrity.partialFailureRule');
  }

  // 7) 合并后的安全封顶
  if (constraint.requiresMedicalClearance) {
    constraint.applyMedicalClearanceCap();
  }

  const targetTrainingDays = clamp(
    Math.min(
      profile.schedule.sessionsPerWeek,
      constraint.maxSessionsPerWeek,
      ruleset.globalLimits.maxTrainingDaysPerWeek,
    ),
    1,
    ruleset.globalLimits.maxTrainingDaysPerWeek,
  );

  const targetSessionMinutes = clamp(
    Math.min(profile.schedule.sessionMinutes, constraint.maxSessionMinutes),
    10,
    180,
  );

  const allowedWeeks = ruleset.globalLimits.planWeeks.allowed;
  const requestedWeeks = profile.goalCycleWeeks;
  const planWeeks =
    requestedWeeks !== null && allowedWeeks.includes(requestedWeeks)
      ? requestedWeeks
      : ruleset.globalLimits.planWeeks.defaultWhenNull;

  const requestedSessions = clamp(profile.schedule.sessionsPerWeek, 1, 7);
  const plannedSessionCount =
    requestedSessions >= 6
      ? targetTrainingDays + (requestedSessions === 7 ? 2 : 1)
      : targetTrainingDays;

  const result = constraint.finish({
    targetTrainingDays,
    targetSessionMinutes,
    planWeeks,
    planWeeksDefaulted: requestedWeeks === null || !allowedWeeks.includes(requestedWeeks),
    plannedSessionCount,
    riskCodes: [
      ...new Set([...effectiveRiskFlags.map((flag) => flag.code), ...historicalRiskCodes]),
    ].sort(),
    equipment: ruleset.globalLimits.equipmentDefaults.whenMissing as Equipment[],
  });

  logger.log(
    `约束求解完成 profileId=${maskId(profile.id)} level=${result.restrictionLevel} rpe=${result.maxRpe} hr=${result.maxHrPct} sessions=${result.targetTrainingDays} rules=${result.matchedRuleIds.length}`,
  );
  return result;
}

function assertAdmission(
  profile: Profile,
  ageYears: number | null,
  ruleset: Ruleset,
  now: number,
): void {
  if (profile.status !== 'active') {
    throw ApiError.profileInactive();
  }
  if (!profile.consent.dataProcessingVersion) {
    throw ApiError.consent('consent.dataProcessingVersion', '缺少个人信息处理同意版本');
  }
  if (hasSensitiveHealthData(profile.health) && !profile.consent.sensitiveProcessingVersion) {
    throw ApiError.consent('consent.sensitiveProcessingVersion', '存在敏感健康数据但缺少单独同意');
  }

  if (ageYears !== null && ageYears < 18 && !profile.consent.guardianConsentVersion) {
    throw ApiError.guardianConsentRequired();
  }
  if (ageYears !== null && (ageYears < 12 || ageYears > 80)) {
    throw ApiError.ageNotSupported();
  }

  const missingFields: string[] = [];
  if (!profile.goal) missingFields.push('goal');
  if (!profile.experienceLevel) missingFields.push('experienceLevel');
  if (!profile.schedule || !Number.isFinite(profile.schedule.sessionsPerWeek)) {
    missingFields.push('schedule.sessionsPerWeek');
  }
  if (!profile.schedule || !Number.isFinite(profile.schedule.sessionMinutes)) {
    missingFields.push('schedule.sessionMinutes');
  }
  if (missingFields.length > 0) {
    throw ApiError.profileIncomplete(missingFields);
  }

  // P0-01：riskFlags 为空是合法评估结果（正常体征/无风险命中），不得据此判定「未评估」；
  // 已评估与否只看完整且未过期的评估元数据。
  if (profile.riskRulesetVersion === null) {
    throw ApiError.riskEvaluationMissing('缺少风险规则集版本');
  }
  if (profile.riskEvaluatedAt === null) {
    throw ApiError.riskEvaluationMissing('缺少风险评估时间');
  }
  if (profile.riskDigest === null) {
    throw ApiError.riskEvaluationMissing('缺少风险评估摘要');
  }
  if (!/^[0-9a-f]{64}$/.test(profile.riskDigest)) {
    throw ApiError.riskEvaluationMissing('风险评估摘要格式非法');
  }

  const evaluatedAt = Date.parse(profile.riskEvaluatedAt);
  if (!Number.isFinite(evaluatedAt)) {
    throw ApiError.riskEvaluationMissing('风险评估时间格式非法');
  }
  if (now - evaluatedAt > ruleset.riskFlagIntegrity.ttlHours * 3_600_000) {
    throw ApiError.riskEvaluationMissing('风险标记已超过 24 小时，请重新评估');
  }

  const updatedAt = Date.parse(profile.updatedAt);
  if (Number.isFinite(updatedAt) && evaluatedAt < updatedAt - RISK_CLOCK_TOLERANCE_MS) {
    throw ApiError.riskEvaluationMissing('风险标记早于画像更新时间，请重新评估');
  }
}

function isIgnoredRiskCode(code: string, profile: Profile): boolean {
  return code === 'RISK_PREGNANCY_OR_POSTPARTUM' && profile.demographics.sex === 'male';
}

/**
 * 执行准入的医疗许可判定：当前风险码 + 近 90 天历史风险码，按规则集 restrictionLevel 取最严。
 * 未知风险码与 RISK_MEDICAL_RESTRICTION 一律按需要医疗许可处理（fail-closed）。
 */
export function requiresMedicalClearanceForProfile(profile: Profile, ruleset: Ruleset): boolean {
  const codes = collectRiskCodes(profile.riskFlags ?? [], profile.riskHistory);
  for (const code of codes) {
    if (isIgnoredRiskCode(code, profile)) {
      continue;
    }
    if (code === MEDICAL_RESTRICTION_CODE) {
      return true;
    }
    const rule = ruleset.riskCodeRules.find((item) => item.code === code);
    if (!rule || rule.restrictionLevel === 'medical_clearance_required') {
      return true;
    }
  }
  return false;
}

function applyInjuryConstraints(
  profile: Profile,
  ruleset: Ruleset,
  constraint: MutableConstraints,
): void {
  const policy = ruleset.injuryAreaPolicy;
  const injuries = profile.health.injuries ?? [];
  let hasUnresolved = false;

  for (const injury of injuries) {
    const status = ['active', 'recovering', 'resolved'].includes(injury.status)
      ? injury.status
      : 'active';
    if (status !== 'resolved') {
      hasUnresolved = true;
    }

    const area = policy.aliases[injury.area] ?? injury.area;
    if (!policy.knownAreas.includes(area)) {
      // FC-24：无法映射即拒绝，不得放行
      throw ApiError.riskBlocked(
        '因记录无法识别的伤病部位，暂不生成训练计划；请补全画像或咨询医生',
      );
    }

    if (status === 'resolved') {
      continue;
    }

    const areaRule = policy.areaRules.find((rule) => rule.area === area);
    if (!areaRule) {
      continue;
    }
    constraint.apply({
      id: `injury:${area}`,
      maxRpe: areaRule.maxRpe,
      forbiddenTags: areaRule.forbiddenTags,
      contentRestrictions: ['stop_if_pain'],
    });
    constraint.addInjuryArea(area, status, areaRule.forbiddenTags, areaRule.forbiddenPatterns);
    constraint.addRiskExplanation('RISK_INJURY_ADAPT');
  }

  if (hasUnresolved) {
    const caps = policy.globalInjuryCaps;
    constraint.apply({
      id: 'injury:global_caps',
      maxRpe: caps.maxRpe,
      maxHrPct: caps.maxHrPct,
    });
  } else if (injuries.length > 0) {
    // 已愈伤病不生成禁忌，但仍要求替代动作（SR-IN-06）
    constraint.matchedRuleIds.add('injury:resolved_keep_alternatives');
  }
}

function resolveAge(birthYear: number | null): number | null {
  if (birthYear === null || !Number.isFinite(birthYear)) {
    return null;
  }
  return new Date().getFullYear() - birthYear;
}

class MutableConstraints {
  restrictionLevel: RestrictionLevel = 'none';
  maxRpe = 10;
  maxHrPct = 100;
  maxSessionsPerWeek = 7;
  maxSessionMinutes = 180;
  volumeFactor = 1;
  goalPolicy: GoalPolicy = 'normal';
  requiresMedicalClearance = false;
  forceBaseline = false;
  skipLlm = false;
  limitedInfo = false;
  unknownSex = false;

  readonly forbiddenTags = new Set<SafetyTag>();
  readonly contentRestrictions = new Set<ContentRestriction>();
  readonly matchedRuleIds = new Set<string>();
  readonly injuryAreas: PlanConstraints['injuryAreas'] = [];
  readonly explanations: PlanExplanation[] = [];
  readonly restrictions: PlanRestriction[] = [];
  readonly riskExplanations = new Set<ExplanationCode>();

  constructor(private readonly ruleset: Ruleset) {}

  apply(input: {
    id: string;
    maxRpe?: number | null;
    maxHrPct?: number | null;
    maxSessionsPerWeek?: number | null;
    maxSessionMinutes?: number | null;
    volumeFactor?: number | null;
    restrictionLevel?: RestrictionLevel;
    goalPolicy?: GoalPolicy;
    forbiddenTags?: SafetyTag[];
    contentRestrictions?: ContentRestriction[];
  }): void {
    this.matchedRuleIds.add(input.id);
    if (typeof input.maxRpe === 'number') {
      this.maxRpe = Math.min(this.maxRpe, input.maxRpe);
    }
    if (typeof input.maxHrPct === 'number') {
      this.maxHrPct = Math.min(this.maxHrPct, input.maxHrPct);
    }
    if (typeof input.maxSessionsPerWeek === 'number') {
      this.maxSessionsPerWeek = Math.min(this.maxSessionsPerWeek, input.maxSessionsPerWeek);
    }
    if (typeof input.maxSessionMinutes === 'number') {
      this.maxSessionMinutes = Math.min(this.maxSessionMinutes, input.maxSessionMinutes);
    }
    if (typeof input.volumeFactor === 'number') {
      this.volumeFactor = Math.min(this.volumeFactor, input.volumeFactor);
    }
    if (input.restrictionLevel) {
      this.restrictionLevel = maxRestriction(this.restrictionLevel, input.restrictionLevel);
    }
    if (input.goalPolicy) {
      this.goalPolicy =
        GOAL_POLICY_RANK[input.goalPolicy] > GOAL_POLICY_RANK[this.goalPolicy]
          ? input.goalPolicy
          : this.goalPolicy;
    }
    for (const tag of input.forbiddenTags ?? []) {
      this.forbiddenTags.add(tag);
    }
    for (const restriction of input.contentRestrictions ?? []) {
      this.contentRestrictions.add(restriction);
    }
  }

  applyRiskRule(
    rule: RiskCodeRule,
    flag: RiskFlag,
    profile: Profile,
    ageYears: number | null,
  ): void {
    this.apply({
      id: `risk:${rule.code}`,
      maxRpe: rule.maxRpe,
      maxHrPct: rule.maxHrPct,
      maxSessionsPerWeek: rule.maxSessionsPerWeek,
      maxSessionMinutes: rule.maxSessionMinutes,
      volumeFactor: rule.volumeFactor,
      restrictionLevel: rule.restrictionLevel,
      goalPolicy: rule.goalPolicy,
      forbiddenTags: rule.forbiddenTags,
      contentRestrictions: rule.contentRestrictions,
    });

    // 子状态（孕期/产后/哺乳期）按更严格一档处理
    for (const subState of rule.subStateRules ?? []) {
      if (!matches(subState.when, profile, ageYears)) {
        continue;
      }
      this.apply({
        id: `risk:${rule.code}:substate`,
        maxRpe: subState.maxRpe ?? null,
        forbiddenTags: subState.forbiddenTags ?? [],
        contentRestrictions: subState.contentRestrictions ?? [],
      });
    }

    if (flag.requiresMedicalClearance || rule.contractRequiresMedicalClearance) {
      this.requiresMedicalClearance = true;
    }
    if ((SEVERITY_RANK[flag.severity] ?? 0) < (SEVERITY_RANK[rule.contractSeverity] ?? 0)) {
      // riskFlagIntegrity.severityConsistency：按契约严重度处理并告警
      this.alert(`风险标记严重度低于契约值，按 ${rule.contractSeverity} 处理 code=${rule.code}`);
    }
    if (rule.forceBaseline || rule.skipLlm) {
      this.forceBaseline = true;
    }
    this.addRiskExplanation(rule.explanationCode);

    const restriction: PlanRestriction = {
      code: rule.code,
      action: 'cap_intensity',
      message: rule.message,
    };
    if (typeof rule.maxRpe === 'number') restriction.maxRpe = rule.maxRpe;
    if (typeof rule.maxHrPct === 'number') restriction.maxHrPct = rule.maxHrPct;
    this.addRestriction(restriction);
  }

  applyUnknownRiskCode(ruleId: string): void {
    const unknown = this.ruleset.unknownProfiles.unknown_risk_code;
    this.apply({
      id: `unknown_risk_code:${ruleId}`,
      maxRpe: unknown.maxRpe,
      maxHrPct: unknown.maxHrPct,
      maxSessionsPerWeek: unknown.maxSessionsPerWeek,
      maxSessionMinutes: unknown.maxSessionMinutes,
      volumeFactor: unknown.volumeFactor,
      restrictionLevel: unknown.restrictionLevel,
      forbiddenTags: unknown.forbiddenTags,
      contentRestrictions: unknown.contentRestrictions,
    });
    this.forceBaseline = true;
    this.addExplanation(unknown.explanationCode, unknown.message, 'risk');
    this.addRestriction({
      code: 'UNKNOWN_RISK_CONSERVATIVE',
      action: 'cap_intensity',
      maxRpe: unknown.maxRpe,
      maxHrPct: unknown.maxHrPct,
      message: unknown.message,
    });
    this.alert(`FC-19/FC-20 未知风险码，按最保守画像生成（${ruleId}）`);
  }

  applyMedicalClearanceCap(): void {
    this.maxRpe = Math.min(this.maxRpe, 6);
    this.maxHrPct = Math.min(this.maxHrPct, 75);
    for (const tag of [
      'hiit',
      'sprint',
      'max_load',
      'percent_1rm',
      'one_rm_test',
      'long_duration_failure',
    ] as SafetyTag[]) {
      this.forbiddenTags.add(tag);
    }
    this.matchedRuleIds.add('medical_clearance_cap');
  }

  addContentRestriction(value: ContentRestriction): void {
    this.contentRestrictions.add(value);
  }

  addInjuryArea(
    area: string,
    status: string,
    forbiddenTags: SafetyTag[],
    forbiddenPatterns: ExercisePattern[],
  ): void {
    this.injuryAreas.push({ area, status, forbiddenTags, forbiddenPatterns, maxRpe: this.maxRpe });
  }

  addRiskExplanation(code: ExplanationCode): void {
    if (this.riskExplanations.has(code)) {
      return;
    }
    const template = this.ruleset.explanations.find((item) => item.code === code);
    if (!template) {
      return;
    }
    this.riskExplanations.add(code);
    this.addExplanation(template.code, template.text, template.source);
  }

  addVitalsExplanation(code: ExplanationCode, message: string, ruleId: string): void {
    this.matchedRuleIds.add(ruleId);
    this.addExplanation(code, message, 'risk');
    this.addRestriction({
      code: ruleId,
      action: 'cap_intensity',
      maxRpe: this.maxRpe,
      maxHrPct: this.maxHrPct,
      message,
    });
  }

  addExplanation(code: ExplanationCode, text: string, source: PlanExplanation['source']): void {
    if (this.explanations.some((item) => item.code === code && item.text === text)) {
      return;
    }
    this.explanations.push({ code, text, source });
  }

  addRestriction(restriction: PlanRestriction): void {
    if (this.restrictions.some((item) => item.code === restriction.code)) {
      return;
    }
    this.restrictions.push(restriction);
  }

  alert(message: string): void {
    logger.warn(`安全告警：${message}`);
  }

  finish(input: {
    targetTrainingDays: number;
    targetSessionMinutes: number;
    planWeeks: number;
    planWeeksDefaulted: boolean;
    plannedSessionCount: number;
    riskCodes: string[];
    equipment: Equipment[];
  }): PlanConstraints {
    this.restrictions.sort((left, right) => left.code.localeCompare(right.code));
    return {
      restrictionLevel: this.restrictionLevel,
      maxRpe: this.maxRpe,
      maxHrPct: this.maxHrPct,
      maxSessionsPerWeek: this.maxSessionsPerWeek,
      maxSessionMinutes: this.maxSessionMinutes,
      volumeFactor: this.volumeFactor,
      forbiddenTags: [...this.forbiddenTags].sort(),
      contentRestrictions: [...this.contentRestrictions].sort(),
      goalPolicy: this.goalPolicy,
      percent1RMEnabled: this.ruleset.globalLimits.percent1RM.enabled,
      requiresMedicalClearance: this.requiresMedicalClearance,
      forceBaseline: this.forceBaseline,
      skipLlm: this.skipLlm,
      equipment: input.equipment,
      injuryAreas: this.injuryAreas,
      targetTrainingDays: input.targetTrainingDays,
      targetSessionMinutes: input.targetSessionMinutes,
      plannedSessionCount: input.plannedSessionCount,
      planWeeks: input.planWeeks,
      planWeeksDefaulted: input.planWeeksDefaulted,
      riskCodes: input.riskCodes,
      matchedRuleIds: [...this.matchedRuleIds].sort(),
      explanations: this.explanations,
      restrictionMessages: this.restrictions,
      unknownSex: this.unknownSex,
      limitedInfo: this.limitedInfo,
    };
  }
}

function maxRestriction(left: RestrictionLevel, right: RestrictionLevel): RestrictionLevel {
  return RESTRICTION_RANK[right] > RESTRICTION_RANK[left] ? right : left;
}

function clamp(value: number, min: number, max: number): number {
  return Math.max(min, Math.min(max, value));
}

/**
 * 条件求值（rules-v1 conditionOperators 子集）。
 * 仅用于规则集内置条件；不消费客户端输入，不执行任意表达式。
 */
export function matches(
  condition: RuleCondition,
  profile: Profile,
  ageYears: number | null,
): boolean {
  if (condition.any) {
    return condition.any.some((item) => matches(item, profile, ageYears));
  }
  if (condition.all) {
    return condition.all.every((item) => matches(item, profile, ageYears));
  }
  if (!condition.field || !condition.op) {
    return false;
  }

  const actual = resolveField(condition.field, profile, ageYears);
  const expected = condition.value;

  switch (condition.op) {
    case 'exists':
      return actual !== undefined && actual !== null;
    case 'missing':
      return actual === undefined || actual === null || actual === '';
    case 'empty':
      return Array.isArray(actual) ? actual.length === 0 : actual === null || actual === '';
    case 'not_empty':
      return Array.isArray(actual) ? actual.length > 0 : actual !== null && actual !== undefined;
    case 'eq':
      return actual === expected;
    case 'ne':
      return actual !== expected;
    case 'in':
      return Array.isArray(expected) ? expected.includes(actual) : false;
    case 'not_in':
      return Array.isArray(expected) ? !expected.includes(actual) : true;
    case 'lt':
      return typeof actual === 'number' && typeof expected === 'number' && actual < expected;
    case 'lte':
      return typeof actual === 'number' && typeof expected === 'number' && actual <= expected;
    case 'gt':
      return typeof actual === 'number' && typeof expected === 'number' && actual > expected;
    case 'gte':
      return typeof actual === 'number' && typeof expected === 'number' && actual >= expected;
    case 'is_true':
      return actual === true;
    case 'is_false':
      return actual === false;
    case 'contains_any':
      return (
        Array.isArray(actual) &&
        Array.isArray(expected) &&
        expected.some((item) => actual.includes(item))
      );
    case 'contains_all':
      return (
        Array.isArray(actual) &&
        Array.isArray(expected) &&
        expected.every((item) => actual.includes(item))
      );
    default:
      return false;
  }
}

function resolveField(field: string, profile: Profile, ageYears: number | null): unknown {
  if (field === 'derived.ageYears') {
    return ageYears;
  }
  const normalized = field.replace(/^profile\./, '').replace(/^request\./, '');
  // rules-v1 将静息心率写在 health.vitals，画像契约落在 body.restingHeartRate；
  // 规则求值时做一次显式映射，避免安全规则静默失效。
  if (normalized === 'health.vitals.restingHeartRate') {
    return profile.body.restingHeartRate;
  }
  const parts = normalized.split('.');
  let current: unknown = profile;
  for (const part of parts) {
    if (part.endsWith('[]')) {
      const key = part.slice(0, -2);
      const array = (current as Record<string, unknown> | null)?.[key];
      if (!Array.isArray(array)) {
        return undefined;
      }
      const rest = parts.slice(parts.indexOf(part) + 1);
      if (rest.length === 0) {
        return array;
      }
      return array.map((item) => {
        let value: unknown = item;
        for (const next of rest) {
          value = (value as Record<string, unknown> | null)?.[next];
        }
        return value;
      });
    }
    current = (current as Record<string, unknown> | null)?.[part];
  }
  return current;
}
