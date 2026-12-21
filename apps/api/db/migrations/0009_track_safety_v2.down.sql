-- 回滚 0009：移除训练安全 v0.2 新增列与索引
-- 顺序：先删约束/索引，再删列；均带 IF EXISTS，可重复执行。

DROP INDEX IF EXISTS workout_sessions_user_safety_stop_idx;

ALTER TABLE workout_safety_events
  DROP CONSTRAINT IF EXISTS workout_safety_events_client_level_chk,
  DROP CONSTRAINT IF EXISTS workout_safety_events_server_level_chk,
  DROP CONSTRAINT IF EXISTS workout_safety_events_level_source_chk;

ALTER TABLE workout_safety_events
  DROP COLUMN IF EXISTS client_level,
  DROP COLUMN IF EXISTS server_level,
  DROP COLUMN IF EXISTS level_source,
  DROP COLUMN IF EXISTS message_code,
  DROP COLUMN IF EXISTS symptom_detail_lost,
  DROP COLUMN IF EXISTS reason_category,
  DROP COLUMN IF EXISTS client_seq;

ALTER TABLE workout_set_logs
  DROP COLUMN IF EXISTS timestamp_corrected;

ALTER TABLE workout_sessions
  DROP CONSTRAINT IF EXISTS workout_sessions_effective_level_chk,
  DROP CONSTRAINT IF EXISTS workout_sessions_level_source_chk;

ALTER TABLE workout_sessions
  DROP COLUMN IF EXISTS safety_copy_version,
  DROP COLUMN IF EXISTS effective_level,
  DROP COLUMN IF EXISTS level_source,
  DROP COLUMN IF EXISTS continued_after_safety_stop,
  DROP COLUMN IF EXISTS safety_cooldown_notice;
