import { Transform, Type } from 'class-transformer';
import {
  ArrayMaxSize,
  IsArray,
  IsBoolean,
  IsEnum,
  IsInt,
  IsNumber,
  IsOptional,
  IsString,
  Matches,
  Max,
  MaxLength,
  Min,
  MinLength,
  ValidateIf,
  ValidateNested,
} from 'class-validator';
import {
  CARDIOVASCULAR_SYMPTOMS,
  CONDITION_STATUSES,
  INJURY_STATUSES,
  PREGNANCY_STATUSES,
  SEXES,
} from '../domain/profile.types';
import type {
  CardiovascularSymptom,
  ConditionStatus,
  InjuryStatus,
  PregnancyStatus,
  Sex,
} from '../domain/profile.types';

/** 受控词表代码：小写字母开头，允许数字与下划线，2–64 位 */
const CODE_PATTERN = /^[a-z][a-z0-9_]{1,63}$/;
const CODE_MESSAGE = 'code 必须是小写字母开头的 2-64 位标识（a-z0-9_）';
const CONSENT_VERSION_PATTERN = /^v[0-9]{1,3}$/;

export class ScheduleDto {
  @IsInt({ message: 'sessionsPerWeek 必须为整数' })
  @Min(1, { message: 'sessionsPerWeek 必须在 1 到 7 之间' })
  @Max(7, { message: 'sessionsPerWeek 必须在 1 到 7 之间' })
  sessionsPerWeek!: number;

  @IsInt({ message: 'sessionMinutes 必须为整数' })
  @Min(10, { message: 'sessionMinutes 必须在 10 到 180 之间' })
  @Max(180, { message: 'sessionMinutes 必须在 10 到 180 之间' })
  sessionMinutes!: number;
}

export class BodyMetricsDto {
  @IsOptional()
  @IsNumber({ maxDecimalPlaces: 1 }, { message: 'heightCm 最多保留 1 位小数' })
  @Min(120, { message: 'heightCm 必须在 120 到 230 之间' })
  @Max(230, { message: 'heightCm 必须在 120 到 230 之间' })
  heightCm?: number | null;

  @IsOptional()
  @IsNumber({ maxDecimalPlaces: 1 }, { message: 'weightKg 最多保留 1 位小数' })
  @Min(30, { message: 'weightKg 必须在 30 到 300 之间' })
  @Max(300, { message: 'weightKg 必须在 30 到 300 之间' })
  weightKg?: number | null;

  @IsOptional()
  @IsNumber({ maxDecimalPlaces: 1 }, { message: 'bodyFatPct 最多保留 1 位小数' })
  @Min(3, { message: 'bodyFatPct 必须在 3 到 70 之间' })
  @Max(70, { message: 'bodyFatPct 必须在 3 到 70 之间' })
  bodyFatPct?: number | null;

  @IsOptional()
  @IsNumber({ maxDecimalPlaces: 1 }, { message: 'waistCm 最多保留 1 位小数' })
  @Min(40, { message: 'waistCm 必须在 40 到 200 之间' })
  @Max(200, { message: 'waistCm 必须在 40 到 200 之间' })
  waistCm?: number | null;

  @IsOptional()
  @IsInt({ message: 'restingHeartRate 必须为整数' })
  @Min(30, { message: 'restingHeartRate 必须在 30 到 220 之间' })
  @Max(220, { message: 'restingHeartRate 必须在 30 到 220 之间' })
  restingHeartRate?: number | null;
}

export class DemographicsDto {
  @IsOptional()
  @IsInt({ message: 'birthYear 必须为整数' })
  @Min(1900, { message: 'birthYear 必须在 1900 到 2100 之间' })
  @Max(2100, { message: 'birthYear 必须在 1900 到 2100 之间' })
  birthYear?: number | null;

  @IsOptional()
  @IsEnum(SEXES, { message: 'sex 必须是 female/male/other/undisclosed 之一' })
  sex?: Sex | null;
}

export class ConditionDto {
  @IsString({ message: 'conditions.code 必须是字符串' })
  @Matches(CODE_PATTERN, { message: CODE_MESSAGE })
  code!: string;

  @IsEnum(CONDITION_STATUSES, { message: 'conditions.status 必须是 active/history/resolved 之一' })
  status!: ConditionStatus;

  @IsOptional()
  @IsInt({ message: 'conditions.sinceYear 必须为整数' })
  @Min(1900, { message: 'conditions.sinceYear 必须在 1900 到 2100 之间' })
  @Max(2100, { message: 'conditions.sinceYear 必须在 1900 到 2100 之间' })
  sinceYear?: number | null;

  @IsOptional()
  @IsString({ message: 'conditions.note 必须是字符串' })
  @MaxLength(300, { message: 'conditions.note 最多 300 字' })
  note?: string | null;
}

export class MedicationDto {
  @IsString({ message: 'medications.name 必须是字符串' })
  @MinLength(1, { message: 'medications.name 不能为空' })
  @MaxLength(80, { message: 'medications.name 最多 80 字' })
  name!: string;

  @IsOptional()
  @IsString({ message: 'medications.note 必须是字符串' })
  @MaxLength(300, { message: 'medications.note 最多 300 字' })
  note?: string | null;
}

export class InjuryDto {
  @IsString({ message: 'injuries.area 必须是字符串' })
  @Matches(/^[a-z][a-z0-9_]{1,31}$/, { message: 'injuries.area 必须是小写字母开头的 2-32 位标识' })
  area!: string;

  @IsString({ message: 'injuries.code 必须是字符串' })
  @Matches(CODE_PATTERN, { message: CODE_MESSAGE })
  code!: string;

  @IsEnum(INJURY_STATUSES, { message: 'injuries.status 必须是 active/recovering/resolved 之一' })
  status!: InjuryStatus;

  @IsOptional()
  @IsInt({ message: 'injuries.sinceYear 必须为整数' })
  @Min(1900, { message: 'injuries.sinceYear 必须在 1900 到 2100 之间' })
  @Max(2100, { message: 'injuries.sinceYear 必须在 1900 到 2100 之间' })
  sinceYear?: number | null;
}

export class VitalsDto {
  @IsOptional()
  @IsInt({ message: 'vitals.systolicBp 必须为整数' })
  @Min(70, { message: 'vitals.systolicBp 必须在 70 到 260 之间' })
  @Max(260, { message: 'vitals.systolicBp 必须在 70 到 260 之间' })
  systolicBp?: number | null;

  @IsOptional()
  @IsInt({ message: 'vitals.diastolicBp 必须为整数' })
  @Min(40, { message: 'vitals.diastolicBp 必须在 40 到 160 之间' })
  @Max(160, { message: 'vitals.diastolicBp 必须在 40 到 160 之间' })
  diastolicBp?: number | null;

  @IsOptional()
  @IsNumber({ maxDecimalPlaces: 1 }, { message: 'vitals.fastingGlucoseMmol 最多保留 1 位小数' })
  @Min(2, { message: 'vitals.fastingGlucoseMmol 必须在 2 到 30 之间' })
  @Max(30, { message: 'vitals.fastingGlucoseMmol 必须在 2 到 30 之间' })
  fastingGlucoseMmol?: number | null;
}

export class ReproductiveDto {
  @IsOptional()
  @IsEnum(PREGNANCY_STATUSES, {
    message:
      'reproductive.pregnancyStatus 必须是 not_applicable/pregnant/postpartum/breastfeeding 之一',
  })
  pregnancyStatus?: PregnancyStatus | null;
}

export class EatingBehaviorDto {
  @IsOptional()
  @IsBoolean({ message: 'eatingBehavior.selfReportedDisorder 必须是布尔值' })
  selfReportedDisorder?: boolean | null;
}

/**
 * PRD F-HEALTH-08 医生限制运动建议。
 * 条件必填：`restricted=true` 时 `note` 必须补充说明（由 ValidateIf 保证）。
 */
export class DoctorRestrictionDto {
  @IsBoolean({ message: 'health.doctorRestriction.restricted 必须是布尔值' })
  restricted!: boolean;

  @ValidateIf((o: DoctorRestrictionDto) => o.restricted === true)
  @IsString({ message: 'health.doctorRestriction.note 必须是字符串' })
  @MinLength(1, { message: '医生限制运动时 health.doctorRestriction.note 必填' })
  @MaxLength(300, { message: 'health.doctorRestriction.note 最多 300 字' })
  note?: string | null;
}

export class HealthDto {
  @IsOptional()
  @IsArray({ message: 'health.conditions 必须是数组' })
  @ArrayMaxSize(30, { message: 'health.conditions 最多 30 条' })
  @ValidateNested({ each: true })
  @Type(() => ConditionDto)
  conditions?: ConditionDto[] | null;

  @IsOptional()
  @IsArray({ message: 'health.medications 必须是数组' })
  @ArrayMaxSize(30, { message: 'health.medications 最多 30 条' })
  @ValidateNested({ each: true })
  @Type(() => MedicationDto)
  medications?: MedicationDto[] | null;

  @IsOptional()
  @IsArray({ message: 'health.injuries 必须是数组' })
  @ArrayMaxSize(30, { message: 'health.injuries 最多 30 条' })
  @ValidateNested({ each: true })
  @Type(() => InjuryDto)
  injuries?: InjuryDto[] | null;

  @IsOptional()
  @ValidateNested()
  @Type(() => VitalsDto)
  vitals?: VitalsDto | null;

  @IsOptional()
  @ValidateNested()
  @Type(() => ReproductiveDto)
  reproductive?: ReproductiveDto | null;

  @IsOptional()
  @ValidateNested()
  @Type(() => EatingBehaviorDto)
  eatingBehavior?: EatingBehaviorDto | null;

  /**
   * PRD F-HEALTH-03：心血管症状多选（S3）。
   * 传 `null` 或 `[]` 表示「以上皆无」/清空；命中任一项即触发高危风险标记。
   */
  @IsOptional()
  @IsArray({ message: 'health.cardiovascularSymptoms 必须是数组' })
  @ArrayMaxSize(5, { message: 'health.cardiovascularSymptoms 最多 5 项' })
  @IsEnum(CARDIOVASCULAR_SYMPTOMS, {
    each: true,
    message:
      'health.cardiovascularSymptoms 仅支持 chest_pain/chest_tightness/palpitations/syncope/exertional_dyspnea',
  })
  cardiovascularSymptoms?: CardiovascularSymptom[] | null;

  /** PRD F-HEALTH-08：医生限制运动（S3，restricted=true 时 note 必填） */
  @IsOptional()
  @ValidateNested()
  @Type(() => DoctorRestrictionDto)
  doctorRestriction?: DoctorRestrictionDto | null;

  /** PRD F-HEALTH-04 / TBD-11：术后周数，0–520；< 6 周按高危拦截（阈值沿用 PRD 现值） */
  @IsOptional()
  @IsInt({ message: 'health.surgeryRecencyWeeks 必须为整数' })
  @Min(0, { message: 'health.surgeryRecencyWeeks 必须在 0 到 520 之间' })
  @Max(520, { message: 'health.surgeryRecencyWeeks 必须在 0 到 520 之间' })
  surgeryRecencyWeeks?: number | null;
}

export class SpecialCategoriesDto {
  @IsOptional()
  @IsBoolean({ message: 'specialCategories.hasDisability 必须是布尔值' })
  hasDisability?: boolean | null;

  @IsOptional()
  @IsString({ message: 'specialCategories.disabilityNote 必须是字符串' })
  @MaxLength(300, { message: 'specialCategories.disabilityNote 最多 300 字' })
  disabilityNote?: string | null;

  @IsOptional()
  @IsArray({ message: 'specialCategories.infectiousDiseaseCodes 必须是数组' })
  @ArrayMaxSize(10, { message: 'specialCategories.infectiousDiseaseCodes 最多 10 条' })
  @Matches(CODE_PATTERN, { each: true, message: 'infectiousDiseaseCodes 元素必须是受控代码' })
  infectiousDiseaseCodes?: string[] | null;

  @IsOptional()
  @IsArray({ message: 'specialCategories.mentalHealthCodes 必须是数组' })
  @ArrayMaxSize(10, { message: 'specialCategories.mentalHealthCodes 最多 10 条' })
  @Matches(CODE_PATTERN, { each: true, message: 'mentalHealthCodes 元素必须是受控代码' })
  mentalHealthCodes?: string[] | null;

  @IsOptional()
  @IsBoolean({ message: 'specialCategories.geneticTestingDone 必须是布尔值' })
  geneticTestingDone?: boolean | null;
}

export class ConsentDto {
  @IsString({ message: 'consent.dataProcessingVersion 必填' })
  @Matches(CONSENT_VERSION_PATTERN, { message: 'consent.dataProcessingVersion 形如 v1' })
  dataProcessingVersion!: string;

  @IsOptional()
  @IsString({ message: 'consent.sensitiveProcessingVersion 必须是字符串' })
  @Matches(CONSENT_VERSION_PATTERN, { message: 'consent.sensitiveProcessingVersion 形如 v1' })
  sensitiveProcessingVersion?: string | null;

  @IsOptional()
  @IsString({ message: 'consent.guardianConsentVersion 必须是字符串' })
  @Matches(CONSENT_VERSION_PATTERN, { message: 'consent.guardianConsentVersion 形如 v1' })
  guardianConsentVersion?: string | null;
}

/** 查询参数布尔化：仅接受 true/false，其它值交给 IsBoolean 报 400 */
export function toBoolean(value: unknown): unknown {
  if (value === 'true' || value === true) {
    return true;
  }
  if (value === 'false' || value === false) {
    return false;
  }
  return value;
}

export class ProfileQueryDto {
  @IsOptional()
  @Transform(({ value }) => toBoolean(value))
  @IsBoolean({ message: 'includeSensitive 必须是布尔值' })
  includeSensitive?: boolean;
}
