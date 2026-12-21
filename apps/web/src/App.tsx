import { useEffect, useState } from 'react';
import { useAuth } from './auth/AuthProvider';
import { LoginPage } from './auth/LoginPage';
import {
  hashPath,
  isProtectedPath,
  navigateAfterLogin,
  navigateToLogin,
  readRedirectFromHash,
  redirectToLogin,
} from './auth/navigation';
import { HealthDashboard } from './health/HealthDashboard';
import { takeFlash } from './lib/flash';
import { PlanPage } from './plan/PlanPage';
import { ProfilePage } from './profile/ProfilePage';
import { HistoryPage } from './track/HistoryPage';
import { TrainingPage } from './track/TrainingPage';

type Route = 'health' | 'login' | 'profile' | 'plan' | 'training' | 'history';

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
  const path = hashPath(hash);
  if (path === '/login') {
    return 'login';
  }
  if (path.startsWith('/profile')) {
    return 'profile';
  }
  if (path.startsWith('/plan')) {
    return 'plan';
  }
  if (path.startsWith('/history')) {
    return 'history';
  }
  if (path.startsWith('/training')) {
    return 'training';
  }
  return 'health';
}

function routePath(route: Route): string {
  return route === 'health' ? '/health' : `/${route}`;
}

export default function App() {
  const { user, authenticated, logout } = useAuth();
  const [route, setRoute] = useState<Route>(() =>
    resolveRoute(typeof window === 'undefined' ? '' : window.location.hash),
  );
  const [flash, setFlash] = useState<string | null>(() => takeFlash());
  const [loggingOut, setLoggingOut] = useState(false);

  useEffect(() => {
    const handleHashChange = () => {
      setRoute(resolveRoute(window.location.hash));
      setFlash(takeFlash());
    };
    window.addEventListener('hashchange', handleHashChange);
    return () => window.removeEventListener('hashchange', handleHashChange);
  }, []);

  const guarded = isProtectedPath(routePath(route));

  // 未登录访问受保护页面：跳登录并携带站内回跳路径（主动退出时不保留回跳）
  useEffect(() => {
    if (guarded && !authenticated && !loggingOut) {
      redirectToLogin(routePath(route));
    }
  }, [guarded, authenticated, loggingOut, route]);

  // 已登录仍停留在登录页：直接回跳（redirect 仅接受站内白名单路径）
  useEffect(() => {
    if (route !== 'login' || !authenticated) {
      return;
    }
    // 登录成功后 LoginPage 已改写 hash 时不要覆盖其回跳目标
    const hash = window.location.hash;
    if (hashPath(hash) !== '/login') {
      return;
    }
    navigateAfterLogin(readRedirectFromHash(hash));
  }, [route, authenticated]);

  const handleLogout = async () => {
    if (loggingOut) {
      return;
    }
    setLoggingOut(true);
    try {
      await logout();
    } catch {
      // 登出接口失败时本地令牌已在 finally 中清理，不阻塞回到登录页
    } finally {
      navigateToLogin();
      setLoggingOut(false);
    }
  };

  if (guarded && !authenticated) {
    return (
      <div className="page">
        <main className="content" aria-live="polite">
          <section className="card">
            <p className="muted">登录状态已失效，正在跳转到登录页…</p>
          </section>
        </main>
      </div>
    );
  }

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
          <div className="masthead__actions">
            {authenticated ? (
              <div className="account">
                <span className="account__email" title={user?.email ?? '当前账号'}>
                  {user?.email ?? '当前账号'}
                </span>
                <button
                  type="button"
                  className="button button--ghost account__logout"
                  onClick={() => void handleLogout()}
                  disabled={loggingOut}
                >
                  {loggingOut ? '正在退出…' : '退出'}
                </button>
              </div>
            ) : null}
            <span className="stage-tag">阶段 1 · MVP</span>
          </div>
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
        {route === 'login' ? <LoginPage /> : null}
        {route === 'profile' ? <ProfilePage /> : null}
        {route === 'plan' ? <PlanPage /> : null}
        {route === 'training' ? <TrainingPage /> : null}
        {route === 'history' ? <HistoryPage /> : null}
        {route === 'health' ? <HealthDashboard /> : null}
      </main>
    </div>
  );
}
