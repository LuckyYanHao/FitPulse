import type { PlanSession } from '../../plan/domain/plan.types';

/** 会话状态机（PRD 7.2）；终态不可回到 in_progress */
export const SESSION_STATUSES = [
  'in_progress',
  'completed',
  'aborted',
  'skipped',
  'auto_closed',
] as const;
export type SessionStatus = (typeof SESSION_STATUSES)[number];

export const SET_STATUSES = ['completed', 'skipped'] as const;
export type SetStatus = (typeof SET_STATUSES)[number];

export const SESSION_TYPES = ['training', 'active_recovery'] as const;
export type SessionType = (typeof SESSION_TYPES)[number];

export const SKIP_REASONS = [
  'too_hard',
  'equipment_unavailable',
  'pain',
  'no_time',
  'other',
] as const;
export type SkipReason = (typeof SKIP_REASONS)[number];

export const STOP_REASONS = ['red_flag', 'user_quit', 'timeout', 'plan_stale'] as const;
export type StopReason = (typeof STOP_REASONS)[number];

export const CLIENTS = ['web', 'mini', 'unknown'] as const;
export type TrackClient = (typeof CLIENTS)[number];

/** 疼痛部位枚举（PRD FB-12，不采集自由文本） */
export const PAIN_AREAS = [
  'chest',
  'head',
  'neck',
  'shoulder',
  'lower_back',
  'elbow',
  'wrist',
  'hip',
  'knee',
  'ankle',
  'abdomen',
  'other',
] as const;
export type PainArea = (typeof PAIN_AREAS)[number];

/** 异常症状枚举（PRD FB-13） */
export const SYMPTOM_CODES = [
  'chest_pain',
  'syncope',
  'severe_dyspnea',
  'palpitations',
  'nausea',
  'numbness',
  'other',
] as const;
export type SymptomCode = (typeof SYMPTOM_CODES)[number];

/** 固定免责声明与版本（TBD-08 默认：v1，待法务/安全确认） */
export const TRACK_DISCLAIMER_VERSION = 'disclaimer-v1';
export const TRACK_DISCLAIMER =
  '本训练记录仅用于健身参考，不构成医疗诊断、治疗建议或用药指导。如有不适，请立即停止并咨询专业医生。';

/** 端侧离线触发清单版本（TBD-13 默认） */
export const SAFETY_TRIGGER_VERSION = 'safety-trigger-v1';

/** 会话快照：防止计划重新生成后历史无法还原（PRD VR-03） */
export interface SessionExerciseSnapshot {
  /** 主训练区块内 0 基下标，与组记录 exerciseIndex 对应 */
  exerciseIndex: number;
  exerciseId: string;
  name: string;
  sets: number;
  reps: { min: number; max: number } | null;
  durationSec: number | null;
  restSec: number;
  equipment: string;
  alternatives: Array<{ exerciseId: string; name: string }>;
  contraindicationFlags: string[];
}

export interface SessionSnapshot {
  title: string;
  sessionType: SessionType;
  exercises: SessionExerciseSnapshot[];
}

export interface WorkoutSessionRecord {
  id: string;
  userId: string;
  planId: string;
  planRowVersion: number;
  profileId: string;
  profileVersion: number;
  rulesetVersion: string;
  weekIndex: number;
  dayOfWeek: number;
  /** 稳定身份 `planId:weekIndex:dayOfWeek`（PRD VR-01） */
  sessionKey: string;
  sessionType: SessionType;
  sessionTitle: string;
  snapshot: SessionSnapshot;
  plannedSets: number;
  completedSets: number;
  skippedSets: number;
  completionRate: number;
  status: SessionStatus;
  startedAt: string;
  endedAt: string | null;
  durationSec: number | null;
  sessionRpe: number | null;
  painScore: number | null;
  /** S3：AES-GCM 密文（AAD = sessionId:painArea） */
  painAreaEnc: string | null;
  /** S3：AES-GCM 密文（AAD = sessionId:symptomCodes） */
  symptomCodesEnc: string | null;
  stopReason: StopReason | null;
  staleDuringSession: boolean;
  profileChangedDuring: boolean;
  rulesetChangedDuring: boolean;
  planSuperseded: boolean;
  client: TrackClient;
  disclaimerVersion: string;
  safetyTriggerVersion: string;
  version: number;
  idempotencyKey: string | null;
}

export interface WorkoutSetRecord {
  sessionId: string;
  exerciseIndex: number;
  exerciseId: string;
  exerciseName: string;
  setIndex: number;
  status: SetStatus;
  actualReps: number | null;
  actualDurationSec: number | null;
  actualLoadKg: number | null;
  rpe: number | null;
  performedExerciseId: string | null;
  replacedFromExerciseId: string | null;
  skipReason: SkipReason | null;
  recordedAt: string;
}

export const SAFETY_LEVELS = ['none', 'L1', 'L2', 'L3'] as const;
export type SafetyLevel = (typeof SAFETY_LEVELS)[number];

export const SAFETY_ACTIONS = ['continued', 'stopped_exercise', 'aborted_session'] as const;
export type SafetyAction = (typeof SAFETY_ACTIONS)[number];

export interface WorkoutSafetyEventRecord {
  id: string;
  sessionId: string;
  userId: string;
  eventType: 'pain' | 'symptom';
  level: SafetyLevel;
  painScore: number | null;
  painAreaEnc: string | null;
  symptomCodesEnc: string | null;
  action: SafetyAction;
  continuedAfterWarning: boolean;
  occurredAt: string;
}

export interface TrainingSetView {
  exerciseIndex: number;
  exerciseId: string;
  exerciseName: string;
  setIndex: number;
  status: SetStatus;
  actualReps: number | null;
  actualDurationSec: number | null;
  actualLoadKg: number | null;
  rpe: number | null;
  performedExerciseId: string | null;
  replacedFromExerciseId: string | null;
  skipReason: SkipReason | null;
  recordedAt: string;
}

export interface TrainingProgress {
  plannedSets: number;
  completedSets: number;
  skippedSets: number;
  completionRate: number;
}

export interface TrainingSessionView extends TrainingProgress {
  id: string;
  /** 与 id 相同的显式会话标识（端侧契约用名） */
  sessionId: string;
  sessionKey: string;
  status: SessionStatus;
  planId: string;
  planVersion: number;
  profileVersion: number;
  rulesetVersion: string;
  weekIndex: number;
  dayOfWeek: number;
  sessionTitle: string;
  sessionType: SessionType;
  startedAt: string;
  endedAt: string | null;
  durationSec: number | null;
  sessionRpe: number | null;
  painScore: number | null;
  painArea: PainArea | null;
  symptomCodes: SymptomCode[];
  stopReason: StopReason | null;
  staleDuringSession: boolean;
  profileChangedDuring: boolean;
  rulesetChangedDuring: boolean;
  planSuperseded: boolean;
  client: TrackClient;
  disclaimer: string;
  disclaimerVersion: string;
  safetyTriggerVersion: string;
  version: number;
  exercises: SessionExerciseSnapshot[];
  sets?: TrainingSetView[];
}

export interface FinishResult {
  sessionId: string;
  status: SessionStatus;
  plannedSets: number;
  completedSets: number;
  skippedSets: number;
  completionRate: number;
  validCompletion: boolean;
  durationSec: number;
  sessionRpe: number;
  endedAt: string;
  safetyTriggered: boolean;
  stopReason: StopReason | null;
  disclaimer: string;
}

/** 从计划训练日生成快照：仅主训练区块参与组记录与分母 */
export function buildSessionSnapshot(session: PlanSession): SessionSnapshot {
  const main = session.blocks.find((block) => block.type === 'main');
  const exercises = (main?.exercises ?? []).map((exercise, index) => ({
    exerciseIndex: index,
    exerciseId: exercise.exerciseId,
    name: exercise.name,
    sets: exercise.sets,
    reps: exercise.reps ?? null,
    durationSec: exercise.durationSec ?? null,
    restSec: exercise.restSec,
    equipment: exercise.equipment,
    alternatives: exercise.alternatives.map((item) => ({
      exerciseId: item.exerciseId,
      name: item.name,
    })),
    contraindicationFlags: [...exercise.contraindicationFlags],
  }));

  return {
    title: session.title,
    sessionType: session.sessionType,
    exercises,
  };
}

/** 计划组数：主训练动作 sets 之和；恢复日为 0（PRD 10.1/10.2） */
export function countPlannedSets(snapshot: SessionSnapshot): number {
  return snapshot.exercises.reduce((total, exercise) => total + exercise.sets, 0);
}
