import { findExercise } from '../../plan/domain/action-library';
import type { ActionLibraryExercise, PlanConstraints } from '../../plan/domain/plan.types';
import type { SafetyTag } from '../../plan/rules/ruleset.types';
import { RECOVERY_POLICY_VERSION } from './track.types';
import type { SessionExerciseSnapshot, SessionSnapshot } from './track.types';

/**
 * 冷却期 active_recovery 动作裁剪（PRD v0.3 §9.5.3 AR-01～AR-08）。
 *
 * 恢复训练不是“低强度自由训练”：由训练服务按服务端白名单裁剪，不信任端侧，
 * 端侧只展示裁剪后的动作，不得恢复被剔除动作。
 *
 * 白名单口径（服务端动作库标签 + 处方上限）：
 * - 动作库存在且 active，`loaded=false`、`impact=low`，无负重/跳跃/高腹压/HIIT/1RM 等标签；
 * - 命中画像规则集 `forbiddenTags`、伤病史部位/模式、孕期 `supine` 一律剔除；
 * - 每个动作 1–2 组、每组 8–12 次或 ≤30 秒、组间休息 60–90 秒、RPE ≤3；
 * - 单次 ≤20 分钟（由会话时长与动作数上限保证）。
 */

/** 恢复白名单禁止标签（AR-02） */
export const RECOVERY_FORBIDDEN_TAGS = [
  'loaded',
  'jump',
  'impact_run',
  'abdominal_pressure',
  'high_iap',
  'hiit',
  'sprint',
  'max_load',
  'percent_1rm',
  'one_rm_test',
  'valsalva',
  'long_duration_failure',
  'heat_environment',
  'cold_air_high_intensity',
  'fasted_high_intensity',
] as const;

/** 恢复允许的动作模式（`mobility` 为主，低冲击有氧与自重基础动作为辅） */
export const RECOVERY_ALLOWED_PATTERNS: readonly ActionLibraryExercise['pattern'][] = [
  'mobility',
  'aerobic',
  'core',
  'squat',
  'hinge',
  'push',
  'pull',
];

export const RECOVERY_LIMITS = {
  maxRpe: 3,
  maxHrPct: 0.6,
  maxSessionMinutes: 20,
  minSets: 1,
  maxSets: 2,
  minReps: 8,
  maxReps: 12,
  maxDurationSec: 30,
  minRestSec: 60,
  maxRestSec: 90,
} as const;

export interface RecoveryTrimPopulation {
  pregnant: boolean;
}

export interface RecoveryTrimInput {
  snapshot: SessionSnapshot;
  constraints: PlanConstraints | null;
  population: RecoveryTrimPopulation;
}

export interface RecoveryTrimResult {
  snapshot: SessionSnapshot;
  /** 是否发生裁剪（剔除或处方收缩） */
  trimmed: boolean;
  /** 被剔除的原动作 ID（不含健康值） */
  trimmedExerciseIds: string[];
  policyVersion: string;
}

function wasRemovedForPopulation(
  entry: ActionLibraryExercise,
  population: RecoveryTrimPopulation,
): boolean {
  if (population.pregnant && (entry.supine || entry.safetyTags.includes('abdominal_pressure'))) {
    return true;
  }
  return false;
}

function isRecoveryWhitelisted(
  entry: ActionLibraryExercise,
  constraints: PlanConstraints | null,
  population: RecoveryTrimPopulation,
): boolean {
  if (!entry.active) {
    return false;
  }
  if (entry.loaded || entry.impact !== 'low') {
    return false;
  }
  if (entry.abdominalPressure || entry.valsalva) {
    return false;
  }
  if (!RECOVERY_ALLOWED_PATTERNS.includes(entry.pattern)) {
    return false;
  }
  if (
    entry.safetyTags.some((tag) => (RECOVERY_FORBIDDEN_TAGS as readonly SafetyTag[]).includes(tag))
  ) {
    return false;
  }
  if (wasRemovedForPopulation(entry, population)) {
    return false;
  }
  if (constraints) {
    if (entry.safetyTags.some((tag) => constraints.forbiddenTags.includes(tag))) {
      return false;
    }
    if (constraints.injuryAreas.some((injury) => injury.area === entry.bodyRegion)) {
      return false;
    }
    if (
      constraints.injuryAreas.some(
        (injury) =>
          injury.forbiddenPatterns.includes(entry.pattern) ||
          entry.safetyTags.some((tag) => injury.forbiddenTags.includes(tag)),
      )
    ) {
      return false;
    }
  }
  return true;
}

function clamp(value: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, value));
}

/** 收缩到处方上限，返回是否发生变化 */
function restrictPrescription(exercise: SessionExerciseSnapshot): {
  exercise: SessionExerciseSnapshot;
  changed: boolean;
} {
  const sets = clamp(exercise.sets, RECOVERY_LIMITS.minSets, RECOVERY_LIMITS.maxSets);
  const restSec = clamp(exercise.restSec, RECOVERY_LIMITS.minRestSec, RECOVERY_LIMITS.maxRestSec);
  const reps = exercise.reps
    ? {
        min: clamp(exercise.reps.min, RECOVERY_LIMITS.minReps, RECOVERY_LIMITS.maxReps),
        max: clamp(exercise.reps.max, RECOVERY_LIMITS.minReps, RECOVERY_LIMITS.maxReps),
      }
    : null;
  const durationSec = exercise.durationSec
    ? Math.min(exercise.durationSec, RECOVERY_LIMITS.maxDurationSec)
    : reps
      ? null
      : RECOVERY_LIMITS.maxDurationSec;
  const intensity = {
    type: 'rpe' as const,
    min: 1,
    max: RECOVERY_LIMITS.maxRpe,
  };
  const changed =
    sets !== exercise.sets ||
    restSec !== exercise.restSec ||
    durationSec !== exercise.durationSec ||
    exercise.reps?.min !== reps?.min ||
    exercise.reps?.max !== reps?.max ||
    exercise.intensity.type !== 'rpe' ||
    exercise.intensity.max > RECOVERY_LIMITS.maxRpe;
  return {
    exercise: { ...exercise, sets, restSec, reps, durationSec, intensity },
    changed,
  };
}

/**
 * 按白名单裁剪恢复会话。返回空动作列表表示计划中无任何合规恢复动作，
 * 调用方必须返回 409 RECOVERY_PLAN_UNAVAILABLE，不得回退原训练。
 */
export function trimRecoverySession(input: RecoveryTrimInput): RecoveryTrimResult {
  const kept: SessionExerciseSnapshot[] = [];
  const trimmedExerciseIds: string[] = [];
  let trimmed = false;

  for (const exercise of input.snapshot.exercises) {
    const entry = findExercise(exercise.exerciseId);
    const flagsForbidden = input.constraints
      ? exercise.contraindicationFlags.some((flag) =>
          input.constraints!.forbiddenTags.includes(flag as SafetyTag),
        )
      : false;
    if (
      !entry ||
      !isRecoveryWhitelisted(entry, input.constraints, input.population) ||
      flagsForbidden
    ) {
      trimmed = true;
      trimmedExerciseIds.push(exercise.exerciseId);
      continue;
    }
    const restricted = restrictPrescription(exercise);
    trimmed = trimmed || restricted.changed;
    kept.push(restricted.exercise);
  }

  // 单次 ≤20 分钟：动作数上限按 20 分钟 / 每动作 5 分钟（含组间休息）保守取 4
  const maxExercises = 4;
  if (kept.length > maxExercises) {
    trimmed = true;
    for (const dropped of kept.splice(maxExercises)) {
      trimmedExerciseIds.push(dropped.exerciseId);
    }
  }

  return {
    snapshot: {
      ...input.snapshot,
      exercises: kept.map((exercise, index) => ({ ...exercise, exerciseIndex: index })),
    },
    trimmed,
    trimmedExerciseIds,
    policyVersion: RECOVERY_POLICY_VERSION,
  };
}
