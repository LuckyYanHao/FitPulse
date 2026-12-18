import type {
  CardiovascularSymptom,
  ConditionStatus,
  ConsentInput,
  DemographicsInput,
  ExperienceLevel,
  Goal,
  GoalCycleWeeks,
  HealthInput,
  InjuryStatus,
  MedicationInput,
  PregnancyStatus,
  ProfileCreateInput,
  ProfileUpdateInput,
  ProfileView,
  Sex,
  ValidationErrorDetail,
} from '../api/profile';
import { isHealthRevealed } from '../api/profile';
import { CONSENT_VERSIONS, DEFAULT_INJURY_CODE, MINOR_AGE, type StepKey } from './constants';

/**
 * 画像表单模型：单一事实来源。
 * - 表单值统一用字符串保存数字，提交前校验并转成契约要求的 number；
 * - 建档（POST）与编辑（PATCH）复用同一份值，分别构建请求体；
 * - 字段错误键与契约字段路径一致，便于直接展示服务端 400 明细。
 */

export interface ConditionDraft {
  code: string;
  status: ConditionStatus;
  note: string;
  /** 契约支持 but 本期不编辑，仅用于编辑态保留历史值 */
  sinceYear: number | null;
}

export interface InjuryDraft {
  area: string;
  status: InjuryStatus;
  sinceYear: number | null;
}

export interface MedicationDraft {
  name: string;
  note: string;
}

export interface ProfileFormValues {
  sex: Sex | '';
  birthYear: string;
  heightCm: string;
  weightKg: string;
  bodyFatPct: string;
  waistCm: string;
  restingHeartRate: string;

  healthNone: boolean;
  conditions: ConditionDraft[];
  injuries: InjuryDraft[];
  medications: MedicationDraft[];
  systolicBp: string;
  diastolicBp: string;
  fastingGlucose: string;
  pregnancyStatus: PregnancyStatus | '';
  eatingDisorder: boolean;
  cardiovascularSymptoms: CardiovascularSymptom[];
  doctorRestrictionAnswered: boolean;
  doctorRestricted: boolean;
  doctorRestrictionNote: string;
  surgeryRecencyWeeks: string;

  goal: Goal | '';
  goalCycleWeeks: string;
  experienceLevel: ExperienceLevel | '';
  sessionsPerWeek: string;
  sessionMinutes: string;

  acceptDataProcessing: boolean;
  acceptPrivacyPolicy: boolean;
  acceptSensitive: boolean;
  acceptGuardian: boolean;
}

export function createEmptyFormValues(): ProfileFormValues {
  return {
    sex: '',
    birthYear: '',
    heightCm: '',
    weightKg: '',
    bodyFatPct: '',
    waistCm: '',
    restingHeartRate: '',

    healthNone: false,
    conditions: [],
    injuries: [],
    medications: [],
    systolicBp: '',
    diastolicBp: '',
    fastingGlucose: '',
    pregnancyStatus: '',
    eatingDisorder: false,
    cardiovascularSymptoms: [],
    doctorRestrictionAnswered: false,
    doctorRestricted: false,
    doctorRestrictionNote: '',
    surgeryRecencyWeeks: '',

    goal: '',
    goalCycleWeeks: '',
    experienceLevel: '',
    sessionsPerWeek: '',
    sessionMinutes: '',

    acceptDataProcessing: false,
    acceptPrivacyPolicy: false,
    acceptSensitive: false,
    acceptGuardian: false,
  };
}

function toText(value: number | null): string {
  return value === null ? '' : String(value);
}

/**
 * 编辑态初始化。
 * 注意：传入的画像应为 `includeSensitive=true` 的明文视图；掩码视图无法还原健康史，
 * 调用方需先完成敏感字段读取（会写入审计日志）。
 */
export function initFormValues(profile: ProfileView): ProfileFormValues {
  const base = createEmptyFormValues();
  const health = isHealthRevealed(profile.health) ? profile.health : null;

  const conditions: ConditionDraft[] = (health?.conditions ?? []).map((condition) => ({
    code: condition.code,
    status: condition.status,
    note: condition.note ?? '',
    sinceYear: condition.sinceYear,
  }));
  const injuries: InjuryDraft[] = (health?.injuries ?? []).map((injury) => ({
    area: injury.area,
    status: injury.status,
    sinceYear: injury.sinceYear,
  }));
  const medications: MedicationDraft[] = (health?.medications ?? []).map((medication) => ({
    name: medication.name,
    note: medication.note ?? '',
  }));

  const values: ProfileFormValues = {
    ...base,
    sex: profile.demographics.sex ?? '',
    birthYear: toText(profile.demographics.birthYear),
    heightCm: toText(profile.body.heightCm),
    weightKg: toText(profile.body.weightKg),
    bodyFatPct: toText(profile.body.bodyFatPct),
    waistCm: toText(profile.body.waistCm),
    restingHeartRate: toText(profile.body.restingHeartRate),
    conditions,
    injuries,
    medications,
    systolicBp: toText(health?.vitals.systolicBp ?? null),
    diastolicBp: toText(health?.vitals.diastolicBp ?? null),
    fastingGlucose: toText(health?.vitals.fastingGlucoseMmol ?? null),
    pregnancyStatus: health?.reproductive.pregnancyStatus ?? '',
    eatingDisorder: health?.eatingBehavior.selfReportedDisorder === true,
    cardiovascularSymptoms: health?.cardiovascularSymptoms ?? [],
    doctorRestrictionAnswered: health?.doctorRestriction.restricted != null,
    doctorRestricted: health?.doctorRestriction.restricted === true,
    doctorRestrictionNote: health?.doctorRestriction.note ?? '',
    surgeryRecencyWeeks: toText(health?.surgeryRecencyWeeks ?? null),
    goal: profile.goal,
    goalCycleWeeks: profile.goalCycleWeeks === null ? '' : String(profile.goalCycleWeeks),
    experienceLevel: profile.experienceLevel,
    sessionsPerWeek: String(profile.schedule.sessionsPerWeek),
    sessionMinutes: String(profile.schedule.sessionMinutes),
    acceptDataProcessing: true,
    acceptPrivacyPolicy: true,
    acceptSensitive: profile.consent.sensitiveProcessingVersion !== null,
    acceptGuardian: profile.consent.guardianConsentVersion !== null,
  };

  values.healthNone = !hasSensitiveContent(values);
  return values;
}

export function parseNumber(value: string): number | null {
  const trimmed = value.trim();
  if (!trimmed) {
    return null;
  }
  const parsed = Number(trimmed);
  return Number.isFinite(parsed) ? parsed : null;
}

export function ageFromBirthYear(
  birthYear: string,
  currentYear = new Date().getFullYear(),
): number | null {
  const year = parseNumber(birthYear);
  if (year === null) {
    return null;
  }
  return currentYear - year;
}

export function isMinorBirthYear(
  birthYear: string,
  currentYear = new Date().getFullYear(),
): boolean {
  const age = ageFromBirthYear(birthYear, currentYear);
  return age !== null && age < MINOR_AGE;
}

/** 是否存在 S3 敏感健康数据（与后端 hasSensitiveHealthData 判定保持一致） */
export function hasSensitiveContent(values: ProfileFormValues): boolean {
  return (
    values.conditions.length > 0 ||
    values.injuries.length > 0 ||
    values.medications.some((medication) => medication.name.trim().length > 0) ||
    parseNumber(values.systolicBp) !== null ||
    parseNumber(values.diastolicBp) !== null ||
    parseNumber(values.fastingGlucose) !== null ||
    values.pregnancyStatus !== '' ||
    values.eatingDisorder ||
    values.cardiovascularSymptoms.length > 0 ||
    values.doctorRestrictionAnswered ||
    parseNumber(values.surgeryRecencyWeeks) !== null
  );
}

/** 勾选「以上皆无」后，即使表单里残留隐藏字段也不再视为健康数据 */
export function hasEffectiveSensitiveContent(values: ProfileFormValues): boolean {
  return !values.healthNone && hasSensitiveContent(values);
}

function trimOrNull(value: string): string | null {
  const trimmed = value.trim();
  return trimmed ? trimmed : null;
}

function buildHealthInput(values: ProfileFormValues): HealthInput {
  if (values.healthNone) {
    return {
      conditions: [],
      medications: [],
      injuries: [],
      vitals: { systolicBp: null, diastolicBp: null, fastingGlucoseMmol: null },
      reproductive: { pregnancyStatus: null },
      eatingBehavior: { selfReportedDisorder: null },
      cardiovascularSymptoms: [],
      doctorRestriction: null,
      surgeryRecencyWeeks: null,
    };
  }

  const medications: MedicationInput[] = values.medications
    .filter((medication) => medication.name.trim().length > 0)
    .map((medication) => ({
      name: medication.name.trim(),
      note: trimOrNull(medication.note),
    }));

  return {
    conditions: values.conditions.map((condition) => ({
      code: condition.code,
      status: condition.status,
      sinceYear: condition.sinceYear,
      note: trimOrNull(condition.note),
    })),
    medications,
    injuries: values.injuries.map((injury) => ({
      area: injury.area,
      code: DEFAULT_INJURY_CODE,
      status: injury.status,
      sinceYear: injury.sinceYear,
    })),
    vitals: {
      systolicBp: parseNumber(values.systolicBp),
      diastolicBp: parseNumber(values.diastolicBp),
      fastingGlucoseMmol: parseNumber(values.fastingGlucose),
    },
    // 男性不采集孕产信息（PRD V-02），提交时统一清空
    reproductive: {
      pregnancyStatus: values.sex === 'male' ? null : values.pregnancyStatus || null,
    },
    eatingBehavior: {
      selfReportedDisorder: values.eatingDisorder ? true : null,
    },
    cardiovascularSymptoms: values.cardiovascularSymptoms,
    // 仅在用户明确回答过医生限制时提交；未回答保持 null，避免误记为 S3
    doctorRestriction: values.doctorRestrictionAnswered
      ? {
          restricted: values.doctorRestricted,
          note: values.doctorRestricted ? trimOrNull(values.doctorRestrictionNote) : null,
        }
      : null,
    surgeryRecencyWeeks: parseNumber(values.surgeryRecencyWeeks),
  };
}

function parseGoalCycleWeeks(value: string): GoalCycleWeeks | null {
  const parsed = parseNumber(value);
  if (parsed === 4 || parsed === 8 || parsed === 12) {
    return parsed;
  }
  return null;
}

function buildBodyInput(values: ProfileFormValues) {
  return {
    heightCm: parseNumber(values.heightCm),
    weightKg: parseNumber(values.weightKg),
    bodyFatPct: parseNumber(values.bodyFatPct),
    waistCm: parseNumber(values.waistCm),
    restingHeartRate: parseNumber(values.restingHeartRate),
  };
}

function buildDemographicsInput(values: ProfileFormValues): DemographicsInput {
  return {
    birthYear: parseNumber(values.birthYear),
    sex: values.sex || null,
  };
}

/** 建档请求体；`acceptSensitive` 已在同意步骤校验，这里如实记录同意版本 */
export function buildCreateInput(values: ProfileFormValues): ProfileCreateInput {
  const consent: ConsentInput = {
    dataProcessingVersion: CONSENT_VERSIONS.dataProcessing,
  };
  if (values.acceptSensitive) {
    consent.sensitiveProcessingVersion = CONSENT_VERSIONS.sensitiveProcessing;
  }
  if (isMinorBirthYear(values.birthYear) && values.acceptGuardian) {
    consent.guardianConsentVersion = CONSENT_VERSIONS.guardian;
  }

  const input: ProfileCreateInput = {
    goal: values.goal as Goal,
    // POST 必填；表单校验保证非空，这里保留断言以匹配契约
    goalCycleWeeks: parseGoalCycleWeeks(values.goalCycleWeeks) as GoalCycleWeeks,
    experienceLevel: values.experienceLevel as ExperienceLevel,
    schedule: {
      sessionsPerWeek: Number(values.sessionsPerWeek),
      sessionMinutes: Number(values.sessionMinutes),
    },
    body: buildBodyInput(values),
    demographics: buildDemographicsInput(values),
    consent,
  };

  if (hasEffectiveSensitiveContent(values)) {
    input.health = buildHealthInput(values);
  }
  return input;
}

export interface UpdateConsentState {
  sensitiveConsentRecorded: boolean;
  guardianConsentRecorded: boolean;
}

/**
 * 编辑请求体（PATCH 全量区块）。
 * - body / demographics / health 显式给出空值以支持「清空」；
 * - 仅在需要补记同意版本时才提交 consent，避免无意义刷新同意时间。
 */
export function buildUpdateInput(
  values: ProfileFormValues,
  version: number,
  consentState: UpdateConsentState,
): ProfileUpdateInput {
  const input: ProfileUpdateInput = {
    version,
    goal: values.goal as Goal,
    experienceLevel: values.experienceLevel as ExperienceLevel,
    schedule: {
      sessionsPerWeek: Number(values.sessionsPerWeek),
      sessionMinutes: Number(values.sessionMinutes),
    },
    body: buildBodyInput(values),
    demographics: buildDemographicsInput(values),
    health: buildHealthInput(values),
  };

  // PATCH 允许补填但不允许清空：仅在解析成功时提交该字段
  const goalCycleWeeks = parseGoalCycleWeeks(values.goalCycleWeeks);
  if (goalCycleWeeks !== null) {
    input.goalCycleWeeks = goalCycleWeeks;
  }

  const needsSensitive =
    hasEffectiveSensitiveContent(values) && !consentState.sensitiveConsentRecorded;
  const needsGuardian = isMinorBirthYear(values.birthYear) && !consentState.guardianConsentRecorded;

  if (needsSensitive || needsGuardian) {
    const consent: ConsentInput = {
      dataProcessingVersion: CONSENT_VERSIONS.dataProcessing,
    };
    if (needsSensitive) {
      consent.sensitiveProcessingVersion = CONSENT_VERSIONS.sensitiveProcessing;
    }
    if (needsGuardian) {
      consent.guardianConsentVersion = CONSENT_VERSIONS.guardian;
    }
    input.consent = consent;
  }

  return input;
}

export interface CompletenessParts {
  sex: string;
  birthYear: string;
  heightCm: string;
  weightKg: string;
  healthAnswered: boolean;
  goal: string;
  goalCycleWeeks: string;
  experienceLevel: string;
  sessionsPerWeek: string;
  sessionMinutes: string;
  bodyFatPct: string;
  waistCm: string;
  restingHeartRate: string;
  medicationCount: number;
  vitalsFilled: boolean;
  pregnancyFilled: boolean;
  eatingFilled: boolean;
  injuryCount: number;
}

export interface Completeness {
  score: number;
  requiredFilled: number;
  requiredTotal: number;
  optionalFilled: number;
  optionalTotal: number;
}

const REQUIRED_TOTAL = 10;
const OPTIONAL_TOTAL = 8;

/** 画像完整度：简版必填占 60 分，增强字段占 40 分（规则可解释、可单测） */
export function computeCompleteness(parts: CompletenessParts): Completeness {
  const required = [
    parts.sex,
    parts.birthYear,
    parts.heightCm,
    parts.weightKg,
    parts.healthAnswered ? 'yes' : '',
    parts.goal,
    parts.goalCycleWeeks,
    parts.experienceLevel,
    parts.sessionsPerWeek,
    parts.sessionMinutes,
  ].filter((value) => value.trim().length > 0).length;

  const optional = [
    parts.bodyFatPct,
    parts.waistCm,
    parts.restingHeartRate,
    parts.medicationCount > 0 ? 'yes' : '',
    parts.vitalsFilled ? 'yes' : '',
    parts.pregnancyFilled ? 'yes' : '',
    parts.eatingFilled ? 'yes' : '',
    parts.injuryCount > 0 ? 'yes' : '',
  ].filter((value) => value.trim().length > 0).length;

  const score = Math.round((required / REQUIRED_TOTAL) * 60 + (optional / OPTIONAL_TOTAL) * 40);

  return {
    score: Math.min(100, Math.max(0, score)),
    requiredFilled: required,
    requiredTotal: REQUIRED_TOTAL,
    optionalFilled: optional,
    optionalTotal: OPTIONAL_TOTAL,
  };
}

export function completenessFromValues(values: ProfileFormValues): Completeness {
  return computeCompleteness({
    sex: values.sex,
    birthYear: values.birthYear,
    heightCm: values.heightCm,
    weightKg: values.weightKg,
    healthAnswered: values.healthNone || hasSensitiveContent(values),
    goal: values.goal,
    goalCycleWeeks: values.goalCycleWeeks,
    experienceLevel: values.experienceLevel,
    sessionsPerWeek: values.sessionsPerWeek,
    sessionMinutes: values.sessionMinutes,
    bodyFatPct: values.bodyFatPct,
    waistCm: values.waistCm,
    restingHeartRate: values.restingHeartRate,
    medicationCount: values.medications.filter((item) => item.name.trim()).length,
    vitalsFilled:
      parseNumber(values.systolicBp) !== null ||
      parseNumber(values.diastolicBp) !== null ||
      parseNumber(values.fastingGlucose) !== null,
    pregnancyFilled: values.pregnancyStatus !== '',
    eatingFilled: values.eatingDisorder,
    injuryCount: values.injuries.length,
  });
}

/** 服务端返回的画像多为掩码视图，这里只按「是否已填写」估算，不读取明文 */
export function completenessFromProfile(profile: ProfileView): Completeness {
  const health = profile.health;
  const healthParts = isHealthRevealed(health)
    ? {
        medicationCount: health.medications.length,
        vitalsFilled: hasVitals(health.vitals),
        pregnancyFilled: health.reproductive.pregnancyStatus !== null,
        eatingFilled: health.eatingBehavior.selfReportedDisorder === true,
        injuryCount: health.injuries.length,
      }
    : {
        medicationCount: health.medications.present ? 1 : 0,
        vitalsFilled: health.vitals.present,
        pregnancyFilled: health.reproductive.present,
        eatingFilled: health.eatingBehavior.present,
        injuryCount: health.injuries.present ? 1 : 0,
      };

  return computeCompleteness({
    sex: profile.demographics.sex ?? '',
    birthYear:
      profile.demographics.birthYear === null ? '' : String(profile.demographics.birthYear),
    heightCm: profile.body.heightCm === null ? '' : String(profile.body.heightCm),
    weightKg: profile.body.weightKg === null ? '' : String(profile.body.weightKg),
    healthAnswered: true,
    goal: profile.goal,
    goalCycleWeeks: profile.goalCycleWeeks === null ? '' : String(profile.goalCycleWeeks),
    experienceLevel: profile.experienceLevel,
    sessionsPerWeek: String(profile.schedule.sessionsPerWeek),
    sessionMinutes: String(profile.schedule.sessionMinutes),
    bodyFatPct: profile.body.bodyFatPct === null ? '' : String(profile.body.bodyFatPct),
    waistCm: profile.body.waistCm === null ? '' : String(profile.body.waistCm),
    restingHeartRate:
      profile.body.restingHeartRate === null ? '' : String(profile.body.restingHeartRate),
    ...healthParts,
  });
}

function hasVitals(vitals: { systolicBp: number | null; diastolicBp: number | null }): boolean {
  return vitals.systolicBp !== null || vitals.diastolicBp !== null;
}

export const FIELD_KEYS = [
  'demographics.sex',
  'demographics.birthYear',
  'body.heightCm',
  'body.weightKg',
  'body.bodyFatPct',
  'body.waistCm',
  'body.restingHeartRate',
  'health.conditions',
  'health.medications',
  'health.injuries',
  'health.vitals',
  'health.reproductive',
  'health.eatingBehavior',
  'health.cardiovascularSymptoms',
  'health.doctorRestriction',
  'health.surgeryRecencyWeeks',
  'goal',
  'goalCycleWeeks',
  'experienceLevel',
  'schedule.sessionsPerWeek',
  'schedule.sessionMinutes',
  'consent.dataProcessingVersion',
  'consent.sensitiveProcessingVersion',
  'consent.guardianConsentVersion',
] as const;

const SORTED_FIELD_KEYS = [...FIELD_KEYS].sort((a, b) => b.length - a.length);

/** 把 `health.conditions[0].code` / `health.conditions.0.code` 归一化为表单字段键 */
export function normalizeFieldPath(field: string): string {
  const normalized = field.replace(/\[\d+\]/g, '').replace(/\.\d+(?=\.|$)/g, '');
  for (const key of SORTED_FIELD_KEYS) {
    if (normalized === key || normalized.startsWith(`${key}.`)) {
      return key;
    }
  }
  if (normalized.startsWith('health.')) {
    return 'health.conditions';
  }
  return 'form';
}

export function mapServerDetails(details: ValidationErrorDetail[]): Record<string, string> {
  const errors: Record<string, string> = {};
  for (const detail of details) {
    const key = normalizeFieldPath(detail.field);
    if (!errors[key]) {
      errors[key] = detail.message;
    }
  }
  return errors;
}

export function fieldStep(key: string): StepKey | 'consent' | null {
  if (key.startsWith('demographics.') || key.startsWith('body.')) {
    return 'basics';
  }
  if (key.startsWith('health.')) {
    return 'health';
  }
  if (key === 'consent.sensitiveProcessingVersion') {
    return 'health';
  }
  if (key === 'consent.dataProcessingVersion') {
    return 'consent';
  }
  if (key === 'consent.guardianConsentVersion') {
    return 'basics';
  }
  if (
    key === 'goal' ||
    key === 'goalCycleWeeks' ||
    key === 'experienceLevel' ||
    key.startsWith('schedule.')
  ) {
    return 'goal';
  }
  return null;
}
