-- 开发环境种子：一份仅含 S1/S2 的虚构画像（无任何健康史，无真实用户数据）
-- 用途：本地联调读取/更新接口；idempotent，可重复执行。
-- 安全：不写入 sensitive_payload（S3/S4），因此不含任何健康敏感信息。

INSERT INTO profiles (
  id,
  user_id,
  goal,
  experience_level,
  sessions_per_week,
  session_minutes,
  birth_year,
  sex,
  height_cm,
  weight_kg,
  body_fat_pct,
  waist_cm,
  resting_heart_rate,
  data_processing_consent_version,
  consent_updated_at
) VALUES (
  '11111111-1111-4111-8111-111111111111',
  '22222222-2222-4222-8222-222222222222',
  'general_fitness',
  'beginner',
  3,
  45,
  1994,
  'undisclosed',
  170.0,
  65.0,
  22.5,
  76.0,
  64,
  'v1',
  now()
)
ON CONFLICT (user_id) WHERE deleted_at IS NULL DO NOTHING;
