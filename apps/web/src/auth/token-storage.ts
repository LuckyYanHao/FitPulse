/**
 * 登录态本地存储（R-USER-001）。
 *
 * - 只保存令牌与最小账号展示信息（id/email），不保存任何健康数据；
 * - 令牌不写日志、不拼接到提示文案；
 * - 清除登录态时 access / refresh / user 三个键一并移除；
 * - `subscribeSession` 让请求层清理令牌后，React 侧能立即感知并跳转登录。
 */

const ACCESS_TOKEN_KEY = 'fitpulse:auth:access-token';
const REFRESH_TOKEN_KEY = 'fitpulse:auth:refresh-token';
const USER_KEY = 'fitpulse:auth:user';

export interface AuthUser {
  id: string;
  email: string;
  status?: string;
  createdAt?: string;
  updatedAt?: string;
}

/** 服务端 TokenBundle（refresh 接口返回的也是该结构） */
export interface TokenBundle {
  tokenType: 'Bearer';
  accessToken: string;
  accessTokenExpiresAt: string;
  expiresInSec: number;
  refreshToken: string;
  refreshTokenExpiresAt: string;
}

export interface AuthSession {
  user: AuthUser;
  tokens: TokenBundle;
}

type SessionListener = () => void;

const listeners = new Set<SessionListener>();

function notify(): void {
  for (const listener of listeners) {
    listener();
  }
}

function read(key: string): string {
  try {
    return globalThis.localStorage?.getItem(key) ?? '';
  } catch {
    // 隐私模式等场景下 localStorage 不可用，按未登录处理
    return '';
  }
}

function write(key: string, value: string): boolean {
  if (!globalThis.localStorage) {
    return false;
  }
  try {
    globalThis.localStorage.setItem(key, value);
    return true;
  } catch {
    return false;
  }
}

function remove(key: string): void {
  try {
    globalThis.localStorage?.removeItem(key);
  } catch {
    // 忽略清理失败，内存状态仍按登出处理
  }
}

export function getAccessToken(): string {
  return read(ACCESS_TOKEN_KEY);
}

export function getRefreshToken(): string {
  return read(REFRESH_TOKEN_KEY);
}

function isStoredUser(value: unknown): value is AuthUser {
  if (!value || typeof value !== 'object') {
    return false;
  }
  const candidate = value as Partial<AuthUser>;
  return typeof candidate.email === 'string' && candidate.email.length > 0;
}

export function getStoredUser(): AuthUser | null {
  const raw = read(USER_KEY);
  if (!raw) {
    return null;
  }
  try {
    const parsed: unknown = JSON.parse(raw);
    if (!isStoredUser(parsed)) {
      return null;
    }
    return { id: typeof parsed.id === 'string' ? parsed.id : '', email: parsed.email };
  } catch {
    return null;
  }
}

/** 只有拿到令牌才视为有登录态；access 过期时仍可用 refresh 续期 */
export function hasSession(): boolean {
  return Boolean(getAccessToken() || getRefreshToken());
}

/** 保存令牌对（登录/注册响应的 tokens 或 refresh 返回的 TokenBundle） */
export function saveTokens(tokens: Pick<TokenBundle, 'accessToken' | 'refreshToken'>): boolean {
  if (!tokens.accessToken || !tokens.refreshToken) {
    return false;
  }
  const accessSaved = write(ACCESS_TOKEN_KEY, tokens.accessToken);
  const refreshSaved = write(REFRESH_TOKEN_KEY, tokens.refreshToken);
  return accessSaved && refreshSaved;
}

export function saveUser(user: AuthUser): boolean {
  if (!user.email) {
    return false;
  }
  return write(USER_KEY, JSON.stringify({ id: user.id ?? '', email: user.email }));
}

/** 登录/注册响应：{ user, tokens } */
export function saveSession(session: AuthSession): boolean {
  if (!session?.tokens || !session.user?.email) {
    return false;
  }
  const tokensSaved = saveTokens(session.tokens);
  if (tokensSaved) {
    saveUser(session.user);
  }
  notify();
  return tokensSaved;
}

export function clearSession(): void {
  remove(ACCESS_TOKEN_KEY);
  remove(REFRESH_TOKEN_KEY);
  remove(USER_KEY);
  notify();
}

/** 订阅登录态变化（保存/清理/刷新令牌都会触发） */
export function subscribeSession(listener: SessionListener): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}
