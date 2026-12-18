-- R-PROFILE-001 / 0002：风险标记（只做标记，不做医疗诊断）
-- 记录由规则引擎整体重算后覆盖写入（先删后插），保持幂等。

CREATE TABLE IF NOT EXISTS profile_risk_flags (
  profile_id                  uuid NOT NULL REFERENCES profiles (id) ON DELETE CASCADE,
  code                        text NOT NULL,
  severity                    text NOT NULL,
  message                     text NOT NULL,
  requires_medical_clearance  boolean NOT NULL DEFAULT false,
  requires_guardian_consent   boolean NOT NULL DEFAULT false,
  source_fields               text[] NOT NULL DEFAULT '{}',
  created_at                  timestamptz NOT NULL DEFAULT now(),

  CONSTRAINT profile_risk_flags_pkey PRIMARY KEY (profile_id, code),
  CONSTRAINT profile_risk_flags_severity_chk CHECK (severity IN ('info', 'caution', 'high'))
);

CREATE INDEX IF NOT EXISTS profile_risk_flags_code_idx
  ON profile_risk_flags (code);

COMMENT ON TABLE profile_risk_flags IS 'R-PROFILE-001 风险标记：仅提示与计划约束用，不构成医疗诊断';
