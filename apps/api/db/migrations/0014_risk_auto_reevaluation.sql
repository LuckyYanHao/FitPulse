-- R-PLAN-003 / 0014：风险元数据自动重算审计来源
--
-- 背景：
--   历史实现把「风险评估超过 24h / riskRulesetVersion 漂移」直接映射为
--   409 RISK_EVALUATION_MISSING，要求用户手动 PATCH 画像，导致隔天无法生成计划。
--
-- 变更：
--   计划生成与训练开始前，服务端用「当前画像 + 当前 rules-v1」就地重算风险，
--   并写回 risk_ruleset_version / risk_evaluated_at / risk_digest 与 profile_risk_flags。
--   重算不是用户画像变更（不递增 profiles.version、不改 profiles.updated_at），
--   因此单独追加一条 source='auto_reevaluation' 的风险历史，保留可审计的评估轨迹。
--
-- 索引说明：
--   风险历史门禁按 (profile_id, created_at DESC) 查询，已有 0012 的
--   profile_risk_events_profile_created_idx 覆盖；画像侧按主键 / user_id 唯一键读取，
--   本次不需要新增索引。

DO $$
BEGIN
  IF EXISTS (
    SELECT 1 FROM pg_constraint WHERE conname = 'profile_risk_events_source_chk'
  ) THEN
    ALTER TABLE profile_risk_events DROP CONSTRAINT profile_risk_events_source_chk;
  END IF;

  ALTER TABLE profile_risk_events
    ADD CONSTRAINT profile_risk_events_source_chk CHECK (
      source IN (
        'profile_created',
        'profile_updated',
        'migration_backfill',
        'auto_reevaluation'
      )
    );
END
$$;

COMMENT ON COLUMN profile_risk_events.source IS
  '评估触发来源：profile_created / profile_updated / migration_backfill / auto_reevaluation（计划生成或训练开始前服务端自动重算）';
COMMENT ON COLUMN profiles.risk_evaluated_at IS
  '风险标记最近一次评估时间；计划生成要求 ≤24h 且不早于 updated_at，过期由服务端自动重算（不要求用户手动 PATCH）';
