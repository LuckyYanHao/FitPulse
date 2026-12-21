import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useState,
  type ReactNode,
} from 'react';
import {
  AuthApiError,
  login as loginRequest,
  logout as logoutRequest,
  register as registerRequest,
} from '../api/auth';
import { resetAuthRedirectGuard } from './navigation';
import {
  clearSession,
  getRefreshToken,
  getStoredUser,
  hasSession,
  saveSession,
  subscribeSession,
  type AuthUser,
} from './token-storage';

interface AuthContextValue {
  user: AuthUser | null;
  authenticated: boolean;
  login: (email: string, password: string) => Promise<AuthUser>;
  register: (email: string, password: string) => Promise<AuthUser>;
  logout: () => Promise<void>;
}

interface SessionState {
  user: AuthUser | null;
  active: boolean;
}

const AuthContext = createContext<AuthContextValue | null>(null);

function readSessionState(): SessionState {
  return { user: getStoredUser(), active: hasSession() };
}

/**
 * 登录态 Provider（R-USER-001）。
 * - 登录/注册成功落 localStorage 并通知订阅者；
 * - 请求层刷新失败清理令牌后，这里同步回到未登录态；
 * - 退出先调 `/auth/logout` 吊销 refresh token，无论成败都清理本地令牌。
 */
export function AuthProvider({ children }: { children: ReactNode }) {
  const [session, setSession] = useState<SessionState>(readSessionState);

  useEffect(() => {
    return subscribeSession(() => setSession(readSessionState()));
  }, []);

  const login = useCallback(async (email: string, password: string) => {
    const result = await loginRequest(email, password);
    if (!saveSession(result)) {
      clearSession();
      throw new AuthApiError('UNKNOWN_ERROR', '无法保存登录状态，请检查浏览器存储权限');
    }
    setSession(readSessionState());
    resetAuthRedirectGuard();
    return result.user;
  }, []);

  const register = useCallback(async (email: string, password: string) => {
    const result = await registerRequest(email, password);
    if (!saveSession(result)) {
      clearSession();
      throw new AuthApiError('UNKNOWN_ERROR', '无法保存登录状态，请检查浏览器存储权限');
    }
    setSession(readSessionState());
    resetAuthRedirectGuard();
    return result.user;
  }, []);

  const logout = useCallback(async () => {
    const refreshToken = getRefreshToken();
    try {
      if (refreshToken) {
        await logoutRequest(refreshToken);
      }
    } finally {
      clearSession();
      setSession(readSessionState());
      resetAuthRedirectGuard();
    }
  }, []);

  const value = useMemo<AuthContextValue>(
    () => ({
      user: session.user,
      authenticated: session.active,
      login,
      register,
      logout,
    }),
    [session, login, register, logout],
  );

  return <AuthContext.Provider value={value}>{children}</AuthContext.Provider>;
}

export function useAuth(): AuthContextValue {
  const context = useContext(AuthContext);
  if (!context) {
    throw new Error('useAuth 必须在 AuthProvider 内使用');
  }
  return context;
}
