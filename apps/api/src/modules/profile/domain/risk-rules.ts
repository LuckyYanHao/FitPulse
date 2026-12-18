import type {
  ExperienceLevel,
  HealthProfile,
  RiskFlag,
  RiskSeverity,
  SpecialCategories,
} from './profile.types';
import { hasSpecialCategoryData } from './sensitivity';

/**
 * 风险标记规则引擎（ADR-001 D7）。
 *
 * 约束：
 * - 纯函数、无 IO、无随机，输入相同则输出稳定，便于单测与审计；
 * - 只输出「已记录某类标记 / 建议专业评估」，**不做任何医疗诊断**；
 * - 阈值保守，后续由安全工程师评审调整（A-10）。
 */

/** 受控词表中视为心血管相关病史的代码 */
const CARDIOVASCULAR_CODES = new Set([
  'hypertension',
  'coronary_heart_disease',
  'myocardial_infarction',
  'heart_failure',
  'arrhythmia',
  'stroke',
  'congenital_heart_disease',
]);

const METABOLIC_CODES = new Set([
  'diabetes_type1',
  'diabetes_type2',
  'prediabetes',
  'insulin_resistance',
  'hyperlipidemia',
  'hyperuricemia',
  'gout',
  'fatty_liver',
]);

const RESPIRATORY_CODES = new Set(['asthma', 'copd', 'sleep_apnea', 'chronic_bronchitis']);

const POST_SURGERY_CODES = new Set(['post_surgery', 'recent_surgery']);

/**
 * 术后高危窗口：PRD 提及「术后 <6 周」为高危，但该阈值尚未由安全工程师最终定稿，
 * 本实现沿用 PRD 现有值 6 周并在此标注（TBD-11 / RK-08）。
 */
const POST_OP_HIGH_RISK_WEEKS = 6;

const MINOR_AGE = 18;
const BMI_LOW = 16;
const BMI_HIGH = 35;
const HIGH_FREQUENCY_THRESHOLD = 5;

export interface RiskEvaluationInput {
  birthYear: number | null;
  heightCm: number | null;
  weightKg: number | null;
  experienceLevel: ExperienceLevel;
  sessionsPerWeek: number;
  health: HealthProfile;
  specialCategories: SpecialCategories;
  /** 便于测试固定年份；默认取当前年份 */
  currentYear?: number;
}

const SEVERITY_ORDER: Record<RiskSeverity, number> = { high: 3, caution: 2, info: 1 };

export function evaluateRiskFlags(input: RiskEvaluationInput): RiskFlag[] {
  const flags: RiskFlag[] = [];
  const activeConditions = input.health.conditions.filter(
    (condition) => condition.status !== 'resolved',
  );
  const conditionCodes = new Set(input.health.conditions.map((condition) => condition.code));

  // PRD F-HEALTH-03：心血管症状（胸痛/胸闷/心悸/晕厥/运动中呼吸困难）任一命中即高危，
  // 与"慢病含心脏病"合并为同一个风险码，避免重复标记；必须触发拦截而非仅存储字段。
  const hasCardiovascularCondition = [...conditionCodes].some((code) =>
    CARDIOVASCULAR_CODES.has(code),
  );
  const hasCardiovascularSymptom = input.health.cardiovascularSymptoms.length > 0;

  if (hasCardiovascularCondition || hasCardiovascularSymptom) {
    const sourceFields: string[] = [];
    if (hasCardiovascularSymptom) {
      sourceFields.push('health.cardiovascularSymptoms');
    }
    if (hasCardiovascularCondition) {
      sourceFields.push('health.conditions');
    }

    flags.push(
      flag(
        'RISK_CARDIOVASCULAR_HISTORY',
        'high',
        '已记录心血管相关病史或症状标记；高强度计划需先获得专业医疗许可，请先咨询医生。',
        sourceFields,
        true,
      ),
    );
  }

  if ([...conditionCodes].some((code) => METABOLIC_CODES.has(code))) {
    flags.push(
      flag(
        'RISK_METABOLIC_CONDITION',
        'caution',
        '已记录代谢相关健康标记；训练强度与监测方式需由专业人员评估。',
        ['health.conditions'],
        true,
      ),
    );
  }

  if ([...conditionCodes].some((code) => RESPIRATORY_CODES.has(code))) {
    flags.push(
      flag(
        'RISK_RESPIRATORY_CONDITION',
        'caution',
        '已记录呼吸系统相关健康标记；训练环境与强度需由专业人员评估。',
        ['health.conditions'],
        true,
      ),
    );
  }

  const hasPostSurgeryCondition = activeConditions.some((condition) =>
    POST_SURGERY_CODES.has(condition.code),
  );
  const surgeryRecencyWeeks = input.health.surgeryRecencyWeeks;
  const isRecentSurgery =
    surgeryRecencyWeeks !== null && surgeryRecencyWeeks < POST_OP_HIGH_RISK_WEEKS;

  if (hasPostSurgeryCondition || surgeryRecencyWeeks !== null) {
    const sourceFields: string[] = [];
    if (surgeryRecencyWeeks !== null) {
      sourceFields.push('health.surgeryRecencyWeeks');
    }
    if (hasPostSurgeryCondition) {
      sourceFields.push('health.conditions');
    }

    flags.push(
      flag(
        'RISK_POST_SURGERY',
        isRecentSurgery ? 'high' : 'caution',
        isRecentSurgery
          ? `已记录术后 ${POST_OP_HIGH_RISK_WEEKS} 周内恢复期标记；高强度计划需先获得专业医疗许可，请先咨询医生。`
          : '已记录术后恢复期标记；恢复性训练需遵循专业人员意见。',
        sourceFields,
        true,
      ),
    );
  }

  // PRD F-HEALTH-08：医生明确限制运动——高危红线，未获医生许可前不得生成训练计划
  if (input.health.doctorRestriction.restricted === true) {
    flags.push(
      flag(
        'RISK_MEDICAL_RESTRICTION',
        'high',
        '已记录医生限制运动标记；在获得医生许可前不生成训练计划，请先咨询医生。',
        ['health.doctorRestriction.restricted'],
        true,
      ),
    );
  }

  if (input.health.injuries.some((injury) => injury.status !== 'resolved')) {
    flags.push(
      flag(
        'RISK_MUSCULOSKELETAL_INJURY',
        'caution',
        '已记录未愈伤病标记；相关部位训练需调整或由专业人员评估。',
        ['health.injuries'],
        true,
      ),
    );
  }

  const pregnancyStatus = input.health.reproductive.pregnancyStatus;
  if (
    pregnancyStatus === 'pregnant' ||
    pregnancyStatus === 'postpartum' ||
    pregnancyStatus === 'breastfeeding'
  ) {
    flags.push(
      flag(
        'RISK_PREGNANCY_OR_POSTPARTUM',
        'high',
        '已记录孕期/产后/哺乳期标记；训练方案需由专业人员评估。',
        ['health.reproductive.pregnancyStatus'],
        true,
      ),
    );
  }

  if (input.health.eatingBehavior.selfReportedDisorder === true) {
    flags.push(
      flag(
        'RISK_EATING_BEHAVIOR_SELF_REPORTED',
        'high',
        '已记录进食行为自述标记；建议在专业人员指导下安排训练。',
        ['health.eatingBehavior.selfReportedDisorder'],
        true,
      ),
    );
  }

  if (hasSpecialCategoryData(input.specialCategories)) {
    flags.push(
      flag(
        'RISK_SPECIAL_CATEGORY_PRESENT',
        'high',
        '已记录特殊类别健康信息；生成训练计划前需专业评估。',
        ['specialCategories'],
        true,
      ),
    );
  }

  const currentYear = input.currentYear ?? new Date().getFullYear();
  if (input.birthYear !== null && currentYear - input.birthYear < MINOR_AGE) {
    flags.push({
      ...flag(
        'RISK_UNDERAGE',
        'high',
        '用户未满 18 周岁，需监护人同意后方可生成训练计划。',
        ['demographics.birthYear'],
        false,
      ),
      requiresGuardianConsent: true,
    });
  }

  const bmi = computeBmi(input.heightCm, input.weightKg);
  if (bmi !== null && (bmi < BMI_LOW || bmi >= BMI_HIGH)) {
    flags.push(
      flag(
        'RISK_EXTREME_BMI',
        'caution',
        'BMI 处于极端区间标记；建议在专业人员指导下设定训练与营养目标。',
        ['body.heightCm', 'body.weightKg'],
        false,
      ),
    );
  }

  if (input.experienceLevel === 'none' && input.sessionsPerWeek >= HIGH_FREQUENCY_THRESHOLD) {
    flags.push(
      flag(
        'RISK_HIGH_FREQUENCY_LOW_EXPERIENCE',
        'caution',
        '无训练经验但每周训练频次偏高；建议从低强度、低容量开始。',
        ['experienceLevel', 'schedule.sessionsPerWeek'],
        false,
      ),
    );
  }

  return flags.sort(
    (a, b) =>
      SEVERITY_ORDER[b.severity] - SEVERITY_ORDER[a.severity] || a.code.localeCompare(b.code),
  );
}

function flag(
  code: RiskFlag['code'],
  severity: RiskSeverity,
  message: string,
  sourceFields: string[],
  requiresMedicalClearance: boolean,
): RiskFlag {
  return {
    code,
    severity,
    message,
    requiresMedicalClearance,
    requiresGuardianConsent: false,
    sourceFields,
  };
}

function computeBmi(heightCm: number | null, weightKg: number | null): number | null {
  if (heightCm === null || weightKg === null || heightCm <= 0) {
    return null;
  }
  const heightM = heightCm / 100;
  return weightKg / (heightM * heightM);
}
