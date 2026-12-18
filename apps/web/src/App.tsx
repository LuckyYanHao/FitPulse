import { useEffect, useState } from 'react';
import { HealthDashboard } from './health/HealthDashboard';
import { PlanPage } from './plan/PlanPage';
import { ProfilePage } from './profile/ProfilePage';

type Route = 'health' | 'profile' | 'plan';

function resolveRoute(hash: string): Route {
  const path = hash.replace(/^#\/?/, '').toLowerCase();
  if (path.startsWith('profile')) {
    return 'profile';
  }
  if (path.startsWith('plan')) {
    return 'plan';
  }
  return 'health';
}

export default function App() {
  const [route, setRoute] = useState<Route>(() =>
    resolveRoute(typeof window === 'undefined' ? '' : window.location.hash),
  );

  useEffect(() => {
    const handleHashChange = () => setRoute(resolveRoute(window.location.hash));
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
        </nav>

        <span className="stage-tag">阶段 1 · MVP</span>
      </header>

      <main className="content">
        {route === 'profile' ? <ProfilePage /> : null}
        {route === 'plan' ? <PlanPage /> : null}
        {route === 'health' ? <HealthDashboard /> : null}
      </main>
    </div>
  );
}
