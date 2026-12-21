/**
 * 训练会话提示（PRD OF-01 / OF-02 的 Web 子集）。
 *
 * Web 只允许 `sessionStorage` 暂存会话 ID，用于刷新后恢复同一次训练；
 * 不存疼痛分值、部位、症状码、RPE 或负荷等健康数据。
 */

const STORAGE_KEY = 'fitpulse.track.session.v1';

export function persistStoredSessionId(sessionId: string): void {
  try {
    globalThis.sessionStorage?.setItem(STORAGE_KEY, sessionId);
  } catch {
    // 隐私模式或存储已满：仅影响刷新恢复，不影响当前页执行
  }
}

export function loadStoredSessionId(): string | null {
  try {
    return globalThis.sessionStorage?.getItem(STORAGE_KEY) ?? null;
  } catch {
    return null;
  }
}

export function clearStoredSessionId(): void {
  try {
    globalThis.sessionStorage?.removeItem(STORAGE_KEY);
  } catch {
    // 忽略清理失败
  }
}
