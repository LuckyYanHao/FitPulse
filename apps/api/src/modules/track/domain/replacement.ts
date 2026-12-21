import { findExercise } from '../../plan/domain/action-library';
import type { ActionLibraryExercise, PlanIntensity } from '../../plan/domain/plan.types';
import type { Equipment, ExercisePattern, SafetyTag } from '../../plan/rules/ruleset.types';
import type { SessionStatus, SetStatus } from './track.types';

/**
 * 替换动作拒绝集 RP-01～RP-10（PRD v0.2 §7.5 EX-36 / S-13）。
 * 仅计划内 alternatives 可进入候选；服务端按动作库标签全量重验，不信任端侧。
 */
export const REPLACEMENT_REJECTION_CODES = [
  'RP-01',
  'RP-02',
  'RP-03',
  'RP-04',
  'RP-05',
  'RP-06',
  'RP-07',
  'RP-08',
  'RP-09',
  'RP-10',
] as const;
export type ReplacementRejectionCode = (typeof REPLACEMENT_REJECTION_CODES)[number];

export interface ReplacementInput {
  performedExerciseId: string;
  alternativeIds: string[];
  original: {
    exerciseId: string;
    pattern: ExercisePattern;
    equipment: Equipment;
    intensity: PlanIntensity | null;
  };
  /** 由当前画像 + 规则集求得的禁令标签 */
  forbiddenTags: readonly SafetyTag[];
  /** 计划限制等级：medical_clearance_required 时禁止任何替换 */
  restrictionLevel?: string | null;
  sessionStatus: SessionStatus;
  /** 已存在的同组记录（用于 RP-08 已完成组回溯） */
  existingSet?: { status: SetStatus; performedExerciseId: string | null } | null;
  /** 端侧上传了强度/组数/等级等越权字段 */
  clientPrescribedFields?: boolean;
}

export type ReplacementDecision =
  | {
      allowed: true;
      exercise: ActionLibraryExercise;
      validatedTags: SafetyTag[];
    }
  | {
      allowed: false;
      code: ReplacementRejectionCode;
      message: string;
    };

const EQUIPMENT_RANK: Record<Equipment, number> = {
  bodyweight: 0,
  band: 1,
  dumbbell: 2,
  kettlebell: 2,
  machine: 2,
  cardio_machine: 2,
  barbell: 3,
};

const IMPACT_RANK: Record<ActionLibraryExercise['impact'], number> = {
  low: 1,
  moderate: 2,
  high: 3,
};

const HIGH_INTENSITY_TAGS: readonly SafetyTag[] = [
  'max_load',
  'percent_1rm',
  'one_rm_test',
  'jump',
  'sprint',
  'hiit',
];

/** 动作库强度档：impact + 负重 + 高冲击标签；仅用于“不高于原动作”比较 */
export function libraryIntensityRank(
  entry: Pick<ActionLibraryExercise, 'impact' | 'loaded' | 'safetyTags'>,
): number {
  const boost = entry.safetyTags.some((tag) => HIGH_INTENSITY_TAGS.includes(tag)) ? 2 : 0;
  return IMPACT_RANK[entry.impact] + (entry.loaded ? 2 : 0) + boost;
}

/** 处方强度档：缺省按中等处理 */
export function prescriptionIntensityRank(intensity: PlanIntensity | null | undefined): number {
  if (!intensity) {
    return 3;
  }
  if (intensity.type === 'percent_1rm') {
    return intensity.max >= 70 ? 7 : 5;
  }
  if (intensity.type === 'rpe') {
    return intensity.max >= 8 ? 5 : intensity.max >= 6 ? 4 : 3;
  }
  return 4;
}

/**
 * 全量重验：顺序即拒绝优先级。
 * RP-10 越权字段由调用方单独映射为 400 CLIENT_PAYLOAD_INVALID（CK-08），
 * 其余拒绝码返回 409 REPLACEMENT_NOT_ALLOWED。
 */
export function validateReplacement(input: ReplacementInput): ReplacementDecision {
  if (input.clientPrescribedFields) {
    return reject('RP-10', '端侧不得上传强度、组数或安全等级');
  }
  if (input.sessionStatus !== 'in_progress') {
    return reject('RP-09', '会话不在进行中，不能替换动作');
  }
  if (input.performedExerciseId !== input.original.exerciseId) {
    if (!input.alternativeIds.includes(input.performedExerciseId)) {
      return reject('RP-01', '替换动作不在计划 alternatives 内');
    }
  }

  const entry = findExercise(input.performedExerciseId);
  if (!entry) {
    return reject('RP-02', '动作库中查不到该动作');
  }

  if (
    input.existingSet &&
    input.existingSet.status === 'completed' &&
    (input.existingSet.performedExerciseId ?? input.original.exerciseId) !==
      input.performedExerciseId
  ) {
    return reject('RP-08', '已完成组不可回溯替换');
  }

  if (input.restrictionLevel === 'medical_clearance_required') {
    return reject('RP-07', '当前画像需医疗许可，禁止替换动作');
  }

  if (entry.safetyTags.some((tag) => input.forbiddenTags.includes(tag))) {
    return reject('RP-03', '该动作命中当前画像的安全禁令');
  }

  if (entry.pattern !== input.original.pattern) {
    return reject('RP-05', '替换动作必须与原动作同 pattern');
  }

  if (EQUIPMENT_RANK[entry.equipment] > EQUIPMENT_RANK[input.original.equipment]) {
    return reject('RP-04', '替换动作器械档位高于原动作');
  }

  const originalEntry = findExercise(input.original.exerciseId);
  const originalRank = Math.max(
    originalEntry ? libraryIntensityRank(originalEntry) : 0,
    prescriptionIntensityRank(input.original.intensity),
  );
  if (libraryIntensityRank(entry) > originalRank) {
    return reject('RP-06', '替换动作强度高于原动作');
  }

  return {
    allowed: true,
    exercise: entry,
    validatedTags: [...entry.safetyTags],
  };
}

function reject(code: ReplacementRejectionCode, message: string): ReplacementDecision {
  return { allowed: false, code, message };
}
