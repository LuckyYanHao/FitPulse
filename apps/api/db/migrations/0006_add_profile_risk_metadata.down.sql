ALTER TABLE profiles
  DROP CONSTRAINT IF EXISTS profiles_risk_digest_chk;

ALTER TABLE profiles
  DROP COLUMN IF EXISTS risk_digest,
  DROP COLUMN IF EXISTS risk_evaluated_at,
  DROP COLUMN IF EXISTS risk_ruleset_version;
