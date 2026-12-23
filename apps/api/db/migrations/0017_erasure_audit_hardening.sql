-- R-USER-002 / 0017：账号注销安全复核整改（B-02 / B-03 + 幂等唯一约束）
--
-- 背景（安全复核 NO-GO 项）：
--   B-02：profiles.user_id 没有 users 外键，账号物理删除后仍可写入「无主画像」，
--         注销后的数据写入窗口没有被数据库层封死；
--   B-03：profile_erasure_log 缺少 append-only 约束（account_erasure_log 有，两张表不对称），
--         两张审计表也都没有拒绝 TRUNCATE —— 行级触发器挡不住一次性清空；
--   幂等：account_erasure_log 未对 user_id 唯一，重复注销理论上可落多条审计。
--
-- 执行顺序说明：
--   1) 先清理历史孤儿画像（user_id 在 users 中不存在），否则加外键必然失败。
--      孤儿画像来自 0013 引入真实账号体系之前的数据，没有归属账号可迁移，
--      物理删除后由既有外键级联清理其风险标记/访问日志/计划/训练数据，不留半套数据；
--   2) 再补 profiles.user_id → users(id) ON DELETE CASCADE 及级联定位所需的普通索引
--      （0001 的唯一索引是部分索引，无法支撑 users 删除时的级联查找）；
--   3) 最后补审计表约束与触发器（纯结构变更，不修改任何历史审计行）。

-- 1) 孤儿画像清理（B-02 前置）：无归属账号的画像必须删除，不能靠给孤儿造账号「洗白」
DO $$
DECLARE
  orphan_profiles integer;
BEGIN
  DELETE FROM profiles p
   WHERE NOT EXISTS (SELECT 1 FROM users u WHERE u.id = p.user_id);
  GET DIAGNOSTICS orphan_profiles = ROW_COUNT;
  IF orphan_profiles > 0 THEN
    RAISE NOTICE '[0017] 已清理孤儿画像 % 条（无归属账号，级联清理其派生训练数据）', orphan_profiles;
  END IF;
END
$$;

-- 2) profiles.user_id 外键：账号物理删除即级联删除全部画像（含历史软删行）
DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'profiles_user_fk') THEN
    ALTER TABLE profiles
      ADD CONSTRAINT profiles_user_fk FOREIGN KEY (user_id)
      REFERENCES users (id) ON DELETE CASCADE;
  END IF;
END
$$;

-- 级联查找索引：users 删除时按 user_id 定位子行，部分唯一索引无法使用
CREATE INDEX IF NOT EXISTS profiles_user_id_idx
  ON profiles (user_id);

COMMENT ON CONSTRAINT profiles_user_fk ON profiles IS
  'R-USER-002 B-02：画像必须归属真实账号；账号物理删除时级联删除画像，杜绝注销后写入幽灵画像';

-- 3) 幂等唯一约束：一个账号至多一条注销审计（重复调用走回执回放，不再写入）
DO $$
DECLARE
  duplicate_users integer;
BEGIN
  SELECT count(*) INTO duplicate_users
    FROM (SELECT user_id FROM account_erasure_log GROUP BY user_id HAVING count(*) > 1) dup;
  IF duplicate_users > 0 THEN
    RAISE EXCEPTION
      '[0017] account_erasure_log 存在 % 个 user_id 有多条注销审计；该表 append-only 无法自动去重，请人工核对并归档后重试',
      duplicate_users;
  END IF;
END
$$;

CREATE UNIQUE INDEX IF NOT EXISTS account_erasure_log_user_uq
  ON account_erasure_log (user_id);

-- 唯一索引已覆盖 user_id 等值查询，删除冗余的 (user_id, created_at DESC) 索引
DROP INDEX IF EXISTS account_erasure_log_user_idx;

COMMENT ON INDEX account_erasure_log_user_uq IS
  'R-USER-002：一个账号至多一条注销审计；重复注销由幂等回执保证，不会再写审计';

-- 4) 审计不可篡改（B-03）
-- 4.1 profile_erasure_log 补齐 append-only（与 account_erasure_log 同款，UPDATE/DELETE 一律拒绝）
CREATE OR REPLACE FUNCTION profile_erasure_log_append_only() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  RAISE EXCEPTION 'profile_erasure_log is append-only: % is forbidden', TG_OP;
END;
$$;

DROP TRIGGER IF EXISTS profile_erasure_log_append_only_trg ON profile_erasure_log;
CREATE TRIGGER profile_erasure_log_append_only_trg
  BEFORE UPDATE OR DELETE ON profile_erasure_log
  FOR EACH ROW EXECUTE FUNCTION profile_erasure_log_append_only();

-- 4.2 两张审计表都拒绝 TRUNCATE：TRUNCATE 不触发行级触发器，必须单独用语句级触发器兜住
CREATE OR REPLACE FUNCTION erasure_log_reject_truncate() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  RAISE EXCEPTION '% is append-only: TRUNCATE is forbidden', TG_TABLE_NAME;
END;
$$;

DROP TRIGGER IF EXISTS account_erasure_log_no_truncate_trg ON account_erasure_log;
CREATE TRIGGER account_erasure_log_no_truncate_trg
  BEFORE TRUNCATE ON account_erasure_log
  FOR EACH STATEMENT EXECUTE FUNCTION erasure_log_reject_truncate();

DROP TRIGGER IF EXISTS profile_erasure_log_no_truncate_trg ON profile_erasure_log;
CREATE TRIGGER profile_erasure_log_no_truncate_trg
  BEFORE TRUNCATE ON profile_erasure_log
  FOR EACH STATEMENT EXECUTE FUNCTION erasure_log_reject_truncate();

COMMENT ON FUNCTION erasure_log_reject_truncate() IS
  'R-USER-002 B-03：两张注销/画像删除审计表禁止 TRUNCATE，避免一次性清空绕过行级 append-only 触发器';
