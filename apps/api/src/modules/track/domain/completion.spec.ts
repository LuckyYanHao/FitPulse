import {
  VALID_COMPLETION_THRESHOLD,
  computeCompletionRate,
  isDataAnomaly,
  isValidCompletion,
  resolveCompletionRate,
} from './completion';

describe('完成度计算', () => {
  it('完成组/计划组保留 4 位小数', () => {
    expect(computeCompletionRate(7, 9)).toBe(0.7778);
    expect(computeCompletionRate(9, 9)).toBe(1);
  });

  it('计划组为 0 时返回 0，避免除零', () => {
    expect(computeCompletionRate(0, 0)).toBe(0);
  });

  it('恢复日不参与组完成率，completionRate 为 null（AR-08）', () => {
    expect(resolveCompletionRate('active_recovery', 'completed', 0, 0)).toBeNull();
    expect(resolveCompletionRate('active_recovery', 'aborted', 0, 0)).toBeNull();
  });

  it('有效完成阈值默认 80%', () => {
    expect(VALID_COMPLETION_THRESHOLD).toBe(0.8);
    expect(isValidCompletion('completed', 0.8)).toBe(true);
    expect(isValidCompletion('completed', 0.79)).toBe(false);
    expect(isValidCompletion('aborted', 1)).toBe(false);
    expect(isValidCompletion('completed', null)).toBe(false);
  });

  it('训练日无计划组视为数据异常', () => {
    expect(isDataAnomaly('training', 0)).toBe(true);
    expect(isDataAnomaly('active_recovery', 0)).toBe(false);
  });
});
