-- R-PLAN-001 / 0007：训练计划持久化
--
-- 安全说明：
--   plan_payload 只含动作、组次、强度、风险码与说明文案，不含 S3 原始值、备注、药名或 S4 明文；
--   计划对象由安全规则引擎校验通过后才写入，禁止落库未校验计划。
--
-- 版本与幂等：
--   status=active 表示当前计划；重新生成时旧计划置 superseded（保留可追溯）。
--   idempotency_key 记录客户端幂等键，配合 created_at 判断 24h 窗口；
--   request_digest 为 profileVersion + 参数 + rulesetVersion + promptVersion 的 HMAC。
--
-- 一人一份 active 计划：部分唯一索引保证并发下不会出现两份 active（多实例兜底）。

CREATE TABLE IF NOT EXISTS plans (
  id                    uuid PRIMARY KEY,
  user_id               uuid NOT NULL,
  profile_id            uuid NOT NULL,
  profile_version       integer NOT NULL,
  status                text NOT NULL DEFAULT 'active',
  generator             text NOT NULL,
  ruleset_version       text NOT NULL,
  prompt_version        text NOT NULL,
  generation_trace_id   text NOT NULL,
  input_digest          text NOT NULL,
  restriction_level     text NOT NULL,
  goal                  text NOT NULL,
  goal_cycle_weeks      smallint NOT NULL,
  plan_payload          jsonb NOT NULL,
  request_digest        text NOT NULL,
  idempotency_key       text,
  version               integer NOT NULL DEFAULT 1,
  created_at            timestamptz NOT NULL DEFAULT now(),
  updated_at            timestamptz NOT NULL DEFAULT now(),
  deleted_at            timestamptz,

  CONSTRAINT plans_status_chk CHECK (status IN ('active', 'superseded')),
  CONSTRAINT plans_generator_chk CHECK (generator IN ('llm', 'rule_baseline')),
  CONSTRAINT plans_restriction_chk CHECK (
    restriction_level IN ('none', 'caution', 'medical_clearance_required')
  ),
  CONSTRAINT plans_goal_chk CHECK (
    goal IN ('fat_loss', 'muscle_gain', 'endurance', 'general_fitness', 'rehabilitation')
  ),
  CONSTRAINT plans_cycle_weeks_chk CHECK (goal_cycle_weeks IN (4, 8, 12)),
  CONSTRAINT plans_profile_version_chk CHECK (profile_version >= 1),
  CONSTRAINT plans_version_chk CHECK (version >= 1),
  -- 画像硬删除时级联删除计划，避免派生健康信息残留
  CONSTRAINT plans_profile_fk FOREIGN KEY (profile_id)
    REFERENCES profiles (id) ON DELETE CASCADE
);

CREATE UNIQUE INDEX IF NOT EXISTS plans_user_active_uq
  ON plans (user_id)
  WHERE status = 'active' AND deleted_at IS NULL;

CREATE INDEX IF NOT EXISTS plans_user_created_idx
  ON plans (user_id, created_at DESC)
  WHERE deleted_at IS NULL;

CREATE INDEX IF NOT EXISTS plans_idempotency_idx
  ON plans (user_id, idempotency_key)
  WHERE idempotency_key IS NOT NULL AND deleted_at IS NULL;

CREATE INDEX IF NOT EXISTS plans_reuse_idx
  ON plans (user_id, profile_id, profile_version, ruleset_version, request_digest, created_at DESC)
  WHERE status = 'active' AND deleted_at IS NULL;

COMMENT ON TABLE plans IS 'R-PLAN-001 训练计划：仅存已通过安全规则引擎校验的计划对象';
COMMENT ON COLUMN plans.plan_payload IS '计划响应对象（不含 S3 原始值/备注/药名/S4 明文）';
COMMENT ON COLUMN plans.request_digest IS '同输入复用摘要（HMAC-SHA256），不含明文';
COMMENT ON COLUMN plans.idempotency_key IS '客户端 Idempotency-Key；24h 内同键同画像版本返回同一计划';
