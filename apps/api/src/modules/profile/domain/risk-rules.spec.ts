import { evaluateRiskFlags } from './risk-rules';
import { createEmptyHealth, createEmptySpecialCategories } from './profile.types';
import type { HealthProfile, SpecialCategories } from './profile.types';

function baseInput() {
  return {
    birthYear: 1990,
    heightCm: 172,
    weightKg: 70,
    experienceLevel: 'beginner' as const,
    sessionsPerWeek: 3,
    health: createEmptyHealth(),
    specialCategories: createEmptySpecialCategories(),
    currentYear: 2026,
  };
}

function withHealth(patch: Partial<HealthProfile>) {
  return { ...baseInput(), health: { ...createEmptyHealth(), ...patch } };
}

function withSpecial(patch: Partial<SpecialCategories>) {
  return { ...baseInput(), specialCategories: { ...createEmptySpecialCategories(), ...patch } };
}

function codes(flags: ReturnType<typeof evaluateRiskFlags>): string[] {
  return flags.map((flag) => flag.code);
}

describe('evaluateRiskFlags', () => {
  it('无健康风险数据时不产生任何标记', () => {
    expect(evaluateRiskFlags(baseInput())).toEqual([]);
  });

  it('心血管相关病史标记为 high 且需要医疗许可', () => {
    const flags = evaluateRiskFlags(
      withHealth({
        conditions: [{ code: 'hypertension', status: 'active', sinceYear: 2020, note: null }],
      }),
    );

    expect(flags).toHaveLength(1);
    expect(flags[0]).toMatchObject({
      code: 'RISK_CARDIOVASCULAR_HISTORY',
      severity: 'high',
      requiresMedicalClearance: true,
      requiresGuardianConsent: false,
      sourceFields: ['health.conditions'],
    });
  });

  it('PRD F-HEALTH-03：命中任一心血管症状即触发 RISK_CARDIOVASCULAR_HISTORY', () => {
    for (const symptom of [
      'chest_pain',
      'chest_tightness',
      'palpitations',
      'syncope',
      'exertional_dyspnea',
    ] as const) {
      const flags = evaluateRiskFlags(withHealth({ cardiovascularSymptoms: [symptom] }));

      expect(flags).toHaveLength(1);
      expect(flags[0]).toMatchObject({
        code: 'RISK_CARDIOVASCULAR_HISTORY',
        severity: 'high',
        requiresMedicalClearance: true,
        sourceFields: ['health.cardiovascularSymptoms'],
      });
    }
  });

  it('症状与心血管病史并存时只产生一个风险标记，并记录两个来源字段', () => {
    const flags = evaluateRiskFlags(
      withHealth({
        conditions: [{ code: 'hypertension', status: 'active', sinceYear: 2020, note: null }],
        cardiovascularSymptoms: ['palpitations'],
      }),
    );

    expect(flags).toHaveLength(1);
    expect(flags[0]?.code).toBe('RISK_CARDIOVASCULAR_HISTORY');
    expect(flags[0]?.sourceFields).toEqual(['health.cardiovascularSymptoms', 'health.conditions']);
  });

  it('症状数组为空（以上皆无）时不触发风险标记', () => {
    expect(evaluateRiskFlags(withHealth({ cardiovascularSymptoms: [] }))).toEqual([]);
  });

  it('PRD F-HEALTH-08：医生明确限制运动触发 RISK_MEDICAL_RESTRICTION（high）', () => {
    const flags = evaluateRiskFlags(
      withHealth({ doctorRestriction: { restricted: true, note: '医生要求暂缓剧烈运动' } }),
    );

    expect(flags).toHaveLength(1);
    expect(flags[0]).toMatchObject({
      code: 'RISK_MEDICAL_RESTRICTION',
      severity: 'high',
      requiresMedicalClearance: true,
      requiresGuardianConsent: false,
      sourceFields: ['health.doctorRestriction.restricted'],
    });
    expect(flags[0]?.message).not.toMatch(/确诊|患有|诊断为/);

    expect(
      evaluateRiskFlags(withHealth({ doctorRestriction: { restricted: false, note: null } })),
    ).toEqual([]);
    expect(
      evaluateRiskFlags(withHealth({ doctorRestriction: { restricted: null, note: null } })),
    ).toEqual([]);
  });

  it('术后周数：<6 周高危，≥6 周 caution，未填写不触发', () => {
    const recent = evaluateRiskFlags(withHealth({ surgeryRecencyWeeks: 3 }));
    expect(recent).toEqual([
      expect.objectContaining({
        code: 'RISK_POST_SURGERY',
        severity: 'high',
        requiresMedicalClearance: true,
        sourceFields: ['health.surgeryRecencyWeeks'],
      }),
    ]);

    const boundary = evaluateRiskFlags(withHealth({ surgeryRecencyWeeks: 6 }));
    expect(boundary).toEqual([
      expect.objectContaining({ code: 'RISK_POST_SURGERY', severity: 'caution' }),
    ]);

    const older = evaluateRiskFlags(withHealth({ surgeryRecencyWeeks: 10 }));
    expect(older[0]?.severity).toBe('caution');

    expect(evaluateRiskFlags(withHealth({ surgeryRecencyWeeks: null }))).toEqual([]);
  });

  it('术后周数与手术史并存时只产生 1 条标记，并记录两个来源字段', () => {
    const flags = evaluateRiskFlags(
      withHealth({
        conditions: [{ code: 'post_surgery', status: 'active', sinceYear: 2026, note: null }],
        surgeryRecencyWeeks: 2,
      }),
    );

    expect(flags).toHaveLength(1);
    expect(flags[0]).toMatchObject({
      code: 'RISK_POST_SURGERY',
      severity: 'high',
      sourceFields: ['health.surgeryRecencyWeeks', 'health.conditions'],
    });
  });

  it('代谢与呼吸系统病史分别标记', () => {
    const flags = evaluateRiskFlags(
      withHealth({
        conditions: [
          { code: 'diabetes_type2', status: 'active', sinceYear: null, note: null },
          { code: 'asthma', status: 'history', sinceYear: null, note: null },
        ],
      }),
    );

    expect(codes(flags)).toEqual(['RISK_METABOLIC_CONDITION', 'RISK_RESPIRATORY_CONDITION']);
  });

  it('未愈伤病与术后恢复期分别标记，已愈伤病不标记', () => {
    const healed = evaluateRiskFlags(
      withHealth({
        injuries: [{ area: 'knee', code: 'meniscus_tear', status: 'resolved', sinceYear: null }],
      }),
    );
    expect(healed).toEqual([]);

    const active = evaluateRiskFlags(
      withHealth({
        conditions: [{ code: 'post_surgery', status: 'active', sinceYear: null, note: null }],
        injuries: [
          { area: 'shoulder', code: 'rotator_cuff_tear', status: 'recovering', sinceYear: null },
        ],
      }),
    );
    expect(codes(active)).toEqual(['RISK_MUSCULOSKELETAL_INJURY', 'RISK_POST_SURGERY']);
  });

  it('孕期标记为 high，需要医疗许可', () => {
    const flags = evaluateRiskFlags(withHealth({ reproductive: { pregnancyStatus: 'pregnant' } }));

    expect(flags[0]).toMatchObject({
      code: 'RISK_PREGNANCY_OR_POSTPARTUM',
      severity: 'high',
      requiresMedicalClearance: true,
    });
  });

  it('自述进食行为困扰与特殊类别数据均标记为 high', () => {
    const eating = evaluateRiskFlags(
      withHealth({ eatingBehavior: { selfReportedDisorder: true } }),
    );
    expect(codes(eating)).toEqual(['RISK_EATING_BEHAVIOR_SELF_REPORTED']);

    const special = evaluateRiskFlags(withSpecial({ mentalHealthCodes: ['depression'] }));
    expect(codes(special)).toEqual(['RISK_SPECIAL_CATEGORY_PRESENT']);
  });

  it('未成年标记需要监护人同意，不要求医疗许可', () => {
    const flags = evaluateRiskFlags({ ...baseInput(), birthYear: 2012 });

    expect(flags[0]).toMatchObject({
      code: 'RISK_UNDERAGE',
      severity: 'high',
      requiresMedicalClearance: false,
      requiresGuardianConsent: true,
    });
  });

  it('BMI 极端区间与高频低经验各产生一条 caution 标记', () => {
    const bmi = evaluateRiskFlags({ ...baseInput(), heightCm: 180, weightKg: 40 });
    expect(codes(bmi)).toEqual(['RISK_EXTREME_BMI']);

    const frequency = evaluateRiskFlags({
      ...baseInput(),
      experienceLevel: 'none',
      sessionsPerWeek: 6,
    });
    expect(codes(frequency)).toEqual(['RISK_HIGH_FREQUENCY_LOW_EXPERIENCE']);
    expect(frequency[0]?.severity).toBe('caution');
  });

  it('输出按严重度降序、同级按 code 升序，结果稳定可复现', () => {
    const flags = evaluateRiskFlags({
      ...baseInput(),
      birthYear: 2010,
      heightCm: 180,
      weightKg: 40,
      health: {
        ...createEmptyHealth(),
        conditions: [
          { code: 'asthma', status: 'active', sinceYear: null, note: null },
          { code: 'hypertension', status: 'active', sinceYear: null, note: null },
        ],
      },
    });

    expect(flags.map((flag) => flag.severity)).toEqual(['high', 'high', 'caution', 'caution']);
    expect(flags.map((flag) => flag.code)).toEqual([
      'RISK_CARDIOVASCULAR_HISTORY',
      'RISK_UNDERAGE',
      'RISK_EXTREME_BMI',
      'RISK_RESPIRATORY_CONDITION',
    ]);
  });

  it('提示文案不含诊断结论，只表达「已记录标记 / 建议专业评估」', () => {
    const flags = evaluateRiskFlags(
      withHealth({
        conditions: [{ code: 'diabetes_type2', status: 'active', sinceYear: null, note: null }],
      }),
    );

    for (const flag of flags) {
      expect(flag.message).not.toMatch(/确诊|患有|诊断为|治疗方案/);
      expect(flag.message.length).toBeGreaterThan(0);
    }
  });
});
