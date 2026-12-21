import { Injectable, Logger, Optional } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { ApiError } from '../../common/errors/api-error';
import { maskId } from '../../common/logging/redaction';
import type { AppConfig } from '../../config/configuration';
import { ProfileRepository } from './profile.repository';
import type { ProfileAuditContext, ProfileErasureReceipt } from './profile.repository';
import { evaluateRiskFlags } from './domain/risk-rules';
import { computeRiskDigest } from './domain/risk-digest';
import {
  RISK_RULESET_VERSION,
  createEmptyBodyMetrics,
  createEmptyDemographics,
  createEmptyHealth,
  createEmptySpecialCategories,
} from './domain/profile.types';
import type {
  BodyMetrics,
  Condition,
  ConsentRecord,
  Demographics,
  DoctorRestriction,
  HealthProfile,
  Injury,
  Medication,
  Profile,
  ProfileWritableState,
  RiskEvaluationMetadata,
  RiskFlag,
  SpecialCategories,
} from './domain/profile.types';
import { hasAnySensitiveData } from './domain/sensitivity';
import type { CreateProfileDto } from './dto/create-profile.dto';
import type { UpdateProfileDto } from './dto/update-profile.dto';
import type {
  BodyMetricsDto,
  ConditionDto,
  DemographicsDto,
  HealthDto,
  InjuryDto,
  MedicationDto,
  SpecialCategoriesDto,
} from './dto/common.dto';

const MINOR_AGE = 18;

/**
 * 健康画像应用服务。
 *
 * 职责边界：
 * - 合并 PATCH 语义、同意策略、风险标记重算、读取策略（S3 明文需单独同意）；
 * - 不直接拼 SQL，owner 校验由仓储层强制；
 * - 日志只输出掩码后的 ID，绝不输出画像内容。
 */
@Injectable()
export class ProfileService {
  private readonly logger = new Logger(ProfileService.name);

  constructor(
    private readonly repository: ProfileRepository,
    @Optional() private readonly config?: ConfigService<AppConfig, true>,
  ) {}

  async create(userId: string, dto: CreateProfileDto, requestId: string | null): Promise<Profile> {
    const state = buildCreateState(dto);
    assertHealthRules(state);
    assertConsentPolicy(state, this.consentVersions());

    const { flags, risk } = evaluate(state, this.riskDigestSecret());
    const profile = await this.repository.create(state, flags, risk, userId, {
      requestId,
      changedFields: [],
    });

    this.logger.log(
      `画像已创建 profileId=${maskId(profile.id)} actor=${maskId(userId)} riskFlags=${flags.length}`,
    );
    return profile;
  }

  async getMine(
    userId: string,
    includeSensitive: boolean,
    requestId: string | null,
  ): Promise<Profile> {
    const profile = await this.repository.findByUserId(userId);
    if (!profile) {
      throw ApiError.profileNotFound();
    }
    return this.applyReadPolicy(profile, includeSensitive, requestId);
  }

  async getById(
    userId: string,
    profileId: string,
    includeSensitive: boolean,
    requestId: string | null,
  ): Promise<Profile> {
    const profile = await this.repository.findByIdForOwner(profileId, userId);
    if (!profile) {
      // 不区分「不存在」与「非本人」，避免枚举他人画像 ID
      throw ApiError.profileNotFound();
    }
    return this.applyReadPolicy(profile, includeSensitive, requestId);
  }

  async update(
    userId: string,
    profileId: string,
    dto: UpdateProfileDto,
    requestId: string | null,
  ): Promise<Profile> {
    const current = await this.repository.findByIdForOwner(profileId, userId);
    if (!current) {
      throw ApiError.profileNotFound();
    }

    const next = mergeProfile(current, dto);
    assertHealthRules(next);
    assertConsentPolicy(next, this.consentVersions());

    const { flags, risk } = evaluate(next, this.riskDigestSecret());
    const audit: ProfileAuditContext = {
      requestId,
      changedFields: diffSections(current, next),
    };

    const result = await this.repository.update(
      profileId,
      userId,
      dto.version,
      next,
      flags,
      risk,
      audit,
    );

    if (result.status === 'not_found') {
      throw ApiError.profileNotFound();
    }
    if (result.status === 'conflict') {
      throw ApiError.versionConflict(result.currentVersion);
    }

    this.logger.log(
      `画像已更新 profileId=${maskId(profileId)} actor=${maskId(userId)} version=${result.profile.version}`,
    );
    return result.profile;
  }

  /**
   * 撤回授权与删除数据（R-PROFILE-001 F-11 / AC-10）：
   * 物理删除画像并由数据库级联清理计划与训练数据；返回删除回执，重复调用幂等。
   * 审计只记录删除范围与行数，不含任何健康字段值。
   */
  async erase(userId: string, requestId: string | null): Promise<ProfileErasureReceipt> {
    const receipt = await this.repository.eraseByUserId(userId, requestId);
    this.logger.log(
      `画像删除 userId=${maskId(userId)} erased=${receipt.erased} alreadyErased=${receipt.alreadyErased} receiptId=${receipt.receiptId ?? 'none'}`,
    );
    return receipt;
  }

  /** 同意版本白名单：集中配置优先，未注入时读取环境变量，默认仅 v1 */
  private consentVersions(): string[] {
    const configured = this.config?.get('consentAllowedVersions', { infer: true });
    if (configured && configured.length > 0) {
      return configured;
    }
    const raw = process.env.CONSENT_ALLOWED_VERSIONS?.trim();
    if (raw) {
      return raw
        .split(',')
        .map((item) => item.trim())
        .filter(Boolean);
    }
    return ['v1'];
  }

  /** 风险摘要密钥：优先配置注入，其次环境变量（单测直接 new 时不依赖 Nest 配置） */
  private riskDigestSecret(): string {
    return (
      this.config?.get('riskDigestKey', { infer: true }) ||
      process.env.RISK_DIGEST_KEY?.trim() ||
      process.env.PROFILE_ENCRYPTION_KEY?.trim() ||
      ''
    );
  }

  /** S3 明文读取策略：必须已记录敏感数据同意，且读取行为落审计 */
  private async applyReadPolicy(
    profile: Profile,
    includeSensitive: boolean,
    requestId: string | null,
  ): Promise<Profile> {
    if (!includeSensitive) {
      return profile;
    }
    if (profile.consent.sensitiveProcessingVersion === null) {
      throw ApiError.sensitiveConsentRequired();
    }

    await this.repository.recordAccess({
      profileId: profile.id,
      actorUserId: profile.userId,
      action: 'profile.read_sensitive',
      changedFields: [],
      requestId,
    });
    this.logger.log(
      `敏感字段明文读取 profileId=${maskId(profile.id)} actor=${maskId(profile.userId)}`,
    );
    return profile;
  }
}

function evaluate(
  state: ProfileWritableState,
  secret: string,
): {
  flags: RiskFlag[];
  risk: RiskEvaluationMetadata;
} {
  const flags = evaluateRiskFlags({
    birthYear: state.demographics.birthYear,
    heightCm: state.body.heightCm,
    weightKg: state.body.weightKg,
    experienceLevel: state.experienceLevel,
    sessionsPerWeek: state.schedule.sessionsPerWeek,
    health: state.health,
    specialCategories: state.specialCategories,
  });

  return {
    flags,
    risk: {
      riskRulesetVersion: RISK_RULESET_VERSION,
      riskEvaluatedAt: new Date().toISOString(),
      riskDigest: computeRiskDigest(state, flags, secret),
    },
  };
}

/**
 * 同意策略（A-06/A-07）：
 * - 写入 S3/S4 数据必须有敏感数据单独同意版本；
 * - 未成年必须有监护人同意版本；
 * - 同意版本必须在集中配置的白名单内（未知版本不得写入）。
 */
function assertConsentPolicy(state: ProfileWritableState, allowedVersions: string[]): void {
  const versions: Array<{ field: string; value: string | null }> = [
    { field: 'consent.dataProcessingVersion', value: state.consent.dataProcessingVersion },
    {
      field: 'consent.sensitiveProcessingVersion',
      value: state.consent.sensitiveProcessingVersion,
    },
    { field: 'consent.guardianConsentVersion', value: state.consent.guardianConsentVersion },
  ];
  for (const item of versions) {
    if (item.value !== null && !allowedVersions.includes(item.value)) {
      throw ApiError.validation([
        {
          field: item.field,
          message: `不支持的同意版本 ${item.value}，允许版本：${allowedVersions.join(', ')}`,
        },
      ]);
    }
  }

  if (hasAnySensitiveData(state) && state.consent.sensitiveProcessingVersion === null) {
    throw ApiError.consent(
      'consent.sensitiveProcessingVersion',
      '提交敏感健康数据前必须记录敏感数据单独同意版本',
    );
  }

  const birthYear = state.demographics.birthYear;
  if (
    birthYear !== null &&
    new Date().getFullYear() - birthYear < MINOR_AGE &&
    state.consent.guardianConsentVersion === null
  ) {
    throw ApiError.consent(
      'consent.guardianConsentVersion',
      '用户未满 18 周岁时必须记录监护人同意版本',
    );
  }
}

/**
 * PRD F-HEALTH-08 条件必填：声明「医生限制运动」时必须补充说明。
 * DTO 层已用 ValidateIf 校验，这里再兜底一次，保证经服务直调（内部/测试）也不会放过。
 */
function assertHealthRules(state: ProfileWritableState): void {
  const { doctorRestriction } = state.health;
  if (doctorRestriction.restricted === true && (doctorRestriction.note ?? '').trim() === '') {
    throw ApiError.validation([
      {
        field: 'health.doctorRestriction.note',
        message: '医生限制运动时必须填写说明',
      },
    ]);
  }
}

function buildCreateState(dto: CreateProfileDto): ProfileWritableState {
  return {
    goal: dto.goal,
    goalCycleWeeks: dto.goalCycleWeeks ?? null,
    experienceLevel: dto.experienceLevel,
    schedule: {
      sessionsPerWeek: dto.schedule.sessionsPerWeek,
      sessionMinutes: dto.schedule.sessionMinutes,
    },
    body: mapBody(dto.body),
    demographics: mapDemographics(dto.demographics),
    health: mapHealth(dto.health),
    specialCategories: mapSpecialCategories(dto.specialCategories),
    consent: {
      dataProcessingVersion: dto.consent.dataProcessingVersion,
      sensitiveProcessingVersion: dto.consent.sensitiveProcessingVersion ?? null,
      guardianConsentVersion: dto.consent.guardianConsentVersion ?? null,
      updatedAt: new Date().toISOString(),
    },
  };
}

function mergeProfile(current: Profile, dto: UpdateProfileDto): ProfileWritableState {
  if (dto.goal === null) {
    throw ApiError.validation([{ field: 'goal', message: 'goal 不允许清空' }]);
  }
  if (dto.experienceLevel === null) {
    throw ApiError.validation([
      { field: 'experienceLevel', message: 'experienceLevel 不允许清空' },
    ]);
  }
  if (dto.schedule === null) {
    throw ApiError.validation([{ field: 'schedule', message: 'schedule 不允许清空' }]);
  }
  if (dto.goalCycleWeeks === null) {
    // v1.2：允许补填，但目标周期不允许清空（TBD-14）
    throw ApiError.validation([{ field: 'goalCycleWeeks', message: 'goalCycleWeeks 不允许清空' }]);
  }

  return {
    goal: dto.goal ?? current.goal,
    goalCycleWeeks: dto.goalCycleWeeks === undefined ? current.goalCycleWeeks : dto.goalCycleWeeks,
    experienceLevel: dto.experienceLevel ?? current.experienceLevel,
    schedule: dto.schedule
      ? {
          sessionsPerWeek: dto.schedule.sessionsPerWeek,
          sessionMinutes: dto.schedule.sessionMinutes,
        }
      : current.schedule,
    body: mergeBody(current.body, dto.body),
    demographics: mergeDemographics(current.demographics, dto.demographics),
    health: mergeHealth(current.health, dto.health),
    specialCategories: mergeSpecialCategories(current.specialCategories, dto.specialCategories),
    consent: mergeConsent(current.consent, dto),
  };
}

/** PATCH 审计：只记录发生变化的区块名，不含字段值 */
function diffSections(before: Profile, after: ProfileWritableState): string[] {
  const changed: string[] = [];
  if (before.goal !== after.goal) changed.push('goal');
  if (before.goalCycleWeeks !== after.goalCycleWeeks) changed.push('goalCycleWeeks');
  if (before.experienceLevel !== after.experienceLevel) changed.push('experienceLevel');
  if (JSON.stringify(before.schedule) !== JSON.stringify(after.schedule)) changed.push('schedule');
  if (JSON.stringify(before.body) !== JSON.stringify(after.body)) changed.push('body');
  if (JSON.stringify(before.demographics) !== JSON.stringify(after.demographics)) {
    changed.push('demographics');
  }
  if (JSON.stringify(before.health) !== JSON.stringify(after.health)) changed.push('health');
  if (JSON.stringify(before.specialCategories) !== JSON.stringify(after.specialCategories)) {
    changed.push('specialCategories');
  }
  if (
    before.consent.dataProcessingVersion !== after.consent.dataProcessingVersion ||
    before.consent.sensitiveProcessingVersion !== after.consent.sensitiveProcessingVersion ||
    before.consent.guardianConsentVersion !== after.consent.guardianConsentVersion
  ) {
    changed.push('consent');
  }
  return changed;
}

/**
 * 取 PATCH 值。
 * 判定依据是「值是否为 undefined」而不是属性是否存在：ValidationPipe 生成的
 * DTO 实例会带上未提供的属性（值为 undefined），按属性存在性判断会把
 * 「未提供」误判为「清空」。
 */
function pick<V>(source: object, key: string, current: V | null): V | null {
  const value = (source as Record<string, unknown>)[key];
  if (value === undefined) {
    return current;
  }
  return value === null ? null : (value as V);
}

function mapBody(input?: BodyMetricsDto | null): BodyMetrics {
  if (!input) {
    return createEmptyBodyMetrics();
  }
  return {
    heightCm: input.heightCm ?? null,
    weightKg: input.weightKg ?? null,
    bodyFatPct: input.bodyFatPct ?? null,
    waistCm: input.waistCm ?? null,
    restingHeartRate: input.restingHeartRate ?? null,
  };
}

function mapDemographics(input?: DemographicsDto | null): Demographics {
  if (!input) {
    return createEmptyDemographics();
  }
  return { birthYear: input.birthYear ?? null, sex: input.sex ?? null };
}

function mapHealth(input?: HealthDto | null): HealthProfile {
  if (!input) {
    return createEmptyHealth();
  }
  return {
    conditions: mapConditions(input.conditions),
    medications: mapMedications(input.medications),
    injuries: mapInjuries(input.injuries),
    vitals: {
      systolicBp: input.vitals?.systolicBp ?? null,
      diastolicBp: input.vitals?.diastolicBp ?? null,
      fastingGlucoseMmol: input.vitals?.fastingGlucoseMmol ?? null,
    },
    reproductive: { pregnancyStatus: input.reproductive?.pregnancyStatus ?? null },
    eatingBehavior: { selfReportedDisorder: input.eatingBehavior?.selfReportedDisorder ?? null },
    cardiovascularSymptoms: [...(input.cardiovascularSymptoms ?? [])],
    doctorRestriction: normalizeDoctorRestriction(
      input.doctorRestriction?.restricted ?? null,
      input.doctorRestriction?.note ?? null,
    ),
    surgeryRecencyWeeks: input.surgeryRecencyWeeks ?? null,
  };
}

function mapConditions(input?: ConditionDto[] | null): Condition[] {
  return (input ?? []).map((condition) => ({
    code: condition.code,
    status: condition.status,
    sinceYear: condition.sinceYear ?? null,
    note: condition.note ?? null,
  }));
}

function mapMedications(input?: MedicationDto[] | null): Medication[] {
  return (input ?? []).map((medication) => ({
    name: medication.name,
    note: medication.note ?? null,
  }));
}

function mapInjuries(input?: InjuryDto[] | null): Injury[] {
  return (input ?? []).map((injury) => ({
    area: injury.area,
    code: injury.code,
    status: injury.status,
    sinceYear: injury.sinceYear ?? null,
  }));
}

function mapSpecialCategories(input?: SpecialCategoriesDto | null): SpecialCategories {
  if (!input) {
    return createEmptySpecialCategories();
  }
  return {
    hasDisability: input.hasDisability ?? null,
    disabilityNote: input.disabilityNote ?? null,
    infectiousDiseaseCodes: input.infectiousDiseaseCodes ?? [],
    mentalHealthCodes: input.mentalHealthCodes ?? [],
    geneticTestingDone: input.geneticTestingDone ?? null,
  };
}

function mergeBody(current: BodyMetrics, patch: BodyMetricsDto | null | undefined): BodyMetrics {
  if (patch === undefined) {
    return current;
  }
  if (patch === null) {
    return createEmptyBodyMetrics();
  }
  return {
    heightCm: pick(patch, 'heightCm', current.heightCm),
    weightKg: pick(patch, 'weightKg', current.weightKg),
    bodyFatPct: pick(patch, 'bodyFatPct', current.bodyFatPct),
    waistCm: pick(patch, 'waistCm', current.waistCm),
    restingHeartRate: pick(patch, 'restingHeartRate', current.restingHeartRate),
  };
}

function mergeDemographics(
  current: Demographics,
  patch: DemographicsDto | null | undefined,
): Demographics {
  if (patch === undefined) {
    return current;
  }
  if (patch === null) {
    return createEmptyDemographics();
  }
  return {
    birthYear: pick(patch, 'birthYear', current.birthYear),
    sex: pick(patch, 'sex', current.sex),
  };
}

function mergeHealth(current: HealthProfile, patch: HealthDto | null | undefined): HealthProfile {
  if (patch === undefined) {
    return current;
  }
  if (patch === null) {
    return createEmptyHealth();
  }

  return {
    conditions:
      patch.conditions !== undefined ? mapConditions(patch.conditions) : current.conditions,
    medications:
      patch.medications !== undefined ? mapMedications(patch.medications) : current.medications,
    injuries: patch.injuries !== undefined ? mapInjuries(patch.injuries) : current.injuries,
    vitals: mergeVitals(current, patch),
    reproductive: mergeReproductive(current, patch),
    eatingBehavior: mergeEatingBehavior(current, patch),
    cardiovascularSymptoms:
      patch.cardiovascularSymptoms !== undefined
        ? [...(patch.cardiovascularSymptoms ?? [])]
        : current.cardiovascularSymptoms,
    doctorRestriction: mergeDoctorRestriction(current, patch),
    surgeryRecencyWeeks:
      patch.surgeryRecencyWeeks !== undefined
        ? patch.surgeryRecencyWeeks
        : current.surgeryRecencyWeeks,
  };
}

function mergeVitals(current: HealthProfile, patch: HealthDto): HealthProfile['vitals'] {
  if (patch.vitals === undefined) {
    return current.vitals;
  }
  if (patch.vitals === null) {
    return createEmptyHealth().vitals;
  }
  return {
    systolicBp: pick(patch.vitals, 'systolicBp', current.vitals.systolicBp),
    diastolicBp: pick(patch.vitals, 'diastolicBp', current.vitals.diastolicBp),
    fastingGlucoseMmol: pick(patch.vitals, 'fastingGlucoseMmol', current.vitals.fastingGlucoseMmol),
  };
}

function mergeReproductive(
  current: HealthProfile,
  patch: HealthDto,
): HealthProfile['reproductive'] {
  if (patch.reproductive === undefined) {
    return current.reproductive;
  }
  if (patch.reproductive === null) {
    return createEmptyHealth().reproductive;
  }
  return {
    pregnancyStatus: pick(
      patch.reproductive,
      'pregnancyStatus',
      current.reproductive.pregnancyStatus,
    ),
  };
}

function mergeEatingBehavior(
  current: HealthProfile,
  patch: HealthDto,
): HealthProfile['eatingBehavior'] {
  if (patch.eatingBehavior === undefined) {
    return current.eatingBehavior;
  }
  if (patch.eatingBehavior === null) {
    return createEmptyHealth().eatingBehavior;
  }
  return {
    selfReportedDisorder: pick(
      patch.eatingBehavior,
      'selfReportedDisorder',
      current.eatingBehavior.selfReportedDisorder,
    ),
  };
}

/** 非「明确限制」时清空说明，避免旧的限制说明残留造成误读 */
function normalizeDoctorRestriction(
  restricted: boolean | null,
  note: string | null,
): DoctorRestriction {
  if (restricted !== true) {
    return { restricted, note: null };
  }
  return { restricted, note };
}

function mergeDoctorRestriction(current: HealthProfile, patch: HealthDto): DoctorRestriction {
  if (patch.doctorRestriction === undefined) {
    return current.doctorRestriction;
  }
  if (patch.doctorRestriction === null) {
    return createEmptyHealth().doctorRestriction;
  }
  return normalizeDoctorRestriction(
    pick(patch.doctorRestriction, 'restricted', current.doctorRestriction.restricted),
    pick(patch.doctorRestriction, 'note', current.doctorRestriction.note),
  );
}

function mergeSpecialCategories(
  current: SpecialCategories,
  patch: SpecialCategoriesDto | null | undefined,
): SpecialCategories {
  if (patch === undefined) {
    return current;
  }
  if (patch === null) {
    return createEmptySpecialCategories();
  }
  return {
    hasDisability: pick(patch, 'hasDisability', current.hasDisability),
    disabilityNote: pick(patch, 'disabilityNote', current.disabilityNote),
    infectiousDiseaseCodes:
      patch.infectiousDiseaseCodes !== undefined
        ? (patch.infectiousDiseaseCodes ?? [])
        : current.infectiousDiseaseCodes,
    mentalHealthCodes:
      patch.mentalHealthCodes !== undefined
        ? (patch.mentalHealthCodes ?? [])
        : current.mentalHealthCodes,
    geneticTestingDone: pick(patch, 'geneticTestingDone', current.geneticTestingDone),
  };
}

function mergeConsent(current: ConsentRecord, dto: UpdateProfileDto): ConsentRecord {
  if (dto.consent === undefined) {
    return current;
  }
  if (dto.consent === null) {
    throw ApiError.validation([{ field: 'consent', message: 'consent 不允许清空' }]);
  }

  const next: Omit<ConsentRecord, 'updatedAt'> = {
    dataProcessingVersion: dto.consent.dataProcessingVersion,
    sensitiveProcessingVersion:
      dto.consent.sensitiveProcessingVersion !== undefined
        ? dto.consent.sensitiveProcessingVersion
        : current.sensitiveProcessingVersion,
    guardianConsentVersion:
      dto.consent.guardianConsentVersion !== undefined
        ? dto.consent.guardianConsentVersion
        : current.guardianConsentVersion,
  };

  const changed =
    next.dataProcessingVersion !== current.dataProcessingVersion ||
    next.sensitiveProcessingVersion !== current.sensitiveProcessingVersion ||
    next.guardianConsentVersion !== current.guardianConsentVersion;

  return changed ? { ...next, updatedAt: new Date().toISOString() } : current;
}
