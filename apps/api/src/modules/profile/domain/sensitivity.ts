import type { HealthProfile, SpecialCategories } from './profile.types';

/**
 * 敏感数据判定（S3/S4）。
 * 集中在一处，供「同意校验」「响应掩码」「风险标记」共同使用，避免三处判定不一致。
 */

export function hasSpecialCategoryData(special: SpecialCategories): boolean {
  return (
    special?.hasDisability === true ||
    special?.geneticTestingDone === true ||
    (special?.infectiousDiseaseCodes?.length ?? 0) > 0 ||
    (special?.mentalHealthCodes?.length ?? 0) > 0 ||
    (special?.disabilityNote !== null &&
      special?.disabilityNote !== undefined &&
      special.disabilityNote.trim().length > 0)
  );
}

export function hasSensitiveHealthData(health: HealthProfile): boolean {
  return (
    (health.conditions?.length ?? 0) > 0 ||
    (health.medications?.length ?? 0) > 0 ||
    (health.injuries?.length ?? 0) > 0 ||
    health.vitals?.systolicBp != null ||
    health.vitals?.diastolicBp != null ||
    health.vitals?.fastingGlucoseMmol != null ||
    health.reproductive?.pregnancyStatus != null ||
    health.eatingBehavior?.selfReportedDisorder != null ||
    (health.cardiovascularSymptoms?.length ?? 0) > 0 ||
    health.doctorRestriction?.restricted != null ||
    health.surgeryRecencyWeeks != null
  );
}

export function hasAnySensitiveData(input: {
  health: HealthProfile;
  specialCategories: SpecialCategories;
}): boolean {
  return hasSensitiveHealthData(input.health) || hasSpecialCategoryData(input.specialCategories);
}
