-- 回滚 0016：删除账号注销审计表（B-04：有数据时拒绝回滚）。
--
-- 安全约束：
--   0016 起 account_erasure_log 是注销行为的唯一留痕，且表中行不可修改/删除。
--   一旦写入过任何注销审计，回滚会**不可恢复地**销毁审计证据（等于帮助销毁留痕），
--   因此这里改为「有数据即拒绝回滚」：
--   1) 若确实需要回滚，必须先把审计归档到独立留存库（并留存归档校验），
--      再按变更流程授权清空/删除本表，最后重新执行回滚；
--   2) 表结构仍存在但为空时，回滚按原语义删除表与触发器。
--
-- 与 0017 的关系：0017 给本表加了 UNIQUE(user_id) 与 TRUNCATE 拒绝触发器；
-- 回滚顺序必须先 0017（down）再 0016，否则 TRUNCATE/DELETE 都会被 0017 的触发器拒绝。

DO $$
DECLARE
  audit_rows bigint;
BEGIN
  IF to_regclass('public.account_erasure_log') IS NULL THEN
    RETURN;
  END IF;

  SELECT count(*) INTO audit_rows FROM account_erasure_log;
  IF audit_rows > 0 THEN
    RAISE EXCEPTION
      '拒绝回滚 0016：account_erasure_log 仍有 % 条注销审计，回滚会销毁不可恢复的注销留痕；请先归档到独立留存库并按变更流程授权后再回滚',
      audit_rows;
  END IF;
END
$$;

DROP TRIGGER IF EXISTS account_erasure_log_no_truncate_trg ON account_erasure_log;
DROP TRIGGER IF EXISTS account_erasure_log_append_only_trg ON account_erasure_log;
DROP FUNCTION IF EXISTS account_erasure_log_append_only();
DROP TABLE IF EXISTS account_erasure_log;
