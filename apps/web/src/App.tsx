import { useEffect, useState } from 'react';
import { HealthDashboard } from './health/HealthDashboard';
import { takeFlash } from './lib/flash';
import { PlanPage } from './plan/PlanPage';
import { ProfilePage } from './profile/ProfilePage';
import { HistoryPage } from './track/HistoryPage';
import { TrainingPage } from './track/TrainingPage';

type Route = 'health' | 'profile' | 'plan' | 'training' | 'history';

interface NavItem {
  route: Route;
  href: string;
  label: string;
  /** 窄屏（≤560px）使用的短标签，避免 5 个中文标签换行把页头撑高 */
  shortLabel: string;
}

const NAV_ITEMS: NavItem[] = [
  { route: 'health', href: '#/health', label: '服务状态', shortLabel: '状态' },
  { route: 'profile', href: '#/profile', label: '健康画像', shortLabel: '画像' },
  { route: 'plan', href: '#/plan', label: '训练计划', shortLabel: '计划' },
  { route: 'training', href: '#/training', label: '训练执行', shortLabel: '训练' },
  { route: 'history', href: '#/history', label: '训练历史', shortLabel: '历史' },
];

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
        <div className="masthead__top">
          <div className="brand">
            <span className="brand__mark" aria-hidden="true">
              FP
            </span>
            <div>
              {/* 品牌名不作为标题：每页仅保留一个 H1（页面标题），避免多 H1 与层级混乱 */}
              <p className="brand__name">FitPulse</p>
              <p className="brand__tagline">个性化健康画像 · 智能训练计划</p>
            </div>
          </div>
          <span className="stage-tag">阶段 1 · MVP</span>
        </div>

        <nav className="tabs" aria-label="主导航">
          {NAV_ITEMS.map((item) => (
            <a
              key={item.route}
              className={`tab${route === item.route ? ' is-active' : ''}`}
              href={item.href}
              aria-label={item.label}
              aria-current={route === item.route ? 'page' : undefined}
            >
              <span className="tab__text tab__text--full" aria-hidden="true">
                {item.label}
              </span>
              <span className="tab__text tab__text--short" aria-hidden="true">
                {item.shortLabel}
              </span>
            </a>
          ))}
        </nav>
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
