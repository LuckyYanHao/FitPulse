/**
 * L3 终止后的安全冷却（PRD v0.2 §9.5.2 / 安全评审 §10）。
 *
 * 基准一律使用服务端 `endedAt`（缺失取 `abortedAt`）；两者皆缺失按 0h 起算，
 * 即仍然硬阻断 24h。冷却只作用于 `training` 会话，`active_recovery` 不受限。
 */
export const COOLDOWN_HARD_BLOCK_HOURS = 24;
export const COOLDOWN_CONFIRM_UNTIL_HOURS = 72;

const HOUR_MS = 60 * 60 * 1000;

export type SafetyCooldownDecision =
  | { mode: 'none' }
  | {
      mode: 'hard_block';
      retryAfterSec: number;
      lastSafetyStopAt: string | null;
    }
  | {
      mode: 'confirm';
      lastSafetyStopAt: string;
    };

export function resolveSafetyCooldown(
  lastSafetyStopAt: string | null | undefined,
  now: number = Date.now(),
): SafetyCooldownDecision {
  if (!lastSafetyStopAt) {
    // 基准缺失不得视为“已过期”，按 0h 起算阻断 24h（fail-closed）
    return {
      mode: 'hard_block',
      retryAfterSec: COOLDOWN_HARD_BLOCK_HOURS * 3600,
      lastSafetyStopAt: null,
    };
  }
  const stoppedAt = Date.parse(lastSafetyStopAt);
  if (Number.isNaN(stoppedAt)) {
    return {
      mode: 'hard_block',
      retryAfterSec: COOLDOWN_HARD_BLOCK_HOURS * 3600,
      lastSafetyStopAt: null,
    };
  }
  const elapsed = now - stoppedAt;
  if (elapsed < COOLDOWN_HARD_BLOCK_HOURS * HOUR_MS) {
    const remainingMs = COOLDOWN_HARD_BLOCK_HOURS * HOUR_MS - Math.max(elapsed, 0);
    return {
      mode: 'hard_block',
      retryAfterSec: Math.max(1, Math.ceil(remainingMs / 1000)),
      lastSafetyStopAt,
    };
  }
  if (elapsed < COOLDOWN_CONFIRM_UNTIL_HOURS * HOUR_MS) {
    return { mode: 'confirm', lastSafetyStopAt };
  }
  return { mode: 'none' };
}
