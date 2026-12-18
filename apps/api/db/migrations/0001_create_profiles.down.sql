-- 回滚 0001
DROP INDEX IF EXISTS profiles_updated_at_idx;
DROP INDEX IF EXISTS profiles_user_id_active_uq;
DROP TABLE IF EXISTS profiles;
