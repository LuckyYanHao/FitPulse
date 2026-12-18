import { describe, expect, it } from 'vitest';
import { formatClock, formatDateTime, formatDuration } from './format';

describe('formatDuration', () => {
  it('按秒/分/时/天选择合适粒度', () => {
    expect(formatDuration(0)).toBe('0 秒');
    expect(formatDuration(59.8)).toBe('59 秒');
    expect(formatDuration(65)).toBe('1 分 5 秒');
    expect(formatDuration(3720)).toBe('1 小时 2 分');
    expect(formatDuration(90_000)).toBe('1 天 1 小时');
  });

  it('负数与非法值归零，避免 UI 出现负时长', () => {
    expect(formatDuration(-10)).toBe('0 秒');
    expect(formatDuration(Number.NaN)).toBe('0 秒');
  });
});

describe('formatClock', () => {
  it('非法时间返回占位符', () => {
    expect(formatClock('not-a-date')).toBe('—');
  });
});

describe('formatDateTime', () => {
  it('非法时间返回占位符', () => {
    expect(formatDateTime('not-a-date')).toBe('—');
  });
});
