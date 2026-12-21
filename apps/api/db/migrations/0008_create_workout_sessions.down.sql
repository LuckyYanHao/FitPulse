-- 回滚 0008：删除训练执行与记录相关表
-- 顺序：安全事件/组记录（子表）→ 会话（父表）；均带 IF EXISTS，可重复执行。

DROP TABLE IF EXISTS workout_safety_events;
DROP TABLE IF EXISTS workout_set_logs;
DROP TABLE IF EXISTS workout_sessions;
