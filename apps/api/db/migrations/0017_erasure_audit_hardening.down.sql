-- 回滚 0017：撤销审计加固与 profiles 外键。
--
-- 注意：
--   1) 回滚**不会**恢复已被清理的孤儿画像（0017 up 时物理删除，无备份）；
--   2) 回滚后 profiles.user_id 重新失去外键约束，账号删除不会再级联画像，
--      仅用于紧急回退，回退后必须重新 up 或按变更流程重新评估；
--   3) 审计行本身不受影响（只删除触发器与索引，不删数据）。

DROP TRIGGER IF EXISTS account_erasure_log_no_truncate_trg ON account_erasure_log;
DROP TRIGGER IF EXISTS profile_erasure_log_no_truncate_trg ON profile_erasure_log;
DROP FUNCTION IF EXISTS erasure_log_reject_truncate();

DROP TRIGGER IF EXISTS profile_erasure_log_append_only_trg ON profile_erasure_log;
DROP FUNCTION IF EXISTS profile_erasure_log_append_only();

DROP INDEX IF EXISTS account_erasure_log_user_uq;
CREATE INDEX IF NOT EXISTS account_erasure_log_user_idx
  ON account_erasure_log (user_id, created_at DESC);

DROP INDEX IF EXISTS profiles_user_id_idx;
ALTER TABLE profiles DROP CONSTRAINT IF EXISTS profiles_user_fk;
