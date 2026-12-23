-- 回滚 0015：撤销计划侧快照绑定与并发幂等唯一索引。
--
-- 审计保留原则（B-08）：
--   profile_risk_events 的审计字段与历史行属于安全审计证据，回滚**不删除**这些列与行，
--   仅保留结构（重新执行 0015 up 时使用 IF NOT EXISTS 可幂等恢复）。
--   计划侧新增列/索引可安全回退，因为旧代码不读取它们。

DROP INDEX IF EXISTS plans_idempotency_snapshot_idx;
DROP INDEX IF EXISTS plans_user_idempotency_active_uq;

ALTER TABLE plans
  DROP COLUMN IF EXISTS restriction_snapshot,
  DROP COLUMN IF EXISTS risk_snapshot_digest;

COMMENT ON TABLE profile_risk_events IS
  'R-TRACK-004 P0-02 追加式风险评估历史：只增不改；0015 回滚保留 trigger_reason/trigger_source/previous_risk_codes/actor 等审计字段与历史行';
