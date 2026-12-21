/**
 * 登录态路由与回跳（R-USER-001）。
 *
 * - 未登录访问画像/计划/训练/历史时跳 `#/login?redirect=/plan`；
 * - 回跳只接受站内白名单路径，拒绝协议、`//`、`..` 与查询串，防止开放重定向；
 * - 401 并发时只跳一次登录页，登录成功后重置闸门。
 */

export const LOGIN_PATH = '/login';

export const PROTECTED_PATHS = ['/profile', '/plan', '/training', '/history'] as const;

/** 站内可回跳路径白名单（含登录后默认落地页） */
const KNOWN_PATHS = new Set<string>(['/health', ...PROTECTED_PATHS]);

let redirecting = false;

// 跳转落地后解除闸门：并发 401 只跳一次，但用户之后再次访问受保护页面仍会被拦截
if (typeof window !== 'undefined') {
  window.addEventListener('hashchange', () => {
    redirecting = false;
  });
}

/** 从 hash 中取出路径部分：`#/login?redirect=%2Fplan` → `/login` */
export function hashPath(hash: string): string {
  let raw = hash.trim();
  if (raw.startsWith('#')) {
    raw = raw.slice(1);
  }
  const queryIndex = raw.indexOf('?');
  if (queryIndex >= 0) {
    raw = raw.slice(0, queryIndex);
  }
  raw = raw.toLowerCase();
  if (!raw.startsWith('/')) {
    raw = `/${raw}`;
  }
  if (raw.length > 1) {
    raw = raw.replace(/\/+$/, '');
  }
  return raw || '/';
}

export function isProtectedPath(path: string): boolean {
  return (PROTECTED_PATHS as readonly string[]).includes(path);
}

/** 校验并归一化回跳路径；非法输入返回 null */
export function safeRedirectPath(target: string | null | undefined): string | null {
  if (typeof target !== 'string') {
    return null;
  }
  const value = target.trim();
  if (!value || value.length > 200) {
    return null;
  }
  if (!value.startsWith('/') || value.startsWith('//')) {
    return null;
  }
  if (value.includes('\\') || value.includes('..') || value.includes('?') || value.includes('#')) {
    return null;
  }
  // 控制字符与空白不允许出现在路径中
  for (const char of value) {
    const code = char.charCodeAt(0);
    if (code <= 0x20 || code === 0x7f) {
      return null;
    }
  }
  const normalized = value.replace(/\/+$/, '') || '/';
  return KNOWN_PATHS.has(normalized) ? normalized : null;
}

export function readRedirectFromHash(hash: string): string | null {
  const raw = hash.startsWith('#') ? hash.slice(1) : hash;
  const queryIndex = raw.indexOf('?');
  if (queryIndex < 0) {
    return null;
  }
  const params = new URLSearchParams(raw.slice(queryIndex + 1));
  return safeRedirectPath(params.get('redirect'));
}

/** 当前页面的站内回跳目标；公开页返回 null */
export function currentRedirectTarget(hash: string): string | null {
  const path = hashPath(hash);
  return isProtectedPath(path) ? path : null;
}

/** 跳登录页；`redirecting` 保证并发 401 只跳一次 */
export function redirectToLogin(target?: string | null): void {
  if (typeof window === 'undefined' || redirecting) {
    return;
  }
  if (hashPath(window.location.hash) === LOGIN_PATH) {
    return;
  }
  redirecting = true;
  const redirect = safeRedirectPath(target) ?? currentRedirectTarget(window.location.hash);
  window.location.hash = redirect
    ? `#${LOGIN_PATH}?redirect=${encodeURIComponent(redirect)}`
    : `#${LOGIN_PATH}`;
}

/** 登录成功后回跳：只允许白名单路径，默认落服务状态页 */
export function navigateAfterLogin(target?: string | null): void {
  if (typeof window === 'undefined') {
    return;
  }
  resetAuthRedirectGuard();
  const redirect = safeRedirectPath(target) ?? '/health';
  window.location.hash = `#${redirect}`;
}

/** 主动退出：清空回跳参数并回到登录页 */
export function navigateToLogin(): void {
  if (typeof window === 'undefined') {
    return;
  }
  resetAuthRedirectGuard();
  window.location.hash = `#${LOGIN_PATH}`;
}

export function resetAuthRedirectGuard(): void {
  redirecting = false;
}
