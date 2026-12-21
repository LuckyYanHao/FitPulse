-- R-TRACK-002 / 0011：训练历史查询索引 + 画像删除审计（R-PROFILE-001 F-11）
--
-- 变更目的：
--   1) 训练历史列表支持「时间范围 + 状态」筛选与（started_at, id）游标分页；
--   2) 画像硬删除时按 profile_id 级联查找计划/训练会话，补齐外键侧索引；
--   3) 新增删除审计表，记录删除范围与行数，**不含任何健康字段值**。
--
-- 安全说明：
--   profile_erasure_log 故意不建 profiles 外键：画像物理删除后审计仍须保留；
--   表内只有用户 ID、画像 ID、计数与追踪 ID，不落 S2/S3/S4 字段值或自由文本。

-- 历史列表：按 owner + 状态 + 时间倒序（id 兜底游标稳定性）
CREATE INDEX IF NOT EXISTS workout_sessions_user_status_started_idx
  ON workout_sessions (user_id, status, started_at DESC, id DESC)
  WHERE deleted_at IS NULL;

-- 硬删除级联：PostgreSQL 删除被引用行时需要按外键列定位子行（非部分索引，含软删行）
CREATE INDEX IF NOT EXISTS plans_profile_id_idx
  ON plans (profile_id);

CREATE INDEX IF NOT EXISTS workout_sessions_profile_id_idx
  ON workout_sessions (profile_id);

CREATE TABLE IF NOT EXISTS profile_erasure_log (
  id                     uuid PRIMARY KEY,
  user_id                uuid NOT NULL,
  profile_id             uuid,
  request_id             text,
  scope                  text[] NOT NULL DEFAULT '{}',
  deleted_profiles       integer NOT NULL DEFAULT 0,
  deleted_plans          integer NOT NULL DEFAULT 0,
  deleted_sessions       integer NOT NULL DEFAULT 0,
  deleted_set_logs       integer NOT NULL DEFAULT 0,
  deleted_safety_events  integer NOT NULL DEFAULT 0,
  source                 text NOT NULL DEFAULT 'api',
  created_at             timestamptz NOT NULL DEFAULT now(),

  CONSTRAINT profile_erasure_log_counts_chk CHECK (
    deleted_profiles >= 0
    AND deleted_plans >= 0
    AND deleted_sessions >= 0
    AND deleted_set_logs >= 0
    AND deleted_safety_events >= 0
  ),
  CONSTRAINT profile_erasure_log_source_chk CHECK (source IN ('api', 'admin'))
);

-- 幂等重放：同一用户最近一次删除回执
CREATE INDEX IF NOT EXISTS profile_erasure_log_user_idx
  ON profile_erasure_log (user_id, created_at DESC);

COMMENT ON TABLE profile_erasure_log IS
  'R-PROFILE-001 F-11 画像删除审计：仅记录范围与行数，不含任何健康字段值；不建外键以便画像物理删除后保留';
COMMENT ON COLUMN profile_erasure_log.scope IS
  '删除范围（profile/plans/workout_sessions/workout_set_logs/workout_safety_events/profile_risk_flags/profile_access_log）';
COMMENT ON COLUMN profile_erasure_log.deleted_set_logs IS '随会话级联删除的组记录行数（不含动作/症状值）';
