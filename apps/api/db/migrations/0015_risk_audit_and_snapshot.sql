-- R-PLAN-003 / 0015：风险重算审计字段与计划风险快照绑定（安全评审 v1.2 B-07/B-08）
--
-- 背景：
--   1) 自动重算只记录“重算后结果”，无法审计“为什么重算、由什么入口触发、重算前风险码是什么、
--      操作者是谁”，安全评审要求补齐 trigger_reason / trigger_source / previous_risk_codes / actor；
--   2) 计划必须绑定生成时的风险快照摘要与限制快照，幂等键/同输入复用按快照绑定，
--      风险自动重算后同键重试不得返回重算前的旧计划。
--
-- 安全说明：
--   仅新增风险码、等级、摘要与触发原因等审计元数据，不存健康明文字段、症状明细或自由文本；
--   profile_risk_events 仍保持追加式（UPDATE/DELETE 由 0012 触发器禁止），
--   本迁移只做结构变更与历史行回填，回填期间临时禁用触发器，结束后立即恢复。

ALTER TABLE profile_risk_events
  ADD COLUMN IF NOT EXISTS trigger_reason        text,
  ADD COLUMN IF NOT EXISTS trigger_source        text NOT NULL DEFAULT 'profile_update',
  ADD COLUMN IF NOT EXISTS previous_risk_codes   text[] NOT NULL DEFAULT '{}',
  ADD COLUMN IF NOT EXISTS previous_max_severity text NOT NULL DEFAULT 'none',
  ADD COLUMN IF NOT EXISTS previous_risk_digest  text,
  ADD COLUMN IF NOT EXISTS actor                 text,
  ADD COLUMN IF NOT EXISTS request_id            text;

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint WHERE conname = 'profile_risk_events_trigger_source_chk'
  ) THEN
    ALTER TABLE profile_risk_events
      ADD CONSTRAINT profile_risk_events_trigger_source_chk CHECK (
        trigger_source IN (
          'profile_create',
          'profile_update',
          'plan_generation',
          'training_start',
          'migration_backfill'
        )
      );
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint WHERE conname = 'profile_risk_events_previous_severity_chk'
  ) THEN
    ALTER TABLE profile_risk_events
      ADD CONSTRAINT profile_risk_events_previous_severity_chk CHECK (
        previous_max_severity IN ('none', 'info', 'caution', 'high')
      );
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint WHERE conname = 'profile_risk_events_previous_digest_chk'
  ) THEN
    ALTER TABLE profile_risk_events
      ADD CONSTRAINT profile_risk_events_previous_digest_chk CHECK (
        previous_risk_digest IS NULL OR previous_risk_digest ~ '^[0-9a-f]{64}$'
      );
  END IF;
END
$$;

-- 历史行回填：按 source 推导触发入口；actor 用户写入记用户 ID，其余记迁移占位。
-- 追加式触发器会拒绝 UPDATE，这里在同一迁移事务内临时禁用，回填后立即恢复。
ALTER TABLE profile_risk_events DISABLE TRIGGER profile_risk_events_append_only_trg;

UPDATE profile_risk_events
   SET trigger_reason = COALESCE(
         trigger_reason,
         CASE source
           WHEN 'profile_created' THEN 'PROFILE_CREATED'
           WHEN 'profile_updated' THEN 'PROFILE_UPDATED'
           WHEN 'migration_backfill' THEN 'MIGRATION_BACKFILL'
           ELSE 'AUTO_REEVALUATION'
         END
       ),
       trigger_source = CASE source
         WHEN 'profile_created' THEN 'profile_create'
         WHEN 'profile_updated' THEN 'profile_update'
         WHEN 'migration_backfill' THEN 'migration_backfill'
         ELSE 'plan_generation'
       END,
       actor = COALESCE(
         actor,
         CASE
           WHEN source IN ('profile_created', 'profile_updated') THEN user_id::text
           ELSE 'system:migration-0015'
         END
       )
 WHERE trigger_reason IS NULL
    OR actor IS NULL;

ALTER TABLE profile_risk_events ENABLE TRIGGER profile_risk_events_append_only_trg;

COMMENT ON COLUMN profile_risk_events.trigger_reason IS
  '触发原因：PROFILE_CREATED / PROFILE_UPDATED / MIGRATION_BACKFILL 或重算失效原因（RISK_EVALUATED_AT_EXPIRED、RISK_DIGEST_MISMATCH 等）';
COMMENT ON COLUMN profile_risk_events.trigger_source IS
  '触发入口：profile_create / profile_update / plan_generation / training_start / migration_backfill';
COMMENT ON COLUMN profile_risk_events.previous_risk_codes IS
  '本次评估前的风险码（仅代码），用于审计加严/解除差异，不含健康明文';
COMMENT ON COLUMN profile_risk_events.previous_max_severity IS
  '本次评估前的最严等级';
COMMENT ON COLUMN profile_risk_events.previous_risk_digest IS
  '本次评估前的风险摘要（HMAC-SHA256），用于滚动发布/并发重算审计';
COMMENT ON COLUMN profile_risk_events.actor IS
  '操作者：用户 UUID 或 system:risk-reevaluation / system:migration-0015';
COMMENT ON COLUMN profile_risk_events.request_id IS
  '关联请求 ID（训练开始若无可为空）';

-- 计划表：绑定生成时风险快照摘要与限制快照
ALTER TABLE plans
  ADD COLUMN IF NOT EXISTS risk_snapshot_digest text,
  ADD COLUMN IF NOT EXISTS restriction_snapshot jsonb;

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint WHERE conname = 'plans_risk_snapshot_digest_chk'
  ) THEN
    ALTER TABLE plans
      ADD CONSTRAINT plans_risk_snapshot_digest_chk CHECK (
        risk_snapshot_digest IS NULL OR risk_snapshot_digest ~ '^[0-9a-f]{64}$'
      );
  END IF;
END
$$;

-- 历史计划：能从 payload 取到快照摘要的回填；取不到的保持 NULL（旧计划不再参与同键快照绑定）
UPDATE plans
   SET risk_snapshot_digest = plan_payload #>> '{generationMeta,riskSnapshotDigest}',
       restriction_snapshot = plan_payload #> '{generationMeta,restrictionSnapshot}'
 WHERE risk_snapshot_digest IS NULL
   AND plan_payload #>> '{generationMeta,riskSnapshotDigest}' ~ '^[0-9a-f]{64}$';

-- 同一用户同一幂等键只允许一条 active 计划：并发冲突按幂等回放处理，不得误报 GENERATION_IN_PROGRESS
CREATE UNIQUE INDEX IF NOT EXISTS plans_user_idempotency_active_uq
  ON plans (user_id, idempotency_key)
  WHERE status = 'active' AND idempotency_key IS NOT NULL AND deleted_at IS NULL;

-- 幂等查询按风险快照绑定（B-07）
CREATE INDEX IF NOT EXISTS plans_idempotency_snapshot_idx
  ON plans (user_id, idempotency_key, risk_snapshot_digest)
  WHERE idempotency_key IS NOT NULL AND deleted_at IS NULL;

COMMENT ON COLUMN plans.risk_snapshot_digest IS
  '生成时风险快照摘要（HMAC-SHA256）：绑定风险规则版本/评估时间/内容摘要/风险码，重算后旧计划不可同键复用';
COMMENT ON COLUMN plans.restriction_snapshot IS
  '生成时安全限制快照（restrictionLevel/强度上限/禁令/命中的规则 ID），仅结构不含健康明文';
