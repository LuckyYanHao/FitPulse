import type { Condition, Injury, Medication, Profile, RiskFlag } from './profile.types';
import { PROFILE_DISCLAIMER } from './profile.types';
import { hasSpecialCategoryData } from './sensitivity';

/** S3 掩码视图：只暴露「是否填写 / 条数」，不含明文 */
export interface SensitiveCountView {
  present: boolean;
  count: number;
}

export interface SensitivityPresenceView {
  present: boolean;
}

export type HealthMaskedView = {
  conditions: SensitiveCountView;
  medications: SensitiveCountView;
  injuries: SensitiveCountView;
  vitals: SensitivityPresenceView;
  reproductive: SensitivityPresenceView;
  eatingBehavior: SensitivityPresenceView;
  cardiovascularSymptoms: SensitiveCountView;
  doctorRestriction: SensitivityPresenceView;
  surgeryRecencyWeeks: SensitivityPresenceView;
};

export type HealthRevealedView = {
  conditions: Condition[];
  medications: Medication[];
  injuries: Injury[];
  vitals: {
    systolicBp: number | null;
    diastolicBp: number | null;
    fastingGlucoseMmol: number | null;
  };
  reproductive: { pregnancyStatus: string | null };
  eatingBehavior: { selfReportedDisorder: boolean | null };
  cardiovascularSymptoms: string[];
  doctorRestriction: { restricted: boolean | null; note: string | null };
  surgeryRecencyWeeks: number | null;
};

/** 对外响应：S4 只给 present，永不返回明文 */
export interface ProfileView {
  id: string;
  userId: string;
  status: Profile['status'];
  goal: Profile['goal'];
  goalCycleWeeks: Profile['goalCycleWeeks'];
  experienceLevel: Profile['experienceLevel'];
  schedule: Profile['schedule'];
  body: Profile['body'];
  demographics: Profile['demographics'];
  health: HealthMaskedView | HealthRevealedView;
  specialCategories: SensitivityPresenceView;
  riskFlags: RiskFlag[];
  /** 风险规则集版本与评估时间：计划侧据此判断风险标记是否可消费 */
  riskRulesetVersion: string | null;
  riskEvaluatedAt: string | null;
  riskDigest: string | null;
  consent: Profile['consent'];
  version: number;
  createdAt: string;
  updatedAt: string;
  disclaimer: string;
}

export function presentProfile(profile: Profile, includeSensitive: boolean): ProfileView {
  return {
    id: profile.id,
    userId: profile.userId,
    status: profile.status,
    goal: profile.goal,
    goalCycleWeeks: profile.goalCycleWeeks,
    experienceLevel: profile.experienceLevel,
    schedule: profile.schedule,
    body: profile.body,
    demographics: profile.demographics,
    health: includeSensitive ? revealHealth(profile) : maskHealth(profile),
    specialCategories: { present: hasSpecialCategoryData(profile.specialCategories) },
    riskFlags: profile.riskFlags,
    riskRulesetVersion: profile.riskRulesetVersion,
    riskEvaluatedAt: profile.riskEvaluatedAt,
    riskDigest: profile.riskDigest,
    consent: profile.consent,
    version: profile.version,
    createdAt: profile.createdAt,
    updatedAt: profile.updatedAt,
    disclaimer: PROFILE_DISCLAIMER,
  };
}

function maskHealth(profile: Profile): HealthMaskedView {
  const { health } = profile;
  return {
    conditions: { present: health.conditions.length > 0, count: health.conditions.length },
    medications: { present: health.medications.length > 0, count: health.medications.length },
    injuries: { present: health.injuries.length > 0, count: health.injuries.length },
    vitals: { present: hasVitals(profile) },
    reproductive: { present: health.reproductive.pregnancyStatus !== null },
    eatingBehavior: { present: health.eatingBehavior.selfReportedDisorder !== null },
    cardiovascularSymptoms: {
      present: health.cardiovascularSymptoms.length > 0,
      count: health.cardiovascularSymptoms.length,
    },
    doctorRestriction: { present: health.doctorRestriction.restricted !== null },
    surgeryRecencyWeeks: { present: health.surgeryRecencyWeeks !== null },
  };
}

function revealHealth(profile: Profile): HealthRevealedView {
  const { health } = profile;
  return {
    conditions: health.conditions,
    medications: health.medications,
    injuries: health.injuries,
    vitals: {
      systolicBp: health.vitals.systolicBp,
      diastolicBp: health.vitals.diastolicBp,
      fastingGlucoseMmol: health.vitals.fastingGlucoseMmol,
    },
    reproductive: { pregnancyStatus: health.reproductive.pregnancyStatus },
    eatingBehavior: { selfReportedDisorder: health.eatingBehavior.selfReportedDisorder },
    cardiovascularSymptoms: health.cardiovascularSymptoms,
    doctorRestriction: {
      restricted: health.doctorRestriction.restricted,
      note: health.doctorRestriction.note,
    },
    surgeryRecencyWeeks: health.surgeryRecencyWeeks,
  };
}

function hasVitals(profile: Profile): boolean {
  const { vitals } = profile.health;
  return (
    vitals.systolicBp !== null || vitals.diastolicBp !== null || vitals.fastingGlucoseMmol !== null
  );
}
