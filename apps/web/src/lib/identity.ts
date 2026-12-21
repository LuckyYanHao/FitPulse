/**
 * 开发态身份（ADR-001 D4 过渡方案，R-USER-001 起仅作本地联调兜底）。
 *
 * - 登录后 `loadUserId` 优先返回当前账号 ID，页面无需感知身份来源；
 * - 仅在 DEV 且显式设置 `VITE_ENABLE_DEV_IDENTITY=true` 时渲染开发态身份栏并发送 `X-User-Id`；
 * - 生产构建只使用 `Authorization: Bearer`，不再依赖 `X-User-Id`。
 */

import { getStoredUser } from '../auth/token-storage';

const STORAGE_KEY = 'fitpulse.web.devUserId';

/** 开发态身份必须同时满足「DEV 构建」与「显式开关」，避免误带到生产 */
export function isDevIdentityEnabled(): boolean {
  return Boolean(import.meta.env.DEV) && import.meta.env.VITE_ENABLE_DEV_IDENTITY === 'true';
}

const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export function isValidUserId(value: string): boolean {
  return UUID_PATTERN.test(value.trim());
}

export function generateUserId(): string {
  const cryptoApi = globalThis.crypto;
  if (cryptoApi && typeof cryptoApi.randomUUID === 'function') {
    return cryptoApi.randomUUID();
  }
  // 兜底：仅本地开发使用，不用于安全场景
  return 'xxxxxxxx-xxxx-4xxx-yxxx-xxxxxxxxxxxx'.replace(/[xy]/g, (token) => {
    const random = (Math.random() * 16) | 0;
    const value = token === 'x' ? random : (random & 0x3) | 0x8;
    return value.toString(16);
  });
}

export function loadUserId(): string {
  const sessionUser = getStoredUser();
  if (sessionUser?.id) {
    return sessionUser.id.toLowerCase();
  }
  try {
    const stored = globalThis.localStorage?.getItem(STORAGE_KEY) ?? '';
    if (isValidUserId(stored)) {
      return stored.toLowerCase();
    }
  } catch {
    // localStorage 不可用（隐私模式等）时退化为内存值
  }
  const generated = generateUserId();
  persistUserId(generated);
  return generated;
}

export function persistUserId(userId: string): void {
  try {
    globalThis.localStorage?.setItem(STORAGE_KEY, userId.trim().toLowerCase());
  } catch {
    // 忽略写入失败，调用方仍可在当前会话使用该值
  }
}

/** 清除本地开发态身份（删除健康数据后一并清理本地身份状态） */
export function clearUserId(): void {
  try {
    globalThis.localStorage?.removeItem(STORAGE_KEY);
  } catch {
    // 忽略清理失败
  }
}
