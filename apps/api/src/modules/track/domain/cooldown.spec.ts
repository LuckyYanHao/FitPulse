import { resolveSafetyCooldown } from './cooldown';

const HOUR = 60 * 60 * 1000;
const NOW = Date.parse('2026-12-21T12:00:00.000Z');

describe('L3 后安全冷却窗口', () => {
  it('0–24h 硬阻断，并返回剩余秒数', () => {
    const decision = resolveSafetyCooldown(new Date(NOW - 2 * HOUR).toISOString(), NOW);
    expect(decision).toMatchObject({ mode: 'hard_block', retryAfterSec: 22 * 3600 });
  });

  it('24–72h 允许开始但需二次确认', () => {
    const decision = resolveSafetyCooldown(new Date(NOW - 30 * HOUR).toISOString(), NOW);
    expect(decision.mode).toBe('confirm');
  });

  it('>72h 恢复正常', () => {
    const decision = resolveSafetyCooldown(new Date(NOW - 73 * HOUR).toISOString(), NOW);
    expect(decision.mode).toBe('none');
  });

  it('endedAt/abortedAt 缺失时按 0h 起算，仍阻断 24h', () => {
    const decision = resolveSafetyCooldown(null, NOW);
    expect(decision).toMatchObject({
      mode: 'hard_block',
      retryAfterSec: 24 * 3600,
      lastSafetyStopAt: null,
    });
  });
});
