-- R-TRACK-001 / 0009：训练安全 v0.2（PRD v0.2 安全评审闭环）
--
-- 变更目的：
--   1) 会话快照安全文案版本、会话内最高安全等级与来源、L3 冷却二次确认标记；
--   2) 安全事件记录端侧等级/服务端等级/最终等级、文案码、离线标记与补传序号；
--   3) 组记录标记端侧时间校正（CK-11）。
--
-- 安全说明：
--   仅新增枚举/标记列，不引入新的 S3 明文列；症状与疼痛仍只落 *_enc 密文列。

ALTER TABLE workout_sessions
  ADD COLUMN IF NOT EXISTS safety_copy_version text NOT NULL DEFAULT 'safety-copy-v1',
  ADD COLUMN IF NOT EXISTS effective_level text,
  ADD COLUMN IF NOT EXISTS level_source text,
  ADD COLUMN IF NOT EXISTS continued_after_safety_stop boolean NOT NULL DEFAULT false,
  ADD COLUMN IF NOT EXISTS safety_cooldown_notice boolean NOT NULL DEFAULT false;

ALTER TABLE workout_sessions
  DROP CONSTRAINT IF EXISTS workout_sessions_effective_level_chk,
  DROP CONSTRAINT IF EXISTS workout_sessions_level_source_chk;

ALTER TABLE workout_sessions
  ADD CONSTRAINT workout_sessions_effective_level_chk CHECK (
    effective_level IS NULL OR effective_level IN ('L1', 'L2', 'L3')
  ),
  ADD CONSTRAINT workout_sessions_level_source_chk CHECK (
    level_source IS NULL OR level_source IN ('client', 'server', 'max')
  );

ALTER TABLE workout_set_logs
  ADD COLUMN IF NOT EXISTS timestamp_corrected boolean NOT NULL DEFAULT false;

ALTER TABLE workout_safety_events
  ADD COLUMN IF NOT EXISTS client_level text,
  ADD COLUMN IF NOT EXISTS server_level text,
  ADD COLUMN IF NOT EXISTS level_source text,
  ADD COLUMN IF NOT EXISTS message_code text,
  ADD COLUMN IF NOT EXISTS symptom_detail_lost boolean NOT NULL DEFAULT false,
  ADD COLUMN IF NOT EXISTS reason_category text,
  ADD COLUMN IF NOT EXISTS client_seq text;

ALTER TABLE workout_safety_events
  DROP CONSTRAINT IF EXISTS workout_safety_events_client_level_chk,
  DROP CONSTRAINT IF EXISTS workout_safety_events_server_level_chk,
  DROP CONSTRAINT IF EXISTS workout_safety_events_level_source_chk;

ALTER TABLE workout_safety_events
  ADD CONSTRAINT workout_safety_events_client_level_chk CHECK (
    client_level IS NULL OR client_level IN ('L1', 'L2', 'L3')
  ),
  ADD CONSTRAINT workout_safety_events_server_level_chk CHECK (
    server_level IS NULL OR server_level IN ('none', 'L1', 'L2', 'L3')
  ),
  ADD CONSTRAINT workout_safety_events_level_source_chk CHECK (
    level_source IS NULL OR level_source IN ('client', 'server', 'max')
  );

-- 冷却判定：最近一次 L3 安全终止（服务端 endedAt 为基准）
CREATE INDEX IF NOT EXISTS workout_sessions_user_safety_stop_idx
  ON workout_sessions (user_id, ended_at DESC)
  WHERE status = 'aborted' AND stop_reason = 'red_flag' AND deleted_at IS NULL;

COMMENT ON COLUMN workout_sessions.safety_copy_version IS '会话安全文案版本（PRD v0.2 safety-copy-v1）';
COMMENT ON COLUMN workout_sessions.effective_level IS '会话内最高安全等级，只升不降';
COMMENT ON COLUMN workout_sessions.level_source IS '等级来源 client/server/max';
COMMENT ON COLUMN workout_sessions.continued_after_safety_stop IS 'L3 后 24–72h 二次确认开始';
COMMENT ON COLUMN workout_sessions.safety_cooldown_notice IS '本次开始处于 L3 后 24–72h 冷却提示窗口';
COMMENT ON COLUMN workout_set_logs.timestamp_corrected IS 'CK-11：端侧时间异常，已按服务端时间落库';
COMMENT ON COLUMN workout_safety_events.symptom_detail_lost IS 'CK-12：离线安全停止标记，症状明细已丢失';
COMMENT ON COLUMN workout_safety_events.client_seq IS 'CK-14：端侧补传序号（不含健康值）';
