import { evaluateConstraints } from './constraint.engine';
import { generateBaselinePlan } from './baseline.generator';
import { validatePlan } from './plan.validator';
import { sanitizeExplanations, validatePlanText } from './text.validator';
import type { GeneratedPlan, PlanGenerationInput } from './plan.types';
import { RulesetService } from '../rules/ruleset.service';
import { buildProfile, buildRiskFlag } from '../../../../test/support/profile-fixture';
import { createEmptyHealth } from '../../profile/domain/profile.types';

const ruleset = new RulesetService().load();
const input: PlanGenerationInput = {
  planId: '11111111-1111-4111-8111-111111111111',
  traceId: 'trace-validator',
  generatedAt: '2026-12-18T08:00:00.000Z',
  inputDigest: 'c'.repeat(64),
};

function buildValidPlan(
  profile = buildProfile({ goal: 'muscle_gain', experienceLevel: 'intermediate' }),
): {
  plan: GeneratedPlan;
  constraints: ReturnType<typeof evaluateConstraints>;
  profile: ReturnType<typeof buildProfile>;
} {
  const constraints = evaluateConstraints(profile, ruleset);
  return { plan: generateBaselinePlan(profile, constraints, ruleset, input), constraints, profile };
}

describe('计划校验器（cycleValidation / EV-01~EV-10）', () => {
  it('合法基线计划通过全部校验', () => {
    const { plan, constraints, profile } = buildValidPlan();
    expect(validatePlan(plan, profile, constraints, ruleset)).toEqual({
      valid: true,
      violations: [],
    });
    expect(validatePlanText(plan, ruleset)).toEqual([]);
  });

  it('EV-01：未知/未启用动作被拒绝', () => {
    const { plan, constraints, profile } = buildValidPlan();
    const mutated = structuredClone(plan);
    mutated.weeks[0]!.sessions[0]!.blocks[1]!.exercises![0]!.exerciseId = 'ex_one_rm_test';

    const result = validatePlan(mutated, profile, constraints, ruleset);
    expect(result.valid).toBe(false);
    expect(result.violations.map((item) => item.ruleId)).toContain('EV-01');
  });

  it('EV-05：RPE 超过合并上限被拒绝', () => {
    const { plan, constraints, profile } = buildValidPlan();
    const mutated = structuredClone(plan);
    const exercise = mutated.weeks[0]!.sessions[0]!.blocks[1]!.exercises![0]!;
    exercise.intensity = { type: 'rpe', min: 6, max: 10 };

    const result = validatePlan(mutated, profile, constraints, ruleset);
    expect(result.violations.map((item) => item.ruleId)).toContain('EV-05');
  });

  it('EV-07：缺少替代动作被拒绝', () => {
    const { plan, constraints, profile } = buildValidPlan();
    const mutated = structuredClone(plan);
    mutated.weeks[0]!.sessions[0]!.blocks[1]!.exercises![0]!.alternatives = [];

    const result = validatePlan(mutated, profile, constraints, ruleset);
    expect(result.violations.map((item) => item.ruleId)).toContain('EV-07');
  });

  it('CV-02：减量周容量超过 60% 被拒绝', () => {
    const { plan, constraints, profile } = buildValidPlan();
    const mutated = structuredClone(plan);
    for (const session of mutated.weeks[3]!.sessions) {
      for (const block of session.blocks) {
        for (const exercise of block.exercises ?? []) {
          exercise.sets = 6;
        }
      }
    }

    const result = validatePlan(mutated, profile, constraints, ruleset);
    expect(result.violations.map((item) => item.ruleId)).toContain('CV-02');
  });

  it('EV-10：伤病计划动作缺少「疼痛」提示被拒绝', () => {
    const profile = buildProfile({
      health: {
        ...createEmptyHealth(),
        injuries: [{ area: 'knee', code: 'meniscus_tear', status: 'recovering', sinceYear: 2025 }],
      },
      riskFlags: [buildRiskFlag('RISK_MUSCULOSKELETAL_INJURY')],
    });
    const { plan, constraints } = buildValidPlan(profile);
    const mutated = structuredClone(plan);
    delete mutated.weeks[0]!.sessions[0]!.blocks[1]!.exercises![0]!.notes;

    const result = validatePlan(mutated, profile, constraints, ruleset);
    expect(result.violations.map((item) => item.ruleId)).toContain('EV-10');
  });
});

describe('计划文案校验（textValidation）', () => {
  it('禁用词（诊断/治疗/绝对化承诺）命中即失败，且不返回原文', () => {
    const { plan } = buildValidPlan();
    const mutated = structuredClone(plan);
    mutated.explanations[0]!.text = '本计划可以治疗高血压，保证快速减重。';

    const violations = validatePlanText(mutated, ruleset);
    expect(violations.map((item) => item.category)).toEqual(
      expect.arrayContaining(['treatment', 'guaranteed_weight_loss']),
    );
    expect(violations.some((item) => item.message.includes('治疗高血压'))).toBe(false);
  });

  it('风险计划必须包含「建议咨询医生」', () => {
    const profile = buildProfile({
      health: { ...createEmptyHealth(), cardiovascularSymptoms: ['chest_pain'] },
      riskFlags: [buildRiskFlag('RISK_CARDIOVASCULAR_HISTORY')],
    });
    const { plan } = buildValidPlan(profile);
    const mutated = structuredClone(plan);
    mutated.explanations = mutated.explanations.map((item) => ({
      ...item,
      text: item.text.replaceAll('建议咨询医生', '').replaceAll('咨询医生', ''),
    }));

    const violations = validatePlanText(mutated, ruleset);
    expect(violations.map((item) => item.category)).toContain('required_phrase');
  });

  it('说明违规时 drop_then_refill 至少补足 1 条安全模板', () => {
    const { plan } = buildValidPlan();
    const mutated = structuredClone(plan);
    mutated.explanations = [
      { code: 'PROFILE_BASED', text: '绝对安全，不会受伤', source: 'profile' },
    ];

    const sanitized = sanitizeExplanations(mutated, ruleset);
    expect(sanitized.length).toBeGreaterThanOrEqual(1);
    expect(sanitized.every((item) => !item.text.includes('绝对安全'))).toBe(true);
  });
});
