import type { SessionExerciseSnapshot } from './track.types';

/**
 * 替换动作服务端白名单（PRD EX-30~EX-35 / TBD-01 待安全评审）。
 *
 * 默认口径：仅允许「计划内 alternatives」或本白名单中的低风险基础动作；
 * 白名单刻意只收录低冲击、少器械、无高腹压/无跳跃的动作，避免端侧自由输入。
 * 安全规则与动作库升级后必须同步回归本清单。
 */
export const REPLACEMENT_WHITELIST: readonly string[] = [
  'ex_chair_squat',
  'ex_wall_pushup',
  'ex_band_row',
  'ex_bird_dog',
  'ex_brisk_walk',
];

export function isReplacementAllowed(
  exercise: Pick<SessionExerciseSnapshot, 'exerciseId' | 'alternatives'>,
  performedExerciseId: string,
): boolean {
  if (performedExerciseId === exercise.exerciseId) {
    return true;
  }
  if (exercise.alternatives.some((item) => item.exerciseId === performedExerciseId)) {
    return true;
  }
  return REPLACEMENT_WHITELIST.includes(performedExerciseId);
}
