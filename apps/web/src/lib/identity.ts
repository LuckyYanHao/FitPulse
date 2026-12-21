/**
 * 开发态身份（ADR-001 D4 过渡方案）。
 *
 * 账户体系尚未落地，画像接口以 `X-User-Id` 请求头识别用户。Web 端把开发身份
 * 保存在 localStorage，仅用于本地联调；接入真实登录后由登录态替换本模块。
 * 注意：这里只生成随机 UUID，不关联任何真实身份或健康数据。
 */

const STORAGE_KEY = 'fitpulse.web.devUserId';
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
