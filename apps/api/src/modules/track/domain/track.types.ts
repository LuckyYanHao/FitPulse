import type { PlanIntensity, PlanSession } from '../../plan/domain/plan.types';
import type { Equipment, ExercisePattern } from '../../plan/rules/ruleset.types';
import type { SafetyTriggerManifest } from './safety-manifest';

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

/**
 * 历史列表只展示已结束会话（PRD HI-01/HI-03）；
 * 进行中会话通过 GET /training-sessions/current 续训，不进入历史。
 */
export const HISTORY_STATUSES = ['completed', 'aborted', 'skipped', 'auto_closed'] as const;
export type HistoryStatus = (typeof HISTORY_STATUSES)[number];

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

/**
 * 异常症状枚举（PRD v0.2 §9.2 / FB-13）。
 * 与端侧内置基线 `safety-trigger-baseline-v1`、契约 `SymptomCode` 三处同源。
 */
export const SYMPTOM_CODES = [
  'chest_pain',
  'syncope',
  'severe_dyspnea',
  'palpitations',
  'stroke_signs',
  'severe_headache',
  'vision_change',
  'severe_bleeding',
  'anaphylaxis',
  'nausea',
  'numbness',
  'pregnancy_red_flag',
  'wound_red_flag',
  'other',
] as const;
export type KnownSymptomCode = (typeof SYMPTOM_CODES)[number];
/**
 * 运行期允许出现未知症状码：服务端按 L3 处理（PRD §9.4.3 / TR-06），
 * 因此入参与存储类型放宽为 string，已知码集合用于校验与清单生成。
 */
export type SymptomCode = string;

/** 固定免责声明与版本（TBD-08 默认：v1，待法务/安全确认） */
export const TRACK_DISCLAIMER_VERSION = 'disclaimer-v1';
export const TRACK_DISCLAIMER =
  '本训练记录仅用于健身参考，不构成医疗诊断、治疗建议或用药指导。如有不适，请立即停止并咨询专业医生。';

/** 服务端触发清单版本（PRD v0.2 §9.7 TR-02） */
export const SAFETY_TRIGGER_VERSION = 'safety-trigger-v1';
/** 端侧内置冻结基线版本（PRD v0.2 §9.7 TR-01） */
export const SAFETY_TRIGGER_BASELINE_VERSION = 'safety-trigger-baseline-v1';
/** 安全文案版本（PRD v0.2 §9.6，随会话快照） */
export const SAFETY_COPY_VERSION = 'safety-copy-v1';
/** 冷却期 active_recovery 动作裁剪策略版本（PRD v0.3 §9.5.3 AR-06） */
export const RECOVERY_POLICY_VERSION = 'recovery-policy-v1';

/** 等级来源：客户端 / 服务端 / 两端取最大值（PRD §9.4.4） */
export const SAFETY_LEVEL_SOURCES = ['client', 'server', 'max'] as const;
export type SafetyLevelSource = (typeof SAFETY_LEVEL_SOURCES)[number];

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
  equipment: Equipment;
  /** 动作模式：替换动作必须同 pattern（PRD §7.5 EX-32） */
  pattern: ExercisePattern;
  /** 处方强度：替换动作强度不得高于原动作（PRD §7.5 EX-34） */
  intensity: PlanIntensity;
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
  /** 组维度完成度；`active_recovery` 与无主训练动作为 null（PRD 10.1/10.2） */
  completionRate: number | null;
  status: SessionStatus;
  /** 是否完成打卡（会话维度，与组完成度解耦） */
  sessionCompleted: boolean;
  /** 触发终止/打卡判定的安全事件 ID（若有） */
  safetyEventId: string | null;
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
  safetyCopyVersion: string;
  /** 会话内最高安全等级（只升不降，PRD §9.4.4） */
  effectiveLevel: SafetyLevel | null;
  levelSource: SafetyLevelSource | null;
  /** L3 后 24–72h 二次确认开始（PRD §9.5.2） */
  continuedAfterSafetyStop: boolean;
  /** 本次开始是否处于 L3 后 24–72h 窗口 */
  safetyCooldownNotice: boolean;
  /** N-03：24–72h 窗口内用户确认时间 */
  safetyStopAcknowledgedAt: string | null;
  /** N-03：用户确认时绑定的最近 L3 事件 ID */
  acknowledgedSafetyEventId: string | null;
  /** N-02 配套：active_recovery 是否按白名单裁剪 */
  recoveryTrimmed: boolean;
  /** 恢复裁剪策略版本 */
  recoveryPolicyVersion: string | null;
  /** 被剔除的动作 ID（不含健康值） */
  trimmedExerciseIds: string[];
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
  /** CK-11：端侧时间异常时以服务端时间落库并标记 */
  timestampCorrected: boolean;
}

export const SAFETY_LEVELS = ['none', 'L1', 'L2', 'L3'] as const;
export type SafetyLevel = (typeof SAFETY_LEVELS)[number];

export const SAFETY_ACTIONS = ['continued', 'stopped_exercise', 'aborted_session'] as const;
export type SafetyAction = (typeof SAFETY_ACTIONS)[number];

/** 安全事件来源（PRD v0.3 §15.3） */
export const SAFETY_EVENT_SOURCES = [
  'feedback',
  'finish',
  'offline_sync',
  'legacy_migration',
] as const;
export type SafetyEventSource = (typeof SAFETY_EVENT_SOURCES)[number];

export interface WorkoutSafetyEventRecord {
  id: string;
  sessionId: string;
  userId: string;
  eventType: 'pain' | 'symptom';
  level: SafetyLevel;
  /** 写后不可下调的最终等级（= level，单列以满足冷却索引） */
  effectiveLevel: SafetyLevel;
  clientLevel: SafetyLevel | null;
  serverLevel: SafetyLevel;
  levelSource: SafetyLevelSource | null;
  messageCode: string | null;
  painScore: number | null;
  painAreaEnc: string | null;
  symptomCodesEnc: string | null;
  action: SafetyAction;
  continuedAfterWarning: boolean;
  /** CK-12：离线安全停止标记，症状明细已丢失 */
  symptomDetailLost: boolean;
  reasonCategory: string | null;
  clientSeq: string | null;
  /** 幂等键：feedback:<sessionId>:<eventId> / finish:<sessionId>:<key> */
  eventKey: string | null;
  source: SafetyEventSource;
  occurredAt: string;
  /** 服务端事务提交时间：冷却唯一基准（N-02） */
  serverRecordedAt: string;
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
  /** CK-11：端侧时间异常时以服务端时间落库并标记 */
  timestampCorrected: boolean;
}

export interface TrainingProgress {
  plannedSets: number;
  completedSets: number;
  skippedSets: number;
  completionRate: number | null;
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
  safetyCopyVersion: string;
  /** 服务端下发的只读触发清单（端侧与内置基线取并集，PRD TR-02） */
  safetyTriggerManifest: SafetyTriggerManifest;
  /** 会话维度打卡结果，与组完成度解耦（PRD 10.1） */
  sessionCompleted: boolean;
  effectiveLevel: SafetyLevel | null;
  levelSource: SafetyLevelSource | null;
  continuedAfterSafetyStop: boolean;
  safetyCooldownNotice: boolean;
  safetyStopAcknowledgedAt: string | null;
  acknowledgedSafetyEventId: string | null;
  /** 最近一次安全事件（含冷却基准 server_recorded_at，不含症状明细） */
  latestSafetyEvent: {
    id: string;
    effectiveLevel: SafetyLevel;
    serverRecordedAt: string;
  } | null;
  /** 冷却状态：window=none/hard_block/confirm */
  safetyCooldown: {
    window: 'none' | '0_24h' | '24_72h';
    eventId: string | null;
    retryAfterSec: number;
  };
  recoveryTrimmed: boolean;
  recoveryPolicyVersion: string | null;
  trimmedExerciseIds: string[];
  version: number;
  exercises: SessionExerciseSnapshot[];
  sets?: TrainingSetView[];
}

export interface FinishResult {
  sessionId: string;
  status: SessionStatus;
  /** 是否完成打卡（PRD 10.1）；L3 终止与整次跳过均为 false */
  sessionCompleted: boolean;
  plannedSets: number;
  completedSets: number;
  skippedSets: number;
  /** `active_recovery` 与无主训练动作为 null（PRD 10.1/10.2） */
  completionRate: number | null;
  validCompletion: boolean;
  durationSec: number;
  sessionRpe: number;
  endedAt: string;
  effectiveLevel: SafetyLevel | null;
  safetyTriggered: boolean;
  /** finish 命中 L2 时的安全提示文案（FN-03）；未命中为 null */
  safetyNotice: string | null;
  stopReason: StopReason | null;
  safetyTriggerVersion: string;
  safetyCopyVersion: string;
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
    pattern: exercise.pattern,
    intensity: exercise.intensity,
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
