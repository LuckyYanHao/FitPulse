import type { GeneratedPlan, PlanSession, PlanWeek } from '../api/plan';

const WEEK_MS = 7 * 24 * 60 * 60 * 1000;
const SHANGHAI_OFFSET_MS = 8 * 60 * 60 * 1000;

export interface PlanDaySelection {
  weekIndex: number;
  week: PlanWeek | null;
  session: PlanSession | null;
  dayOfWeek: number;
  /** 今天是否就在当前计划周内 */
  isToday: boolean;
  /** 当前周内的训练日，供计划页选择（补练/提前练不跨周） */
  weekSessions: PlanSession[];
}

/** Asia/Shanghai 自然周（周一 00:00）起点 epoch ms */
export function startOfShanghaiWeek(iso: string): number {
  const local = Date.parse(iso) + SHANGHAI_OFFSET_MS;
  const day = new Date(local).getUTCDay();
  const diff = (day + 6) % 7;
  const localStart = Math.floor(local / 86_400_000) * 86_400_000 - diff * 86_400_000;
  return localStart - SHANGHAI_OFFSET_MS;
}

/** ISO 星期：1=周一 … 7=周日（Asia/Shanghai） */
export function shanghaiDayOfWeek(now: Date): number {
  const local = now.getTime() + SHANGHAI_OFFSET_MS;
  const day = new Date(local).getUTCDay();
  return day === 0 ? 7 : day;
}

/** `YYYY-MM-DD`（Asia/Shanghai），仅用于展示与 localDate 上报 */
export function shanghaiLocalDate(now: Date): string {
  const local = new Date(now.getTime() + SHANGHAI_OFFSET_MS);
  return local.toISOString().slice(0, 10);
}

/** 当前计划周：以计划创建时间所在自然周为第 1 周（与服务端周统计口径一致） */
export function resolvePlanWeekIndex(plan: GeneratedPlan, now: Date): number {
  if (plan.weeks.length === 0) {
    return 1;
  }
  const anchor = startOfShanghaiWeek(plan.createdAt);
  const current = startOfShanghaiWeek(now.toISOString());
  const raw = Math.floor((current - anchor) / WEEK_MS) + 1;
  const first = plan.weeks[0]?.weekIndex ?? 1;
  const last = plan.weeks[plan.weeks.length - 1]?.weekIndex ?? first;
  return Math.min(Math.max(raw, first), last);
}

/**
 * 定位计划页要执行的训练日：
 * - 优先当天；当天休息时回退到当前周第一个训练日，避免"看得到计划却无法开始"；
 * - 不跨周（补练跨周属阶段 2），由调用方展示当前周可选训练日。
 */
export function resolvePlanDay(plan: GeneratedPlan, now: Date): PlanDaySelection {
  const weekIndex = resolvePlanWeekIndex(plan, now);
  const week = plan.weeks.find((item) => item.weekIndex === weekIndex) ?? null;
  const dayOfWeek = shanghaiDayOfWeek(now);
  const weekSessions = week?.sessions ?? [];
  const session = weekSessions.find((item) => item.dayOfWeek === dayOfWeek) ?? weekSessions[0] ?? null;
  return {
    weekIndex,
    week,
    session,
    dayOfWeek,
    isToday: session?.dayOfWeek === dayOfWeek,
    weekSessions,
  };
}
