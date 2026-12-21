import { presentProfile } from './profile.presenter';
import {
  createEmptyBodyMetrics,
  createEmptyDemographics,
  createEmptyHealth,
  createEmptySpecialCategories,
} from './profile.types';
import type { Profile } from './profile.types';

function buildProfile(overrides: Partial<Profile> = {}): Profile {
  return {
    id: '11111111-1111-4111-8111-111111111111',
    userId: '22222222-2222-4222-8222-222222222222',
    status: 'active',
    goal: 'fat_loss',
    goalCycleWeeks: 12,
    experienceLevel: 'beginner',
    schedule: { sessionsPerWeek: 3, sessionMinutes: 45 },
    body: { ...createEmptyBodyMetrics(), heightCm: 170, weightKg: 65 },
    demographics: { ...createEmptyDemographics(), birthYear: 1994, sex: 'female' },
    health: {
      ...createEmptyHealth(),
      conditions: [{ code: 'hypertension', status: 'active', sinceYear: 2020, note: '示例备注' }],
      medications: [{ name: '示例药物', note: null }],
      vitals: { systolicBp: 128, diastolicBp: 82, fastingGlucoseMmol: null },
      cardiovascularSymptoms: ['chest_pain'],
      doctorRestriction: { restricted: true, note: '医生要求 6 周内避免负重' },
      surgeryRecencyWeeks: 3,
    },
    specialCategories: { ...createEmptySpecialCategories(), mentalHealthCodes: ['anxiety'] },
    consent: {
      dataProcessingVersion: 'v1',
      sensitiveProcessingVersion: 'v1',
      guardianConsentVersion: null,
      updatedAt: '2026-12-18T00:00:00.000Z',
    },
    riskFlags: [],
    riskHistory: [],
    riskRulesetVersion: 'risk-rules-v1',
    riskEvaluatedAt: '2026-12-18T00:00:00.000Z',
    riskDigest: null,
    version: 2,
    createdAt: '2026-12-18T00:00:00.000Z',
    updatedAt: '2026-12-18T00:00:00.000Z',
    ...overrides,
  };
}

describe('presentProfile', () => {
  it('默认掩码 S3：只给 present/count，不含明文', () => {
    const view = presentProfile(buildProfile(), false);

    expect(view.health).toEqual({
      conditions: { present: true, count: 1 },
      medications: { present: true, count: 1 },
      injuries: { present: false, count: 0 },
      vitals: { present: true },
      reproductive: { present: false },
      eatingBehavior: { present: false },
      cardiovascularSymptoms: { present: true, count: 1 },
      doctorRestriction: { present: true },
      surgeryRecencyWeeks: { present: true },
    });
    expect(JSON.stringify(view)).not.toContain('hypertension');
    expect(JSON.stringify(view)).not.toContain('chest_pain');
    expect(JSON.stringify(view)).not.toContain('医生要求');
    expect(JSON.stringify(view)).not.toContain('示例备注');
    expect(JSON.stringify(view)).not.toContain('示例药物');
  });

  it('S4 特殊类别永远只返回 present，即使请求明文', () => {
    const masked = presentProfile(buildProfile(), false);
    const revealed = presentProfile(buildProfile(), true);

    expect(masked.specialCategories).toEqual({ present: true });
    expect(revealed.specialCategories).toEqual({ present: true });
    expect(JSON.stringify(revealed)).not.toContain('anxiety');
  });

  it('includeSensitive 时返回 S3 明文', () => {
    const view = presentProfile(buildProfile(), true);

    expect(view.health).toEqual({
      conditions: [{ code: 'hypertension', status: 'active', sinceYear: 2020, note: '示例备注' }],
      medications: [{ name: '示例药物', note: null }],
      injuries: [],
      vitals: { systolicBp: 128, diastolicBp: 82, fastingGlucoseMmol: null },
      reproductive: { pregnancyStatus: null },
      eatingBehavior: { selfReportedDisorder: null },
      cardiovascularSymptoms: ['chest_pain'],
      doctorRestriction: { restricted: true, note: '医生要求 6 周内避免负重' },
      surgeryRecencyWeeks: 3,
    });
  });

  it('响应固定附非医疗诊断提示与版本号', () => {
    const view = presentProfile(buildProfile(), false);

    expect(view.disclaimer).toBe('本画像仅用于训练计划生成与安全提示，不构成医疗诊断或治疗建议。');
    expect(view.version).toBe(2);
    expect(view.body.heightCm).toBe(170);
    expect(view.goalCycleWeeks).toBe(12);
  });
});
