import { trimRecoverySession } from './recovery';
import type { SessionExerciseSnapshot, SessionSnapshot } from './track.types';

function exercise(
  overrides: Partial<SessionExerciseSnapshot> & { exerciseId: string },
): SessionExerciseSnapshot {
  return {
    exerciseIndex: 0,
    name: overrides.exerciseId,
    sets: 3,
    reps: { min: 10, max: 15 },
    durationSec: null,
    restSec: 30,
    equipment: 'bodyweight',
    pattern: 'mobility',
    intensity: { type: 'rpe', min: 4, max: 8 },
    alternatives: [],
    contraindicationFlags: [],
    ...overrides,
  };
}

function snapshot(exercises: SessionExerciseSnapshot[]): SessionSnapshot {
  return { title: '主动恢复', sessionType: 'active_recovery', exercises };
}

const NO_CONSTRAINTS = null;

describe('冷却期 active_recovery 裁剪（PRD v0.3 §9.5.3）', () => {
  it('保留白名单内动作并收缩到 RPE≤3、1–2 组、8–12 次、休息 60–90 秒', () => {
    const result = trimRecoverySession({
      snapshot: snapshot([exercise({ exerciseId: 'ex_cat_cow' })]),
      constraints: NO_CONSTRAINTS,
      population: { pregnant: false },
    });
    expect(result.snapshot.exercises).toHaveLength(1);
    const kept = result.snapshot.exercises[0]!;
    expect(kept.sets).toBe(2);
    expect(kept.reps).toEqual({ min: 10, max: 12 });
    expect(kept.restSec).toBe(60);
    expect(kept.intensity).toEqual({ type: 'rpe', min: 1, max: 3 });
    expect(result.trimmed).toBe(true);
    expect(result.policyVersion).toBe('recovery-policy-v1');
  });

  it('负重/跳跃动作被剔除并记录 trimmedExerciseIds', () => {
    const result = trimRecoverySession({
      snapshot: snapshot([
        exercise({ exerciseId: 'ex_cat_cow' }),
        exercise({ exerciseId: 'ex_goblet_squat', pattern: 'squat' }),
        exercise({ exerciseId: 'ex_box_jump', pattern: 'squat' }),
      ]),
      constraints: NO_CONSTRAINTS,
      population: { pregnant: false },
    });
    expect(result.snapshot.exercises.map((item) => item.exerciseId)).toEqual(['ex_cat_cow']);
    expect(result.trimmedExerciseIds).toEqual(
      expect.arrayContaining(['ex_goblet_squat', 'ex_box_jump']),
    );
    expect(result.snapshot.exercises[0]?.exerciseIndex).toBe(0);
  });

  it('无任何合规恢复动作时返回空列表（调用方 409 RECOVERY_PLAN_UNAVAILABLE）', () => {
    const result = trimRecoverySession({
      snapshot: snapshot([
        exercise({ exerciseId: 'ex_goblet_squat', pattern: 'squat' }),
        exercise({ exerciseId: 'ex_box_jump', pattern: 'squat' }),
      ]),
      constraints: NO_CONSTRAINTS,
      population: { pregnant: false },
    });
    expect(result.snapshot.exercises).toHaveLength(0);
    expect(result.trimmedExerciseIds).toHaveLength(2);
  });

  it('动作库不存在的动作一律剔除（不信任计划内容）', () => {
    const result = trimRecoverySession({
      snapshot: snapshot([exercise({ exerciseId: 'ex_unknown_mobility' })]),
      constraints: NO_CONSTRAINTS,
      population: { pregnant: false },
    });
    expect(result.snapshot.exercises).toHaveLength(0);
  });
});
