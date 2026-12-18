-- 回滚 0003
DROP INDEX IF EXISTS profile_access_log_actor_idx;
DROP INDEX IF EXISTS profile_access_log_profile_idx;
DROP TABLE IF EXISTS profile_access_log;
