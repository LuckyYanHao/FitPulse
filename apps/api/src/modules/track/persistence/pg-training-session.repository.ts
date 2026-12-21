import { Inject, Injectable } from '@nestjs/common';
import { randomUUID } from 'node:crypto';
import type { Pool, PoolClient } from 'pg';
import { PG_POOL } from '../../../database/database.module';
import type {
  SessionSnapshot,
  SessionStatus,
  SessionType,
  SetStatus,
  SkipReason,
  StopReason,
  TrackClient,
  WorkoutSafetyEventRecord,
  WorkoutSessionRecord,
  WorkoutSetRecord,
} from '../domain/track.types';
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
} from '../training-session.repository';
import { TrainingSessionRepository } from '../training-session.repository';

const SESSION_COLUMNS = `
  id, user_id, plan_id, plan_row_version, profile_id, profile_version, ruleset_version,
  week_index, day_of_week, session_key, session_type, session_title, session_snapshot,
  planned_sets, completed_sets, skipped_sets, completion_rate, status, session_completed,
  safety_event_id, started_at, ended_at,
  duration_sec, session_rpe, pain_score, pain_area_enc, symptom_codes_enc, stop_reason,
  stale_during_session, profile_changed_during, ruleset_changed_during, plan_superseded,
  client, disclaimer_version, safety_trigger_version, safety_copy_version, effective_level,
  level_source, continued_after_safety_stop, safety_cooldown_notice,
  safety_stop_acknowledged_at, acknowledged_safety_event_id,
  recovery_trimmed, recovery_policy_version, trimmed_exercise_ids,
  version, idempotency_key
`;

interface SessionRow {
  id: string;
  user_id: string;
  plan_id: string;
  plan_row_version: number;
  profile_id: string;
  profile_version: number;
  ruleset_version: string;
  week_index: number;
  day_of_week: number;
  session_key: string;
  session_type: SessionType;
  session_title: string;
  session_snapshot: SessionSnapshot;
  planned_sets: number;
  completed_sets: number;
  skipped_sets: number;
  completion_rate: string | number | null;
  status: SessionStatus;
  session_completed: boolean;
  safety_event_id: string | null;
  started_at: Date;
  ended_at: Date | null;
  duration_sec: number | null;
  session_rpe: number | null;
  pain_score: number | null;
  pain_area_enc: string | null;
  symptom_codes_enc: string | null;
  stop_reason: StopReason | null;
  stale_during_session: boolean;
  profile_changed_during: boolean;
  ruleset_changed_during: boolean;
  plan_superseded: boolean;
  client: TrackClient;
  disclaimer_version: string;
  safety_trigger_version: string;
  safety_copy_version: string;
  effective_level: WorkoutSessionRecord['effectiveLevel'];
  level_source: WorkoutSessionRecord['levelSource'];
  continued_after_safety_stop: boolean;
  safety_cooldown_notice: boolean;
  safety_stop_acknowledged_at: Date | null;
  acknowledged_safety_event_id: string | null;
  recovery_trimmed: boolean;
  recovery_policy_version: string | null;
  trimmed_exercise_ids: string[] | null;
  version: number;
  idempotency_key: string | null;
}

interface SetRow {
  session_id: string;
  exercise_index: number;
  exercise_id: string;
  exercise_name: string;
  set_index: number;
  status: SetStatus;
  actual_reps: number | null;
  actual_duration_sec: number | null;
  actual_load_kg: string | number | null;
  rpe: number | null;
  performed_exercise_id: string | null;
  replaced_from_exercise_id: string | null;
  skip_reason: SkipReason | null;
  recorded_at: Date;
  timestamp_corrected: boolean;
}

interface EventRow {
  id: string;
  session_id: string;
  user_id: string;
  event_type: WorkoutSafetyEventRecord['eventType'];
  level: WorkoutSafetyEventRecord['level'];
  effective_level: WorkoutSafetyEventRecord['effectiveLevel'];
  client_level: WorkoutSafetyEventRecord['clientLevel'];
  server_level: WorkoutSafetyEventRecord['serverLevel'];
  level_source: WorkoutSafetyEventRecord['levelSource'];
  message_code: string | null;
  pain_score: number | null;
  pain_area_enc: string | null;
  symptom_codes_enc: string | null;
  action: WorkoutSafetyEventRecord['action'];
  continued_after_warning: boolean;
  symptom_detail_lost: boolean;
  reason_category: string | null;
  client_seq: string | null;
  event_key: string | null;
  source: WorkoutSafetyEventRecord['source'];
  occurred_at: Date;
  server_recorded_at: Date;
}

const SET_COLUMNS = `
  session_id, exercise_index, exercise_id, exercise_name, set_index, status,
  actual_reps, actual_duration_sec, actual_load_kg, rpe, performed_exercise_id,
  replaced_from_exercise_id, skip_reason, recorded_at, timestamp_corrected
`;

const EVENT_COLUMNS = `
  id, session_id, user_id, event_type, level, effective_level, client_level, server_level,
  level_source, message_code, pain_score, pain_area_enc, symptom_codes_enc, action,
  continued_after_warning, symptom_detail_lost, reason_category, client_seq, event_key,
  source, occurred_at, server_recorded_at
`;

/** 唯一索引冲突码 */
const UNIQUE_VIOLATION = '23505';

@Injectable()
export class PgTrainingSessionRepository extends TrainingSessionRepository {
  constructor(@Inject(PG_POOL) private readonly pool: Pool) {
    super();
  }

  async create(session: WorkoutSessionRecord): Promise<CreateSessionOutcome> {
    try {
      const result = await this.pool.query<SessionRow>(
        `INSERT INTO workout_sessions (
           id, user_id, plan_id, plan_row_version, profile_id, profile_version, ruleset_version,
           week_index, day_of_week, session_key, session_type, session_title, session_snapshot,
           planned_sets, completed_sets, skipped_sets, completion_rate, status, session_completed,
           safety_event_id, started_at,
           stale_during_session, profile_changed_during, ruleset_changed_during, plan_superseded,
           client, disclaimer_version, safety_trigger_version, safety_copy_version,
           effective_level, level_source, continued_after_safety_stop, safety_cooldown_notice,
           safety_stop_acknowledged_at, acknowledged_safety_event_id,
           recovery_trimmed, recovery_policy_version, trimmed_exercise_ids,
           version, idempotency_key
         ) VALUES (
           $1, $2, $3, $4, $5, $6, $7,
           $8, $9, $10, $11, $12, $13,
           $14, 0, 0, $15, 'in_progress', false,
           NULL, $16,
           false, false, false, false,
           $17, $18, $19, $20,
           NULL, NULL, $21, $22,
           $23, $24,
           $25, $26, $27,
           1, $28
         )
         RETURNING ${SESSION_COLUMNS}`,
        [
          session.id,
          session.userId,
          session.planId,
          session.planRowVersion,
          session.profileId,
          session.profileVersion,
          session.rulesetVersion,
          session.weekIndex,
          session.dayOfWeek,
          session.sessionKey,
          session.sessionType,
          session.sessionTitle,
          JSON.stringify(session.snapshot),
          session.plannedSets,
          session.completionRate,
          session.startedAt,
          session.client,
          session.disclaimerVersion,
          session.safetyTriggerVersion,
          session.safetyCopyVersion,
          session.continuedAfterSafetyStop,
          session.safetyCooldownNotice,
          session.safetyStopAcknowledgedAt,
          session.acknowledgedSafetyEventId,
          session.recoveryTrimmed,
          session.recoveryPolicyVersion,
          session.trimmedExerciseIds,
          session.idempotencyKey,
        ],
      );
      const row = result.rows[0];
      if (!row) {
        throw new Error('会话写入未返回记录');
      }
      return { status: 'ok', session: mapSession(row) };
    } catch (error) {
      const code = (error as { code?: string }).code;
      const constraint = (error as { constraint?: string }).constraint ?? '';
      if (code === UNIQUE_VIOLATION) {
        if (constraint.includes('active')) {
          return { status: 'active_exists' };
        }
        if (constraint.includes('idempotency') || constraint.includes('session_key')) {
          return { status: 'idempotency_conflict' };
        }
      }
      throw error;
    }
  }

  async findByIdForOwner(sessionId: string, userId: string): Promise<WorkoutSessionRecord | null> {
    const result = await this.pool.query<SessionRow>(
      `SELECT ${SESSION_COLUMNS} FROM workout_sessions
        WHERE id = $1 AND user_id = $2 AND deleted_at IS NULL`,
      [sessionId, userId],
    );
    const row = result.rows[0];
    return row ? mapSession(row) : null;
  }

  async findActiveByUserId(userId: string): Promise<WorkoutSessionRecord | null> {
    const result = await this.pool.query<SessionRow>(
      `SELECT ${SESSION_COLUMNS} FROM workout_sessions
        WHERE user_id = $1 AND status = 'in_progress' AND deleted_at IS NULL
        ORDER BY started_at DESC LIMIT 1`,
      [userId],
    );
    const row = result.rows[0];
    return row ? mapSession(row) : null;
  }

  async findByIdempotencyKey(
    userId: string,
    idempotencyKey: string,
  ): Promise<WorkoutSessionRecord | null> {
    const result = await this.pool.query<SessionRow>(
      `SELECT ${SESSION_COLUMNS} FROM workout_sessions
        WHERE user_id = $1 AND idempotency_key = $2 AND deleted_at IS NULL
        ORDER BY created_at DESC LIMIT 1`,
      [userId, idempotencyKey],
    );
    const row = result.rows[0];
    return row ? mapSession(row) : null;
  }

  async listSets(sessionId: string): Promise<WorkoutSetRecord[]> {
    const result = await this.pool.query<SetRow>(
      `SELECT ${SET_COLUMNS} FROM workout_set_logs
        WHERE session_id = $1 ORDER BY exercise_index, set_index`,
      [sessionId],
    );
    return result.rows.map(mapSet);
  }

  async listSafetyEvents(sessionId: string): Promise<WorkoutSafetyEventRecord[]> {
    const result = await this.pool.query<EventRow>(
      `SELECT ${EVENT_COLUMNS}
         FROM workout_safety_events
        WHERE session_id = $1 ORDER BY occurred_at`,
      [sessionId],
    );
    return result.rows.map(mapEvent);
  }

  async findSafetyEventById(
    sessionId: string,
    eventId: string,
  ): Promise<WorkoutSafetyEventRecord | null> {
    const result = await this.pool.query<EventRow>(
      `SELECT ${EVENT_COLUMNS}
         FROM workout_safety_events
        WHERE session_id = $1 AND id = $2`,
      [sessionId, eventId],
    );
    const row = result.rows[0];
    return row ? mapEvent(row) : null;
  }

  async findLatestSafetyEvent(userId: string): Promise<LatestSafetyEventRow | null> {
    const result = await this.pool.query<{
      id: string;
      session_id: string;
      server_recorded_at: Date;
      effective_level: string;
    }>(
      `SELECT id, session_id, server_recorded_at, effective_level
         FROM workout_safety_events
        WHERE user_id = $1 AND effective_level = 'L3'
        ORDER BY server_recorded_at DESC, created_at DESC
        LIMIT 1`,
      [userId],
    );
    const row = result.rows[0];
    if (!row) {
      return null;
    }
    return {
      eventId: row.id,
      sessionId: row.session_id,
      serverRecordedAt: row.server_recorded_at.toISOString(),
      effectiveLevel: row.effective_level,
    };
  }

  async escalateSafetyLevel(input: {
    sessionId: string;
    userId: string;
    level: WorkoutSessionRecord['effectiveLevel'];
    source: WorkoutSessionRecord['levelSource'];
  }): Promise<void> {
    if (!input.level || input.level === 'none') {
      return;
    }
    await this.pool.query(
      `UPDATE workout_sessions SET
         level_source = CASE
           WHEN effective_level IS NULL
             OR (effective_level = 'L1' AND $3 IN ('L2', 'L3'))
             OR (effective_level = 'L2' AND $3 = 'L3')
           THEN $4 ELSE level_source END,
         effective_level = CASE
           WHEN effective_level IS NULL THEN $3
           WHEN effective_level = 'L1' AND $3 IN ('L2', 'L3') THEN $3
           WHEN effective_level = 'L2' AND $3 = 'L3' THEN $3
           ELSE effective_level END,
         updated_at = now()
       WHERE id = $1 AND user_id = $2 AND deleted_at IS NULL`,
      [input.sessionId, input.userId, input.level, input.source],
    );
  }

  async recordSet(input: RecordSetInput): Promise<RecordSetOutcome> {
    const client = await this.pool.connect();
    try {
      await client.query('BEGIN');
      const locked = await client.query<{ status: SessionStatus }>(
        `SELECT status FROM workout_sessions
          WHERE id = $1 AND user_id = $2 AND deleted_at IS NULL FOR UPDATE`,
        [input.sessionId, input.userId],
      );
      const current = locked.rows[0];
      if (!current) {
        await client.query('ROLLBACK');
        return { status: 'not_found' };
      }
      if (current.status !== 'in_progress') {
        await client.query('ROLLBACK');
        return { status: 'state_conflict' };
      }

      const set = input.set;
      const saved = await client.query<SetRow>(
        `INSERT INTO workout_set_logs (
           id, session_id, user_id, exercise_index, exercise_id, exercise_name, set_index, status,
           actual_reps, actual_duration_sec, actual_load_kg, rpe, performed_exercise_id,
           replaced_from_exercise_id, skip_reason, recorded_at, timestamp_corrected
         ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17)
         ON CONFLICT (session_id, exercise_id, set_index) DO UPDATE SET
           exercise_index = EXCLUDED.exercise_index,
           exercise_name = EXCLUDED.exercise_name,
           status = EXCLUDED.status,
           actual_reps = EXCLUDED.actual_reps,
           actual_duration_sec = EXCLUDED.actual_duration_sec,
           actual_load_kg = EXCLUDED.actual_load_kg,
           rpe = EXCLUDED.rpe,
           performed_exercise_id = EXCLUDED.performed_exercise_id,
           replaced_from_exercise_id = EXCLUDED.replaced_from_exercise_id,
           skip_reason = EXCLUDED.skip_reason,
           recorded_at = EXCLUDED.recorded_at,
           timestamp_corrected = EXCLUDED.timestamp_corrected,
           updated_at = now()
         RETURNING ${SET_COLUMNS}`,
        [
          randomUUID(),
          set.sessionId,
          input.userId,
          set.exerciseIndex,
          set.exerciseId,
          set.exerciseName,
          set.setIndex,
          set.status,
          set.actualReps,
          set.actualDurationSec,
          set.actualLoadKg,
          set.rpe,
          set.performedExerciseId,
          set.replacedFromExerciseId,
          set.skipReason,
          set.recordedAt,
          set.timestampCorrected,
        ],
      );

      const updated = await client.query<SessionRow>(
        `UPDATE workout_sessions s SET
           completed_sets = counts.completed,
           skipped_sets = counts.skipped,
           completion_rate = CASE WHEN s.planned_sets = 0 THEN NULL
             ELSE round(counts.completed::numeric / s.planned_sets, 4) END,
           updated_at = now()
         FROM (
           SELECT
             count(*) FILTER (WHERE status = 'completed') AS completed,
             count(*) FILTER (WHERE status = 'skipped') AS skipped
           FROM workout_set_logs WHERE session_id = $1
         ) counts
         WHERE s.id = $1 AND s.user_id = $2 AND s.status = 'in_progress' AND s.deleted_at IS NULL
         RETURNING ${SESSION_COLUMNS}`,
        [input.sessionId, input.userId],
      );
      const sessionRow = updated.rows[0];
      const setRow = saved.rows[0];
      if (!sessionRow || !setRow) {
        await client.query('ROLLBACK');
        return { status: 'state_conflict' };
      }
      await client.query('COMMIT');
      return { status: 'ok', set: mapSet(setRow), session: mapSession(sessionRow) };
    } catch (error) {
      await client.query('ROLLBACK');
      throw error;
    } finally {
      client.release();
    }
  }

  async updateMetrics(input: {
    sessionId: string;
    userId: string;
    sessionRpe?: number | null;
    painScore?: number | null;
    painAreaEnc?: string | null;
    symptomCodesEnc?: string | null;
  }): Promise<void> {
    await this.pool.query(
      `UPDATE workout_sessions SET
         session_rpe = COALESCE($3, session_rpe),
         pain_score = COALESCE($4, pain_score),
         pain_area_enc = COALESCE($5, pain_area_enc),
         symptom_codes_enc = COALESCE($6, symptom_codes_enc),
         updated_at = now()
       WHERE id = $1 AND user_id = $2 AND status = 'in_progress' AND deleted_at IS NULL`,
      [
        input.sessionId,
        input.userId,
        input.sessionRpe ?? null,
        input.painScore ?? null,
        input.painAreaEnc ?? null,
        input.symptomCodesEnc ?? null,
      ],
    );
  }

  async abort(input: {
    sessionId: string;
    userId: string;
    patch: AbortPatch;
  }): Promise<WorkoutSessionRecord | null> {
    const patch = input.patch;
    const result = await this.pool.query<SessionRow>(
      `UPDATE workout_sessions SET
         status = 'aborted',
         session_completed = false,
         safety_event_id = COALESCE($13, safety_event_id),
         ended_at = $3,
         duration_sec = $4,
         stop_reason = $5,
         completed_sets = $6,
         skipped_sets = $7,
         completion_rate = $8,
         session_rpe = COALESCE($9, session_rpe),
         pain_score = COALESCE($10, pain_score),
         pain_area_enc = COALESCE($11, pain_area_enc),
         symptom_codes_enc = COALESCE($12, symptom_codes_enc),
         version = version + 1,
         updated_at = now()
       WHERE id = $1 AND user_id = $2 AND status = 'in_progress' AND deleted_at IS NULL
       RETURNING ${SESSION_COLUMNS}`,
      [
        input.sessionId,
        input.userId,
        patch.endedAt,
        patch.durationSec,
        patch.stopReason,
        patch.completedSets,
        patch.skippedSets,
        patch.completionRate,
        patch.sessionRpe,
        patch.painScore,
        patch.painAreaEnc,
        patch.symptomCodesEnc,
        patch.safetyEventId ?? null,
      ],
    );
    const row = result.rows[0];
    return row ? mapSession(row) : null;
  }

  async finish(input: {
    sessionId: string;
    userId: string;
    expectedVersion: number;
    patch: SessionTerminalPatch;
    skippedSets: WorkoutSetRecord[];
  }): Promise<FinishOutcome> {
    const client = await this.pool.connect();
    try {
      await client.query('BEGIN');
      const locked = await client.query<{ status: SessionStatus; version: number }>(
        `SELECT status, version FROM workout_sessions
          WHERE id = $1 AND user_id = $2 AND deleted_at IS NULL FOR UPDATE`,
        [input.sessionId, input.userId],
      );
      const current = locked.rows[0];
      if (!current) {
        await client.query('ROLLBACK');
        return { status: 'not_found' };
      }
      if (current.status !== 'in_progress') {
        await client.query('ROLLBACK');
        return { status: 'state_conflict' };
      }
      if (current.version !== input.expectedVersion) {
        await client.query('ROLLBACK');
        return { status: 'version_conflict', currentVersion: current.version };
      }

      for (const set of input.skippedSets) {
        await this.insertSkippedSet(client, set, input.userId);
      }

      const patch = input.patch;
      const updated = await client.query<SessionRow>(
        `UPDATE workout_sessions SET
           status = $3,
           session_completed = $15,
           safety_event_id = $16,
           ended_at = $4,
           duration_sec = $5,
           session_rpe = $6,
           pain_score = $7,
           pain_area_enc = $8,
           symptom_codes_enc = $9,
           stop_reason = $10,
           completed_sets = $11,
           skipped_sets = $12,
           completion_rate = $13,
           idempotency_key = $14,
           version = version + 1,
           updated_at = now()
         WHERE id = $1 AND user_id = $2 AND status = 'in_progress' AND deleted_at IS NULL
         RETURNING ${SESSION_COLUMNS}`,
        [
          input.sessionId,
          input.userId,
          patch.status,
          patch.endedAt,
          patch.durationSec,
          patch.sessionRpe,
          patch.painScore,
          patch.painAreaEnc,
          patch.symptomCodesEnc,
          patch.stopReason,
          patch.completedSets,
          patch.skippedSets,
          patch.completionRate,
          patch.idempotencyKey,
          patch.sessionCompleted,
          patch.safetyEventId,
        ],
      );
      const row = updated.rows[0];
      if (!row) {
        await client.query('ROLLBACK');
        return { status: 'state_conflict' };
      }
      await client.query('COMMIT');
      return { status: 'ok', session: mapSession(row) };
    } catch (error) {
      await client.query('ROLLBACK');
      throw error;
    } finally {
      client.release();
    }
  }

  private async insertSkippedSet(
    client: PoolClient,
    set: WorkoutSetRecord,
    userId: string,
  ): Promise<void> {
    await client.query(
      `INSERT INTO workout_set_logs (
         id, session_id, user_id, exercise_index, exercise_id, exercise_name, set_index, status,
         actual_reps, actual_duration_sec, actual_load_kg, rpe, performed_exercise_id,
         replaced_from_exercise_id, skip_reason, recorded_at, timestamp_corrected
       ) VALUES ($1,$2,$3,$4,$5,$6,$7,'skipped',NULL,NULL,NULL,NULL,NULL,NULL,NULL,$8,false)
       ON CONFLICT (session_id, exercise_id, set_index) DO NOTHING`,
      [
        randomUUID(),
        set.sessionId,
        userId,
        set.exerciseIndex,
        set.exerciseId,
        set.exerciseName,
        set.setIndex,
        set.recordedAt,
      ],
    );
  }

  async appendSafetyEvent(event: WorkoutSafetyEventRecord): Promise<void> {
    await this.pool.query(
      `INSERT INTO workout_safety_events (
         id, session_id, user_id, event_type, level, effective_level, client_level, server_level,
         level_source, message_code, pain_score, pain_area_enc, symptom_codes_enc, action,
         continued_after_warning, symptom_detail_lost, reason_category, client_seq, event_key,
         source, occurred_at, server_recorded_at
       ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,$18,$19,$20,$21,$22)
       ON CONFLICT (event_key) DO NOTHING`,
      [
        event.id,
        event.sessionId,
        event.userId,
        event.eventType,
        event.level,
        event.effectiveLevel,
        event.clientLevel,
        event.serverLevel,
        event.levelSource,
        event.messageCode,
        event.painScore,
        event.painAreaEnc,
        event.symptomCodesEnc,
        event.action,
        event.continuedAfterWarning,
        event.symptomDetailLost,
        event.reasonCategory,
        event.clientSeq,
        event.eventKey,
        event.source,
        event.occurredAt,
        event.serverRecordedAt,
      ],
    );
  }

  async listForStats(
    userId: string,
    planId: string,
    fromIso: string,
    toIso: string,
  ): Promise<SessionStatsRow[]> {
    const result = await this.pool.query<{
      id: string;
      status: string;
      completion_rate: string | number | null;
      duration_sec: number | null;
      completed_sets: number;
      session_rpe: number | null;
      pain_score: number | null;
      started_at: Date;
      week_index: number;
    }>(
      `SELECT id, status, completion_rate, duration_sec, completed_sets, session_rpe,
              pain_score, started_at, week_index
         FROM workout_sessions
        WHERE user_id = $1 AND plan_id = $2 AND deleted_at IS NULL
          AND started_at >= $3 AND started_at < $4
        ORDER BY started_at`,
      [userId, planId, fromIso, toIso],
    );
    return result.rows.map((row) => ({
      id: row.id,
      status: row.status,
      completionRate: row.completion_rate === null ? null : Number(row.completion_rate),
      durationSec: row.duration_sec,
      completedSets: row.completed_sets,
      sessionRpe: row.session_rpe,
      painScore: row.pain_score,
      startedAt: row.started_at.toISOString(),
      weekIndex: row.week_index,
    }));
  }

  async listHistory(filter: SessionHistoryFilter): Promise<SessionHistoryRow[]> {
    const result = await this.pool.query<{
      id: string;
      plan_id: string;
      plan_row_version: number;
      week_index: number;
      day_of_week: number;
      session_title: string;
      session_type: SessionType;
      status: SessionStatus;
      completion_rate: string | number | null;
      planned_sets: number;
      completed_sets: number;
      duration_sec: number | null;
      session_rpe: number | null;
      started_at: Date;
      ended_at: Date | null;
      plan_superseded: boolean;
      effective_level: SessionHistoryRow['effectiveLevel'];
      safety_event_id: string | null;
      stop_reason: StopReason | null;
    }>(
      `SELECT s.id, s.plan_id, s.plan_row_version, s.week_index, s.day_of_week,
              s.session_title, s.session_type, s.status, s.completion_rate,
              s.planned_sets, s.completed_sets, s.duration_sec, s.session_rpe,
              s.started_at, s.ended_at,
              COALESCE(p.status = 'superseded', false) AS plan_superseded,
              s.effective_level, s.safety_event_id, s.stop_reason
         FROM workout_sessions s
         LEFT JOIN plans p ON p.id = s.plan_id
        WHERE s.user_id = $1
          AND s.deleted_at IS NULL
          AND s.status <> 'in_progress'
          AND ($2::timestamptz IS NULL OR s.started_at >= $2)
          AND ($3::timestamptz IS NULL OR s.started_at < $3)
          AND ($4::text IS NULL OR s.status = $4)
          AND (
            $5::timestamptz IS NULL
            OR (s.started_at, s.id) < ($5::timestamptz, $6::uuid)
          )
        ORDER BY s.started_at DESC, s.id DESC
        LIMIT $7`,
      [
        filter.userId,
        filter.fromIso,
        filter.toIso,
        filter.status,
        filter.cursor?.startedAt ?? null,
        filter.cursor?.id ?? null,
        filter.limit,
      ],
    );

    return result.rows.map((row) => ({
      id: row.id,
      planId: row.plan_id,
      planVersion: row.plan_row_version,
      weekIndex: row.week_index,
      dayOfWeek: row.day_of_week,
      sessionTitle: row.session_title,
      sessionType: row.session_type,
      status: row.status,
      completionRate: row.completion_rate === null ? null : Number(row.completion_rate),
      plannedSets: row.planned_sets,
      completedSets: row.completed_sets,
      durationSec: row.duration_sec,
      sessionRpe: row.session_rpe,
      startedAt: row.started_at.toISOString(),
      endedAt: row.ended_at ? row.ended_at.toISOString() : null,
      planSuperseded: row.plan_superseded,
      effectiveLevel: row.effective_level,
      safetyEventId: row.safety_event_id,
      stopReason: row.stop_reason,
    }));
  }

  async markStale(input: {
    sessionId: string;
    userId: string;
    profileChanged?: boolean;
    rulesetChanged?: boolean;
    planSuperseded?: boolean;
  }): Promise<void> {
    await this.pool.query(
      `UPDATE workout_sessions SET
         stale_during_session = true,
         profile_changed_during = profile_changed_during OR $3,
         ruleset_changed_during = ruleset_changed_during OR $4,
         plan_superseded = plan_superseded OR $5,
         updated_at = now()
       WHERE id = $1 AND user_id = $2 AND status = 'in_progress' AND deleted_at IS NULL`,
      [
        input.sessionId,
        input.userId,
        input.profileChanged ?? false,
        input.rulesetChanged ?? false,
        input.planSuperseded ?? false,
      ],
    );
  }
}

function mapSession(row: SessionRow): WorkoutSessionRecord {
  return {
    id: row.id,
    userId: row.user_id,
    planId: row.plan_id,
    planRowVersion: row.plan_row_version,
    profileId: row.profile_id,
    profileVersion: row.profile_version,
    rulesetVersion: row.ruleset_version,
    weekIndex: row.week_index,
    dayOfWeek: row.day_of_week,
    sessionKey: row.session_key,
    sessionType: row.session_type,
    sessionTitle: row.session_title,
    snapshot: row.session_snapshot,
    plannedSets: row.planned_sets,
    completedSets: row.completed_sets,
    skippedSets: row.skipped_sets,
    completionRate: row.completion_rate === null ? null : Number(row.completion_rate),
    status: row.status,
    sessionCompleted: row.session_completed,
    safetyEventId: row.safety_event_id,
    startedAt: row.started_at.toISOString(),
    endedAt: row.ended_at ? row.ended_at.toISOString() : null,
    durationSec: row.duration_sec,
    sessionRpe: row.session_rpe,
    painScore: row.pain_score,
    painAreaEnc: row.pain_area_enc,
    symptomCodesEnc: row.symptom_codes_enc,
    stopReason: row.stop_reason,
    staleDuringSession: row.stale_during_session,
    profileChangedDuring: row.profile_changed_during,
    rulesetChangedDuring: row.ruleset_changed_during,
    planSuperseded: row.plan_superseded,
    client: row.client,
    disclaimerVersion: row.disclaimer_version,
    safetyTriggerVersion: row.safety_trigger_version,
    safetyCopyVersion: row.safety_copy_version,
    effectiveLevel: row.effective_level,
    levelSource: row.level_source,
    continuedAfterSafetyStop: row.continued_after_safety_stop,
    safetyCooldownNotice: row.safety_cooldown_notice,
    safetyStopAcknowledgedAt: row.safety_stop_acknowledged_at
      ? row.safety_stop_acknowledged_at.toISOString()
      : null,
    acknowledgedSafetyEventId: row.acknowledged_safety_event_id,
    recoveryTrimmed: row.recovery_trimmed,
    recoveryPolicyVersion: row.recovery_policy_version,
    trimmedExerciseIds: row.trimmed_exercise_ids ?? [],
    version: row.version,
    idempotencyKey: row.idempotency_key,
  };
}

function mapSet(row: SetRow): WorkoutSetRecord {
  return {
    sessionId: row.session_id,
    exerciseIndex: row.exercise_index,
    exerciseId: row.exercise_id,
    exerciseName: row.exercise_name,
    setIndex: row.set_index,
    status: row.status,
    actualReps: row.actual_reps,
    actualDurationSec: row.actual_duration_sec,
    actualLoadKg: row.actual_load_kg === null ? null : Number(row.actual_load_kg),
    rpe: row.rpe,
    performedExerciseId: row.performed_exercise_id,
    replacedFromExerciseId: row.replaced_from_exercise_id,
    skipReason: row.skip_reason,
    recordedAt: row.recorded_at.toISOString(),
    timestampCorrected: row.timestamp_corrected,
  };
}

function mapEvent(row: EventRow): WorkoutSafetyEventRecord {
  return {
    id: row.id,
    sessionId: row.session_id,
    userId: row.user_id,
    eventType: row.event_type,
    level: row.level,
    effectiveLevel: row.effective_level ?? row.level,
    clientLevel: row.client_level,
    serverLevel: row.server_level,
    levelSource: row.level_source,
    messageCode: row.message_code,
    painScore: row.pain_score,
    painAreaEnc: row.pain_area_enc,
    symptomCodesEnc: row.symptom_codes_enc,
    action: row.action,
    continuedAfterWarning: row.continued_after_warning,
    symptomDetailLost: row.symptom_detail_lost,
    reasonCategory: row.reason_category,
    clientSeq: row.client_seq,
    eventKey: row.event_key,
    source: row.source,
    occurredAt: row.occurred_at.toISOString(),
    serverRecordedAt: row.server_recorded_at.toISOString(),
  };
}
