import { createEmptyBodyMetrics, createEmptyHealth } from '../../profile/domain/profile.types';
import { evaluateConstraints } from './constraint.engine';
import { RulesetService } from '../rules/ruleset.service';
import { buildProfile, buildRiskFlag } from '../../../../test/support/profile-fixture';

const ruleset = new RulesetService().load();

describe('evaluateConstraints（rules-v1 安全硬约束）', () => {
  it('一般健康新手：经验规则生效，缺失健康数据标注有限信息', () => {
    const constraints = evaluateConstraints(
      buildProfile({ goal: 'general_fitness', experienceLevel: 'beginner' }),
      ruleset,
    );

    expect(constraints.maxRpe).toBe(7);
    expect(constraints.maxHrPct).toBe(75);
    expect(constraints.targetTrainingDays).toBe(3);
    expect(constraints.targetSessionMinutes).toBe(45);
    expect(constraints.planWeeks).toBe(8);
    expect(constraints.restrictionLevel).toBe('caution');
    expect(constraints.limitedInfo).toBe(true);
    expect(constraints.contentRestrictions).toContain('limited_info_banner');
  });

  it('心血管症状：RPE≤4、HR≤60、强制医疗许可、禁 HIIT/冲刺/最大重量/憋气', () => {
    const constraints = evaluateConstraints(
      buildProfile({
        experienceLevel: 'intermediate',
        schedule: { sessionsPerWeek: 6, sessionMinutes: 90 },
        health: { ...createEmptyHealth(), cardiovascularSymptoms: ['chest_pain', 'syncope'] },
        riskFlags: [buildRiskFlag('RISK_CARDIOVASCULAR_HISTORY')],
      }),
      ruleset,
    );

    expect(constraints.maxRpe).toBe(4);
    expect(constraints.maxHrPct).toBe(60);
    expect(constraints.restrictionLevel).toBe('medical_clearance_required');
    expect(constraints.requiresMedicalClearance).toBe(true);
    expect(constraints.forbiddenTags).toEqual(
      expect.arrayContaining(['hiit', 'sprint', 'max_load', 'valsalva', 'percent_1rm']),
    );
    expect(constraints.targetTrainingDays).toBe(4);
    expect(constraints.targetSessionMinutes).toBe(45);
    expect(constraints.riskCodes).toContain('RISK_CARDIOVASCULAR_HISTORY');
    expect(constraints.explanations.map((item) => item.code)).toContain('RISK_CARDIO_LIMIT');
  });

  it('多风险取最严格一档：心血管 + 孕期 → RPE≤4 且禁仰卧/间歇', () => {
    const constraints = evaluateConstraints(
      buildProfile({
        experienceLevel: 'advanced',
        health: {
          ...createEmptyHealth(),
          cardiovascularSymptoms: ['chest_pain'],
          reproductive: { pregnancyStatus: 'pregnant' },
        },
        riskFlags: [
          buildRiskFlag('RISK_CARDIOVASCULAR_HISTORY'),
          buildRiskFlag('RISK_PREGNANCY_OR_POSTPARTUM'),
        ],
      }),
      ruleset,
    );

    expect(constraints.maxRpe).toBe(4);
    expect(constraints.maxHrPct).toBe(60);
    expect(constraints.restrictionLevel).toBe('medical_clearance_required');
    expect(constraints.forbiddenTags).toEqual(expect.arrayContaining(['supine', 'hiit', 'jump']));
    expect(constraints.contentRestrictions).toEqual(
      expect.arrayContaining(['no_interval', 'breathing_mobility_only']),
    );
  });

  it('未成年有监护人同意：RPE≤6、禁 1RM/HIIT；无同意则 409', () => {
    const underage = buildProfile({
      demographics: { birthYear: new Date().getFullYear() - 16, sex: 'male' },
      consent: {
        dataProcessingVersion: 'v1',
        sensitiveProcessingVersion: null,
        guardianConsentVersion: 'v1',
        updatedAt: new Date().toISOString(),
      },
      riskFlags: [buildRiskFlag('RISK_UNDERAGE', { requiresMedicalClearance: false })],
    });

    const constraints = evaluateConstraints(underage, ruleset);
    expect(constraints.maxRpe).toBe(6);
    expect(constraints.maxHrPct).toBe(70);
    expect(constraints.forbiddenTags).toEqual(
      expect.arrayContaining(['one_rm_test', 'hiit', 'max_load']),
    );

    expect(() =>
      evaluateConstraints(
        buildProfile({
          demographics: { birthYear: new Date().getFullYear() - 16, sex: 'male' },
        }),
        ruleset,
      ),
    ).toThrow(expect.objectContaining({ code: 'GUARDIAN_CONSENT_REQUIRED' }));
  });

  it('年龄 <12 或 >80 拒绝生成（AGE_NOT_SUPPORTED）', () => {
    expect(() =>
      evaluateConstraints(
        buildProfile({
          demographics: { birthYear: new Date().getFullYear() - 11, sex: 'male' },
          consent: {
            dataProcessingVersion: 'v1',
            sensitiveProcessingVersion: 'v1',
            guardianConsentVersion: 'v1',
            updatedAt: new Date().toISOString(),
          },
        }),
        ruleset,
      ),
    ).toThrow(expect.objectContaining({ code: 'AGE_NOT_SUPPORTED' }));

    expect(() =>
      evaluateConstraints(
        buildProfile({
          demographics: { birthYear: new Date().getFullYear() - 81, sex: 'male' },
          consent: {
            dataProcessingVersion: 'v1',
            sensitiveProcessingVersion: null,
            guardianConsentVersion: 'v1',
            updatedAt: new Date().toISOString(),
          },
        }),
        ruleset,
      ),
    ).toThrow(expect.objectContaining({ code: 'AGE_NOT_SUPPORTED' }));
  });

  it('（防御性最终门禁）风险元数据缺失/过期/早于更新时间一律 fail-closed（RISK_EVALUATION_MISSING）', () => {
    // P0-01：正常体征 + riskFlags 为空是合法评估结果，元数据完整时应正常求解
    const normalVitals = buildProfile({
      health: {
        ...createEmptyHealth(),
        vitals: { systolicBp: 118, diastolicBp: 76, fastingGlucoseMmol: null },
      },
      riskFlags: [],
    });
    expect(() => evaluateConstraints(normalVitals, ruleset)).not.toThrow();

    const missingVersion = buildProfile({ riskRulesetVersion: null });
    expect(() => evaluateConstraints(missingVersion, ruleset)).toThrow(
      expect.objectContaining({ code: 'RISK_EVALUATION_MISSING' }),
    );

    const missingDigest = buildProfile({ riskDigest: null });
    expect(() => evaluateConstraints(missingDigest, ruleset)).toThrow(
      expect.objectContaining({ code: 'RISK_EVALUATION_MISSING' }),
    );

    const stale = buildProfile({
      riskEvaluatedAt: new Date(Date.now() - 25 * 3_600_000).toISOString(),
      updatedAt: new Date(Date.now() - 26 * 3_600_000).toISOString(),
    });
    expect(() => evaluateConstraints(stale, ruleset)).toThrow(
      expect.objectContaining({ code: 'RISK_EVALUATION_MISSING' }),
    );

    const beforeUpdate = buildProfile({
      riskEvaluatedAt: new Date(Date.now() - 3_600_000).toISOString(),
      updatedAt: new Date().toISOString(),
    });
    expect(() => evaluateConstraints(beforeUpdate, ruleset)).toThrow(
      expect.objectContaining({ code: 'RISK_EVALUATION_MISSING' }),
    );
  });

  it('近 90 天风险历史：清空当前标记仍按历史最严等级阻断医疗许可', () => {
    const cleared = buildProfile({
      riskFlags: [],
      riskHistory: [
        {
          id: '11111111-1111-4111-8111-111111111112',
          riskRulesetVersion: 'risk-rules-v1',
          riskEvaluatedAt: new Date().toISOString(),
          riskDigest: 'a'.repeat(64),
          maxSeverity: 'high',
          requiresMedicalClearance: true,
          riskCodes: ['RISK_CARDIOVASCULAR_HISTORY'],
          source: 'profile_created',
          triggerReason: 'PROFILE_CREATED',
          triggerSource: 'profile_create',
          previousRiskCodes: [],
          previousMaxSeverity: 'none',
          previousRiskDigest: null,
          actor: '11111111-1111-4111-8111-111111111111',
          requestId: null,
          createdAt: new Date().toISOString(),
        },
      ],
    });

    const constraints = evaluateConstraints(cleared, ruleset);
    expect(constraints.restrictionLevel).toBe('medical_clearance_required');
    expect(constraints.maxRpe).toBeLessThanOrEqual(4);
    expect(constraints.riskCodes).toContain('RISK_CARDIOVASCULAR_HISTORY');
  });

  it('医生限制运动：直接 409 RISK_BLOCKED，不生成计划', () => {
    expect(() =>
      evaluateConstraints(
        buildProfile({
          health: {
            ...createEmptyHealth(),
            doctorRestriction: { restricted: true, note: '医生要求暂缓训练' },
          },
          riskFlags: [buildRiskFlag('RISK_MEDICAL_RESTRICTION')],
          consent: {
            dataProcessingVersion: 'v1',
            sensitiveProcessingVersion: 'v1',
            guardianConsentVersion: null,
            updatedAt: new Date().toISOString(),
          },
        }),
        ruleset,
      ),
    ).toThrow(expect.objectContaining({ code: 'RISK_BLOCKED' }));
  });

  it('未知风险码/上游规则版本漂移：按最保守画像并强制基线', () => {
    const unknownCode = evaluateConstraints(
      buildProfile({
        riskFlags: [buildRiskFlag('RISK_FUTURE_UNKNOWN' as never)],
      }),
      ruleset,
    );
    expect(unknownCode.maxRpe).toBe(4);
    expect(unknownCode.maxHrPct).toBe(60);
    expect(unknownCode.restrictionLevel).toBe('medical_clearance_required');
    expect(unknownCode.targetTrainingDays).toBe(3);
    expect(unknownCode.targetSessionMinutes).toBe(30);
    expect(unknownCode.forceBaseline).toBe(true);

    const drift = evaluateConstraints(
      buildProfile({ riskRulesetVersion: 'risk-rules-v0' }),
      ruleset,
    );
    expect(drift.maxRpe).toBe(4);
    expect(drift.forceBaseline).toBe(true);
  });

  it('高风险频次低经验：训练日下调到 3，容量因子 0.8', () => {
    const constraints = evaluateConstraints(
      buildProfile({
        experienceLevel: 'none',
        schedule: { sessionsPerWeek: 6, sessionMinutes: 60 },
        riskFlags: [buildRiskFlag('RISK_HIGH_FREQUENCY_LOW_EXPERIENCE')],
      }),
      ruleset,
    );

    expect(constraints.targetTrainingDays).toBe(3);
    expect(constraints.volumeFactor).toBe(0.8);
    expect(constraints.maxRpe).toBe(6);
    expect(constraints.explanations.map((item) => item.code)).toContain('RISK_FREQUENCY_REDUCED');
  });

  it('体征异常：血压 ≥140/90 限强度并提示监测', () => {
    const constraints = evaluateConstraints(
      buildProfile({
        health: {
          ...createEmptyHealth(),
          vitals: { systolicBp: 145, diastolicBp: 95, fastingGlucoseMmol: null },
        },
        riskFlags: [buildRiskFlag('RISK_EXTREME_BMI', { requiresMedicalClearance: false })],
      }),
      ruleset,
    );

    expect(constraints.maxRpe).toBe(5);
    expect(constraints.maxHrPct).toBe(60);
    expect(constraints.forbiddenTags).toEqual(expect.arrayContaining(['hiit', 'valsalva']));
    expect(constraints.explanations.map((item) => item.code)).toContain('VITALS_MONITOR_BP');
  });

  it('静息心率异常：按 RPE 为主并提示咨询（rules-v1 路径映射到 body）', () => {
    const constraints = evaluateConstraints(
      buildProfile({
        body: { ...createEmptyBodyMetrics(), heightCm: 170, weightKg: 65, restingHeartRate: 160 },
        riskFlags: [buildRiskFlag('RISK_EXTREME_BMI', { requiresMedicalClearance: false })],
      }),
      ruleset,
    );

    expect(constraints.contentRestrictions).toContain('doctor_consult');
    expect(constraints.explanations.map((item) => item.code)).toContain('VITALS_HR_REFERENCE_ONLY');
  });

  it('膝伤：禁深蹲模式与跳跃/冲击，禁止模式进入约束', () => {
    const constraints = evaluateConstraints(
      buildProfile({
        health: {
          ...createEmptyHealth(),
          injuries: [
            { area: 'knee', code: 'meniscus_tear', status: 'recovering', sinceYear: 2025 },
          ],
        },
        riskFlags: [buildRiskFlag('RISK_MUSCULOSKELETAL_INJURY')],
        consent: {
          dataProcessingVersion: 'v1',
          sensitiveProcessingVersion: 'v1',
          guardianConsentVersion: null,
          updatedAt: new Date().toISOString(),
        },
      }),
      ruleset,
    );

    expect(constraints.forbiddenTags).toEqual(
      expect.arrayContaining(['jump', 'impact_run', 'deep_knee_flexion', 'unstable_support']),
    );
    expect(constraints.injuryAreas[0]).toMatchObject({
      area: 'knee',
      forbiddenPatterns: expect.arrayContaining(['squat']),
    });
    expect(constraints.contentRestrictions).toContain('stop_if_pain');
  });

  it('无法映射的伤病部位拒绝生成（RISK_BLOCKED）', () => {
    expect(() =>
      evaluateConstraints(
        buildProfile({
          health: {
            ...createEmptyHealth(),
            injuries: [{ area: 'other', code: 'unknown', status: 'active', sinceYear: 2025 }],
          },
          riskFlags: [buildRiskFlag('RISK_MUSCULOSKELETAL_INJURY')],
          consent: {
            dataProcessingVersion: 'v1',
            sensitiveProcessingVersion: 'v1',
            guardianConsentVersion: null,
            updatedAt: new Date().toISOString(),
          },
        }),
        ruleset,
      ),
    ).toThrow(expect.objectContaining({ code: 'RISK_BLOCKED' }));
  });

  it('S4 特殊类别：强制基线、RPE≤4、30 分钟、3 次/周', () => {
    const constraints = evaluateConstraints(
      buildProfile({
        specialCategories: {
          hasDisability: null,
          disabilityNote: null,
          infectiousDiseaseCodes: [],
          mentalHealthCodes: ['anxiety'],
          geneticTestingDone: null,
        },
        riskFlags: [buildRiskFlag('RISK_SPECIAL_CATEGORY_PRESENT')],
        consent: {
          dataProcessingVersion: 'v1',
          sensitiveProcessingVersion: 'v1',
          guardianConsentVersion: null,
          updatedAt: new Date().toISOString(),
        },
      }),
      ruleset,
    );

    expect(constraints.maxRpe).toBe(4);
    expect(constraints.maxHrPct).toBe(60);
    expect(constraints.targetTrainingDays).toBe(3);
    expect(constraints.targetSessionMinutes).toBe(30);
    expect(constraints.forceBaseline).toBe(true);
    expect(constraints.restrictionLevel).toBe('medical_clearance_required');
  });

  it('康复目标：低强度模板 + 医疗许可，不因目标提高强度', () => {
    const constraints = evaluateConstraints(
      buildProfile({ goal: 'rehabilitation', experienceLevel: 'advanced' }),
      ruleset,
    );

    expect(constraints.maxRpe).toBe(5);
    expect(constraints.maxHrPct).toBe(70);
    expect(constraints.restrictionLevel).toBe('medical_clearance_required');
    expect(constraints.forbiddenTags).toEqual(
      expect.arrayContaining(['hiit', 'max_load', 'one_rm_test']),
    );
    expect(constraints.goalPolicy).toBe('rehab_template');
  });

  it('男性画像含孕产数据：忽略并审计，不产生孕产限制', () => {
    const constraints = evaluateConstraints(
      buildProfile({
        demographics: { birthYear: 1990, sex: 'male' },
        health: { ...createEmptyHealth(), reproductive: { pregnancyStatus: 'pregnant' } },
        riskFlags: [buildRiskFlag('RISK_PREGNANCY_OR_POSTPARTUM')],
        consent: {
          dataProcessingVersion: 'v1',
          sensitiveProcessingVersion: 'v1',
          guardianConsentVersion: null,
          updatedAt: new Date().toISOString(),
        },
      }),
      ruleset,
    );

    expect(constraints.maxRpe).toBe(7);
    expect(constraints.forbiddenTags).not.toContain('supine');
    expect(constraints.riskCodes).not.toContain('RISK_PREGNANCY_OR_POSTPARTUM');
  });

  it('年龄缺失：保守模板（RPE≤5），不默认成人无风险', () => {
    const constraints = evaluateConstraints(
      buildProfile({
        demographics: { birthYear: null, sex: 'female' },
        riskFlags: [],
      }),
      ruleset,
    );

    expect(constraints.maxRpe).toBe(5);
    expect(constraints.maxHrPct).toBe(60);
    expect(constraints.explanations.map((item) => item.code)).toContain('AGE_UNKNOWN_CONSERVATIVE');
  });

  it('画像非 active：409 PROFILE_INACTIVE', () => {
    expect(() => evaluateConstraints(buildProfile({ status: 'archived' }), ruleset)).toThrow(
      expect.objectContaining({ code: 'PROFILE_INACTIVE' }),
    );
  });
});
