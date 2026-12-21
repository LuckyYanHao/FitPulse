-- R-TRACK-001 / 0008：训练执行与记录
--
-- 安全说明：
--   session_snapshot 为计划训练日快照（动作/组次/替代项），不含 S3 原始值；
--   pain_area_enc / symptom_codes_enc 存 AES-256-GCM 密文（AAD=sessionId:字段名），
--   疼痛部位与症状码均为 S3 敏感数据，禁止明文落库、禁止写入日志。
--
-- 一致性：
--   一人同时只允许一场 in_progress 会话（部分唯一索引兜底多实例并发）；
--   组记录以 (session_id, exercise_id, set_index) 唯一，重复提交幂等覆盖；
--   结束打卡写入 idempotency_key，重复提交返回同一结果。

CREATE TABLE IF NOT EXISTS workout_sessions (
  id                        uuid PRIMARY KEY,
  user_id                   uuid NOT NULL,
  plan_id                   uuid NOT NULL,
  plan_row_version          integer NOT NULL,
  profile_id                uuid NOT NULL,
  profile_version           integer NOT NULL,
  ruleset_version           text NOT NULL,
  week_index                smallint NOT NULL,
  day_of_week               smallint NOT NULL,
  session_key               text NOT NULL,
  session_type              text NOT NULL,
  session_title             text NOT NULL,
  session_snapshot          jsonb NOT NULL,
  planned_sets              integer NOT NULL DEFAULT 0,
  completed_sets            integer NOT NULL DEFAULT 0,
  skipped_sets              integer NOT NULL DEFAULT 0,
  completion_rate           numeric(5, 4) NOT NULL DEFAULT 0,
  status                    text NOT NULL DEFAULT 'in_progress',
  started_at                timestamptz NOT NULL,
  ended_at                  timestamptz,
  duration_sec              integer,
  session_rpe               smallint,
  pain_score                smallint,
  pain_area_enc             text,
  symptom_codes_enc         text,
  stop_reason               text,
  stale_during_session      boolean NOT NULL DEFAULT false,
  profile_changed_during    boolean NOT NULL DEFAULT false,
  ruleset_changed_during    boolean NOT NULL DEFAULT false,
  plan_superseded           boolean NOT NULL DEFAULT false,
  client                    text NOT NULL DEFAULT 'unknown',
  disclaimer_version        text NOT NULL,
  safety_trigger_version    text NOT NULL,
  version                   integer NOT NULL DEFAULT 1,
  idempotency_key           text,
  created_at                timestamptz NOT NULL DEFAULT now(),
  updated_at                timestamptz NOT NULL DEFAULT now(),
  deleted_at                timestamptz,

  CONSTRAINT workout_sessions_status_chk CHECK (
    status IN ('in_progress', 'completed', 'aborted', 'skipped', 'auto_closed')
  ),
  CONSTRAINT workout_sessions_type_chk CHECK (session_type IN ('training', 'active_recovery')),
  CONSTRAINT workout_sessions_week_chk CHECK (week_index BETWEEN 1 AND 12),
  CONSTRAINT workout_sessions_day_chk CHECK (day_of_week BETWEEN 1 AND 7),
  CONSTRAINT workout_sessions_rpe_chk CHECK (session_rpe IS NULL OR session_rpe BETWEEN 1 AND 10),
  CONSTRAINT workout_sessions_pain_chk CHECK (pain_score IS NULL OR pain_score BETWEEN 0 AND 10),
  CONSTRAINT workout_sessions_completion_chk CHECK (completion_rate BETWEEN 0 AND 1),
  CONSTRAINT workout_sessions_counts_chk CHECK (
    planned_sets >= 0 AND completed_sets >= 0 AND skipped_sets >= 0
  ),
  CONSTRAINT workout_sessions_version_chk CHECK (version >= 1),
  CONSTRAINT workout_sessions_stop_reason_chk CHECK (
    stop_reason IS NULL OR stop_reason IN ('red_flag', 'user_quit', 'timeout', 'plan_stale')
  ),
  CONSTRAINT workout_sessions_client_chk CHECK (client IN ('web', 'mini', 'unknown')),
  CONSTRAINT workout_sessions_plan_fk FOREIGN KEY (plan_id)
    REFERENCES plans (id) ON DELETE CASCADE,
  CONSTRAINT workout_sessions_profile_fk FOREIGN KEY (profile_id)
    REFERENCES profiles (id) ON DELETE CASCADE
);

-- 一人一场进行中会话
CREATE UNIQUE INDEX IF NOT EXISTS workout_sessions_user_active_uq
  ON workout_sessions (user_id)
  WHERE status = 'in_progress' AND deleted_at IS NULL;

CREATE UNIQUE INDEX IF NOT EXISTS workout_sessions_idempotency_uq
  ON workout_sessions (user_id, idempotency_key)
  WHERE idempotency_key IS NOT NULL AND deleted_at IS NULL;

CREATE INDEX IF NOT EXISTS workout_sessions_user_started_idx
  ON workout_sessions (user_id, started_at DESC)
  WHERE deleted_at IS NULL;

CREATE INDEX IF NOT EXISTS workout_sessions_plan_started_idx
  ON workout_sessions (plan_id, started_at DESC)
  WHERE deleted_at IS NULL;

CREATE INDEX IF NOT EXISTS workout_sessions_user_key_idx
  ON workout_sessions (user_id, session_key, started_at DESC)
  WHERE deleted_at IS NULL;

CREATE TABLE IF NOT EXISTS workout_set_logs (
  id                        uuid PRIMARY KEY,
  session_id                uuid NOT NULL,
  user_id                   uuid NOT NULL,
  exercise_index            smallint NOT NULL,
  exercise_id               text NOT NULL,
  exercise_name             text NOT NULL,
  set_index                 smallint NOT NULL,
  status                    text NOT NULL,
  actual_reps               smallint,
  actual_duration_sec       integer,
  actual_load_kg            numeric(6, 2),
  rpe                       smallint,
  performed_exercise_id     text,
  replaced_from_exercise_id text,
  skip_reason               text,
  recorded_at               timestamptz NOT NULL,
  created_at                timestamptz NOT NULL DEFAULT now(),
  updated_at                timestamptz NOT NULL DEFAULT now(),

  CONSTRAINT workout_set_logs_session_fk FOREIGN KEY (session_id)
    REFERENCES workout_sessions (id) ON DELETE CASCADE,
  CONSTRAINT workout_set_logs_status_chk CHECK (status IN ('completed', 'skipped')),
  CONSTRAINT workout_set_logs_set_chk CHECK (set_index >= 1),
  CONSTRAINT workout_set_logs_index_chk CHECK (exercise_index >= 0),
  CONSTRAINT workout_set_logs_rpe_chk CHECK (rpe IS NULL OR rpe BETWEEN 1 AND 10),
  CONSTRAINT workout_set_logs_reps_chk CHECK (
    actual_reps IS NULL OR actual_reps BETWEEN 0 AND 1000
  ),
  CONSTRAINT workout_set_logs_load_chk CHECK (
    actual_load_kg IS NULL OR actual_load_kg BETWEEN 0 AND 500
  ),
  CONSTRAINT workout_set_logs_skip_reason_chk CHECK (
    skip_reason IS NULL OR skip_reason IN ('too_hard', 'equipment_unavailable', 'pain', 'no_time', 'other')
  )
);

CREATE UNIQUE INDEX IF NOT EXISTS workout_set_logs_session_set_uq
  ON workout_set_logs (session_id, exercise_id, set_index);

CREATE INDEX IF NOT EXISTS workout_set_logs_session_idx
  ON workout_set_logs (session_id, exercise_index, set_index);

CREATE TABLE IF NOT EXISTS workout_safety_events (
  id                        uuid PRIMARY KEY,
  session_id                uuid NOT NULL,
  user_id                   uuid NOT NULL,
  event_type                text NOT NULL,
  level                     text NOT NULL,
  pain_score                smallint,
  pain_area_enc             text,
  symptom_codes_enc         text,
  action                    text NOT NULL,
  continued_after_warning   boolean NOT NULL DEFAULT false,
  occurred_at               timestamptz NOT NULL,
  created_at                timestamptz NOT NULL DEFAULT now(),

  CONSTRAINT workout_safety_events_session_fk FOREIGN KEY (session_id)
    REFERENCES workout_sessions (id) ON DELETE CASCADE,
  CONSTRAINT workout_safety_events_type_chk CHECK (event_type IN ('pain', 'symptom')),
  CONSTRAINT workout_safety_events_level_chk CHECK (level IN ('none', 'L1', 'L2', 'L3')),
  CONSTRAINT workout_safety_events_action_chk CHECK (
    action IN ('continued', 'stopped_exercise', 'aborted_session')
  ),
  CONSTRAINT workout_safety_events_pain_chk CHECK (
    pain_score IS NULL OR pain_score BETWEEN 0 AND 10
  )
);

CREATE INDEX IF NOT EXISTS workout_safety_events_session_idx
  ON workout_safety_events (session_id, occurred_at);

COMMENT ON TABLE workout_sessions IS 'R-TRACK-001 训练会话：版本快照 + 完成度 + 安全终止';
COMMENT ON COLUMN workout_sessions.session_snapshot IS '训练日快照（仅动作/组次/替代项，不含 S3 原值）';
COMMENT ON COLUMN workout_sessions.pain_area_enc IS 'S3 加密疼痛部位（AAD=sessionId:painArea）';
COMMENT ON COLUMN workout_sessions.symptom_codes_enc IS 'S3 加密症状码（AAD=sessionId:symptomCodes）';
COMMENT ON COLUMN workout_sessions.idempotency_key IS '结束打卡幂等键；重复提交返回同一打卡结果';
COMMENT ON TABLE workout_set_logs IS 'R-TRACK-001 组记录：按 (session, exercise, set) 幂等';
COMMENT ON TABLE workout_safety_events IS 'R-TRACK-001 不适上报与安全处置审计（S3 字段加密）';
