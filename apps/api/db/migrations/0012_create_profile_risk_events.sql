-- R-TRACK-004 / 0012：追加式风险评估历史（P0-02）
--
-- 背景：
--   此前画像 PATCH 会整体重算并覆盖 profile_risk_flags。高危用户清空病史后，
--   风险标记为空，计划/训练门禁随之放行，等于用户可自行解除医疗许可。
--
-- 设计：
--   1) 每次画像写入（含空风险结果）追加一条评估事件，只增不改；
--   2) plan 与 training start 门禁按「当前风险 + 近 90 天历史最严等级」计算；
--   3) 90 天窗口为应用常量（RISK_HISTORY_WINDOW_DAYS），**待安全工程师确认**。
--
-- 安全说明：
--   表内只存风险码、严重度与评估元数据，不存画像明文字段、症状明细或自由文本；
--   风险规则集版本/评估时间/摘要与 profiles 保持同源，便于审计回溯。
--   触发器禁止 UPDATE；DELETE 仅允许随 profiles 级联删除（满足撤回删除权）。

CREATE TABLE IF NOT EXISTS profile_risk_events (
  id                          uuid PRIMARY KEY,
  profile_id                  uuid NOT NULL REFERENCES profiles (id) ON DELETE CASCADE,
  user_id                     uuid NOT NULL,
  risk_ruleset_version        text NOT NULL,
  risk_evaluated_at           timestamptz NOT NULL,
  risk_digest                 text,
  max_severity                text NOT NULL DEFAULT 'none',
  requires_medical_clearance  boolean NOT NULL DEFAULT false,
  risk_codes                  text[] NOT NULL DEFAULT '{}',
  source                      text NOT NULL DEFAULT 'profile_updated',
  created_at                  timestamptz NOT NULL DEFAULT now(),

  CONSTRAINT profile_risk_events_severity_chk CHECK (
    max_severity IN ('none', 'info', 'caution', 'high')
  ),
  CONSTRAINT profile_risk_events_source_chk CHECK (
    source IN ('profile_created', 'profile_updated', 'migration_backfill')
  ),
  CONSTRAINT profile_risk_events_digest_chk CHECK (
    risk_digest IS NULL OR risk_digest ~ '^[0-9a-f]{64}$'
  )
);

-- 门禁查询：按 profile + 时间窗口取最近事件
CREATE INDEX IF NOT EXISTS profile_risk_events_profile_created_idx
  ON profile_risk_events (profile_id, created_at DESC);

-- owner 维度审计/排查（仍需叠加 profile_id 精确过滤）
CREATE INDEX IF NOT EXISTS profile_risk_events_user_created_idx
  ON profile_risk_events (user_id, created_at DESC);

-- 存量回填：以画像当前风险标记生成一条 migration_backfill 事件。
-- 目的：迁移上线前的存量高危用户同样进入 90 天历史，不留下「编辑即可解除」的窗口。
INSERT INTO profile_risk_events (
  id, profile_id, user_id, risk_ruleset_version, risk_evaluated_at, risk_digest,
  max_severity, requires_medical_clearance, risk_codes, source
)
SELECT
  gen_random_uuid(),
  p.id,
  p.user_id,
  COALESCE(p.risk_ruleset_version, 'risk-rules-v1'),
  COALESCE(p.risk_evaluated_at, p.updated_at),
  p.risk_digest,
  COALESCE(
    (
      SELECT CASE MAX(
        CASE f.severity
          WHEN 'high' THEN 3
          WHEN 'caution' THEN 2
          WHEN 'info' THEN 1
          ELSE 0
        END
      )
        WHEN 3 THEN 'high'
        WHEN 2 THEN 'caution'
        WHEN 1 THEN 'info'
        ELSE 'none'
      END
        FROM profile_risk_flags f
       WHERE f.profile_id = p.id
    ),
    'none'
  ),
  COALESCE(
    (SELECT bool_or(f.requires_medical_clearance) FROM profile_risk_flags f WHERE f.profile_id = p.id),
    false
  ),
  COALESCE(
    (SELECT array_agg(f.code ORDER BY f.code) FROM profile_risk_flags f WHERE f.profile_id = p.id),
    '{}'
  ),
  'migration_backfill'
FROM profiles p
WHERE p.deleted_at IS NULL
  AND NOT EXISTS (
    SELECT 1 FROM profile_risk_events e WHERE e.profile_id = p.id
  );

-- 追加式约束：UPDATE 一律拒绝；DELETE 仅允许随画像级联删除。
CREATE OR REPLACE FUNCTION profile_risk_events_append_only() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP = 'UPDATE' THEN
    RAISE EXCEPTION 'profile_risk_events is append-only: UPDATE is forbidden';
  END IF;

  IF TG_OP = 'DELETE' AND EXISTS (SELECT 1 FROM profiles WHERE id = OLD.profile_id) THEN
    RAISE EXCEPTION 'profile_risk_events is append-only: DELETE is forbidden';
  END IF;

  RETURN OLD;
END;
$$;

DROP TRIGGER IF EXISTS profile_risk_events_append_only_trg ON profile_risk_events;
CREATE TRIGGER profile_risk_events_append_only_trg
  BEFORE UPDATE OR DELETE ON profile_risk_events
  FOR EACH ROW EXECUTE FUNCTION profile_risk_events_append_only();

COMMENT ON TABLE profile_risk_events IS
  'R-TRACK-004 P0-02 追加式风险评估历史：只增不改，门禁按当前风险 + 90 天历史最严等级计算；不含健康明文字段';
COMMENT ON COLUMN profile_risk_events.max_severity IS
  '本次评估的风险最严等级（含空结果 none），与 risk_codes 一起用于历史回溯';
COMMENT ON COLUMN profile_risk_events.requires_medical_clearance IS
  '本次评估是否有任一风险标记要求医疗关注；门禁的医疗许可判定仍按安全规则集 restrictionLevel 计算';
COMMENT ON COLUMN profile_risk_events.risk_codes IS
  '本次评估命中的风险码（仅代码，不含来源字段值）';
