import { describe, expect, it } from 'vitest';
import type { ProfileView } from '../api/profile';
import { CONSENT_VERSIONS } from './constants';
import {
  buildCreateInput,
  buildUpdateInput,
  completenessFromValues,
  createEmptyFormValues,
  fieldStep,
  initFormValues,
  mapServerDetails,
  normalizeFieldPath,
  type ProfileFormValues,
} from './form-model';
import {
  validateAll,
  validateBasicsStep,
  validateConsentStep,
  validateGoalStep,
  validateHealthStep,
} from './validation';

const currentYear = new Date().getFullYear();

function validValues(overrides: Partial<ProfileFormValues> = {}): ProfileFormValues {
  return {
    ...createEmptyFormValues(),
    sex: 'female',
    birthYear: '1996',
    heightCm: '168',
    weightKg: '62.5',
    healthNone: true,
    goal: 'fat_loss',
    goalCycleWeeks: '8',
    experienceLevel: 'beginner',
    sessionsPerWeek: '3',
    sessionMinutes: '45',
    acceptDataProcessing: true,
    acceptPrivacyPolicy: true,
    acceptSensitive: true,
    ...overrides,
  };
}

const noConsentRecorded = { sensitiveConsentRecorded: false, guardianConsentRecorded: false };
const consentRecorded = { sensitiveConsentRecorded: true, guardianConsentRecorded: false };

describe('validateConsentStep', () => {
  it('未勾选任何同意时逐项提示', () => {
    const errors = validateConsentStep(createEmptyFormValues());

    expect(errors['consent.serviceAgreement']).toContain('服务协议');
    expect(errors['consent.privacyPolicy']).toContain('隐私政策');
    expect(errors['consent.sensitiveProcessingVersion']).toContain('单独同意');
  });

  it('三项均勾选后通过', () => {
    expect(validateConsentStep(validValues())).toEqual({});
  });
});

describe('validateBasicsStep', () => {
  it('必填四项缺失时全部阻断', () => {
    const errors = validateBasicsStep(createEmptyFormValues());

    expect(Object.keys(errors)).toEqual(
      expect.arrayContaining([
        'demographics.sex',
        'demographics.birthYear',
        'body.heightCm',
        'body.weightKg',
      ]),
    );
  });

  it('年龄超出 12–80 岁区间时阻断', () => {
    expect(
      validateBasicsStep(validValues({ birthYear: String(currentYear - 11) }))[
        'demographics.birthYear'
      ],
    ).toContain('12–80');
    expect(
      validateBasicsStep(validValues({ birthYear: String(currentYear - 81) }))[
        'demographics.birthYear'
      ],
    ).toContain('12–80');
    expect(
      validateBasicsStep(validValues({ birthYear: String(currentYear - 12) }))[
        'demographics.birthYear'
      ],
    ).toBeUndefined();
  });

  it('身高体重超出范围时阻断', () => {
    expect(validateBasicsStep(validValues({ heightCm: '119' }))['body.heightCm']).toContain(
      '120–230',
    );
    expect(validateBasicsStep(validValues({ weightKg: '251' }))['body.weightKg']).toContain(
      '30–250',
    );
  });

  it('未满 18 岁必须取得监护人同意', () => {
    const minor = String(currentYear - 16);
    expect(
      validateBasicsStep(validValues({ birthYear: minor, acceptGuardian: false }))[
        'consent.guardianConsentVersion'
      ],
    ).toContain('监护人');
    expect(
      validateBasicsStep(validValues({ birthYear: minor, acceptGuardian: true }))[
        'consent.guardianConsentVersion'
      ],
    ).toBeUndefined();
  });
});

describe('validateHealthStep', () => {
  it('未勾选「以上皆无」且没有健康情况时阻断', () => {
    const errors = validateHealthStep(validValues({ healthNone: false }), noConsentRecorded);
    expect(errors['health.conditions']).toContain('以上皆无');
  });

  it('勾选「以上皆无」后通过', () => {
    expect(validateHealthStep(validValues({ healthNone: true }), noConsentRecorded)).toEqual({});
  });

  it('填写 S3 数据但未单独同意时阻断', () => {
    const values = validValues({
      healthNone: false,
      conditions: [{ code: 'hypertension', status: 'active', note: '', sinceYear: null }],
      acceptSensitive: false,
    });
    const errors = validateHealthStep(values, noConsentRecorded);
    expect(errors['consent.sensitiveProcessingVersion']).toContain('单独同意');
  });

  it('已记录敏感数据同意时不再要求重复勾选', () => {
    const values = validValues({
      healthNone: false,
      conditions: [{ code: 'hypertension', status: 'active', note: '', sinceYear: null }],
      acceptSensitive: false,
    });
    expect(validateHealthStep(values, consentRecorded)).toEqual({});
  });

  it('用药行只填说明未填名称时给出提示', () => {
    const values = validValues({
      healthNone: false,
      medications: [{ name: '', note: '每日一次' }],
    });
    expect(validateHealthStep(values, noConsentRecorded)['health.medications']).toContain(
      '用药名称',
    );
  });

  it('医生限制运动开启后必须填写说明，且不超过 300 字', () => {
    const missingNote = validValues({
      healthNone: false,
      doctorRestrictionAnswered: true,
      doctorRestricted: true,
      doctorRestrictionNote: '',
    });
    expect(validateHealthStep(missingNote, consentRecorded)['health.doctorRestriction']).toContain(
      '必须填写说明',
    );

    const tooLong = validValues({
      healthNone: false,
      doctorRestrictionAnswered: true,
      doctorRestricted: true,
      doctorRestrictionNote: '禁'.repeat(301),
    });
    expect(validateHealthStep(tooLong, consentRecorded)['health.doctorRestriction']).toContain(
      '300',
    );

    const valid = validValues({
      healthNone: false,
      doctorRestrictionAnswered: true,
      doctorRestricted: true,
      doctorRestrictionNote: '避免跑跳与负重深蹲',
    });
    expect(validateHealthStep(valid, consentRecorded)['health.doctorRestriction']).toBeUndefined();
  });

  it('术后周数限制在 0–520 的整数', () => {
    expect(
      validateHealthStep(
        validValues({ healthNone: false, surgeryRecencyWeeks: '-1' }),
        consentRecorded,
      )['health.surgeryRecencyWeeks'],
    ).toContain('0–520');
    expect(
      validateHealthStep(
        validValues({ healthNone: false, surgeryRecencyWeeks: '521' }),
        consentRecorded,
      )['health.surgeryRecencyWeeks'],
    ).toContain('0–520');
    expect(
      validateHealthStep(
        validValues({ healthNone: false, surgeryRecencyWeeks: '3.5' }),
        consentRecorded,
      )['health.surgeryRecencyWeeks'],
    ).toContain('0–520');
    expect(
      validateHealthStep(
        validValues({ healthNone: false, surgeryRecencyWeeks: '0' }),
        consentRecorded,
      )['health.surgeryRecencyWeeks'],
    ).toBeUndefined();
  });
});

describe('validateGoalStep', () => {
  it('目标与安排缺失时阻断', () => {
    const errors = validateGoalStep(createEmptyFormValues());
    expect(Object.keys(errors)).toEqual(
      expect.arrayContaining([
        'goal',
        'goalCycleWeeks',
        'experienceLevel',
        'schedule.sessionsPerWeek',
        'schedule.sessionMinutes',
      ]),
    );
  });

  it('目标周期必须是 4 / 8 / 12 周', () => {
    expect(validateGoalStep(validValues({ goalCycleWeeks: '' })).goalCycleWeeks).toContain(
      '请选择目标周期',
    );
    expect(validateGoalStep(validValues({ goalCycleWeeks: '6' })).goalCycleWeeks).toContain(
      '4 / 8 / 12',
    );
    expect(validateGoalStep(validValues({ goalCycleWeeks: '12' })).goalCycleWeeks).toBeUndefined();
  });

  it('每周天数与单次时长边界', () => {
    expect(
      validateGoalStep(validValues({ sessionsPerWeek: '8' }))['schedule.sessionsPerWeek'],
    ).toContain('1–7');
    expect(
      validateGoalStep(validValues({ sessionMinutes: '200' }))['schedule.sessionMinutes'],
    ).toContain('10–180');
  });
});

describe('validateAll', () => {
  it('按 前置同意 → 基础信息 → 健康史 → 目标 的顺序定位首个错误步骤', () => {
    const result = validateAll(createEmptyFormValues(), noConsentRecorded, true);
    expect(result.firstStep).toBe('consent');

    const withoutConsentErrors = validateAll(
      validValues({ healthNone: false }),
      noConsentRecorded,
      true,
    );
    expect(withoutConsentErrors.firstStep).toBe('health');
  });

  it('全部合法时无错误', () => {
    const result = validateAll(validValues(), noConsentRecorded, true);
    expect(result.errors).toEqual({});
    expect(result.firstStep).toBe('consent');
  });
});

describe('buildCreateInput', () => {
  it('简版必填映射到契约字段；无健康史时不发送 health', () => {
    const input = buildCreateInput(validValues());

    expect(input.goal).toBe('fat_loss');
    expect(input.goalCycleWeeks).toBe(8);
    expect(input.experienceLevel).toBe('beginner');
    expect(input.schedule).toEqual({ sessionsPerWeek: 3, sessionMinutes: 45 });
    expect(input.body).toMatchObject({ heightCm: 168, weightKg: 62.5, bodyFatPct: null });
    expect(input.demographics).toEqual({ birthYear: 1996, sex: 'female' });
    expect(input.consent).toEqual({
      dataProcessingVersion: CONSENT_VERSIONS.dataProcessing,
      sensitiveProcessingVersion: CONSENT_VERSIONS.sensitiveProcessing,
    });
    expect(input.health).toBeUndefined();
  });

  it('健康史映射受控代码、状态与备注，并保留同意版本', () => {
    const input = buildCreateInput(
      validValues({
        healthNone: false,
        conditions: [
          {
            code: 'other_condition',
            status: 'history',
            note: ' 轻度贫血 ',
            sinceYear: 2020,
          },
        ],
        injuries: [{ area: 'knee', status: 'recovering', sinceYear: 2024 }],
        medications: [{ name: '示例药物', note: '' }],
        systolicBp: '132',
      }),
    );

    expect(input.health?.conditions?.[0]).toEqual({
      code: 'other_condition',
      status: 'history',
      note: '轻度贫血',
      sinceYear: 2020,
    });
    expect(input.health?.injuries?.[0]).toMatchObject({ area: 'knee', status: 'recovering' });
    expect(input.health?.medications?.[0]).toEqual({ name: '示例药物', note: null });
    expect(input.health?.vitals?.systolicBp).toBe(132);
  });

  it('未成年时附带监护人同意版本', () => {
    const input = buildCreateInput(
      validValues({ birthYear: String(currentYear - 16), acceptGuardian: true }),
    );
    expect(input.consent.guardianConsentVersion).toBe(CONSENT_VERSIONS.guardian);
  });

  it('男性用户不提交孕产状态', () => {
    const input = buildCreateInput(
      validValues({ sex: 'male', healthNone: false, pregnancyStatus: 'pregnant' }),
    );
    expect(input.health?.reproductive?.pregnancyStatus).toBeNull();
  });

  it('心血管症状按契约枚举提交，并计入敏感数据同意', () => {
    const input = buildCreateInput(
      validValues({
        healthNone: false,
        cardiovascularSymptoms: ['chest_pain', 'exertional_dyspnea'],
      }),
    );

    expect(input.health?.cardiovascularSymptoms).toEqual(['chest_pain', 'exertional_dyspnea']);
    expect(input.consent.sensitiveProcessingVersion).toBe(CONSENT_VERSIONS.sensitiveProcessing);
  });

  it('医生限制与术后周数写入 health，未回答限制时保持 null', () => {
    const restricted = buildCreateInput(
      validValues({
        healthNone: false,
        doctorRestrictionAnswered: true,
        doctorRestricted: true,
        doctorRestrictionNote: ' 避免跑跳 ',
        surgeryRecencyWeeks: '12',
      }),
    );
    expect(restricted.health?.doctorRestriction).toEqual({
      restricted: true,
      note: '避免跑跳',
    });
    expect(restricted.health?.surgeryRecencyWeeks).toBe(12);

    const unanswered = buildCreateInput(
      validValues({ healthNone: false, cardiovascularSymptoms: ['chest_pain'] }),
    );
    expect(unanswered.health?.doctorRestriction).toBeNull();
    expect(unanswered.health?.surgeryRecencyWeeks).toBeNull();
  });

  it('勾选「以上皆无」后忽略隐藏的健康史字段', () => {
    const input = buildCreateInput(
      validValues({
        healthNone: true,
        conditions: [{ code: 'hypertension', status: 'active', note: '', sinceYear: null }],
        medications: [{ name: '示例药物', note: '' }],
        cardiovascularSymptoms: ['chest_pain'],
      }),
    );
    expect(input.health).toBeUndefined();
  });
});

describe('buildUpdateInput', () => {
  it('携带版本与全量区块；已记录同意时不重复提交 consent', () => {
    const input = buildUpdateInput(validValues(), 3, {
      sensitiveConsentRecorded: true,
      guardianConsentRecorded: false,
    });

    expect(input.version).toBe(3);
    expect(input.health).toMatchObject({ conditions: [], medications: [], injuries: [] });
    expect(input.consent).toBeUndefined();
  });

  it('新增 S3 数据且未记录敏感同意时补记 consent', () => {
    const input = buildUpdateInput(
      validValues({
        healthNone: false,
        conditions: [{ code: 'asthma', status: 'active', note: '', sinceYear: null }],
      }),
      2,
      { sensitiveConsentRecorded: false, guardianConsentRecorded: false },
    );

    expect(input.consent?.sensitiveProcessingVersion).toBe(CONSENT_VERSIONS.sensitiveProcessing);
    expect(input.consent?.dataProcessingVersion).toBe(CONSENT_VERSIONS.dataProcessing);
  });

  it('目标周期为空时 PATCH 不提交该字段，避免清空已有值', () => {
    const input = buildUpdateInput(validValues({ goalCycleWeeks: '' }), 4, {
      sensitiveConsentRecorded: true,
      guardianConsentRecorded: false,
    });
    expect('goalCycleWeeks' in input).toBe(false);

    const filled = buildUpdateInput(validValues({ goalCycleWeeks: '12' }), 4, {
      sensitiveConsentRecorded: true,
      guardianConsentRecorded: false,
    });
    expect(filled.goalCycleWeeks).toBe(12);
  });
});

describe('initFormValues', () => {
  it('编辑态回填明文健康史与同意标记', () => {
    const profile: ProfileView = {
      id: 'p1',
      userId: 'u1',
      status: 'active',
      goal: 'rehabilitation',
      goalCycleWeeks: 12,
      experienceLevel: 'none',
      schedule: { sessionsPerWeek: 2, sessionMinutes: 30 },
      body: {
        heightCm: 175,
        weightKg: 82,
        bodyFatPct: 24.5,
        waistCm: null,
        restingHeartRate: 78,
      },
      demographics: { birthYear: 1979, sex: 'male' },
      health: {
        conditions: [{ code: 'hypertension', status: 'active', sinceYear: 2021, note: null }],
        medications: [{ name: '示例药物', note: '每日一次' }],
        injuries: [],
        vitals: { systolicBp: 132, diastolicBp: 84, fastingGlucoseMmol: null },
        reproductive: { pregnancyStatus: null },
        eatingBehavior: { selfReportedDisorder: null },
        cardiovascularSymptoms: ['palpitations'],
        doctorRestriction: { restricted: true, note: '避免跑跳' },
        surgeryRecencyWeeks: 10,
      },
      specialCategories: { present: false },
      riskFlags: [],
      consent: {
        dataProcessingVersion: 'v1',
        sensitiveProcessingVersion: 'v1',
        guardianConsentVersion: null,
      },
      version: 2,
      createdAt: '2026-12-18T08:00:00.000Z',
      updatedAt: '2026-12-18T08:00:00.000Z',
      disclaimer: '本画像仅用于训练计划生成与安全提示，不构成医疗诊断或治疗建议。',
    };

    const values = initFormValues(profile);

    expect(values.heightCm).toBe('175');
    expect(values.conditions).toEqual([
      { code: 'hypertension', status: 'active', note: '', sinceYear: 2021 },
    ]);
    expect(values.medications).toEqual([{ name: '示例药物', note: '每日一次' }]);
    expect(values.systolicBp).toBe('132');
    expect(values.healthNone).toBe(false);
    expect(values.doctorRestrictionAnswered).toBe(true);
    expect(values.doctorRestricted).toBe(true);
    expect(values.doctorRestrictionNote).toBe('避免跑跳');
    expect(values.surgeryRecencyWeeks).toBe('10');
    expect(values.acceptSensitive).toBe(true);
    expect(values.goalCycleWeeks).toBe('12');
    expect(values.cardiovascularSymptoms).toEqual(['palpitations']);
    expect(values.sessionsPerWeek).toBe('2');
  });
});

describe('服务端字段错误归一化', () => {
  it('支持 bracket 与点号索引写法', () => {
    expect(normalizeFieldPath('health.conditions[0].code')).toBe('health.conditions');
    expect(normalizeFieldPath('health.conditions.0.code')).toBe('health.conditions');
    expect(normalizeFieldPath('body.heightCm')).toBe('body.heightCm');
    expect(normalizeFieldPath('unexpected')).toBe('form');
  });

  it('保留首个同字段错误，便于定位', () => {
    const errors = mapServerDetails([
      { field: 'schedule.sessionsPerWeek', message: '必须在 1 到 7 之间' },
      { field: 'schedule.sessionsPerWeek', message: '重复错误' },
    ]);
    expect(errors['schedule.sessionsPerWeek']).toBe('必须在 1 到 7 之间');
  });

  it('字段归属步骤可用于自动跳步', () => {
    expect(fieldStep('body.heightCm')).toBe('basics');
    expect(fieldStep('health.conditions')).toBe('health');
    expect(fieldStep('consent.sensitiveProcessingVersion')).toBe('health');
    expect(fieldStep('consent.dataProcessingVersion')).toBe('consent');
    expect(fieldStep('consent.guardianConsentVersion')).toBe('basics');
    expect(fieldStep('goalCycleWeeks')).toBe('goal');
    expect(fieldStep('health.cardiovascularSymptoms')).toBe('health');
    expect(fieldStep('schedule.sessionMinutes')).toBe('goal');
    expect(fieldStep('unexpected')).toBeNull();
  });
});

describe('完整度评分', () => {
  it('仅完成必填时 60 分，补全增强字段后递增', () => {
    expect(completenessFromValues(validValues()).score).toBe(60);
    expect(completenessFromValues(validValues({ bodyFatPct: '24.5' })).score).toBe(65);
    expect(
      completenessFromValues(
        validValues({
          bodyFatPct: '24.5',
          waistCm: '80',
          restingHeartRate: '62',
          medications: [{ name: '示例药物', note: '' }],
          systolicBp: '120',
          pregnancyStatus: 'not_applicable',
          eatingDisorder: true,
          injuries: [{ area: 'knee', status: 'resolved', sinceYear: null }],
        }),
      ).score,
    ).toBe(100);
  });
});
