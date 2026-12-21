/**
 * 账号与会话 API 客户端（R-USER-001）。
 * 契约：README 6.4 / apps/api/src/modules/auth。
 *
 * - 登录 200、注册 201，响应均为 `{ user, tokens }`；
 * - 刷新返回 `TokenBundle`，由统一客户端负责旋转与落库；
 * - 登出只凭 refresh token，幂等返回 204；
 * - 错误按服务端 `details[].field` 定位，401/409/429 由页面分别提示。
 */

import { ApiRequestError, apiRequest, type ApiErrorDetail } from './client';
import type { AuthSession, AuthUser } from '../auth/token-storage';

export const AUTH_ERROR_CODES = [
  'VALIDATION_ERROR',
  'INVALID_CREDENTIALS',
  'EMAIL_ALREADY_REGISTERED',
  'RATE_LIMITED',
  'UNAUTHENTICATED',
  'INTERNAL_ERROR',
] as const;
export type AuthApiErrorCode = (typeof AUTH_ERROR_CODES)[number];
export type AuthErrorCode = AuthApiErrorCode | 'NETWORK_ERROR' | 'TIMEOUT' | 'UNKNOWN_ERROR';

export class AuthApiError extends Error {
  readonly code: AuthErrorCode;
  readonly status: number;
  readonly details: ApiErrorDetail[];
  readonly requestId: string | null;

  constructor(
    code: AuthErrorCode,
    message: string,
    options: { status?: number; details?: ApiErrorDetail[]; requestId?: string | null } = {},
  ) {
    super(message);
    this.name = 'AuthApiError';
    this.code = code;
    this.status = options.status ?? 0;
    this.details = options.details ?? [];
    this.requestId = options.requestId ?? null;
  }
}

function isAuthApiErrorCode(value: string): value is AuthApiErrorCode {
  return (AUTH_ERROR_CODES as readonly string[]).includes(value);
}

function toAuthApiError(error: unknown): AuthApiError {
  if (!(error instanceof ApiRequestError)) {
    return new AuthApiError('UNKNOWN_ERROR', '发生未知错误，请稍后重试');
  }

  let code: AuthErrorCode;
  if (error.code === 'TIMEOUT' || error.code === 'NETWORK_ERROR') {
    code = error.code;
  } else if (isAuthApiErrorCode(error.code)) {
    code = error.code;
  } else {
    code = 'UNKNOWN_ERROR';
  }

  const message =
    code === 'TIMEOUT'
      ? '请求超时，请检查网络后重试'
      : code === 'NETWORK_ERROR'
        ? `无法访问账号服务：${error.message}`
        : error.message;

  return new AuthApiError(code, message, {
    status: error.status,
    details: error.details,
    requestId: error.requestId,
  });
}

export async function login(email: string, password: string): Promise<AuthSession> {
  try {
    return await apiRequest<AuthSession>('/api/v1/auth/login', {
      method: 'POST',
      body: { email, password },
      withAuth: false,
      skipAuthRefresh: true,
      timeoutMs: 8000,
      requestIdPrefix: 'web-auth',
    });
  } catch (error) {
    throw toAuthApiError(error);
  }
}

export async function register(email: string, password: string): Promise<AuthSession> {
  try {
    return await apiRequest<AuthSession>('/api/v1/auth/register', {
      method: 'POST',
      body: { email, password },
      withAuth: false,
      skipAuthRefresh: true,
      timeoutMs: 8000,
      requestIdPrefix: 'web-auth',
    });
  } catch (error) {
    throw toAuthApiError(error);
  }
}

/** 幂等登出：仅凭 refresh token；网络失败由调用方无条件清理本地令牌 */
export async function logout(refreshToken: string): Promise<void> {
  try {
    await apiRequest<void>('/api/v1/auth/logout', {
      method: 'POST',
      body: { refreshToken },
      withAuth: false,
      skipAuthRefresh: true,
      allowEmpty: true,
      timeoutMs: 8000,
      requestIdPrefix: 'web-auth',
    });
  } catch (error) {
    throw toAuthApiError(error);
  }
}

export async function fetchCurrentUser(): Promise<AuthUser> {
  try {
    return await apiRequest<AuthUser>('/api/v1/auth/me', {
      requestIdPrefix: 'web-auth',
    });
  } catch (error) {
    throw toAuthApiError(error);
  }
}
