/**
 * 统一 API 客户端（R-USER-001 登录态接入）。
 *
 * - 鉴权：请求头 `Authorization: Bearer <accessToken>`；开发态显式开关时才补 `X-User-Id`；
 * - 401：登录/注册/刷新/登出以外的请求先单飞刷新 refresh token，成功后续传一次；
 *   刷新失败清空本地令牌并跳登录页（带当前站内路径 redirect）；
 * - 错误：统一 `{ error: { code, message, details, requestId } }`，调用方按 code 分支；
 * - 缓存：健康相关请求固定 `cache: 'no-store'`，令牌不写日志。
 */

import { isDevIdentityEnabled } from '../lib/identity';
import { redirectToLogin } from '../auth/navigation';
import {
  clearSession,
  getAccessToken,
  getRefreshToken,
  saveTokens,
  type TokenBundle,
} from '../auth/token-storage';

export type HttpMethod = 'GET' | 'POST' | 'PATCH' | 'DELETE';

/** 错误明细：除 field/message 外，不同业务码会附带原因码、版本号等 */
export interface ApiErrorDetail {
  field: string;
  message: string;
  [key: string]: unknown;
}

export interface ApiRequestOptions {
  method?: HttpMethod;
  body?: unknown;
  timeoutMs?: number;
  headers?: Record<string, string>;
  /** 登录/注册/刷新/登出等请求不参与 401 续期 */
  skipAuthRefresh?: boolean;
  /** 是否附加 Bearer（默认 true；登录/注册/刷新为 false） */
  withAuth?: boolean;
  devUserId?: string;
  /** 便于与服务端日志对齐的请求 ID 前缀，如 web-plan */
  requestIdPrefix?: string;
  /** 204 等空响应允许返回 undefined */
  allowEmpty?: boolean;
}

export class ApiRequestError extends Error {
  readonly code: string;
  readonly status: number;
  readonly details: ApiErrorDetail[];
  readonly requestId: string | null;

  constructor(
    code: string,
    message: string,
    options: { status?: number; details?: ApiErrorDetail[]; requestId?: string | null } = {},
  ) {
    super(message);
    this.name = 'ApiRequestError';
    this.code = code;
    this.status = options.status ?? 0;
    this.details = options.details ?? [];
    this.requestId = options.requestId ?? null;
  }
}

interface RawResponse {
  status: number;
  ok: boolean;
  payload: unknown;
  requestId: string | null;
}

const API_BASE_URL = (import.meta.env.VITE_API_BASE_URL ?? '').replace(/\/+$/, '');
const DEFAULT_TIMEOUT_MS = 10_000;
const REFRESH_PATH = '/api/v1/auth/refresh';
const AUTH_PATH_PREFIX = '/api/v1/auth/';

const STATUS_FALLBACK_CODE: Record<number, string> = {
  400: 'VALIDATION_ERROR',
  401: 'UNAUTHENTICATED',
  403: 'FORBIDDEN',
  404: 'NOT_FOUND',
  409: 'CONFLICT',
  429: 'RATE_LIMITED',
  500: 'INTERNAL_ERROR',
  503: 'INTERNAL_ERROR',
};

function createRequestId(prefix: string): string {
  return `${prefix}-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`;
}

function isTokenBundle(value: unknown): value is TokenBundle {
  if (!value || typeof value !== 'object') {
    return false;
  }
  const candidate = value as Partial<TokenBundle>;
  return typeof candidate.accessToken === 'string' && typeof candidate.refreshToken === 'string';
}

function isApiErrorDetail(value: unknown): value is ApiErrorDetail {
  if (!value || typeof value !== 'object') {
    return false;
  }
  const candidate = value as Partial<ApiErrorDetail>;
  return typeof candidate.field === 'string' && typeof candidate.message === 'string';
}

function buildHeaders(options: ApiRequestOptions): Record<string, string> {
  const headers: Record<string, string> = {
    Accept: 'application/json',
    'X-Request-Id': createRequestId(options.requestIdPrefix ?? 'web'),
    ...options.headers,
  };
  if (options.withAuth !== false) {
    const accessToken = getAccessToken();
    if (accessToken) {
      headers.Authorization = `Bearer ${accessToken}`;
    }
  }
  // 开发态显式开关：仅本地联调使用；生产构建不会发送 X-User-Id
  if (options.devUserId && isDevIdentityEnabled()) {
    headers['X-User-Id'] = options.devUserId;
  }
  if (options.body !== undefined) {
    headers['Content-Type'] = 'application/json; charset=utf-8';
  }
  return headers;
}

/** 裸请求：不做 401 拦截，供刷新令牌与正式请求共用 */
async function sendOnce(path: string, options: ApiRequestOptions): Promise<RawResponse> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), options.timeoutMs ?? DEFAULT_TIMEOUT_MS);

  try {
    const response = await fetch(`${API_BASE_URL}${path}`, {
      method: options.method ?? 'GET',
      headers: buildHeaders(options),
      body: options.body === undefined ? undefined : JSON.stringify(options.body),
      cache: 'no-store',
      signal: controller.signal,
    });

    const raw = await response.text();
    let payload: unknown = null;
    if (raw) {
      try {
        payload = JSON.parse(raw) as unknown;
      } catch {
        payload = null;
      }
    }
    return {
      status: response.status,
      ok: response.ok,
      payload,
      requestId: response.headers.get('x-request-id'),
    };
  } catch (error) {
    if (error instanceof DOMException && error.name === 'AbortError') {
      throw new ApiRequestError('TIMEOUT', '请求超时');
    }
    throw new ApiRequestError(
      'NETWORK_ERROR',
      error instanceof Error ? error.message : '未知网络错误',
    );
  } finally {
    clearTimeout(timer);
  }
}

function toApiRequestError(response: RawResponse): ApiRequestError {
  const body = (response.payload ?? {}) as {
    error?: { code?: unknown; message?: unknown; details?: unknown; requestId?: unknown };
  };
  const error = body.error ?? {};
  const code =
    typeof error.code === 'string' && error.code.length > 0
      ? error.code
      : (STATUS_FALLBACK_CODE[response.status] ?? 'UNKNOWN_ERROR');
  const details = Array.isArray(error.details) ? error.details.filter(isApiErrorDetail) : [];
  return new ApiRequestError(
    code,
    typeof error.message === 'string' ? error.message : '服务返回错误',
    {
      status: response.status,
      details,
      requestId:
        typeof error.requestId === 'string' ? error.requestId : (response.requestId ?? null),
    },
  );
}

/** 登录态终态失效：清令牌 + 跳登录页 */
export function expireSession(): ApiRequestError {
  clearSession();
  redirectToLogin();
  return new ApiRequestError('UNAUTHENTICATED', '登录状态已失效，请重新登录', { status: 401 });
}

let refreshInFlight: Promise<TokenBundle> | null = null;

async function performRefresh(): Promise<TokenBundle> {
  const refreshToken = getRefreshToken();
  if (!refreshToken) {
    throw new ApiRequestError('UNAUTHENTICATED', '缺少刷新令牌', { status: 401 });
  }
  const response = await sendOnce(REFRESH_PATH, {
    method: 'POST',
    body: { refreshToken },
    timeoutMs: 8000,
    withAuth: false,
  });
  if (!response.ok || !isTokenBundle(response.payload)) {
    throw toApiRequestError(response);
  }
  saveTokens(response.payload);
  return response.payload;
}

/** 单飞刷新：并发 401 共享同一次 /auth/refresh 结果 */
export function refreshSession(): Promise<TokenBundle> {
  if (!refreshInFlight) {
    refreshInFlight = performRefresh().finally(() => {
      refreshInFlight = null;
    });
  }
  return refreshInFlight;
}

function readPayload<T>(response: RawResponse, options: ApiRequestOptions): T {
  if (response.payload === null) {
    if (options.allowEmpty) {
      return undefined as T;
    }
    throw new ApiRequestError('UNKNOWN_ERROR', '服务响应为空或不是合法 JSON', {
      status: response.status,
      requestId: response.requestId,
    });
  }
  return response.payload as T;
}

export async function apiRequest<T>(path: string, options: ApiRequestOptions = {}): Promise<T> {
  const first = await sendOnce(path, options);
  const canRefresh =
    options.withAuth !== false && !options.skipAuthRefresh && !path.startsWith(AUTH_PATH_PREFIX);

  if (first.status === 401 && canRefresh) {
    try {
      await refreshSession();
    } catch {
      throw expireSession();
    }

    const retried = await sendOnce(path, options);
    if (retried.status === 401) {
      throw expireSession();
    }
    if (!retried.ok) {
      throw toApiRequestError(retried);
    }
    return readPayload<T>(retried, options);
  }

  if (!first.ok) {
    throw toApiRequestError(first);
  }
  return readPayload<T>(first, options);
}
