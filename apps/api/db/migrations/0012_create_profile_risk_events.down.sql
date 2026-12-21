-- R-TRACK-004 / 0012 回滚：删除追加式风险评估历史
--
-- 注意：回滚会丢弃风险历史（不可恢复），因此门禁会退回「只看当前风险」的旧语义；
-- 仅在紧急回滚且已确认无高危用户依赖历史门禁时执行。

DROP TRIGGER IF EXISTS profile_risk_events_append_only_trg ON profile_risk_events;
DROP FUNCTION IF EXISTS profile_risk_events_append_only();
DROP TABLE IF EXISTS profile_risk_events;
