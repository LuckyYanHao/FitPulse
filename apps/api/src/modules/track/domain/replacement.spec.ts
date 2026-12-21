import {
  libraryIntensityRank,
  prescriptionIntensityRank,
  validateReplacement,
} from './replacement';
import type { ReplacementInput } from './replacement';

function base(overrides: Partial<ReplacementInput> = {}): ReplacementInput {
  return {
    performedExerciseId: 'ex_chair_squat',
    alternativeIds: ['ex_chair_squat'],
    original: {
      exerciseId: 'ex_goblet_squat',
      pattern: 'squat',
      equipment: 'dumbbell',
      intensity: { type: 'rpe', min: 5, max: 7 },
    },
    forbiddenTags: [],
    restrictionLevel: 'none',
    sessionStatus: 'in_progress',
    existingSet: null,
    clientPrescribedFields: false,
    ...overrides,
  };
}

describe('替换动作全量重验 RP-01～RP-10', () => {
  it('计划内 alternatives、同 pattern、器械不升档、强度不高于原动作：允许', () => {
    const decision = validateReplacement(base());
    expect(decision.allowed).toBe(true);
    if (decision.allowed) {
      expect(decision.exercise.exerciseId).toBe('ex_chair_squat');
      expect(decision.validatedTags).toEqual([]);
    }
  });

  it('RP-01：不在计划 alternatives 内拒绝', () => {
    const decision = validateReplacement(
      base({ performedExerciseId: 'ex_bodyweight_squat', alternativeIds: ['ex_chair_squat'] }),
    );
    expect(decision).toMatchObject({ allowed: false, code: 'RP-01' });
  });

  it('RP-02：动作库查不到拒绝', () => {
    const decision = validateReplacement(
      base({ performedExerciseId: 'ex_unknown_move', alternativeIds: ['ex_unknown_move'] }),
    );
    expect(decision).toMatchObject({ allowed: false, code: 'RP-02' });
  });

  it('RP-03：命中当前画像禁令标签拒绝', () => {
    const decision = validateReplacement(
      base({
        performedExerciseId: 'ex_goblet_squat',
        alternativeIds: ['ex_goblet_squat'],
        forbiddenTags: ['deep_knee_flexion'],
      }),
    );
    expect(decision).toMatchObject({ allowed: false, code: 'RP-03' });
  });

  it('RP-04：器械升档拒绝（徒手 → 哑铃）', () => {
    const decision = validateReplacement(
      base({
        performedExerciseId: 'ex_goblet_squat',
        alternativeIds: ['ex_goblet_squat'],
        original: {
          exerciseId: 'ex_bodyweight_squat',
          pattern: 'squat',
          equipment: 'bodyweight',
          intensity: { type: 'rpe', min: 4, max: 6 },
        },
      }),
    );
    expect(decision).toMatchObject({ allowed: false, code: 'RP-04' });
  });

  it('RP-05：跨 pattern 替换拒绝', () => {
    const decision = validateReplacement(
      base({
        performedExerciseId: 'ex_band_row',
        alternativeIds: ['ex_band_row'],
        original: {
          exerciseId: 'ex_bodyweight_squat',
          pattern: 'squat',
          equipment: 'bodyweight',
          intensity: { type: 'rpe', min: 4, max: 6 },
        },
      }),
    );
    expect(decision).toMatchObject({ allowed: false, code: 'RP-05' });
  });

  it('RP-07：需医疗许可的画像禁止替换', () => {
    const decision = validateReplacement(base({ restrictionLevel: 'medical_clearance_required' }));
    expect(decision).toMatchObject({ allowed: false, code: 'RP-07' });
  });

  it('RP-08：已完成组不可回溯替换', () => {
    const decision = validateReplacement(
      base({ existingSet: { status: 'completed', performedExerciseId: 'ex_bodyweight_squat' } }),
    );
    expect(decision).toMatchObject({ allowed: false, code: 'RP-08' });
  });

  it('RP-09：会话非 in_progress 拒绝', () => {
    const decision = validateReplacement(base({ sessionStatus: 'aborted' }));
    expect(decision).toMatchObject({ allowed: false, code: 'RP-09' });
  });

  it('RP-10：端侧自带强度/组数/等级拒绝', () => {
    const decision = validateReplacement(base({ clientPrescribedFields: true }));
    expect(decision).toMatchObject({ allowed: false, code: 'RP-10' });
  });

  it('强度档：动作库标签与处方强度可比较，负重/高冲击档更高', () => {
    expect(libraryIntensityRank({ impact: 'low', loaded: false, safetyTags: [] })).toBeLessThan(
      libraryIntensityRank({ impact: 'moderate', loaded: true, safetyTags: ['max_load'] }),
    );
    expect(prescriptionIntensityRank({ type: 'rpe', min: 4, max: 5 })).toBeLessThan(
      prescriptionIntensityRank({ type: 'percent_1rm', min: 60, max: 80 }),
    );
  });
});
