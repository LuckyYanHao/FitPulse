-- R-PROFILE-003 / 0005：安全字段补齐（F-HEALTH-08 医生限制、术后周数）
--
-- 字段本身属 S3，继续随 profiles.sensitive_payload 整体加密，**不新增明文列**：
--   health.doctorRestriction = { restricted: boolean, note?: string }
--   health.surgeryRecencyWeeks = integer（0–520 周）
--
-- 本迁移只做两件事：
-- 1) 新增 sensitive_schema_version，标记加密 payload 的结构版本，便于后续演进与排障：
--    1 = R-PROFILE-001 基线；2 = 心血管症状（R-PROFILE-002）；3 = 医生限制/术后周数（R-PROFILE-003）。
-- 2) 为存量数据回填 1（DEFAULT 已保证），新写入由应用层写 3。
--
-- goalCycleWeeks：按 PRD D-02/TBD-14，存量 NULL 允许读取并引导补填，
-- 因此**不在此加 NOT NULL**；POST 必填由应用层（DTO）强制。

ALTER TABLE profiles
  ADD COLUMN IF NOT EXISTS sensitive_schema_version smallint NOT NULL DEFAULT 1;

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint WHERE conname = 'profiles_sensitive_schema_chk'
  ) THEN
    ALTER TABLE profiles
      ADD CONSTRAINT profiles_sensitive_schema_chk
      CHECK (sensitive_schema_version BETWEEN 1 AND 99);
  END IF;
END
$$;

COMMENT ON COLUMN profiles.sensitive_schema_version IS
  'S3/S4 加密 payload 的结构版本：1=R-PROFILE-001 基线，2=+心血管症状，3=+医生限制/术后周数';
