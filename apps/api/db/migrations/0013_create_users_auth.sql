-- R-USER-001 / 0013：最小可用真实账号体系
-- 安全约束（团队规范第八节）：
--   1) 只存密码慢哈希（argon2id），任何情况下不落明文/可逆密文；
--   2) refresh token 只存 SHA-256 摘要，明文仅在签发响应中出现一次；
--   3) 邮箱统一小写存储，唯一约束防止同账号重复注册。

CREATE TABLE IF NOT EXISTS users (
  id            uuid PRIMARY KEY,
  email         text NOT NULL,
  password_hash text NOT NULL,
  status        text NOT NULL DEFAULT 'active',
  created_at    timestamptz NOT NULL DEFAULT now(),
  updated_at    timestamptz NOT NULL DEFAULT now(),

  CONSTRAINT users_email_uq UNIQUE (email),
  CONSTRAINT users_email_normalized_chk CHECK (email = lower(email)),
  CONSTRAINT users_email_len_chk CHECK (char_length(email) BETWEEN 5 AND 254),
  CONSTRAINT users_status_chk CHECK (status IN ('active', 'disabled')),
  -- argon2id 编码串固定以 $argon2id$ 开头；bcrypt 迁移期兼容 $2a$/$2b$
  CONSTRAINT users_password_hash_chk CHECK (
    password_hash LIKE '$argon2id$%' OR password_hash LIKE '$2a$%' OR password_hash LIKE '$2b$%'
  )
);

COMMENT ON TABLE users IS '账号主表；邮箱小写唯一，密码只存慢哈希';
COMMENT ON COLUMN users.password_hash IS 'argon2id 编码串，禁止明文或可逆加密';
COMMENT ON COLUMN users.status IS 'active=可登录；disabled=停用（登录与刷新均拒绝）';

CREATE TABLE IF NOT EXISTS refresh_tokens (
  id           uuid PRIMARY KEY,
  token_hash   text NOT NULL,
  user_id      uuid NOT NULL REFERENCES users (id) ON DELETE CASCADE,
  expires_at   timestamptz NOT NULL,
  revoked_at   timestamptz,
  rotated_from uuid REFERENCES refresh_tokens (id) ON DELETE SET NULL,
  created_at   timestamptz NOT NULL DEFAULT now(),

  CONSTRAINT refresh_tokens_hash_uq UNIQUE (token_hash),
  CONSTRAINT refresh_tokens_hash_chk CHECK (token_hash ~ '^[0-9a-f]{64}$')
);

COMMENT ON TABLE refresh_tokens IS '刷新令牌（不透明串）摘要；旋转后旧行 revoked_at 置位';
COMMENT ON COLUMN refresh_tokens.token_hash IS 'SHA-256 十六进制摘要，禁止存明文 token';
COMMENT ON COLUMN refresh_tokens.rotated_from IS '本次旋转的来源令牌，用于重放追溯';

-- 登录态校验与「登出/重放时吊销全部」都按 user_id 过滤
CREATE INDEX IF NOT EXISTS refresh_tokens_user_id_idx
  ON refresh_tokens (user_id, created_at DESC);

-- 只扫描有效令牌，减少过期行对热路径的影响
CREATE INDEX IF NOT EXISTS refresh_tokens_active_idx
  ON refresh_tokens (user_id)
  WHERE revoked_at IS NULL;

-- 过期清理任务（后续运维脚本）按 expires_at 扫描
CREATE INDEX IF NOT EXISTS refresh_tokens_expires_at_idx
  ON refresh_tokens (expires_at);
