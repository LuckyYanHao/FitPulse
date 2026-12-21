import { getAccessToken } from '../auth/token-storage';

export type DependencyStatus = 'up' | 'down';

export interface DependencyCheck {
  status: DependencyStatus;
  latencyMs: number;
  detail?: string;
}

export interface LivenessReport {
  status: 'ok';
  service: string;
  version: string;
  environment: string;
  timestamp: string;
  uptimeSeconds: number;
}

export interface ReadinessReport extends Omit<LivenessReport, 'status'> {
  status: 'ok' | 'degraded';
  checks: Record<string, DependencyCheck>;
}

export interface HealthSnapshot {
  liveness: LivenessReport | null;
  readiness: ReadinessReport | null;
  error: string | null;
  fetchedAt: string;
}

const API_BASE_URL = (import.meta.env.VITE_API_BASE_URL ?? '').replace(/\/+$/, '');
const DEFAULT_TIMEOUT_MS = 5000;

interface JsonResponse<T> {
  status: number;
  data: T;
}

async function getJson<T>(path: string, timeoutMs = DEFAULT_TIMEOUT_MS): Promise<JsonResponse<T>> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  const headers: Record<string, string> = { Accept: 'application/json' };
  const accessToken = getAccessToken();
  if (accessToken) {
    headers.Authorization = `Bearer ${accessToken}`;
  }
  try {
    const response = await fetch(`${API_BASE_URL}${path}`, {
      headers,
      signal: controller.signal,
    });
    const data = (await response.json()) as T;
    return { status: response.status, data };
  } finally {
    clearTimeout(timer);
  }
}

/**
 * 同时拉取存活与就绪探针。就绪探针返回 503 属于预期结果（依赖不可用），
 * 因此这里只把网络/解析失败视为 error，503 仍按 degraded 正常渲染。
 */
export async function fetchHealthSnapshot(): Promise<HealthSnapshot> {
  const fetchedAt = new Date().toISOString();
  try {
    const [live, ready] = await Promise.all([
      getJson<LivenessReport>('/api/v1/health'),
      getJson<ReadinessReport>('/api/v1/health/ready'),
    ]);
    return { liveness: live.data, readiness: ready.data, error: null, fetchedAt };
  } catch (error) {
    return { liveness: null, readiness: null, error: describeError(error), fetchedAt };
  }
}

function describeError(error: unknown): string {
  if (error instanceof DOMException && error.name === 'AbortError') {
    return '请求超时：API 未在 5 秒内响应';
  }
  if (error instanceof Error) {
    return `无法访问 API：${error.message}`;
  }
  return '无法访问 API：未知错误';
}
