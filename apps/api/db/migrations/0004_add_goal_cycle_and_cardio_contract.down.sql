-- 回滚 0004
ALTER TABLE profiles DROP CONSTRAINT IF EXISTS profiles_goal_cycle_chk;
ALTER TABLE profiles DROP COLUMN IF EXISTS goal_cycle_weeks;
