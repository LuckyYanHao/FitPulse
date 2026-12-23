import type { GeneratedPlan, RestrictionSnapshot } from './plan.types';
import { resolveStartGate } from './start-gate';

type GateInput = Parameters<typeof resolveStartGate>[0];
type GateContext = Parameters<typeof resolveStartGate>[1];

function buildRestriction(overrides: Partial<RestrictionSnapshot> = {}): RestrictionSnapshot {
  return {
    restrictionLevel: 'none',
    maxRpe: 8,
    maxHrPct: 85,
    maxSessionsPerWeek: 5,
    maxSessionMinutes: 60,
    volumeFactor: 1,
    forbiddenTags: [],
    matchedRuleIds: [],
    riskCodes: [],
    requiresMedicalClearance: false,
    ...overrides,
  };
}

function buildPlan(overrides: Partial<GateInput> = {}): GateInput {
  return {
    profileVersion: 1,
    restrictionLevel: 'caution',
    rulesetVersion: 'rules-v1',
    generationMeta: { rulesetVersion: 'rules-v1' } as GeneratedPlan['generationMeta'],
    ...overrides,
  };
}

function buildContext(overrides: Partial<GateContext> = {}): GateContext {
  return { profileVersion: 1, rulesetVersion: 'rules-v1', ...overrides };
}

describe('resolveStartGate 执行准入', () => {
  it('正常画像（caution）：允许开始，但仍保留限制说明', () => {
    const gate = resolveStartGate(buildPlan(), { profileVersion: 1, rulesetVersion: 'rules-v1' });
    expect(gate.startAllowed).toBe(true);
    expect(gate.startBlockReasons).toEqual([]);
  });

  it('高危画像（medical_clearance_required）：即使 executable 语义成立也不得开始', () => {
    const gate = resolveStartGate(
      buildPlan({ restrictionLevel: 'medical_clearance_required' }),
      { profileVersion: 1, rulesetVersion: 'rules-v1' },
    );
    expect(gate.startAllowed).toBe(false);
    expect(gate.startBlockReasons).toEqual(['MEDICAL_CLEARANCE_REQUIRED']);
  });

  it('画像版本过期：阻断码为 PROFILE_CHANGED', () => {
    const gate = resolveStartGate(buildPlan(), { profileVersion: 2, rulesetVersion: 'rules-v1' });
    expect(gate.startAllowed).toBe(false);
    expect(gate.startBlockReasons).toEqual(['PROFILE_CHANGED']);
  });

  it('画像不存在按过期处理：阻断码为 PROFILE_CHANGED', () => {
    const gate = resolveStartGate(buildPlan(), { profileVersion: null, rulesetVersion: 'rules-v1' });
    expect(gate.startAllowed).toBe(false);
    expect(gate.startBlockReasons).toEqual(['PROFILE_CHANGED']);
  });

  it('生成时规则集版本过期：阻断码为 RULESET_CHANGED', () => {
    const gate = resolveStartGate(buildPlan(), { profileVersion: 1, rulesetVersion: 'rules-v2' });
    expect(gate.startAllowed).toBe(false);
    expect(gate.startBlockReasons).toEqual(['RULESET_CHANGED']);
  });

  it('顶层 rulesetVersion 与 generationMeta 不一致：同样阻断', () => {
    const gate = resolveStartGate(
      buildPlan({
        generationMeta: { rulesetVersion: 'rules-v0' } as GeneratedPlan['generationMeta'],
      }),
      { profileVersion: 1, rulesetVersion: 'rules-v1' },
    );
    expect(gate.startAllowed).toBe(false);
    expect(gate.startBlockReasons).toEqual(['RULESET_CHANGED']);
  });

  it('多重原因按固定顺序输出，便于端侧稳定断言', () => {
    const gate = resolveStartGate(
      buildPlan({
        restrictionLevel: 'medical_clearance_required',
        generationMeta: { rulesetVersion: 'rules-v0' } as GeneratedPlan['generationMeta'],
      }),
      { profileVersion: 3, rulesetVersion: 'rules-v1' },
    );
    expect(gate.startAllowed).toBe(false);
    expect(gate.startBlockReasons).toEqual([
      'MEDICAL_CLEARANCE_REQUIRED',
      'PROFILE_CHANGED',
      'RULESET_CHANGED',
    ]);
  });

  it('风险快照一致：允许开始（N-11）', () => {
    const gate = resolveStartGate(
      buildPlan({
        generationMeta: {
          rulesetVersion: 'rules-v1',
          riskSnapshotDigest: 'a'.repeat(64),
          restrictionSnapshot: buildRestriction(),
        } as GeneratedPlan['generationMeta'],
      }),
      buildContext({
        currentRiskSnapshotDigest: 'a'.repeat(64),
        currentRestrictionSnapshot: buildRestriction(),
      }),
    );
    expect(gate.startAllowed).toBe(true);
    expect(gate.startBlockReasons).toEqual([]);
  });

  it('风险快照变化但限制未加严（如仅 24h 时间刷新）：不阻断（N-11）', () => {
    const gate = resolveStartGate(
      buildPlan({
        generationMeta: {
          rulesetVersion: 'rules-v1',
          riskSnapshotDigest: 'a'.repeat(64),
          restrictionSnapshot: buildRestriction(),
        } as GeneratedPlan['generationMeta'],
      }),
      buildContext({
        currentRiskSnapshotDigest: 'b'.repeat(64),
        currentRestrictionSnapshot: buildRestriction(),
      }),
    );
    expect(gate.startAllowed).toBe(true);
    expect(gate.startBlockReasons).toEqual([]);
  });

  it('caution 级加严（RPE 8→6）：阻断并要求重新生成（N-11）', () => {
    const gate = resolveStartGate(
      buildPlan({
        generationMeta: {
          rulesetVersion: 'rules-v1',
          riskSnapshotDigest: 'a'.repeat(64),
          restrictionSnapshot: buildRestriction({ restrictionLevel: 'none', maxRpe: 8 }),
        } as GeneratedPlan['generationMeta'],
      }),
      buildContext({
        currentRiskSnapshotDigest: 'b'.repeat(64),
        currentRestrictionSnapshot: buildRestriction({ restrictionLevel: 'caution', maxRpe: 6 }),
      }),
    );
    expect(gate.startAllowed).toBe(false);
    expect(gate.startBlockReasons).toEqual(['RISK_REEVALUATED_REGENERATE']);
  });

  it('风险快照不一致且缺少当前限制快照：按 fail-closed 阻断（N-11）', () => {
    const gate = resolveStartGate(
      buildPlan({
        generationMeta: {
          rulesetVersion: 'rules-v1',
          riskSnapshotDigest: 'a'.repeat(64),
          restrictionSnapshot: buildRestriction(),
        } as GeneratedPlan['generationMeta'],
      }),
      buildContext({
        currentRiskSnapshotDigest: 'b'.repeat(64),
        currentRestrictionSnapshot: null,
      }),
    );
    expect(gate.startAllowed).toBe(false);
    expect(gate.startBlockReasons).toEqual(['RISK_REEVALUATED_REGENERATE']);
  });
});
