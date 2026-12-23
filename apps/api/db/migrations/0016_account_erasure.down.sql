-- 回滚 0016：删除账号注销审计表。
--
-- 注意：回滚会删除注销审计（不可恢复）；已物理删除的账号/画像/训练数据不受影响。
-- 若审计需长期留存，应先在归档库留存副本后再回滚。

DROP TRIGGER IF EXISTS account_erasure_log_append_only_trg ON account_erasure_log;
DROP FUNCTION IF EXISTS account_erasure_log_append_only();
DROP TABLE IF EXISTS account_erasure_log;
