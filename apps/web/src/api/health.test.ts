import { afterEach, describe, expect, it, vi } from 'vitest';
import { fetchHealthSnapshot } from './health';

const livenessBody = {
  status: 'ok',
  service: 'fitpulse-api',
  version: '0.1.0',
  environment: 'test',
  timestamp: '2026-01-01T00:00:00.000Z',
  uptimeSeconds: 12,
};

const readinessBody = {
  ...livenessBody,
  status: 'ok',
  checks: {
    postgres: { status: 'up', latencyMs: 3 },
    redis: { status: 'up', latencyMs: 1 },
  },
};

function jsonResponse(status: number, body: unknown): Response {
  return { status, json: async () => body } as Response;
}

describe('fetchHealthSnapshot', () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it('并行拉取存活与就绪探针', async () => {
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce(jsonResponse(200, livenessBody))
      .mockResolvedValueOnce(jsonResponse(200, readinessBody));
    vi.stubGlobal('fetch', fetchMock);

    const snapshot = await fetchHealthSnapshot();

    expect(fetchMock).toHaveBeenCalledTimes(2);
    expect(fetchMock).toHaveBeenNthCalledWith(
      1,
      '/api/v1/health',
      expect.objectContaining({ signal: expect.any(AbortSignal) }),
    );
    expect(snapshot.error).toBeNull();
    expect(snapshot.readiness?.checks.redis?.status).toBe('up');
  });

  it('就绪探针返回 503 时仍按降级数据渲染，不算请求失败', async () => {
    const degraded = {
      ...readinessBody,
      status: 'degraded',
      checks: {
        postgres: { status: 'down', latencyMs: 20, detail: 'connect ECONNREFUSED' },
        redis: { status: 'up', latencyMs: 1 },
      },
    };
    vi.stubGlobal(
      'fetch',
      vi
        .fn()
        .mockResolvedValueOnce(jsonResponse(200, livenessBody))
        .mockResolvedValueOnce(jsonResponse(503, degraded)),
    );

    const snapshot = await fetchHealthSnapshot();

    expect(snapshot.error).toBeNull();
    expect(snapshot.readiness?.status).toBe('degraded');
    expect(snapshot.readiness?.checks.postgres?.detail).toContain('ECONNREFUSED');
  });

  it('网络异常时返回可操作的错误提示且不抛错', async () => {
    vi.stubGlobal('fetch', vi.fn().mockRejectedValue(new TypeError('Failed to fetch')));

    const snapshot = await fetchHealthSnapshot();

    expect(snapshot.error).toContain('无法访问 API');
    expect(snapshot.liveness).toBeNull();
  });
});
