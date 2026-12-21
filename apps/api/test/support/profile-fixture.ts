import {
  createEmptyBodyMetrics,
  createEmptyDemographics,
  createEmptyHealth,
  createEmptySpecialCategories,
} from '../../src/modules/profile/domain/profile.types';
import type { Profile, RiskFlag } from '../../src/modules/profile/domain/profile.types';

/** 约束求解单测画像：默认一般健康、风险已评估、成人 */
export function buildProfile(overrides: Partial<Profile> = {}): Profile {
  const now = new Date();
  return {
    id: '11111111-1111-4111-8111-111111111111',
    userId: '22222222-2222-4222-8222-222222222222',
    status: 'active',
    goal: 'general_fitness',
    goalCycleWeeks: 8,
    experienceLevel: 'beginner',
    schedule: { sessionsPerWeek: 3, sessionMinutes: 45 },
    body: { ...createEmptyBodyMetrics(), heightCm: 170, weightKg: 65 },
    demographics: { ...createEmptyDemographics(), birthYear: 1994, sex: 'female' },
    health: createEmptyHealth(),
    specialCategories: createEmptySpecialCategories(),
    consent: {
      dataProcessingVersion: 'v1',
      sensitiveProcessingVersion: 'v1',
      guardianConsentVersion: null,
      updatedAt: now.toISOString(),
    },
    riskFlags: [],
    riskHistory: [],
    riskRulesetVersion: 'risk-rules-v1',
    riskEvaluatedAt: now.toISOString(),
    riskDigest: 'a'.repeat(64),
    version: 1,
    createdAt: now.toISOString(),
    updatedAt: now.toISOString(),
    ...overrides,
  };
}

export function buildRiskFlag(code: RiskFlag['code'], overrides: Partial<RiskFlag> = {}): RiskFlag {
  return {
    code,
    severity: 'high',
    message: '规则提示',
    requiresMedicalClearance: true,
    requiresGuardianConsent: false,
    sourceFields: ['health'],
    ...overrides,
  };
}
