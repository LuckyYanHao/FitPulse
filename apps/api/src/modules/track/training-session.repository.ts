import type {
  SafetyLevel,
  SafetyLevelSource,
  StopReason,
  WorkoutSafetyEventRecord,
  WorkoutSessionRecord,
  WorkoutSetRecord,
} from './domain/track.types';

export interface RecordSetInput {
  sessionId: string;
  userId: string;
  set: WorkoutSetRecord;
}

export type RecordSetOutcome =
  | { status: 'ok'; set: WorkoutSetRecord; session: WorkoutSessionRecord }
  | { status: 'not_found' }
  | { status: 'state_conflict' };

export interface SessionTerminalPatch {
  status: 'completed' | 'aborted' | 'skipped' | 'auto_closed';
  endedAt: string;
  durationSec: number;
  sessionRpe: number;
  painScore: number;
  painAreaEnc: string | null;
  symptomCodesEnc: string | null;
  completedSets: number;
  skippedSets: number;
  completionRate: number;
  stopReason: StopReason | null;
  idempotencyKey: string | null;
}

export type FinishOutcome =
  | { status: 'ok'; session: WorkoutSessionRecord }
  | { status: 'not_found' }
  | { status: 'state_conflict' }
  | { status: 'version_conflict'; currentVersion: number };

export interface AbortPatch {
  endedAt: string;
  durationSec: number;
  stopReason: StopReason;
  completedSets: number;
  skippedSets: number;
  completionRate: number;
  sessionRpe: number | null;
  painScore: number | null;
  painAreaEnc: string | null;
  symptomCodesEnc: string | null;
  effectiveLevel?: SafetyLevel | null;
  levelSource?: SafetyLevelSource | null;
}

export interface SafetyStopRow {
  sessionId: string;
  /** 服务端 endedAt；缺失时回退 abortedAt（PRD §9.5.2 窗口基准） */
  endedAt: string | null;
  effectiveLevel: string | null;
}

export interface SessionStatsRow {
  id: string;
  status: string;
  completionRate: number;
  durationSec: number | null;
  completedSets: number;
  sessionRpe: number | null;
  painScore: number | null;
  startedAt: string;
  weekIndex: number;
}

export type CreateSessionOutcome =
  | { status: 'ok'; session: WorkoutSessionRecord }
  | { status: 'active_exists' }
  | { status: 'idempotency_conflict' };

/**
 * 训练记录仓储端口。
 * 所有读写强制 `user_id` 条件（owner 校验下沉），防止越权读取他人会话。
 */
export abstract class TrainingSessionRepository {
  abstract create(session: WorkoutSessionRecord): Promise<CreateSessionOutcome>;

  abstract findByIdForOwner(
    sessionId: string,
    userId: string,
  ): Promise<WorkoutSessionRecord | null>;

  abstract findActiveByUserId(userId: string): Promise<WorkoutSessionRecord | null>;

  abstract findByIdempotencyKey(
    userId: string,
    idempotencyKey: string,
  ): Promise<WorkoutSessionRecord | null>;

  abstract listSets(sessionId: string): Promise<WorkoutSetRecord[]>;

  abstract listSafetyEvents(sessionId: string): Promise<WorkoutSafetyEventRecord[]>;

  /** 幂等写入单组，并在同一事务内重算完成组/跳过组/完成度 */
  abstract recordSet(input: RecordSetInput): Promise<RecordSetOutcome>;

  /** 进行中会话的轻量指标更新（RPE 等），终态不生效 */
  abstract updateMetrics(input: {
    sessionId: string;
    userId: string;
    sessionRpe?: number | null;
    painScore?: number | null;
    painAreaEnc?: string | null;
    symptomCodesEnc?: string | null;
  }): Promise<void>;

  /** 不适上报时的会话级中止（仅 in_progress 可中止） */
  abstract abort(input: {
    sessionId: string;
    userId: string;
    patch: AbortPatch;
  }): Promise<WorkoutSessionRecord | null>;

  /** 结束打卡：补齐未记录组为 skipped，写入终态并校验版本 */
  abstract finish(input: {
    sessionId: string;
    userId: string;
    expectedVersion: number;
    patch: SessionTerminalPatch;
    skippedSets: WorkoutSetRecord[];
  }): Promise<FinishOutcome>;

  abstract appendSafetyEvent(event: WorkoutSafetyEventRecord): Promise<void>;

  /** 事件去重（feedback eventId 重放返回既有结果） */
  abstract findSafetyEventById(
    sessionId: string,
    eventId: string,
  ): Promise<WorkoutSafetyEventRecord | null>;

  /** 最近一次 L3 安全终止（冷却窗口基准，服务端时间） */
  abstract findLastSafetyStop(userId: string): Promise<SafetyStopRow | null>;

  /** 会话安全等级只升不降（PRD §9.4.4） */
  abstract escalateSafetyLevel(input: {
    sessionId: string;
    userId: string;
    level: SafetyLevel;
    source: SafetyLevelSource | null;
  }): Promise<void>;

  abstract listForStats(
    userId: string,
    planId: string,
    fromIso: string,
    toIso: string,
  ): Promise<SessionStatsRow[]>;

  /** 会话期间画像/规则/计划变化标记（不中断当前会话） */
  abstract markStale(input: {
    sessionId: string;
    userId: string;
    profileChanged?: boolean;
    rulesetChanged?: boolean;
    planSuperseded?: boolean;
  }): Promise<void>;
}
