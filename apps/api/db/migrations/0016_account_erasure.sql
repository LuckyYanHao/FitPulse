-- R-USER-002 / 0016：账号注销审计（BUG-004）
--
-- 背景：
--   DELETE /api/v1/auth/me 需在授权撤回后级联删除画像/计划/训练数据与登录凭据，
--   并向用户返回可追溯的注销回执；回执与审计必须在账号物理删除后仍然保留。
--
-- 安全说明（团队规范第八节）：
--   1) 审计表故意不建 users 外键：账号物理删除后审计仍需保留；
--   2) 只记录删除范围、行数与追踪 ID，**不含邮箱、密码哈希、令牌摘要或任何健康字段值**；
--   3) append-only：UPDATE / DELETE 一律由触发器拒绝，避免审计被篡改或清理；
--   4) 按 user_id + created_at 倒序索引，供重复调用幂等回放最近一次回执。

CREATE TABLE IF NOT EXISTS account_erasure_log (
  id                     uuid PRIMARY KEY,
  user_id                uuid NOT NULL,
  profile_id             uuid,
  request_id             text,
  scope                  text[] NOT NULL DEFAULT '{}',
  deleted_users          integer NOT NULL DEFAULT 0,
  deleted_profiles       integer NOT NULL DEFAULT 0,
  deleted_plans          integer NOT NULL DEFAULT 0,
  deleted_sessions       integer NOT NULL DEFAULT 0,
  deleted_set_logs       integer NOT NULL DEFAULT 0,
  deleted_safety_events  integer NOT NULL DEFAULT 0,
  revoked_refresh_tokens integer NOT NULL DEFAULT 0,
  source                 text NOT NULL DEFAULT 'api',
  created_at             timestamptz NOT NULL DEFAULT now(),

  CONSTRAINT account_erasure_log_counts_chk CHECK (
    deleted_users >= 0
    AND deleted_profiles >= 0
    AND deleted_plans >= 0
    AND deleted_sessions >= 0
    AND deleted_set_logs >= 0
    AND deleted_safety_events >= 0
    AND revoked_refresh_tokens >= 0
  ),
  CONSTRAINT account_erasure_log_source_chk CHECK (source IN ('api', 'admin'))
);

-- 幂等重放：同一用户最近一次注销回执
CREATE INDEX IF NOT EXISTS account_erasure_log_user_idx
  ON account_erasure_log (user_id, created_at DESC);

-- 追加式约束：审计写入后不得修改或删除（含运维直连场景）
CREATE OR REPLACE FUNCTION account_erasure_log_append_only() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  RAISE EXCEPTION 'account_erasure_log is append-only: % is forbidden', TG_OP;
END;
$$;

DROP TRIGGER IF EXISTS account_erasure_log_append_only_trg ON account_erasure_log;
CREATE TRIGGER account_erasure_log_append_only_trg
  BEFORE UPDATE OR DELETE ON account_erasure_log
  FOR EACH ROW EXECUTE FUNCTION account_erasure_log_append_only();

COMMENT ON TABLE account_erasure_log IS
  'R-USER-002 账号注销审计：append-only，仅记录范围与行数；不建 users 外键以便账号物理删除后保留';
COMMENT ON COLUMN account_erasure_log.scope IS
  '删除范围（profile/plans/workout_* 与 refresh_tokens/users）';
COMMENT ON COLUMN account_erasure_log.revoked_refresh_tokens IS
  '注销时吊销的刷新令牌行数（只记数量，不存令牌或其摘要）';
COMMENT ON COLUMN account_erasure_log.deleted_users IS
  '物理删除的账号行数；账号凭据（邮箱/密码哈希）不写入审计';
