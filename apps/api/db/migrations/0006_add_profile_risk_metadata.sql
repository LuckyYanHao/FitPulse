-- R-PLAN-001 / 0006：画像风险元数据（rules-v1 riskFlagIntegrity）
--
-- 计划服务在生成前必须确认「风险标记已计算且未过期」：
--   risk_ruleset_version：计算风险标记所用的画像规则集版本（acceptedRiskRulesetVersions）
--   risk_evaluated_at   ：风险标记评估时间（24h TTL，且不得早于画像更新时间）
--   risk_digest         ：画像输入 + 风险码的 HMAC-SHA256 摘要（不可逆，不含明文）
--
-- 存量数据回填策略：
--   画像此前每次写入都会重算风险标记，因此 updated_at 是可得的最接近评估时间；
--   回填 risk_evaluated_at = updated_at、risk_ruleset_version = 'risk-rules-v1'。
--   risk_digest 无法在数据库侧用应用密钥重算，保持 NULL（计划侧按可选字段消费）。
--   若存量画像超过 24h 未更新，计划服务将按 fail-closed 返回 RISK_EVALUATION_MISSING，
--   用户重新保存画像后即可生成，符合「缺失不得视为无风险」原则。

ALTER TABLE profiles
  ADD COLUMN IF NOT EXISTS risk_ruleset_version text,
  ADD COLUMN IF NOT EXISTS risk_evaluated_at timestamptz,
  ADD COLUMN IF NOT EXISTS risk_digest text;

UPDATE profiles
   SET risk_ruleset_version = COALESCE(risk_ruleset_version, 'risk-rules-v1'),
       risk_evaluated_at = COALESCE(risk_evaluated_at, updated_at)
 WHERE risk_ruleset_version IS NULL
    OR risk_evaluated_at IS NULL;

ALTER TABLE profiles
  ALTER COLUMN risk_ruleset_version SET DEFAULT 'risk-rules-v1',
  ALTER COLUMN risk_ruleset_version SET NOT NULL,
  ALTER COLUMN risk_evaluated_at SET DEFAULT now(),
  ALTER COLUMN risk_evaluated_at SET NOT NULL;

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint WHERE conname = 'profiles_risk_digest_chk'
  ) THEN
    ALTER TABLE profiles
      ADD CONSTRAINT profiles_risk_digest_chk
      CHECK (risk_digest IS NULL OR risk_digest ~ '^[0-9a-f]{64}$');
  END IF;
END
$$;

COMMENT ON COLUMN profiles.risk_ruleset_version IS
  '计算 profile_risk_flags 所使用的画像风险规则集版本（rules-v1 riskFlagIntegrity）';
COMMENT ON COLUMN profiles.risk_evaluated_at IS
  '风险标记最近一次评估时间；计划生成要求 ≤24h 且不早于 updated_at';
COMMENT ON COLUMN profiles.risk_digest IS
  '画像输入 + 风险码的 HMAC-SHA256 摘要，用于同输入判定；不可逆，不含明文';
