-- R-TRACK-001 / 0010 回滚：训练安全 v0.3
--
-- 注意：回滚会删除 legacy_migration 回填事件与安全事件新增列，
-- 冷却将回到按会话 status='aborted' + ended_at 判定（v0.2 行为）。

DROP INDEX IF EXISTS workout_safety_events_user_level_recorded_idx;
DROP INDEX IF EXISTS workout_safety_events_event_key_uq;

ALTER TABLE workout_safety_events
  DROP CONSTRAINT IF EXISTS workout_safety_events_effective_level_chk,
  DROP CONSTRAINT IF EXISTS workout_safety_events_source_chk;

ALTER TABLE workout_safety_events
  DROP COLUMN IF EXISTS server_recorded_at,
  DROP COLUMN IF EXISTS event_key,
  DROP COLUMN IF EXISTS source,
  DROP COLUMN IF EXISTS effective_level;

DROP INDEX IF EXISTS workout_sessions_ack_event_uq;

ALTER TABLE workout_sessions
  DROP CONSTRAINT IF EXISTS workout_sessions_l3_completed_chk;

UPDATE workout_sessions SET completion_rate = 0 WHERE completion_rate IS NULL;

ALTER TABLE workout_sessions
  ALTER COLUMN completion_rate SET NOT NULL;

ALTER TABLE workout_sessions
  DROP COLUMN IF EXISTS trimmed_exercise_ids,
  DROP COLUMN IF EXISTS recovery_policy_version,
  DROP COLUMN IF EXISTS recovery_trimmed,
  DROP COLUMN IF EXISTS acknowledged_safety_event_id,
  DROP COLUMN IF EXISTS safety_stop_acknowledged_at,
  DROP COLUMN IF EXISTS safety_event_id,
  DROP COLUMN IF EXISTS session_completed;

-- 恢复 v0.2 冷却索引（v0.2 语义，仅用于回滚）
CREATE INDEX IF NOT EXISTS workout_sessions_user_safety_stop_idx
  ON workout_sessions (user_id, ended_at DESC)
  WHERE status = 'aborted' AND stop_reason = 'red_flag' AND deleted_at IS NULL;
