-- R-TRACK-002 / 0011 回滚：历史索引与画像删除审计
--
-- 注意：回滚会删除删除审计表（不可恢复）；已物理删除的画像与训练数据不受影响。

DROP TABLE IF EXISTS profile_erasure_log;

DROP INDEX IF EXISTS workout_sessions_profile_id_idx;
DROP INDEX IF EXISTS plans_profile_id_idx;
DROP INDEX IF EXISTS workout_sessions_user_status_started_idx;
