import { useEffect, useState } from 'react';
import { HealthDashboard } from './health/HealthDashboard';
import { takeFlash } from './lib/flash';
import { PlanPage } from './plan/PlanPage';
import { ProfilePage } from './profile/ProfilePage';
import { HistoryPage } from './track/HistoryPage';
import { TrainingPage } from './track/TrainingPage';

type Route = 'health' | 'profile' | 'plan' | 'training' | 'history';

function resolveRoute(hash: string): Route {
  const path = hash.replace(/^#\/?/, '').toLowerCase();
  if (path.startsWith('profile')) {
    return 'profile';
  }
  if (path.startsWith('plan')) {
    return 'plan';
  }
  if (path.startsWith('history')) {
    return 'history';
  }
  if (path.startsWith('training')) {
    return 'training';
  }
  return 'health';
}

export default function App() {
  const [route, setRoute] = useState<Route>(() =>
    resolveRoute(typeof window === 'undefined' ? '' : window.location.hash),
  );
  const [flash, setFlash] = useState<string | null>(() => takeFlash());

  useEffect(() => {
    const handleHashChange = () => {
      setRoute(resolveRoute(window.location.hash));
      setFlash(takeFlash());
    };
    window.addEventListener('hashchange', handleHashChange);
    return () => window.removeEventListener('hashchange', handleHashChange);
  }, []);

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

        <nav className="tabs" aria-label="主导航">
          <a
            className={`tab${route === 'health' ? ' is-active' : ''}`}
            href="#/health"
            aria-current={route === 'health' ? 'page' : undefined}
          >
            服务状态
          </a>
          <a
            className={`tab${route === 'profile' ? ' is-active' : ''}`}
            href="#/profile"
            aria-current={route === 'profile' ? 'page' : undefined}
          >
            健康画像
          </a>
          <a
            className={`tab${route === 'plan' ? ' is-active' : ''}`}
            href="#/plan"
            aria-current={route === 'plan' ? 'page' : undefined}
          >
            训练计划
          </a>
          <a
            className={`tab${route === 'training' ? ' is-active' : ''}`}
            href="#/training"
            aria-current={route === 'training' ? 'page' : undefined}
          >
            训练执行
          </a>
          <a
            className={`tab${route === 'history' ? ' is-active' : ''}`}
            href="#/history"
            aria-current={route === 'history' ? 'page' : undefined}
          >
            训练历史
          </a>
        </nav>

        <span className="stage-tag">阶段 1 · MVP</span>
      </header>

      <main className="content">
        {flash ? (
          <div className="alert alert--ok" role="status">
            <strong>健康数据已删除</strong>
            <span>{flash}</span>
            <div className="alert__actions">
              <button type="button" className="button button--ghost" onClick={() => setFlash(null)}>
                知道了
              </button>
            </div>
          </div>
        ) : null}
        {route === 'profile' ? <ProfilePage /> : null}
        {route === 'plan' ? <PlanPage /> : null}
        {route === 'training' ? <TrainingPage /> : null}
        {route === 'history' ? <HistoryPage /> : null}
        {route === 'health' ? <HealthDashboard /> : null}
      </main>
    </div>
  );
}
