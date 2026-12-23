import type { FieldCipherService } from '../crypto/field-cipher.service';
import { sensitivePayloadAad } from '../crypto/field-cipher.service';
import { createEmptyHealth, createEmptySpecialCategories } from '../domain/profile.types';
import type {
  BodyMetrics,
  ConsentRecord,
  Demographics,
  ExperienceLevel,
  Goal,
  GoalCycleWeeks,
  HealthProfile,
  Profile,
  ProfileStatus,
  ProfileWritableState,
  RiskCode,
  RiskEventTriggerSource,
  RiskFlag,
  RiskHistoryEvent,
  RiskHistorySource,
  RiskSeverity,
  RiskSeverityLevel,
  Sex,
  SpecialCategories,
} from '../domain/profile.types';
import { hasAnySensitiveData } from '../domain/sensitivity';

/**
 * 加密 payload 的 schema 版本（落库 `profiles.sensitive_schema_version`）：
 * 1 = R-PROFILE-001 基线；2 = 增补心血管症状；3 = 增补医生限制与术后周数。
 * 读路径始终按「缺字段回退空值」解码，不依赖版本号做分支，保证向后兼容。
 */
export const SENSITIVE_SCHEMA_VERSION_BASE = 1;
export const SENSITIVE_SCHEMA_VERSION_CURRENT = 3;

/** profiles 表行结构（pg 对 numeric 返回字符串，smallint/integer 返回 number） */
export interface ProfileRow {
  id: string;
  user_id: string;
  status: ProfileStatus;
  goal: Goal;
  goal_cycle_weeks: number | null;
  experience_level: ExperienceLevel;
  sessions_per_week: number;
  session_minutes: number;
  birth_year: number | null;
  sex: Sex | null;
  height_cm: string | null;
  weight_kg: string | null;
  body_fat_pct: string | null;
  waist_cm: string | null;
  resting_heart_rate: number | null;
  sensitive_payload: string | null;
  sensitive_key_version: number | null;
  sensitive_schema_version: number;
  data_processing_consent_version: string;
  sensitive_processing_consent_version: string | null;
  guardian_consent_version: string | null;
  consent_updated_at: Date | string;
  risk_ruleset_version: string | null;
  risk_evaluated_at: Date | string | null;
  risk_digest: string | null;
  version: number;
  created_at: Date | string;
  updated_at: Date | string;
}

export interface RiskFlagRow {
  code: RiskCode;
  severity: RiskSeverity;
  message: string;
  requires_medical_clearance: boolean;
  requires_guardian_consent: boolean;
  source_fields: string[];
}

export interface RiskHistoryRow {
  id: string;
  risk_ruleset_version: string;
  risk_evaluated_at: Date | string;
  risk_digest: string | null;
  max_severity: RiskSeverityLevel;
  requires_medical_clearance: boolean;
  risk_codes: RiskCode[];
  source: RiskHistorySource;
  trigger_reason: string | null;
  trigger_source: RiskEventTriggerSource;
  previous_risk_codes: RiskCode[] | null;
  previous_max_severity: RiskSeverityLevel | null;
  previous_risk_digest: string | null;
  actor: string | null;
  request_id: string | null;
  created_at: Date | string;
}

interface SensitivePayload {
  health?: Partial<HealthProfile>;
  specialCategories?: Partial<SpecialCategories>;
}

export function mapRowToProfile(
  row: ProfileRow,
  flagRows: RiskFlagRow[],
  cipher: FieldCipherService,
  riskHistory: RiskHistoryEvent[] = [],
): Profile {
  const payload = decodePayload(row, cipher);

  return {
    id: row.id,
    userId: row.user_id,
    status: row.status,
    goal: row.goal,
    goalCycleWeeks: mapGoalCycleWeeks(row.goal_cycle_weeks),
    experienceLevel: row.experience_level,
    schedule: {
      sessionsPerWeek: row.sessions_per_week,
      sessionMinutes: row.session_minutes,
    },
    body: mapBody(row),
    demographics: mapDemographics(row),
    health: mapHealth(payload?.health),
    specialCategories: mapSpecialCategories(payload?.specialCategories),
    consent: mapConsent(row),
    riskFlags: flagRows.map(mapRiskFlag),
    riskHistory: riskHistory,
    riskRulesetVersion: row.risk_ruleset_version,
    riskEvaluatedAt: row.risk_evaluated_at ? toIsoString(row.risk_evaluated_at) : null,
    riskDigest: row.risk_digest,
    version: row.version,
    createdAt: toIsoString(row.created_at),
    updatedAt: toIsoString(row.updated_at),
  };
}

/**
 * 加密 S3+S4 payload。
 * 无敏感数据时返回 null，避免「空密文」误判为已采集。
 * `schemaVersion`：1 = R-PROFILE-001 基线；2 = 增补心血管症状（R-PROFILE-002）；
 * 3 = 增补医生限制与术后周数（R-PROFILE-003）。
 */
export function encodeSensitivePayload(
  state: Pick<ProfileWritableState, 'health' | 'specialCategories'>,
  cipher: FieldCipherService,
  profileId: string,
): { payload: string | null; keyVersion: number | null; schemaVersion: number } {
  if (!hasAnySensitiveData(state)) {
    return { payload: null, keyVersion: null, schemaVersion: SENSITIVE_SCHEMA_VERSION_BASE };
  }

  const payload: SensitivePayload = {
    health: state.health,
    specialCategories: state.specialCategories,
  };

  return {
    payload: cipher.encrypt(JSON.stringify(payload), sensitivePayloadAad(profileId)),
    keyVersion: cipher.keyVersion,
    schemaVersion: SENSITIVE_SCHEMA_VERSION_CURRENT,
  };
}

function decodePayload(row: ProfileRow, cipher: FieldCipherService): SensitivePayload | null {
  if (!row.sensitive_payload) {
    return null;
  }
  const plaintext = cipher.decrypt(row.sensitive_payload, sensitivePayloadAad(row.id));
  return JSON.parse(plaintext) as SensitivePayload;
}

function mapBody(row: ProfileRow): BodyMetrics {
  return {
    heightCm: toNumber(row.height_cm),
    weightKg: toNumber(row.weight_kg),
    bodyFatPct: toNumber(row.body_fat_pct),
    waistCm: toNumber(row.waist_cm),
    restingHeartRate: row.resting_heart_rate,
  };
}

function mapDemographics(row: ProfileRow): Demographics {
  return { birthYear: row.birth_year, sex: row.sex };
}

/** 仅接受 PRD F-GOAL-03 允许的 4/8/12，历史/异常数据按未填写处理 */
function mapGoalCycleWeeks(value: number | null): GoalCycleWeeks | null {
  return value === 4 || value === 8 || value === 12 ? value : null;
}

function mapHealth(raw: Partial<HealthProfile> | undefined): HealthProfile {
  const empty = createEmptyHealth();
  return {
    conditions: raw?.conditions ?? empty.conditions,
    medications: raw?.medications ?? empty.medications,
    injuries: raw?.injuries ?? empty.injuries,
    vitals: { ...empty.vitals, ...(raw?.vitals ?? {}) },
    reproductive: { ...empty.reproductive, ...(raw?.reproductive ?? {}) },
    eatingBehavior: { ...empty.eatingBehavior, ...(raw?.eatingBehavior ?? {}) },
    // 旧 payload（R-PROFILE-001 版本）没有该字段，缺失时回退为空数组以保持向后兼容
    cardiovascularSymptoms: raw?.cardiovascularSymptoms ?? empty.cardiovascularSymptoms,
    // 旧 payload（≤ R-PROFILE-002）没有以下字段，缺失时回退为空值（向后兼容）
    doctorRestriction: { ...empty.doctorRestriction, ...(raw?.doctorRestriction ?? {}) },
    surgeryRecencyWeeks: raw?.surgeryRecencyWeeks ?? null,
  };
}

function mapSpecialCategories(raw: Partial<SpecialCategories> | undefined): SpecialCategories {
  const empty = createEmptySpecialCategories();
  return {
    hasDisability: raw?.hasDisability ?? empty.hasDisability,
    disabilityNote: raw?.disabilityNote ?? empty.disabilityNote,
    infectiousDiseaseCodes: raw?.infectiousDiseaseCodes ?? empty.infectiousDiseaseCodes,
    mentalHealthCodes: raw?.mentalHealthCodes ?? empty.mentalHealthCodes,
    geneticTestingDone: raw?.geneticTestingDone ?? empty.geneticTestingDone,
  };
}

function mapConsent(row: ProfileRow): ConsentRecord {
  return {
    dataProcessingVersion: row.data_processing_consent_version,
    sensitiveProcessingVersion: row.sensitive_processing_consent_version,
    guardianConsentVersion: row.guardian_consent_version,
    updatedAt: toIsoString(row.consent_updated_at),
  };
}

function mapRiskFlag(row: RiskFlagRow): RiskFlag {
  return {
    code: row.code,
    severity: row.severity,
    message: row.message,
    requiresMedicalClearance: row.requires_medical_clearance,
    requiresGuardianConsent: row.requires_guardian_consent,
    sourceFields: row.source_fields,
  };
}

export function mapRiskHistoryRow(row: RiskHistoryRow): RiskHistoryEvent {
  return {
    id: row.id,
    riskRulesetVersion: row.risk_ruleset_version,
    riskEvaluatedAt: toIsoString(row.risk_evaluated_at),
    riskDigest: row.risk_digest,
    maxSeverity: row.max_severity,
    requiresMedicalClearance: row.requires_medical_clearance,
    riskCodes: row.risk_codes,
    source: row.source,
    triggerReason: row.trigger_reason,
    triggerSource: row.trigger_source,
    previousRiskCodes: row.previous_risk_codes ?? [],
    previousMaxSeverity: row.previous_max_severity ?? 'none',
    previousRiskDigest: row.previous_risk_digest,
    actor: row.actor,
    requestId: row.request_id,
    createdAt: toIsoString(row.created_at),
  };
}

function toNumber(value: string | number | null): number | null {
  if (value === null) {
    return null;
  }
  const parsed = typeof value === 'number' ? value : Number(value);
  return Number.isFinite(parsed) ? parsed : null;
}

function toIsoString(value: Date | string): string {
  return value instanceof Date ? value.toISOString() : new Date(value).toISOString();
}
