-- 回滚 0014：恢复来源约束，但**不删除任何审计行**（B-08）。
--
-- 原实现先执行 `DELETE FROM profile_risk_events WHERE source='auto_reevaluation'`，
-- 而 0012 创建的 append-only 触发器会拒绝删除仍属于现存画像的事件，
-- 导致 0014 down 直接失败；同时删除审计行本身违反可审计性与不可篡改要求。
--
-- 修正策略：
--   1) 不执行 DELETE，保留 auto_reevaluation 审计行；
--   2) 恢复后的 CHECK 继续允许该来源（审计值不因回滚丢失）；
--   3) 重复执行 0014 up 仍然兼容（up 会先 DROP 再 ADD 约束）。

ALTER TABLE profile_risk_events DROP CONSTRAINT IF EXISTS profile_risk_events_source_chk;

ALTER TABLE profile_risk_events
  ADD CONSTRAINT profile_risk_events_source_chk CHECK (
    source IN (
      'profile_created',
      'profile_updated',
      'migration_backfill',
      'auto_reevaluation'
    )
  );

COMMENT ON COLUMN profile_risk_events.source IS
  '评估触发来源：profile_created / profile_updated / migration_backfill / auto_reevaluation；0014 回滚保留自动重算审计行，不删除审计';

COMMENT ON COLUMN profiles.risk_evaluated_at IS
  '风险标记最近一次评估时间；计划生成要求 ≤24h 且不早于 updated_at（v1.2 起过期由服务端自动重算，不要求手动 PATCH）';
