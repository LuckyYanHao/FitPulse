-- R-TRACK-001 / 0010：训练安全 v0.3（PRD v0.3 N-01～N-04）
--
-- 变更目的：
--   1) 冷却唯一数据源改为 workout_safety_events.effective_level='L3' 的 server_recorded_at（N-02）；
--   2) 会话新增 24–72h 二次确认凭证、恢复训练裁剪、打卡完成标记（N-03 / AR-06）；
--   3) 安全事件新增 effective_level / source / event_key / server_recorded_at 与冷却索引；
--   4) 历史 stop_reason='red_flag' 且无事件的会话一次性回填为 L3 事件（source=legacy_migration）。
--
-- 安全说明：
--   仅新增枚举/时间/标记列，不引入新的 S3 明文列；症状与疼痛仍只落 *_enc 密文列。
--   server_recorded_at 是服务端事务提交时间，是冷却唯一基准，禁止回填为端侧 occurredAt。

ALTER TABLE workout_sessions
  ADD COLUMN IF NOT EXISTS session_completed boolean,
  ADD COLUMN IF NOT EXISTS safety_event_id uuid,
  ADD COLUMN IF NOT EXISTS safety_stop_acknowledged_at timestamptz,
  ADD COLUMN IF NOT EXISTS acknowledged_safety_event_id uuid,
  ADD COLUMN IF NOT EXISTS recovery_trimmed boolean NOT NULL DEFAULT false,
  ADD COLUMN IF NOT EXISTS recovery_policy_version text,
  ADD COLUMN IF NOT EXISTS trimmed_exercise_ids text[];

-- 回填打卡完成标记：历史 completed 会话视为已打卡
UPDATE workout_sessions
   SET session_completed = (status = 'completed')
 WHERE session_completed IS NULL;

ALTER TABLE workout_sessions
  ALTER COLUMN session_completed SET DEFAULT false,
  ALTER COLUMN session_completed SET NOT NULL,
  ALTER COLUMN completion_rate DROP NOT NULL;

-- 恢复日与无主训练动作：completionRate 必须为 null，不得用 1/0 冒充（PRD 10.1/10.2、AR-08）
UPDATE workout_sessions
   SET completion_rate = NULL
 WHERE session_type = 'active_recovery' OR planned_sets = 0;

ALTER TABLE workout_sessions
  DROP CONSTRAINT IF EXISTS workout_sessions_l3_completed_chk;
ALTER TABLE workout_sessions
  ADD CONSTRAINT workout_sessions_l3_completed_chk CHECK (
    effective_level IS DISTINCT FROM 'L3' OR session_completed = false
  );

-- 同一 L3 事件不得被重复确认（N-03）
CREATE UNIQUE INDEX IF NOT EXISTS workout_sessions_ack_event_uq
  ON workout_sessions (user_id, acknowledged_safety_event_id)
  WHERE acknowledged_safety_event_id IS NOT NULL;

ALTER TABLE workout_safety_events
  ADD COLUMN IF NOT EXISTS effective_level text,
  ADD COLUMN IF NOT EXISTS source text,
  ADD COLUMN IF NOT EXISTS event_key text,
  ADD COLUMN IF NOT EXISTS server_recorded_at timestamptz;

-- 无任何上报的事件（level='none'）不构成安全事实，删除后再收紧 NOT NULL
DELETE FROM workout_safety_events WHERE level = 'none';
UPDATE workout_safety_events SET effective_level = level WHERE effective_level IS NULL;
UPDATE workout_safety_events SET source = 'feedback' WHERE source IS NULL;
UPDATE workout_safety_events
   SET server_recorded_at = created_at
 WHERE server_recorded_at IS NULL;
UPDATE workout_safety_events
   SET event_key = 'legacy:' || id::text
 WHERE event_key IS NULL;

ALTER TABLE workout_safety_events
  ALTER COLUMN source SET DEFAULT 'feedback',
  ALTER COLUMN source SET NOT NULL,
  ALTER COLUMN effective_level SET NOT NULL,
  ALTER COLUMN server_recorded_at SET DEFAULT now(),
  ALTER COLUMN server_recorded_at SET NOT NULL,
  ALTER COLUMN event_key SET NOT NULL;

ALTER TABLE workout_safety_events
  DROP CONSTRAINT IF EXISTS workout_safety_events_effective_level_chk,
  DROP CONSTRAINT IF EXISTS workout_safety_events_source_chk;

ALTER TABLE workout_safety_events
  ADD CONSTRAINT workout_safety_events_effective_level_chk CHECK (
    effective_level IN ('L1', 'L2', 'L3')
  ),
  ADD CONSTRAINT workout_safety_events_source_chk CHECK (
    source IN ('feedback', 'finish', 'offline_sync', 'legacy_migration')
  );

CREATE UNIQUE INDEX IF NOT EXISTS workout_safety_events_event_key_uq
  ON workout_safety_events (event_key);

-- 冷却查询唯一索引（N-02）
CREATE INDEX IF NOT EXISTS workout_safety_events_user_level_recorded_idx
  ON workout_safety_events (user_id, effective_level, server_recorded_at DESC);

-- 冷却不再按会话状态/结束时间查询（PRD 15.1）
DROP INDEX IF EXISTS workout_sessions_user_safety_stop_idx;

-- 历史回填：v0.3 之前 aborted + red_flag 且无 L3 事件的会话
INSERT INTO workout_safety_events (
  id, session_id, user_id, event_type, level, effective_level, client_level, server_level,
  level_source, message_code, pain_score, pain_area_enc, symptom_codes_enc, action,
  continued_after_warning, symptom_detail_lost, reason_category, client_seq, event_key,
  source, occurred_at, server_recorded_at
)
SELECT
  (md5('legacy:' || s.id::text))::uuid,
  s.id,
  s.user_id,
  'symptom',
  'L3',
  'L3',
  NULL,
  'L3',
  'server',
  'SAFETY_STOP_HIGH_PAIN',
  NULL,
  NULL,
  NULL,
  'aborted_session',
  false,
  false,
  'legacy_migration',
  NULL,
  'legacy:' || s.id::text,
  'legacy_migration',
  COALESCE(s.ended_at, s.updated_at),
  COALESCE(s.ended_at, s.updated_at)
FROM workout_sessions s
WHERE s.status = 'aborted'
  AND s.stop_reason = 'red_flag'
  AND s.deleted_at IS NULL
  AND NOT EXISTS (
    SELECT 1 FROM workout_safety_events e
     WHERE e.session_id = s.id AND e.effective_level = 'L3'
  );

COMMENT ON COLUMN workout_sessions.session_completed IS '会话维度是否完成打卡（PRD 10.1）';
COMMENT ON COLUMN workout_sessions.safety_event_id IS '触发终止/打卡判定的安全事件 ID';
COMMENT ON COLUMN workout_sessions.safety_stop_acknowledged_at IS 'N-03：24–72h 窗口内用户确认时间';
COMMENT ON COLUMN workout_sessions.acknowledged_safety_event_id IS 'N-03：用户确认绑定的最近 L3 事件 ID';
COMMENT ON COLUMN workout_sessions.recovery_trimmed IS 'AR-06：active_recovery 是否按白名单裁剪';
COMMENT ON COLUMN workout_sessions.recovery_policy_version IS '恢复裁剪策略版本';
COMMENT ON COLUMN workout_sessions.trimmed_exercise_ids IS '被剔除的恢复动作 ID（不含健康值）';
COMMENT ON COLUMN workout_safety_events.effective_level IS '最终等级，写后不可下调；冷却按此字段过滤 L3';
COMMENT ON COLUMN workout_safety_events.event_key IS '幂等键：feedback:<sessionId>:<eventId> / finish:<sessionId>:<idempotencyKey>';
COMMENT ON COLUMN workout_safety_events.server_recorded_at IS '服务端事务提交时间：冷却唯一基准（N-02）';
