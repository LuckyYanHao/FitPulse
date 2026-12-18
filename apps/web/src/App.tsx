import { useCallback, useEffect, useState } from 'react';
import { fetchHealthSnapshot } from './api/health';
import type { DependencyCheck, HealthSnapshot } from './api/health';
import { formatClock, formatDuration } from './lib/format';

const REFRESH_INTERVAL_MS = 30_000;

const DEPENDENCY_LABELS: Record<string, string> = {
  postgres: 'PostgreSQL',
  redis: 'Redis',
};

const ENDPOINTS = [
  { path: '/api/v1/health', description: '存活探针，进程可用即 200' },
  { path: '/api/v1/health/live', description: '存活探针别名，供容器 liveness 使用' },
  { path: '/api/v1/health/ready', description: '就绪探针，依赖异常返回 503' },
];

type OverallState = 'loading' | 'ok' | 'degraded' | 'unreachable';

const OVERALL_COPY: Record<OverallState, { label: string; description: string }> = {
  loading: { label: '正在检测服务状态', description: '首次加载需要 1-2 秒' },
  ok: { label: '服务运行正常', description: 'API 存活且 PostgreSQL / Redis 均可用' },
  degraded: { label: '服务已降级', description: 'API 存活，但存在不可用的依赖，请查看探针明细' },
  unreachable: { label: '无法连接 API', description: '请确认后端已启动，或开发代理配置是否正确' },
};

function resolveOverall(snapshot: HealthSnapshot | null): OverallState {
  if (!snapshot) {
    return 'loading';
  }
  if (snapshot.error) {
    return 'unreachable';
  }
  return snapshot.readiness?.status === 'ok' ? 'ok' : 'degraded';
}

export default function App() {
  const [snapshot, setSnapshot] = useState<HealthSnapshot | null>(null);
  const [refreshing, setRefreshing] = useState(true);

  const load = useCallback(async () => {
    setRefreshing(true);
    try {
      setSnapshot(await fetchHealthSnapshot());
    } finally {
      setRefreshing(false);
    }
  }, []);

  useEffect(() => {
    void load();
    const timer = setInterval(() => {
      void load();
    }, REFRESH_INTERVAL_MS);
    return () => clearInterval(timer);
  }, [load]);

  const overall = resolveOverall(snapshot);
  const overallCopy = OVERALL_COPY[overall];
  const liveness = snapshot?.liveness ?? null;
  const readiness = snapshot?.readiness ?? null;
  const dependencies = Object.entries(readiness?.checks ?? {}) as [string, DependencyCheck][];

  return (
    <div className="page">
      <header className="masthead">
        <div className="brand">
          <span className="brand__mark" aria-hidden="true">
            FP
          </span>
          <div>
            <h1>FitPulse</h1>
            <p>个性化健康画像 · 智能训练计划</p>
          </div>
        </div>
        <span className="stage-tag">阶段 1 · 工程底座</span>
      </header>

      <main className="content">
        <section className={`status-card status-card--${overall}`} aria-live="polite">
          <div className="status-card__head">
            <span className="status-dot" aria-hidden="true" />
            <div className="status-card__text">
              <h2>{overallCopy.label}</h2>
              <p>{overallCopy.description}</p>
            </div>
            <button type="button" onClick={() => void load()} disabled={refreshing}>
              {refreshing ? '检测中…' : '重新检测'}
            </button>
          </div>

          <dl className="metrics">
            <div>
              <dt>服务</dt>
              <dd>{liveness?.service ?? '—'}</dd>
            </div>
            <div>
              <dt>版本</dt>
              <dd>{liveness?.version ?? '—'}</dd>
            </div>
            <div>
              <dt>环境</dt>
              <dd>{liveness?.environment ?? '—'}</dd>
            </div>
            <div>
              <dt>运行时长</dt>
              <dd>{liveness ? formatDuration(liveness.uptimeSeconds) : '—'}</dd>
            </div>
            <div>
              <dt>最近检测</dt>
              <dd>{snapshot ? formatClock(snapshot.fetchedAt) : '—'}</dd>
            </div>
          </dl>
        </section>

        {snapshot?.error ? (
          <p className="alert" role="alert">
            {snapshot.error}
            <span>请先执行 pnpm dev:api，并确认 .env 中的 DATABASE_URL / REDIS_URL 可解析。</span>
          </p>
        ) : null}

        <div className="grid">
          <section className="card">
            <h3>依赖探针</h3>
            {dependencies.length === 0 ? (
              <p className="muted">暂无可展示的依赖明细</p>
            ) : (
              <ul className="deps">
                {dependencies.map(([name, check]) => (
                  <li key={name}>
                    <span className={`chip chip--${check.status}`} aria-hidden="true">
                      {check.status === 'up' ? 'UP' : 'DOWN'}
                    </span>
                    <div className="deps__meta">
                      <strong>{DEPENDENCY_LABELS[name] ?? name}</strong>
                      <span className="muted">{check.detail ?? '连接与响应正常'}</span>
                    </div>
                    <span className="latency">{check.latencyMs} ms</span>
                  </li>
                ))}
              </ul>
            )}
          </section>

          <section className="card">
            <h3>接口清单</h3>
            <ul className="endpoints">
              {ENDPOINTS.map((endpoint) => (
                <li key={endpoint.path}>
                  <code>{endpoint.path}</code>
                  <span className="muted">{endpoint.description}</span>
                </li>
              ))}
            </ul>
          </section>
        </div>

        <p className="footnote">
          本页仅用于开发自检，不采集任何用户健康数据；健康检查输出中的连接信息已脱敏。
        </p>
      </main>
    </div>
  );
}
