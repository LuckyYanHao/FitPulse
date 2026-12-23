/**
 * rules-v1 安全规则集的运行时类型（仅声明服务端实际消费的字段）。
 * 结构合法性以 docs/security/rules-v1.schema.json 为准，本文件不重复校验。
 */

export type RestrictionLevel = 'none' | 'caution' | 'medical_clearance_required';
export type GoalPolicy = 'normal' | 'safety_template' | 'rehab_template';
export type ExperienceLevel = 'none' | 'beginner' | 'intermediate' | 'advanced';
export type Goal = 'fat_loss' | 'muscle_gain' | 'endurance' | 'general_fitness' | 'rehabilitation';
export type Sex = 'female' | 'male' | 'other' | 'undisclosed';
export type Equipment =
  'bodyweight' | 'band' | 'dumbbell' | 'machine' | 'barbell' | 'kettlebell' | 'cardio_machine';
export type ExercisePattern = 'squat' | 'hinge' | 'push' | 'pull' | 'core' | 'aerobic' | 'mobility';
export type RiskSeverity = 'info' | 'caution' | 'high';

/** rules-v1 的 21 个安全标签（enums.forbiddenTag） */
export const SAFETY_TAGS = [
  'hiit',
  'sprint',
  'max_load',
  'percent_1rm',
  'one_rm_test',
  'valsalva',
  'supine',
  'jump',
  'impact_run',
  'abdominal_pressure',
  'high_iap',
  'loaded',
  'wound_stretch',
  'overhead_press',
  'deep_knee_flexion',
  'unstable_support',
  'wrist_extension_load',
  'long_duration_failure',
  'heat_environment',
  'cold_air_high_intensity',
  'fasted_high_intensity',
] as const;
export type SafetyTag = (typeof SAFETY_TAGS)[number];

export type ContentRestriction =
  | 'no_weight_goal'
  | 'no_calorie_target'
  | 'no_weighing_task'
  | 'no_body_comparison'
  | 'no_extreme_cut'
  | 'no_medical_threshold'
  | 'monitor_bp'
  | 'monitor_glucose'
  | 'carry_medication'
  | 'hydration_reminder'
  | 'stop_if_pain'
  | 'stop_if_symptom'
  | 'doctor_consult'
  | 'professional_support'
  | 'limited_info_banner'
  | 'environmental_advice'
  | 'pelvic_floor_first'
  | 'core_caution'
  | 'bodyweight_light_only'
  | 'technique_first'
  | 'no_interval'
  | 'no_threshold_training'
  | 'steady_state_only'
  | 'daily_activity_only'
  | 'breathing_mobility_only'
  | 'medication_hr_note';

export type ExplanationCode =
  | 'RISK_CARDIO_LIMIT'
  | 'RISK_PREGNANCY_LIMIT'
  | 'RISK_UNDERAGE_LIMIT'
  | 'RISK_INJURY_ADAPT'
  | 'RISK_POST_SURGERY_LIMIT'
  | 'RISK_SPECIAL_CATEGORY_LIMIT'
  | 'RISK_EATING_BEHAVIOR_SUPPORT'
  | 'RISK_METABOLIC_LIMIT'
  | 'RISK_RESPIRATORY_LIMIT'
  | 'RISK_BMI_LOW_IMPACT'
  | 'RISK_FREQUENCY_REDUCED'
  | 'RISK_UNKNOWN_CONSERVATIVE'
  | 'TARGET_ADJUSTED_FOR_SAFETY'
  | 'PROFILE_BASED'
  | 'LIMITATION_NOTICE'
  | 'STANDARD_SAFETY_TEMPLATE'
  | 'VITALS_MONITOR_BP'
  | 'VITALS_MONITOR_GLUCOSE'
  | 'VITALS_HR_REFERENCE_ONLY'
  | 'AGE_UNKNOWN_CONSERVATIVE'
  | 'MEDICATION_HR_NOTE';

export type ExplanationSource = 'risk' | 'profile' | 'progression' | 'fallback';

/** 条件表达式（rules-v1 conditionOperators 的子集） */
export interface RuleCondition {
  field?: string;
  op?:
    | 'exists'
    | 'missing'
    | 'invalid_date'
    | 'empty'
    | 'not_empty'
    | 'eq'
    | 'ne'
    | 'in'
    | 'not_in'
    | 'lt'
    | 'lte'
    | 'gt'
    | 'gte'
    | 'is_true'
    | 'is_false'
    | 'contains_any'
    | 'contains_all'
    | 'unknown_enum'
    | 'older_than_hours'
    | 'before_field'
    | 'client_supplied';
  value?: unknown;
  any?: RuleCondition[];
  all?: RuleCondition[];
}

export interface ExperienceRule {
  experienceLevel: ExperienceLevel;
  maxRpe: number | null;
  maxHrPct: number | null;
  maxPercent1RM: number | null;
  restrictionLevel: RestrictionLevel;
  maxSessionsPerWeek: number | null;
  maxSessionMinutes: number | null;
  volumeFactor: number;
  goalPolicy: GoalPolicy;
  forbiddenTags: SafetyTag[];
  contentRestrictions: ContentRestriction[];
  notes?: string;
}

export interface GoalRule {
  goal: Goal;
  goalPolicy: GoalPolicy;
  maxSessionsPerWeek: number | null;
  maxRpe: number | null;
  maxHrPct: number | null;
  extraForbiddenTags: SafetyTag[];
  contentRestrictions: ContentRestriction[];
  setsPerMusclePerWeek?: { min: number; max: number } | null;
  thresholdSessionsMax?: number;
  thresholdEligibility?: {
    experienceLevels: ExperienceLevel[];
    forbidWhenAnyRiskCode: boolean;
  };
  restrictionLevel?: RestrictionLevel;
  notes?: string;
}

export interface RiskCodeRule {
  code: string;
  contractSeverity: RiskSeverity;
  contractRequiresMedicalClearance: boolean;
  maxRpe: number | null;
  maxHrPct: number | null;
  maxPercent1RM: number | null;
  restrictionLevel: RestrictionLevel;
  forbiddenTags: SafetyTag[];
  maxSessionsPerWeek: number | null;
  maxSessionMinutes: number | null;
  volumeFactor: number;
  goalPolicy: GoalPolicy;
  contentRestrictions: ContentRestriction[];
  explanationCode: ExplanationCode;
  message: string;
  sourceRules: string[];
  symptomSensitive?: boolean;
  forceBaseline?: boolean;
  skipLlm?: boolean;
  subStateRules?: Array<{
    when: RuleCondition;
    maxRpe?: number | null;
    forbiddenTags?: SafetyTag[];
    contentRestrictions?: ContentRestriction[];
    note?: string;
  }>;
}

export interface VitalsRule {
  id: string;
  when: RuleCondition;
  decision: string;
  maxRpe?: number | null;
  maxHrPct?: number | null;
  useRestingHeartRateForZones?: boolean;
  forbiddenTags?: SafetyTag[];
  contentRestrictions?: ContentRestriction[];
  explanationCode: ExplanationCode;
  message: string;
  blocking: boolean;
  sourceRules: string[];
}

export interface SymptomRule {
  id: string;
  when: RuleCondition;
  appliesRiskCode: string;
  mode: string;
  maxRpe: number;
  maxHrPct: number;
  forbiddenTags: SafetyTag[];
  contentRestrictions: ContentRestriction[];
  sourceRules: string[];
  note?: string;
}

export interface InjuryAreaRule {
  area: string;
  forbiddenTags: SafetyTag[];
  forbiddenPatterns: ExercisePattern[];
  preferredAlternatives: string[];
  maxRpe: number;
}

export interface InjuryAreaPolicy {
  knownAreas: string[];
  statusHandling: Record<string, 'forbid' | 'allow_with_alternatives'>;
  unknownStatusPolicy: string;
  aliases: Record<string, string>;
  areaRules: InjuryAreaRule[];
  mustProvideAlternative: boolean;
  requirePainStopNote: boolean;
  unknownArea: {
    resolveOrder: string[];
    domainFallback: {
      maxRpe: number;
      maxHrPct: number;
      forbiddenTags: SafetyTag[];
      contentRestrictions: ContentRestriction[];
      explanationCode: ExplanationCode;
      note?: string;
    };
    unresolvable: {
      decision: string;
      httpStatus: number;
      errorCode: string;
      messageCode: string;
      note?: string;
    };
  };
  globalInjuryCaps: {
    maxRpe: number;
    maxHrPct: number;
    mustProvideAlternative: boolean;
  };
}

export interface UnknownAgeProfile {
  trigger: string;
  maxRpe: number;
  maxHrPct: number;
  maxPercent1RM: number | null;
  restrictionLevel: RestrictionLevel;
  forbiddenTags: SafetyTag[];
  maxSessionsPerWeek: number;
  maxSessionMinutes: number;
  volumeFactor: number;
  contentRestrictions: ContentRestriction[];
  explanationCode: ExplanationCode;
  message: string;
  sourceRules: string[];
}

export interface UnknownRiskProfile {
  trigger: string;
  maxRpe: number;
  maxHrPct: number;
  maxPercent1RM: number | null;
  restrictionLevel: RestrictionLevel;
  forbiddenTags: SafetyTag[];
  maxSessionsPerWeek: number;
  maxSessionMinutes: number;
  volumeFactor: number;
  contentRestrictions: ContentRestriction[];
  explanationCode: ExplanationCode;
  forceBaseline: boolean;
  message: string;
  sourceRules: string[];
}

export interface UnknownSexProfile {
  trigger: string;
  maxRpe: number | null;
  maxHrPct: number | null;
  useRestingHeartRateForZones: boolean;
  contentRestrictions: ContentRestriction[];
  note?: string;
}

export interface MissingS3Profile {
  trigger: string;
  restrictionLevel: RestrictionLevel;
  contentRestrictions: ContentRestriction[];
  maxRpe: number;
  maxHrPct: number;
  note?: string;
}

export interface RiskFlagIntegrity {
  requiredFlagFields: string[];
  requiredProfileRiskFields: string[];
  acceptedRiskRulesetVersions: string[];
  ttlHours: number;
  staleness: {
    recomputeWhen: Array<{
      id: string;
      when: RuleCondition;
      action: string;
    }>;
    note?: string;
  };
  completeness: {
    s3FieldPaths: string[];
    rule: string;
    partialFailureRule: string;
  };
  severityConsistency: {
    rule: string;
    action: string;
  };
  digest: {
    algorithm: string;
    secretRef: string;
    input: string;
    purpose: string;
  };
  onViolation: {
    decision: string;
    httpStatus: number;
    errorCode: string;
    neverTreatAsNoRisk: boolean;
  };
}

export interface RecomputePolicy {
  enabled: boolean;
  /** 当前实现唯一接受的风险规则版本（H-14） */
  currentRiskRulesetVersion: string;
  acceptedRiskRulesetVersions: string[];
  triggerOn: string[];
  usesCurrentProfileAndRuleset: boolean;
  ttlHours: number;
  /** 禁止用多版本白名单把画像旧版本判定为新鲜（H-14） */
  multiVersionWhitelistForbidden: boolean;
  writeBack: {
    /** 必须包含 version / riskEvaluatedAt / riskDigest（H-15） */
    casFields: string[];
    preserveProfileVersion: boolean;
    preserveUpdatedAt: boolean;
    appendAuditSource: string;
  };
  onCasConflict: {
    action: string;
    failClosedErrorCodes: string[];
    note?: string;
  };
  onUnavailable: {
    decision: string;
    httpStatus: number;
    errorCodes: string[];
    neverTreatAsNoRisk: boolean;
    note?: string;
  };
}

export interface FailClosedRule {
  id: string;
  description: string;
  when: RuleCondition;
  decision: string;
  httpStatus: number;
  errorCode?: string;
  applyProfile?: string;
  applyRiskCodes?: string[];
  applyInjuryFallback?: boolean;
  applyGoalPolicy?: string;
  forceBaseline?: boolean;
  skipLlm?: boolean;
  startupCheck?: boolean;
  persist?: boolean;
  markSuperseded?: boolean;
  normalize?: Record<string, unknown>;
  audit?: string;
  sourceRules?: string[];
  note?: string;
  /** 风险元数据失效时先按当前画像 + 当前规则自动重算（R-PLAN-003 §8.3） */
  recompute?: {
    trigger: string;
    usesCurrentProfileAndRuleset: boolean;
    onFailure: {
      decision: string;
      httpStatus: number;
      errorCodes: string[];
    };
  };
}

export interface ActionLibraryDefinition {
  version: string;
  sourceOfTruth: string;
  llmContraindicationPolicy: Record<string, unknown>;
  whitelist: {
    onlyActive: boolean;
    unknownExerciseId: string;
    checkMinExperience: boolean;
    checkEquipment: boolean;
    checkBodyRegion: boolean;
    maxAlternativesPerExercise: number;
  };
  requiredExerciseFields: string[];
  safetyTagDefinitions: Array<{ id: SafetyTag; group: string; level: string; derivedFrom: string }>;
  exerciseValidationChecks: Array<{ id: string; assert: string; onFail: string }>;
  alternativeRules: {
    minPerExercise: number;
    mustPassSameChecks: boolean;
    mustBeInWhitelist: boolean;
    intensityNotAboveOriginal: boolean;
    preferSamePattern: boolean;
  };
  loadPolicy: Record<string, unknown>;
}

export interface TextValidationRule {
  appliesTo: string[];
  exemptPaths: string[];
  limits: {
    maxExplanations: number;
    minExplanations: number;
    maxNoteChars: number;
    maxTitleChars: number;
  };
  requiredDisclaimer: string;
  requiredPhrases: Array<{ when: string; phrase: string }>;
  forbiddenCategories: Array<{
    id: string;
    description: string;
    patterns: string[];
  }>;
  actions: Record<string, string>;
}

export interface GlobalLimits {
  planWeeks: { allowed: number[]; defaultWhenNull: number; requireNoticeWhenDefault: boolean };
  maxExplanations: number;
  minExplanations: number;
  maxTrainingDaysPerWeek: number;
  maxHighIntensitySessionsPerWeek: number;
  maxConsecutiveHighIntensityDays: number;
  minSameMuscleRecoveryHours: number;
  weeklyVolumeIncreaseMax: number;
  deload: {
    everyNWeeks: number;
    volumeFactorMin: number;
    volumeFactorMax: number;
    intensityNotAbovePreviousPeak: boolean;
  };
  adaptationWeekVolume: { min: number; max: number };
  activeRecoveryMaxRpe: number;
  sessionStructure: {
    warmupMinutes: { min: number; max: number };
    cooldownMinutes: { min: number; max: number };
    warmupPct: { min: number; max: number };
    mainPct: { min: number; max: number };
    cooldownPct: { min: number; max: number };
    trimOrder: string[];
    neverTrim: string[];
  };
  exerciseCountByMinutes: Record<string, [number, number]>;
  prescriptionBounds: {
    sets: { min: number; max: number };
    reps: { min: number; max: number };
    durationSec: { min: number; max: number };
    restSec: { min: number; max: number };
    strengthRepsNovice: { min: number; max: number };
    strengthRepsMain: { min: number; max: number };
  };
  equipmentDefaults: { whenMissing: Equipment[]; note: string };
  percent1RM: { enabled: boolean; appliesToAllRiskLevels: boolean };
}

export interface Ruleset {
  rulesetVersion: string;
  schemaVersion: string;
  status: string;
  generatedAt: string;
  owner: string;
  sourceReview: string;
  sourceContract: string;
  disclaimer: string;
  semantics: {
    evaluationOrder: string[];
    decisionPrecedence: string[];
    restrictionLevelRank: Record<RestrictionLevel, number>;
    restrictionLevelPolicy: string;
    percent1rmPolicy: { mode: string; reason: string; maxPercent1RMFieldRule: string };
    nullSemantics: Record<string, string>;
    hrMaxFormula: { type: string; base: number; minAge: number; maxAge: number; note: string };
    ageFormula: string;
    fieldPathNotation: string;
    mergeOrder: string[];
    conditionOperators: string[];
    goalPolicyRank: Record<GoalPolicy, number>;
  };
  enums: {
    riskCode: string[];
    restrictionLevel: RestrictionLevel[];
    decision: string[];
    goalPolicy: GoalPolicy[];
    riskSeverity: RiskSeverity[];
    experienceLevel: ExperienceLevel[];
    goal: Goal[];
    sex: Sex[];
    forbiddenTag: SafetyTag[];
    contentRestriction: ContentRestriction[];
    bodyRegion: string[];
    equipment: Equipment[];
    exercisePattern: ExercisePattern[];
    explanationCode: ExplanationCode[];
  };
  globalLimits: GlobalLimits;
  experienceRules: ExperienceRule[];
  goalRules: GoalRule[];
  riskCodeRules: RiskCodeRule[];
  vitalsRules: VitalsRule[];
  symptomRules: SymptomRule[];
  injuryAreaPolicy: InjuryAreaPolicy;
  merge: Record<string, unknown>;
  unknownProfiles: {
    unknown_age: UnknownAgeProfile;
    unknown_risk_code: UnknownRiskProfile;
    unknown_sex: UnknownSexProfile;
    missing_s3: MissingS3Profile;
  };
  riskFlagIntegrity: RiskFlagIntegrity;
  recomputePolicy: RecomputePolicy;
  cachePolicy: {
    planCacheKeyParts: string[];
    planCacheTtlHours: number;
    sameInputReuseWindowMinutes: number;
    idempotencyKeyTtlHours: number;
    idempotencyRequiresSameProfileVersion: boolean;
    invalidationTriggers: string[];
    onRulesetVersionMismatch: {
      serveAsActive: boolean;
      markSuperseded: boolean;
      decision: string;
      httpStatus: number;
      errorCode: string;
      note?: string;
    };
    onProfileVersionChangeWithSameIdempotencyKey: {
      decision: string;
      httpStatus: number;
      errorCode: string;
      note?: string;
    };
    stalePlanRead: Record<string, unknown>;
    negativeCache: boolean;
    cacheSensitivePayload: boolean;
  };
  failClosed: FailClosedRule[];
  actionLibrary: ActionLibraryDefinition;
  textValidation: TextValidationRule;
  promptOutbound: {
    allowedSections: string[];
    forbiddenPaths: string[];
    detectors: Array<{ id: string; pattern: string }>;
    valueLeakCheck: { enabled: boolean; rule: string };
    action: Record<string, unknown>;
    audit: Record<string, unknown>;
  };
  cycleValidation: Array<{ id: string; assert: string; onFail: string }>;
  explanations: Array<{ code: ExplanationCode; source: ExplanationSource; text: string }>;
  errorCodes: Array<{ code: string; httpStatus: number; retryable: boolean; note?: string }>;
  audit: {
    requiredFields: string[];
    forbiddenValues: string[];
    inputDigest: { algorithm: string; secretRef: string; notReversible: boolean };
    retentionDays: number;
    logLevels: Record<string, string>;
  };
  openItems: Array<{ id: string; item: string; ref: string; blockingGate3: boolean }>;
}
