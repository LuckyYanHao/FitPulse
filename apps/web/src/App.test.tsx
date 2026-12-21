// @vitest-environment jsdom
import { cleanup, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type * as HealthApiModule from './api/health';
import { fetchHealthSnapshot } from './api/health';
import App from './App';
import { AuthProvider } from './auth/AuthProvider';

vi.mock('./api/health', async () => {
  const actual = await vi.importActual<typeof HealthApiModule>('./api/health');
  return {
    ...actual,
    fetchHealthSnapshot: vi.fn(),
  };
});

const fetchHealthMock = vi.mocked(fetchHealthSnapshot);

afterEach(() => {
  cleanup();
  fetchHealthMock.mockReset();
  window.location.hash = '';
  window.localStorage.clear();
});

describe('App 页面骨架', () => {
  it('每页只有一个 H1，品牌名不作为标题', async () => {
    fetchHealthMock.mockResolvedValue({
      liveness: {
        status: 'ok',
        service: 'fitpulse-api',
        version: '0.1.0',
        environment: 'test',
        timestamp: '2026-12-21T08:00:00.000Z',
        uptimeSeconds: 120,
      },
      readiness: {
        status: 'ok',
        service: 'fitpulse-api',
        version: '0.1.0',
        environment: 'test',
        timestamp: '2026-12-21T08:00:00.000Z',
        uptimeSeconds: 120,
        checks: {
          postgres: { status: 'up', latencyMs: 3 },
          redis: { status: 'up', latencyMs: 1 },
        },
      },
      error: null,
      fetchedAt: '2026-12-21T08:00:00.000Z',
    });

    render(
      <AuthProvider>
        <App />
      </AuthProvider>,
    );

    const headings = await screen.findAllByRole('heading', { level: 1 });
    expect(headings).toHaveLength(1);
    expect(headings[0]?.textContent).toBe('服务状态');
    expect(screen.queryByRole('heading', { name: 'FitPulse' })).toBeNull();
  });

  it('主导航为单行可滚动结构，并保留完整的中文可访问名称', () => {
    fetchHealthMock.mockResolvedValue({
      liveness: null,
      readiness: null,
      error: null,
      fetchedAt: '2026-12-21T08:00:00.000Z',
    });

    render(
      <AuthProvider>
        <App />
      </AuthProvider>,
    );

    const nav = screen.getByRole('navigation', { name: '主导航' });
    expect(nav.className).toContain('tabs');
    expect(screen.getByRole('link', { name: '健康画像' }).getAttribute('href')).toBe('#/profile');
    expect(screen.getByRole('link', { name: '训练执行' }).getAttribute('href')).toBe('#/training');
  });
});
