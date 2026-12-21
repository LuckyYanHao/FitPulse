import type {
  WorkoutSafetyEventRecord,
  WorkoutSessionRecord,
  WorkoutSetRecord,
} from '../../src/modules/track/domain/track.types';
import type {
  AbortPatch,
  CreateSessionOutcome,
  FinishOutcome,
  LatestSafetyEventRow,
  RecordSetInput,
  RecordSetOutcome,
  SessionHistoryFilter,
  SessionHistoryRow,
  SessionStatsRow,
  SessionTerminalPatch,
} from '../../src/modules/track/training-session.repository';
import { TrainingSessionRepository } from '../../src/modules/track/training-session.repository';

/** 内存训练记录仓储（测试专用）：语义与 PG 实现保持一致 */
export class InMemoryTrainingSessionRepository extends TrainingSessionRepository {
  readonly sessions = new Map<string, WorkoutSessionRecord>();
  readonly sets = new Map<string, Map<string, WorkoutSetRecord>>();
  readonly events: WorkoutSafetyEventRecord[] = [];
  /** 故障注入：模拟事件已提交、会话更新失败（N-02 sessionUpdatePending） */
  failNextSessionUpdate = false;
  /** 故障注入：模拟事件写入失败，整个上报返回 503（N-02/FN-07） */
  failNextEventAppend = false;

  async create(session: WorkoutSessionRecord): Promise<CreateSessionOutcome> {
    const active = [...this.sessions.values()].find(
      (item) => item.userId === session.userId && item.status === 'in_progress',
    );
    if (active) {
      return { status: 'active_exists' };
    }
    if (
      session.idempotencyKey &&
      [...this.sessions.values()].some(
        (item) => item.userId === session.userId && item.idempotencyKey === session.idempotencyKey,
      )
    ) {
      return { status: 'idempotency_conflict' };
    }
    const stored = structuredClone(session);
    this.sessions.set(stored.id, stored);
    this.sets.set(stored.id, new Map());
    return { status: 'ok', session: structuredClone(stored) };
  }

  async findByIdForOwner(sessionId: string, userId: string): Promise<WorkoutSessionRecord | null> {
    const session = this.sessions.get(sessionId);
    return session && session.userId === userId ? structuredClone(session) : null;
  }

  async findActiveByUserId(userId: string): Promise<WorkoutSessionRecord | null> {
    const active = [...this.sessions.values()].find(
      (item) => item.userId === userId && item.status === 'in_progress',
    );
    return active ? structuredClone(active) : null;
  }

  async findByIdempotencyKey(
    userId: string,
    idempotencyKey: string,
  ): Promise<WorkoutSessionRecord | null> {
    const found = [...this.sessions.values()].find(
      (item) => item.userId === userId && item.idempotencyKey === idempotencyKey,
    );
    return found ? structuredClone(found) : null;
  }

  async listSets(sessionId: string): Promise<WorkoutSetRecord[]> {
    const bucket = this.sets.get(sessionId);
    if (!bucket) {
      return [];
    }
    return [...bucket.values()]
      .sort(
        (left, right) => left.exerciseIndex - right.exerciseIndex || left.setIndex - right.setIndex,
      )
      .map((item) => structuredClone(item));
  }

  async listSafetyEvents(sessionId: string): Promise<WorkoutSafetyEventRecord[]> {
    return this.events
      .filter((event) => event.sessionId === sessionId)
      .map((event) => structuredClone(event));
  }

  async recordSet(input: RecordSetInput): Promise<RecordSetOutcome> {
    const session = this.sessions.get(input.sessionId);
    if (!session || session.userId !== input.userId) {
      return { status: 'not_found' };
    }
    if (session.status !== 'in_progress') {
      return { status: 'state_conflict' };
    }
    const bucket = this.sets.get(input.sessionId) ?? new Map<string, WorkoutSetRecord>();
    const key = `${input.set.exerciseId}:${input.set.setIndex}`;
    bucket.set(key, structuredClone(input.set));
    this.sets.set(input.sessionId, bucket);

    const all = [...bucket.values()];
    session.completedSets = all.filter((item) => item.status === 'completed').length;
    session.skippedSets = all.filter((item) => item.status === 'skipped').length;
    session.completionRate =
      session.plannedSets === 0
        ? null
        : Math.round((session.completedSets / session.plannedSets) * 10_000) / 10_000;
    this.sessions.set(session.id, session);
    return {
      status: 'ok',
      set: structuredClone(input.set),
      session: structuredClone(session),
    };
  }

  async updateMetrics(input: {
    sessionId: string;
    userId: string;
    sessionRpe?: number | null;
    painScore?: number | null;
    painAreaEnc?: string | null;
    symptomCodesEnc?: string | null;
  }): Promise<void> {
    const session = this.sessions.get(input.sessionId);
    if (!session || session.userId !== input.userId || session.status !== 'in_progress') {
      return;
    }
    if (input.sessionRpe !== undefined && input.sessionRpe !== null) {
      session.sessionRpe = input.sessionRpe;
    }
    if (input.painScore !== undefined && input.painScore !== null) {
      session.painScore = input.painScore;
    }
    if (input.painAreaEnc !== undefined && input.painAreaEnc !== null) {
      session.painAreaEnc = input.painAreaEnc;
    }
    if (input.symptomCodesEnc !== undefined && input.symptomCodesEnc !== null) {
      session.symptomCodesEnc = input.symptomCodesEnc;
    }
  }

  async abort(input: {
    sessionId: string;
    userId: string;
    patch: AbortPatch;
  }): Promise<WorkoutSessionRecord | null> {
    if (this.failNextSessionUpdate) {
      this.failNextSessionUpdate = false;
      throw new Error('模拟会话更新失败（事件已提交）');
    }
    const session = this.sessions.get(input.sessionId);
    if (!session || session.userId !== input.userId || session.status !== 'in_progress') {
      return null;
    }
    applyAbort(session, input.patch);
    this.sessions.set(session.id, session);
    return structuredClone(session);
  }

  async finish(input: {
    sessionId: string;
    userId: string;
    expectedVersion: number;
    patch: SessionTerminalPatch;
    skippedSets: WorkoutSetRecord[];
  }): Promise<FinishOutcome> {
    const session = this.sessions.get(input.sessionId);
    if (!session || session.userId !== input.userId) {
      return { status: 'not_found' };
    }
    if (session.status !== 'in_progress') {
      return { status: 'state_conflict' };
    }
    if (session.version !== input.expectedVersion) {
      return { status: 'version_conflict', currentVersion: session.version };
    }
    const bucket = this.sets.get(session.id) ?? new Map<string, WorkoutSetRecord>();
    for (const set of input.skippedSets) {
      const key = `${set.exerciseId}:${set.setIndex}`;
      if (!bucket.has(key)) {
        bucket.set(key, structuredClone(set));
      }
    }
    this.sets.set(session.id, bucket);
    applyTerminal(session, input.patch);
    this.sessions.set(session.id, session);
    return { status: 'ok', session: structuredClone(session) };
  }

  async appendSafetyEvent(event: WorkoutSafetyEventRecord): Promise<void> {
    if (this.failNextEventAppend) {
      this.failNextEventAppend = false;
      throw new Error('模拟安全事件写入失败');
    }
    if (event.eventKey && this.events.some((item) => item.eventKey === event.eventKey)) {
      return;
    }
    this.events.push(structuredClone(event));
  }

  async findSafetyEventById(
    sessionId: string,
    eventId: string,
  ): Promise<WorkoutSafetyEventRecord | null> {
    const found = this.events.find(
      (event) => event.sessionId === sessionId && event.id === eventId,
    );
    return found ? structuredClone(found) : null;
  }

  async findLatestSafetyEvent(userId: string): Promise<LatestSafetyEventRow | null> {
    const latest = this.events
      .filter((event) => event.userId === userId && event.effectiveLevel === 'L3')
      .sort((left, right) => right.serverRecordedAt.localeCompare(left.serverRecordedAt))[0];
    if (!latest) {
      return null;
    }
    return {
      eventId: latest.id,
      sessionId: latest.sessionId,
      serverRecordedAt: latest.serverRecordedAt,
      effectiveLevel: latest.effectiveLevel,
    };
  }

  async escalateSafetyLevel(input: {
    sessionId: string;
    userId: string;
    level: WorkoutSessionRecord['effectiveLevel'];
    source: WorkoutSessionRecord['levelSource'];
  }): Promise<void> {
    const session = this.sessions.get(input.sessionId);
    if (!session || session.userId !== input.userId || !input.level || input.level === 'none') {
      return;
    }
    const rank = { none: 0, L1: 1, L2: 2, L3: 3 } as const;
    if (session.effectiveLevel === null || rank[input.level] > rank[session.effectiveLevel]) {
      session.effectiveLevel = input.level;
      session.levelSource = input.source;
      this.sessions.set(session.id, session);
    }
  }

  async listForStats(
    userId: string,
    planId: string,
    fromIso: string,
    toIso: string,
  ): Promise<SessionStatsRow[]> {
    const from = Date.parse(fromIso);
    const to = Date.parse(toIso);
    return [...this.sessions.values()]
      .filter((session) => {
        const started = Date.parse(session.startedAt);
        return (
          session.userId === userId && session.planId === planId && started >= from && started < to
        );
      })
      .sort((left, right) => left.startedAt.localeCompare(right.startedAt))
      .map((session) => ({
        id: session.id,
        status: session.status,
        completionRate: session.completionRate,
        durationSec: session.durationSec,
        completedSets: session.completedSets,
        sessionRpe: session.sessionRpe,
        painScore: session.painScore,
        startedAt: session.startedAt,
        weekIndex: session.weekIndex,
      }));
  }

  async listHistory(filter: SessionHistoryFilter): Promise<SessionHistoryRow[]> {
    const from = filter.fromIso ? Date.parse(filter.fromIso) : null;
    const to = filter.toIso ? Date.parse(filter.toIso) : null;
    return [...this.sessions.values()]
      .filter((session) => {
        if (session.userId !== filter.userId || session.status === 'in_progress') {
          return false;
        }
        if (filter.status && session.status !== filter.status) {
          return false;
        }
        const started = Date.parse(session.startedAt);
        if (from !== null && started < from) {
          return false;
        }
        if (to !== null && started >= to) {
          return false;
        }
        if (filter.cursor) {
          if (session.startedAt > filter.cursor.startedAt) {
            return false;
          }
          if (session.startedAt === filter.cursor.startedAt && session.id >= filter.cursor.id) {
            return false;
          }
        }
        return true;
      })
      .sort((left, right) =>
        left.startedAt === right.startedAt
          ? right.id.localeCompare(left.id)
          : right.startedAt.localeCompare(left.startedAt),
      )
      .slice(0, filter.limit)
      .map((session) => ({
        id: session.id,
        planId: session.planId,
        planVersion: session.planRowVersion,
        weekIndex: session.weekIndex,
        dayOfWeek: session.dayOfWeek,
        sessionTitle: session.sessionTitle,
        sessionType: session.sessionType,
        status: session.status,
        completionRate: session.completionRate,
        plannedSets: session.plannedSets,
        completedSets: session.completedSets,
        durationSec: session.durationSec,
        sessionRpe: session.sessionRpe,
        startedAt: session.startedAt,
        endedAt: session.endedAt,
        planSuperseded: session.planSuperseded,
        effectiveLevel: session.effectiveLevel,
        safetyEventId: session.safetyEventId,
        stopReason: session.stopReason,
      }));
  }

  async markStale(input: {
    sessionId: string;
    userId: string;
    profileChanged?: boolean;
    rulesetChanged?: boolean;
    planSuperseded?: boolean;
  }): Promise<void> {
    const session = this.sessions.get(input.sessionId);
    if (!session || session.userId !== input.userId || session.status !== 'in_progress') {
      return;
    }
    session.staleDuringSession = true;
    session.profileChangedDuring ||= input.profileChanged ?? false;
    session.rulesetChangedDuring ||= input.rulesetChanged ?? false;
    session.planSuperseded ||= input.planSuperseded ?? false;
  }
}

function applyTerminal(session: WorkoutSessionRecord, patch: SessionTerminalPatch): void {
  session.status = patch.status;
  session.sessionCompleted = patch.sessionCompleted;
  session.safetyEventId = patch.safetyEventId;
  session.endedAt = patch.endedAt;
  session.durationSec = patch.durationSec;
  session.sessionRpe = patch.sessionRpe;
  session.painScore = patch.painScore;
  session.painAreaEnc = patch.painAreaEnc;
  session.symptomCodesEnc = patch.symptomCodesEnc;
  session.completedSets = patch.completedSets;
  session.skippedSets = patch.skippedSets;
  session.completionRate = patch.completionRate;
  session.stopReason = patch.stopReason;
  session.idempotencyKey = patch.idempotencyKey;
  session.version += 1;
}

function applyAbort(session: WorkoutSessionRecord, patch: AbortPatch): void {
  session.status = 'aborted';
  session.sessionCompleted = false;
  if (patch.safetyEventId) {
    session.safetyEventId = patch.safetyEventId;
  }
  session.endedAt = patch.endedAt;
  session.durationSec = patch.durationSec;
  session.stopReason = patch.stopReason;
  session.completedSets = patch.completedSets;
  session.skippedSets = patch.skippedSets;
  session.completionRate = patch.completionRate;
  session.sessionRpe = patch.sessionRpe ?? session.sessionRpe;
  session.painScore = patch.painScore ?? session.painScore;
  session.painAreaEnc = patch.painAreaEnc ?? session.painAreaEnc;
  session.symptomCodesEnc = patch.symptomCodesEnc ?? session.symptomCodesEnc;
  session.version += 1;
}
