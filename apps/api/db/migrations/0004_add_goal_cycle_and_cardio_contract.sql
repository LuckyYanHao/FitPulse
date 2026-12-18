-- R-PROFILE-002 / 0004：契约缺口补齐
--
-- 1) PRD F-GOAL-03 目标周期（S2）：4 / 8 / 12 周，可为空以兼容存量画像与旧客户端。
-- 2) PRD F-HEALTH-03 心血管症状（S3）：**不新增明文列**，仍随 S3 整体加密在
--    profiles.sensitive_payload 中，避免症状明文落库；旧 payload 缺少该字段时
--    由应用层回退为空数组（向后兼容）。
--
-- 说明：ADD COLUMN IF NOT EXISTS + 约束判存在，保证迁移在部分失败后可重入。

ALTER TABLE profiles
  ADD COLUMN IF NOT EXISTS goal_cycle_weeks smallint;

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint WHERE conname = 'profiles_goal_cycle_chk'
  ) THEN
    ALTER TABLE profiles
      ADD CONSTRAINT profiles_goal_cycle_chk
      CHECK (goal_cycle_weeks IS NULL OR goal_cycle_weeks IN (4, 8, 12));
  END IF;
END
$$;

COMMENT ON COLUMN profiles.goal_cycle_weeks IS
  'PRD F-GOAL-03 目标周期（周）：4/8/12；NULL 表示未填写（兼容旧客户端）';
