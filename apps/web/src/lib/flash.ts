/**
 * 跨页一次性提示（删除回执等）。
 *
 * 只放不含健康数据的短文案；写入 sessionStorage，读取后立即清除，
 * 保证「清理本地状态并回首页」后用户仍能看到结果回执。
 */

const STORAGE_KEY = 'fitpulse.web.flash.v1';

export function setFlash(message: string): void {
  try {
    globalThis.sessionStorage?.setItem(STORAGE_KEY, message);
  } catch {
    // 隐私模式或存储不可用：提示丢失不影响主流程
  }
}

export function takeFlash(): string | null {
  try {
    const message = globalThis.sessionStorage?.getItem(STORAGE_KEY) ?? null;
    globalThis.sessionStorage?.removeItem(STORAGE_KEY);
    return message;
  } catch {
    return null;
  }
}
