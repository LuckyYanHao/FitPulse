-- 回滚 0005
ALTER TABLE profiles DROP CONSTRAINT IF EXISTS profiles_sensitive_schema_chk;
ALTER TABLE profiles DROP COLUMN IF EXISTS sensitive_schema_version;
