-- R-PROFILE-001 / 0003：健康数据访问审计
-- 只记录「谁在何时对哪份画像做了什么」，不记录任何字段值，符合日志脱敏要求。

CREATE TABLE IF NOT EXISTS profile_access_log (
  id            bigserial PRIMARY KEY,
  profile_id    uuid NOT NULL REFERENCES profiles (id) ON DELETE CASCADE,
  actor_user_id uuid NOT NULL,
  action        text NOT NULL,
  changed_fields text[] NOT NULL DEFAULT '{}',
  request_id    text,
  created_at    timestamptz NOT NULL DEFAULT now(),

  CONSTRAINT profile_access_log_action_chk CHECK (action IN (
    'profile.created', 'profile.updated', 'profile.read_sensitive'
  ))
);

CREATE INDEX IF NOT EXISTS profile_access_log_profile_idx
  ON profile_access_log (profile_id, created_at DESC);

CREATE INDEX IF NOT EXISTS profile_access_log_actor_idx
  ON profile_access_log (actor_user_id, created_at DESC);

COMMENT ON TABLE profile_access_log IS '健康数据访问审计：不含字段值，仅字段名与追踪 ID';
