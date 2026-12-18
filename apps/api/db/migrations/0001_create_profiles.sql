-- R-PROFILE-001 / 0001：健康画像主表
-- 分级说明（ADR-001 §7）：
--   S1 明文低敏：goal / experience_level / sessions_per_week / session_minutes / status / version
--   S2 明文一般个人信息：birth_year / sex / 体格指标（仅 owner 可读，日志不记值）
--   S3+S4 密文：sensitive_payload（AES-256-GCM envelope，AAD = profileId:sensitive_payload）
-- 约束：一人一份有效画像；软删由 deleted_at 承载，便于后续 PIPL 删除权实现。

CREATE TABLE IF NOT EXISTS profiles (
  id                                  uuid PRIMARY KEY,
  user_id                             uuid NOT NULL,
  status                              text NOT NULL DEFAULT 'active',

  -- S1：训练目标与安排
  goal                                text NOT NULL,
  experience_level                    text NOT NULL,
  sessions_per_week                   smallint NOT NULL,
  session_minutes                     smallint NOT NULL,

  -- S2：人口学与体格（数字列保留 1 位小数，读取时转 number）
  birth_year                          smallint,
  sex                                 text,
  height_cm                           numeric(5, 1),
  weight_kg                           numeric(5, 1),
  body_fat_pct                        numeric(4, 1),
  waist_cm                            numeric(5, 1),
  resting_heart_rate                  smallint,

  -- S3 + S4：加密 payload；为空表示未采集任何敏感数据
  sensitive_payload                   text,
  sensitive_key_version               smallint,

  -- 同意记录（只存版本号，不存告知文本内容）
  data_processing_consent_version     text NOT NULL,
  sensitive_processing_consent_version text,
  guardian_consent_version            text,
  consent_updated_at                  timestamptz NOT NULL DEFAULT now(),

  -- 并发控制与审计
  version                             integer NOT NULL DEFAULT 1,
  created_at                          timestamptz NOT NULL DEFAULT now(),
  updated_at                          timestamptz NOT NULL DEFAULT now(),
  deleted_at                          timestamptz,

  CONSTRAINT profiles_goal_chk CHECK (goal IN (
    'fat_loss', 'muscle_gain', 'endurance', 'general_fitness', 'rehabilitation'
  )),
  CONSTRAINT profiles_experience_chk CHECK (experience_level IN (
    'none', 'beginner', 'intermediate', 'advanced'
  )),
  CONSTRAINT profiles_sex_chk CHECK (sex IS NULL OR sex IN (
    'female', 'male', 'other', 'undisclosed'
  )),
  CONSTRAINT profiles_status_chk CHECK (status IN ('active', 'archived')),
  CONSTRAINT profiles_sessions_chk CHECK (sessions_per_week BETWEEN 1 AND 7),
  CONSTRAINT profiles_session_minutes_chk CHECK (session_minutes BETWEEN 10 AND 180),
  CONSTRAINT profiles_birth_year_chk CHECK (birth_year IS NULL OR birth_year BETWEEN 1900 AND 2100),
  CONSTRAINT profiles_height_chk CHECK (height_cm IS NULL OR height_cm BETWEEN 120 AND 230),
  CONSTRAINT profiles_weight_chk CHECK (weight_kg IS NULL OR weight_kg BETWEEN 30 AND 300),
  CONSTRAINT profiles_body_fat_chk CHECK (body_fat_pct IS NULL OR body_fat_pct BETWEEN 3 AND 70),
  CONSTRAINT profiles_waist_chk CHECK (waist_cm IS NULL OR waist_cm BETWEEN 40 AND 200),
  CONSTRAINT profiles_resting_hr_chk CHECK (resting_heart_rate IS NULL OR resting_heart_rate BETWEEN 30 AND 220),
  CONSTRAINT profiles_version_chk CHECK (version >= 1),
  CONSTRAINT profiles_payload_key_chk CHECK (
    (sensitive_payload IS NULL AND sensitive_key_version IS NULL)
    OR (sensitive_payload IS NOT NULL AND sensitive_key_version IS NOT NULL)
  )
);

-- 一人一份有效画像：部分唯一索引只约束未软删记录，便于将来「删除后重建」
CREATE UNIQUE INDEX IF NOT EXISTS profiles_user_id_active_uq
  ON profiles (user_id)
  WHERE deleted_at IS NULL;

-- 增量同步 / 运营按更新时间拉取
CREATE INDEX IF NOT EXISTS profiles_updated_at_idx
  ON profiles (updated_at DESC)
  WHERE deleted_at IS NULL;

COMMENT ON COLUMN profiles.sensitive_payload IS 'S3+S4 加密 payload（JSON 明文的 AES-256-GCM envelope），禁止明文落库';
COMMENT ON COLUMN profiles.sensitive_key_version IS '加密 payload 所用密钥版本，用于密钥轮换';
COMMENT ON COLUMN profiles.user_id IS '画像所有者，所有查询必须携带该条件（owner 校验在仓储层强制）';
