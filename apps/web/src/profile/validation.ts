import { GOAL_CYCLE_WEEKS } from '../api/profile';
import { AGE_RANGE, CONDITION_OPTIONS, HEIGHT_RANGE, WEIGHT_RANGE } from './constants';
import type { StepKey } from './constants';
import {
  ageFromBirthYear,
  hasEffectiveSensitiveContent,
  hasSensitiveContent,
  isMinorBirthYear,
  parseNumber,
  type ProfileFormValues,
} from './form-model';

export type FormErrors = Record<string, string>;
export type FormWarnings = Record<string, string>;

export interface ConsentState {
  sensitiveConsentRecorded: boolean;
  guardianConsentRecorded: boolean;
}

/** 心血管相关受控代码：命中后服务端会输出高危标记，前端提前提示 */
const CARDIOVASCULAR_CODES = new Set([
  'hypertension',
  'coronary_heart_disease',
  'arrhythmia',
  'stroke',
]);

const MAX_NOTE_LENGTH = 300;

function requiredNumber(
  raw: string,
  label: string,
  min: number,
  max: number,
  errors: FormErrors,
  key: string,
): number | null {
  const value = parseNumber(raw);
  if (value === null) {
    errors[key] = `请填写${label}`;
    return null;
  }
  if (value < min || value > max) {
    errors[key] = `${label}应在 ${min}–${max} 之间，请确认`;
    return null;
  }
  return value;
}

export function validateConsentStep(values: ProfileFormValues): FormErrors {
  const errors: FormErrors = {};
  if (!values.acceptDataProcessing) {
    errors['consent.serviceAgreement'] = '需同意《服务协议》后才能继续建档';
  }
  if (!values.acceptPrivacyPolicy) {
    errors['consent.privacyPolicy'] = '需同意《隐私政策》后才能继续建档';
  }
  if (!values.acceptSensitive) {
    errors['consent.sensitiveProcessingVersion'] = '健康数据需单独同意；不同意则无法采集健康信息';
  }
  return errors;
}

export function validateBasicsStep(values: ProfileFormValues): FormErrors {
  const errors: FormErrors = {};
  const currentYear = new Date().getFullYear();

  if (!values.sex) {
    errors['demographics.sex'] = '请选择性别';
  }

  const birthYear = parseNumber(values.birthYear);
  if (birthYear === null) {
    errors['demographics.birthYear'] = '请填写出生年份';
  } else if (!Number.isInteger(birthYear) || birthYear < 1900 || birthYear > currentYear) {
    errors['demographics.birthYear'] = '请填写有效的出生年份，例如 1996';
  } else {
    const age = currentYear - birthYear;
    if (age < AGE_RANGE.min || age > AGE_RANGE.max) {
      errors['demographics.birthYear'] =
        `请输入 ${AGE_RANGE.min}–${AGE_RANGE.max} 岁之间的出生年份`;
    }
  }

  requiredNumber(
    values.heightCm,
    '身高',
    HEIGHT_RANGE.min,
    HEIGHT_RANGE.max,
    errors,
    'body.heightCm',
  );
  requiredNumber(
    values.weightKg,
    '体重',
    WEIGHT_RANGE.min,
    WEIGHT_RANGE.max,
    errors,
    'body.weightKg',
  );

  const bodyFat = parseNumber(values.bodyFatPct);
  if (values.bodyFatPct.trim() && (bodyFat === null || bodyFat < 3 || bodyFat > 70)) {
    errors['body.bodyFatPct'] = '体脂率应在 3–70% 之间，请确认';
  }

  const waist = parseNumber(values.waistCm);
  if (values.waistCm.trim() && (waist === null || waist < 40 || waist > 200)) {
    errors['body.waistCm'] = '腰围应在 40–200cm 之间，请确认';
  }

  const restingHeartRate = parseNumber(values.restingHeartRate);
  if (
    values.restingHeartRate.trim() &&
    (restingHeartRate === null ||
      !Number.isInteger(restingHeartRate) ||
      restingHeartRate < 30 ||
      restingHeartRate > 220)
  ) {
    errors['body.restingHeartRate'] = '静息心率应为 30–220 次/分的整数';
  }

  if (isMinorBirthYear(values.birthYear) && !values.acceptGuardian) {
    errors['consent.guardianConsentVersion'] = '未满 18 岁需监护人同意后方可继续';
  }

  return errors;
}

export function validateHealthStep(values: ProfileFormValues, consent: ConsentState): FormErrors {
  const errors: FormErrors = {};

  if (!values.healthNone && !hasSensitiveContent(values)) {
    errors['health.conditions'] = '请选择至少一项健康情况，或勾选「以上皆无」';
  }
  const otherCondition = values.conditions.find((item) => item.code === 'other_condition');
  if (otherCondition && !otherCondition.note.trim()) {
    errors['health.conditions'] = '请补充「其他慢病」的说明';
  }
  if (values.conditions.some((item) => item.note.trim().length > MAX_NOTE_LENGTH)) {
    errors['health.conditions'] = '健康情况说明最多 300 字';
  }

  const medicationWithNoteOnly = values.medications.some(
    (item) => !item.name.trim() && item.note.trim().length > 0,
  );
  if (medicationWithNoteOnly) {
    errors['health.medications'] = '请填写用药名称，或删除空行';
  }
  if (values.medications.some((item) => item.name.trim().length > 80)) {
    errors['health.medications'] = '用药名称最多 80 字';
  }

  const systolic = parseNumber(values.systolicBp);
  if (
    values.systolicBp.trim() &&
    (systolic === null || !Number.isInteger(systolic) || systolic < 70 || systolic > 260)
  ) {
    errors['health.vitals'] = '收缩压应为 70–260 mmHg 的整数';
  }
  const diastolic = parseNumber(values.diastolicBp);
  if (
    values.diastolicBp.trim() &&
    (diastolic === null || !Number.isInteger(diastolic) || diastolic < 40 || diastolic > 160)
  ) {
    errors['health.vitals'] = '舒张压应为 40–160 mmHg 的整数';
  }
  const glucose = parseNumber(values.fastingGlucose);
  if (values.fastingGlucose.trim() && (glucose === null || glucose < 2 || glucose > 30)) {
    errors['health.vitals'] = '空腹血糖应在 2–30 mmol/L 之间';
  }

  if (values.doctorRestrictionAnswered && values.doctorRestricted) {
    const note = values.doctorRestrictionNote.trim();
    if (!note) {
      errors['health.doctorRestriction'] = '医生限制运动时必须填写说明';
    } else if (note.length > MAX_NOTE_LENGTH) {
      errors['health.doctorRestriction'] = '医生限制说明最多 300 字';
    }
  } else if (values.doctorRestrictionNote.trim().length > MAX_NOTE_LENGTH) {
    errors['health.doctorRestriction'] = '医生限制说明最多 300 字';
  }

  const surgeryWeeks = parseNumber(values.surgeryRecencyWeeks);
  if (
    values.surgeryRecencyWeeks.trim() &&
    (surgeryWeeks === null ||
      !Number.isInteger(surgeryWeeks) ||
      surgeryWeeks < 0 ||
      surgeryWeeks > 520)
  ) {
    errors['health.surgeryRecencyWeeks'] = '术后周数应为 0–520 的整数';
  }

  const needsSensitiveConsent =
    hasEffectiveSensitiveContent(values) && !consent.sensitiveConsentRecorded;
  if (needsSensitiveConsent && !values.acceptSensitive) {
    errors['consent.sensitiveProcessingVersion'] = '提交健康史前需阅读并单独同意健康数据处理';
  }

  return errors;
}

export function validateGoalStep(values: ProfileFormValues): FormErrors {
  const errors: FormErrors = {};

  if (!values.goal) {
    errors.goal = '请选择主目标';
  }

  const cycle = parseNumber(values.goalCycleWeeks);
  if (cycle === null) {
    errors.goalCycleWeeks = '请选择目标周期';
  } else if (!(GOAL_CYCLE_WEEKS as readonly number[]).includes(cycle)) {
    errors.goalCycleWeeks = '目标周期应为 4 / 8 / 12 周之一';
  }

  if (!values.experienceLevel) {
    errors.experienceLevel = '请选择运动基础';
  }

  const sessions = parseNumber(values.sessionsPerWeek);
  if (sessions === null) {
    errors['schedule.sessionsPerWeek'] = '请选择每周可训练天数';
  } else if (!Number.isInteger(sessions) || sessions < 1 || sessions > 7) {
    errors['schedule.sessionsPerWeek'] = '每周训练天数应为 1–7 天';
  }

  const minutes = parseNumber(values.sessionMinutes);
  if (minutes === null) {
    errors['schedule.sessionMinutes'] = '请选择单次训练时长';
  } else if (!Number.isInteger(minutes) || minutes < 10 || minutes > 180) {
    errors['schedule.sessionMinutes'] = '单次训练时长应在 10–180 分钟之间';
  }

  return errors;
}

export function validateStep(
  step: StepKey | 'consent',
  values: ProfileFormValues,
  consent: ConsentState,
): FormErrors {
  switch (step) {
    case 'consent':
      return validateConsentStep(values);
    case 'basics':
      return validateBasicsStep(values);
    case 'health':
      return validateHealthStep(values, consent);
    case 'goal':
      return validateGoalStep(values);
    default:
      return {};
  }
}

export function validateAll(
  values: ProfileFormValues,
  consent: ConsentState,
  includeConsentStep: boolean,
): { errors: FormErrors; firstStep: StepKey | 'consent' } {
  const steps: Array<StepKey | 'consent'> = includeConsentStep
    ? ['consent', 'basics', 'health', 'goal']
    : ['basics', 'health', 'goal'];

  const merged: FormErrors = {};
  let firstStep: StepKey | 'consent' = steps[0] ?? 'basics';
  let found = false;

  for (const step of steps) {
    const stepErrors = validateStep(step, values, consent);
    if (Object.keys(stepErrors).length > 0) {
      if (!found) {
        firstStep = step;
        found = true;
      }
      Object.assign(merged, stepErrors);
    }
  }

  return { errors: merged, firstStep };
}

/** 非阻断提示：不阻止提交，但需要在对应字段旁说明风险（PRD 8.2/8.3） */
export function collectWarnings(values: ProfileFormValues): FormWarnings {
  const warnings: FormWarnings = {};
  const height = parseNumber(values.heightCm);
  const weight = parseNumber(values.weightKg);

  if (
    height !== null &&
    weight !== null &&
    height >= HEIGHT_RANGE.min &&
    height <= HEIGHT_RANGE.max
  ) {
    const bmi = weight / (height / 100) ** 2;
    if (bmi < 14 || bmi > 45) {
      warnings['body.weightKg'] =
        `BMI ${bmi.toFixed(1)} 处于极端区间，建议先咨询医生后再制定训练目标`;
    }
  }

  const restingHeartRate = parseNumber(values.restingHeartRate);
  if (restingHeartRate !== null && (restingHeartRate < 30 || restingHeartRate > 150)) {
    warnings['body.restingHeartRate'] = '静息心率超出常见范围（30–150），建议咨询医生';
  }

  const sessions = parseNumber(values.sessionsPerWeek);
  if (sessions !== null && sessions < 2) {
    warnings['schedule.sessionsPerWeek'] = '每周训练少于 2 天，计划效果可能有限，可后续调整';
  }

  const age = ageFromBirthYear(values.birthYear);
  if (age !== null) {
    if (age < 18 && age >= AGE_RANGE.min) {
      warnings['demographics.birthYear'] = '未满 18 岁：需监护人同意，且不会生成高强度计划';
    } else if (age > AGE_RANGE.max) {
      warnings['demographics.birthYear'] = '年龄超过 80 岁，建议先咨询医生后再开始训练';
    }
  }

  const hasCardioCondition =
    !values.healthNone && values.conditions.some((item) => CARDIOVASCULAR_CODES.has(item.code));
  if (hasCardioCondition) {
    warnings['health.conditions'] =
      '已选择心血管相关情况：保存后将生成高危风险标记，并阻断中高强度计划生成';
  }
  if (!values.healthNone && values.cardiovascularSymptoms.length > 0) {
    warnings['health.cardiovascularSymptoms'] =
      '心血管症状属于高危因素，将阻断中高强度计划，请先咨询医生';
  }

  if (
    !values.healthNone &&
    (values.pregnancyStatus === 'pregnant' || values.pregnancyStatus === 'postpartum')
  ) {
    warnings['health.reproductive'] =
      '孕期 / 产后恢复期：将生成高危风险标记，需由专业人员评估训练方案';
  }

  if (!values.healthNone && values.eatingDisorder) {
    warnings['health.eatingBehavior'] =
      '已自述进食行为困扰：将生成高危风险标记，建议在专业人员指导下训练';
  }

  const systolic = parseNumber(values.systolicBp);
  const diastolic = parseNumber(values.diastolicBp);
  if (
    !values.healthNone &&
    ((systolic !== null && systolic >= 140) || (diastolic !== null && diastolic >= 90))
  ) {
    warnings['health.vitals'] = '血压偏高，建议先咨询医生再训练';
  }
  const glucose = parseNumber(values.fastingGlucose);
  if (!values.healthNone && glucose !== null && glucose >= 7) {
    warnings['health.vitals'] = '空腹血糖偏高，建议运动前后监测血糖并咨询医生';
  }

  if (!values.healthNone && values.doctorRestrictionAnswered && values.doctorRestricted) {
    warnings['health.doctorRestriction'] =
      '医生已限制运动：属于高危红线，未获得医生许可前不会生成训练计划';
  }

  const surgeryWeeks = parseNumber(values.surgeryRecencyWeeks);
  if (!values.healthNone && surgeryWeeks !== null) {
    warnings['health.surgeryRecencyWeeks'] =
      surgeryWeeks < 6
        ? '术后不足 6 周：将按高危标记阻断中高强度计划，请先咨询医生'
        : '已记录术后周数，将生成术后风险标记，训练强度会相应受限';
  }

  if (values.goal === 'rehabilitation') {
    warnings.goal = '康复训练目标需先通过风险复核，方可生成计划';
  }

  return warnings;
}

/** 健康史里出现「未列入受控词表」的历史代码时，编辑态仍需保留，避免静默丢数据 */
export function mergeConditionOptions(
  conditions: ProfileFormValues['conditions'],
): Array<{ value: string; label: string }> {
  const known = new Set(CONDITION_OPTIONS.map((option) => option.value));
  const extras = conditions
    .filter((condition) => !known.has(condition.code))
    .map((condition) => ({ value: condition.code, label: `已记录：${condition.code}` }));
  return [...CONDITION_OPTIONS, ...extras];
}
