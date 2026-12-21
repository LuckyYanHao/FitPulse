import type { SessionType, SessionStatus } from './track.types';

/** 有效完成阈值（TBD-03 默认 80%） */
export const VALID_COMPLETION_THRESHOLD = 0.8;

/** 完成度 = 完成组 ÷ 计划组，保留 4 位小数（PRD 10.1） */
export function computeCompletionRate(completedSets: number, plannedSets: number): number {
  if (plannedSets <= 0) {
    return 0;
  }
  return Math.round((completedSets / plannedSets) * 10_000) / 10_000;
}

/**
 * 打卡完成度（PRD 10.1/10.2、AR-08）：
 * - active_recovery：不参与组完成率，`completionRate=null`；
 * - training 且无计划组：`null`，不得用 1 冒充；
 * - training：按完成组/计划组。
 */
export function resolveCompletionRate(
  sessionType: SessionType,
  _status: SessionStatus,
  completedSets: number,
  plannedSets: number,
): number | null {
  if (sessionType === 'active_recovery' || plannedSets <= 0) {
    return null;
  }
  return computeCompletionRate(completedSets, plannedSets);
}

export function isValidCompletion(status: SessionStatus, completionRate: number | null): boolean {
  return (
    status === 'completed' &&
    completionRate !== null &&
    completionRate >= VALID_COMPLETION_THRESHOLD
  );
}

/** 主训练计划组数缺失（training 但无动作）视为数据异常（PRD 10.2） */
export function isDataAnomaly(sessionType: SessionType, plannedSets: number): boolean {
  return sessionType === 'training' && plannedSets === 0;
}
