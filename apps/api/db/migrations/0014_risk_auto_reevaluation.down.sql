-- 回滚 0014：移除 auto_reevaluation 审计来源
-- 先删除自动重算历史（不属于用户画像写入，回滚后无法再表达该来源），
-- 再恢复 0012 的来源约束，避免遗留行违反 CHECK。

DELETE FROM profile_risk_events WHERE source = 'auto_reevaluation';

ALTER TABLE profile_risk_events DROP CONSTRAINT IF EXISTS profile_risk_events_source_chk;

ALTER TABLE profile_risk_events
  ADD CONSTRAINT profile_risk_events_source_chk CHECK (
    source IN ('profile_created', 'profile_updated', 'migration_backfill')
  );

COMMENT ON COLUMN profiles.risk_evaluated_at IS
  '风险标记最近一次评估时间；计划生成要求 ≤24h 且不早于 updated_at';
