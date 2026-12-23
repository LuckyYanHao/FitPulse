/**
 * 健康画像领域模型（明文态，仅在进程内存中存在）。
 *
 * 分级（ADR-001 §7）：S1 枚举/时间戳、S2 体格与人口学、S3 敏感健康、S4 特殊类别。
 * 落库时 S3+S4 会整体加密为一段 payload，S1/S2 明文列存储。
 */
export const GOALS = [
  'fat_loss',
  'muscle_gain',
  'endurance',
  'general_fitness',
  'rehabilitation',
] as const;
export type Goal = (typeof GOALS)[number];

export const EXPERIENCE_LEVELS = ['none', 'beginner', 'intermediate', 'advanced'] as const;
export type ExperienceLevel = (typeof EXPERIENCE_LEVELS)[number];

export const SEXES = ['female', 'male', 'other', 'undisclosed'] as const;
export type Sex = (typeof SEXES)[number];

export const PROFILE_STATUSES = ['active', 'archived'] as const;
export type ProfileStatus = (typeof PROFILE_STATUSES)[number];

export const CONDITION_STATUSES = ['active', 'history', 'resolved'] as const;
export type ConditionStatus = (typeof CONDITION_STATUSES)[number];

export const INJURY_STATUSES = ['active', 'recovering', 'resolved'] as const;
export type InjuryStatus = (typeof INJURY_STATUSES)[number];

export const PREGNANCY_STATUSES = [
  'not_applicable',
  'pregnant',
  'postpartum',
  'breastfeeding',
] as const;
export type PregnancyStatus = (typeof PREGNANCY_STATUSES)[number];

/**
 * PRD F-HEALTH-03 心血管症状（S3，多选）。
 * 命中任一项即触发 RISK_CARDIOVASCULAR_HISTORY（高危，需医疗许可），
 * 由安全规则引擎阻断高强度计划，而不是仅存储字段。
 */
export const CARDIOVASCULAR_SYMPTOMS = [
  'chest_pain',
  'chest_tightness',
  'palpitations',
  'syncope',
  'exertional_dyspnea',
] as const;
export type CardiovascularSymptom = (typeof CARDIOVASCULAR_SYMPTOMS)[number];

/** PRD F-GOAL-03 目标周期（S2）：4 / 8 / 12 周 */
export const GOAL_CYCLE_WEEKS = [4, 8, 12] as const;
export type GoalCycleWeeks = (typeof GOAL_CYCLE_WEEKS)[number];

export interface Schedule {
  sessionsPerWeek: number;
  sessionMinutes: number;
}

/** S2：未填写的指标统一用 null，避免 undefined 在 JSON 与数据库中语义漂移 */
export interface BodyMetrics {
  heightCm: number | null;
  weightKg: number | null;
  bodyFatPct: number | null;
  waistCm: number | null;
  restingHeartRate: number | null;
}

export interface Demographics {
  birthYear: number | null;
  sex: Sex | null;
}

export interface Condition {
  code: string;
  status: ConditionStatus;
  sinceYear: number | null;
  note: string | null;
}

export interface Medication {
  name: string;
  note: string | null;
}

export interface Injury {
  area: string;
  code: string;
  status: InjuryStatus;
  sinceYear: number | null;
}

export interface Vitals {
  systolicBp: number | null;
  diastolicBp: number | null;
  fastingGlucoseMmol: number | null;
}

export interface Reproductive {
  pregnancyStatus: PregnancyStatus | null;
}

export interface EatingBehavior {
  selfReportedDisorder: boolean | null;
}

/**
 * PRD F-HEALTH-08 医生限制运动建议（S3）。
 * 命中 restricted=true 即产出 RISK_MEDICAL_RESTRICTION（high，需医疗许可），
 * 在获得医生许可前不得生成训练计划。
 */
export interface DoctorRestriction {
  restricted: boolean | null;
  note: string | null;
}

/** S3：敏感健康信息（加密存储） */
export interface HealthProfile {
  conditions: Condition[];
  medications: Medication[];
  injuries: Injury[];
  vitals: Vitals;
  reproductive: Reproductive;
  eatingBehavior: EatingBehavior;
  /** PRD F-HEALTH-03：心血管症状多选，非空即触发高危风险标记 */
  cardiovascularSymptoms: CardiovascularSymptom[];
  /** PRD F-HEALTH-08：医生明确限制运动（布尔 + 说明） */
  doctorRestriction: DoctorRestriction;
  /** PRD F-HEALTH-04/TBD-11：术后周数（< 6 周按高危拦截） */
  surgeryRecencyWeeks: number | null;
}

/** S4：特殊类别（加密存储，只写不读） */
export interface SpecialCategories {
  hasDisability: boolean | null;
  disabilityNote: string | null;
  infectiousDiseaseCodes: string[];
  mentalHealthCodes: string[];
  geneticTestingDone: boolean | null;
}

export interface ConsentRecord {
  dataProcessingVersion: string;
  sensitiveProcessingVersion: string | null;
  guardianConsentVersion: string | null;
  updatedAt: string;
}

export type RiskSeverity = 'info' | 'caution' | 'high';

export type RiskCode =
  | 'RISK_CARDIOVASCULAR_HISTORY'
  | 'RISK_METABOLIC_CONDITION'
  | 'RISK_RESPIRATORY_CONDITION'
  | 'RISK_MUSCULOSKELETAL_INJURY'
  | 'RISK_POST_SURGERY'
  | 'RISK_PREGNANCY_OR_POSTPARTUM'
  | 'RISK_EATING_BEHAVIOR_SELF_REPORTED'
  | 'RISK_SPECIAL_CATEGORY_PRESENT'
  | 'RISK_MEDICAL_RESTRICTION'
  | 'RISK_UNDERAGE'
  | 'RISK_EXTREME_BMI'
  | 'RISK_HIGH_FREQUENCY_LOW_EXPERIENCE';

export interface RiskFlag {
  code: RiskCode;
  severity: RiskSeverity;
  /** 非诊断性提示文案，前端原样展示 */
  message: string;
  requiresMedicalClearance: boolean;
  requiresGuardianConsent: boolean;
  /** 触发该标记的字段路径，仅路径不含值 */
  sourceFields: string[];
}

export type RiskSeverityLevel = RiskSeverity | 'none';

export type RiskHistorySource =
  | 'profile_created'
  | 'profile_updated'
  | 'migration_backfill'
  /** 服务端在计划生成/训练开始前发现元数据过期或版本漂移时自动重算 */
  | 'auto_reevaluation';

/**
 * 风险事件触发来源（R-PLAN-003 v1.2 B-08）。
 * 与 `source` 区分：source 描述事件语义（写入/自动重算），triggerSource 描述实际触发入口，
 * 便于审计定位「这次重算是计划生成触发还是训练开始触发」。
 */
export type RiskEventTriggerSource =
  | 'profile_create'
  | 'profile_update'
  | 'plan_generation'
  | 'training_start'
  | 'migration_backfill';

/**
 * 追加式风险评估历史（R-TRACK-004 P0-02）。
 * 每次画像写入（含空风险结果）追加一条，只增不改；门禁按「当前风险 + 窗口内历史最严等级」计算，
 * 防止用户通过编辑画像自行清除医疗许可门槛。
 */
export interface RiskHistoryEvent {
  id: string;
  riskRulesetVersion: string;
  riskEvaluatedAt: string;
  /** 旧存量数据可能没有摘要（迁移前 risk_digest 允许 NULL） */
  riskDigest: string | null;
  maxSeverity: RiskSeverityLevel;
  requiresMedicalClearance: boolean;
  riskCodes: RiskCode[];
  source: RiskHistorySource;
  /** 触发原因：画像写入固定码或重算失效原因（RISK_DIGEST_MISMATCH 等） */
  triggerReason: string | null;
  triggerSource: RiskEventTriggerSource;
  /** 重算前风险码，用于审计「加严/解除」差异，不存健康明文 */
  previousRiskCodes: RiskCode[];
  previousMaxSeverity: RiskSeverityLevel;
  previousRiskDigest: string | null;
  /** 用户 UUID 或 system:risk-reevaluation（服务端自动重算） */
  actor: string | null;
  /** 关联请求 ID；训练开始无请求上下文时为 null */
  requestId: string | null;
  createdAt: string;
}

export interface Profile {
  id: string;
  userId: string;
  status: ProfileStatus;
  goal: Goal;
  /** PRD F-GOAL-03：目标周期（周），未填写为 null */
  goalCycleWeeks: GoalCycleWeeks | null;
  experienceLevel: ExperienceLevel;
  schedule: Schedule;
  body: BodyMetrics;
  demographics: Demographics;
  health: HealthProfile;
  specialCategories: SpecialCategories;
  consent: ConsentRecord;
  riskFlags: RiskFlag[];
  /** 近 90 天追加式风险评估历史（仓储读取时按窗口装载） */
  riskHistory: RiskHistoryEvent[];
  /** 风险规则集版本（rules-v1 riskFlagIntegrity.requiredProfileRiskFields） */
  riskRulesetVersion: string | null;
  /** 风险评估时间（ISO 8601），计划侧据此判断 24h 时效性 */
  riskEvaluatedAt: string | null;
  /** 风险输入 HMAC 摘要，用于同输入判定；不可逆，不含明文 */
  riskDigest: string | null;
  version: number;
  createdAt: string;
  updatedAt: string;
}

/** 风险标记重算产物：版本、时间与摘要随画像一并持久化 */
export interface RiskEvaluationMetadata {
  riskRulesetVersion: string;
  riskEvaluatedAt: string;
  riskDigest: string;
}

/** 画像侧风险规则集版本；与 docs/security/rules-v1.json acceptedRiskRulesetVersions 对齐 */
export const RISK_RULESET_VERSION = 'risk-rules-v1';

/** 仓储可写入的完整状态（S1/S2 列 + S3/S4 payload + 同意版本） */
export type ProfileWritableState = Pick<
  Profile,
  | 'goal'
  | 'goalCycleWeeks'
  | 'experienceLevel'
  | 'schedule'
  | 'body'
  | 'demographics'
  | 'health'
  | 'specialCategories'
  | 'consent'
>;

export type ProfileAccessAction = 'profile.created' | 'profile.updated' | 'profile.read_sensitive';

export interface ProfileAccessEvent {
  profileId: string;
  actorUserId: string;
  action: ProfileAccessAction;
  changedFields: string[];
  requestId: string | null;
}

export const PROFILE_DISCLAIMER = '本画像仅用于训练计划生成与安全提示，不构成医疗诊断或治疗建议。';

export function createEmptyHealth(): HealthProfile {
  return {
    conditions: [],
    medications: [],
    injuries: [],
    vitals: { systolicBp: null, diastolicBp: null, fastingGlucoseMmol: null },
    reproductive: { pregnancyStatus: null },
    eatingBehavior: { selfReportedDisorder: null },
    cardiovascularSymptoms: [],
    doctorRestriction: { restricted: null, note: null },
    surgeryRecencyWeeks: null,
  };
}

export function createEmptySpecialCategories(): SpecialCategories {
  return {
    hasDisability: null,
    disabilityNote: null,
    infectiousDiseaseCodes: [],
    mentalHealthCodes: [],
    geneticTestingDone: null,
  };
}

export function createEmptyBodyMetrics(): BodyMetrics {
  return {
    heightCm: null,
    weightKg: null,
    bodyFatPct: null,
    waistCm: null,
    restingHeartRate: null,
  };
}

export function createEmptyDemographics(): Demographics {
  return { birthYear: null, sex: null };
}
