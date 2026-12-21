import { useState, type FormEvent } from 'react';
import { AuthApiError } from '../api/auth';
import { useAuth } from './AuthProvider';
import { navigateAfterLogin, readRedirectFromHash } from './navigation';

type Mode = 'login' | 'register';

interface FieldErrors {
  email?: string;
  password?: string;
  confirmPassword?: string;
}

/** 服务端 details[].field → 页面字段（兼容 `body.email` 与 `email`） */
function mapFieldPath(field: string): keyof FieldErrors | null {
  const normalized = field.replace(/^body\./, '');
  switch (normalized) {
    case 'email':
      return 'email';
    case 'password':
      return 'password';
    default:
      return null;
  }
}

function readRedirect(): string | null {
  return typeof window === 'undefined' ? null : readRedirectFromHash(window.location.hash);
}

/**
 * 登录 / 注册页（R-USER-001）。
 *
 * - 邮箱 + 密码登录；注册额外要求确认密码（仅端侧校验，服务端只接收邮箱与密码）；
 * - 错误优先按 `details[].field` 定位到输入框，401 / 409 / 429 分别给出明确提示；
 * - 成功后回跳守卫记录的站内路径，默认落到服务状态页。
 */
export function LoginPage() {
  const { login, register } = useAuth();
  const [mode, setMode] = useState<Mode>('login');
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [confirmPassword, setConfirmPassword] = useState('');
  const [fieldErrors, setFieldErrors] = useState<FieldErrors>({});
  const [formError, setFormError] = useState('');
  const [submitting, setSubmitting] = useState(false);
  const [redirect] = useState<string | null>(readRedirect);

  const switchMode = (next: Mode) => {
    if (next === mode) {
      return;
    }
    setMode(next);
    setPassword('');
    setConfirmPassword('');
    setFieldErrors({});
    setFormError('');
  };

  const clearFieldError = (field: keyof FieldErrors) => {
    setFieldErrors((current) => ({ ...current, [field]: undefined }));
    setFormError('');
  };

  const applyAuthError = (error: unknown) => {
    if (!(error instanceof AuthApiError)) {
      setFormError('发生未知错误，请稍后重试');
      return;
    }

    if (error.status === 400 || error.code === 'VALIDATION_ERROR') {
      const mapped: FieldErrors = {};
      const others: string[] = [];
      for (const detail of error.details) {
        const field = mapFieldPath(detail.field);
        if (field) {
          mapped[field] = mapped[field] ?? detail.message;
        } else {
          others.push(`${detail.field}：${detail.message}`);
        }
      }
      if (mapped.email || mapped.password) {
        setFieldErrors(mapped);
        setFormError(others.join('；'));
        return;
      }
      setFormError(others.join('；') || error.message || '请检查填写内容');
      return;
    }

    if (error.status === 401) {
      setFormError(error.message || '邮箱或密码不正确');
      return;
    }

    if (error.status === 409 || error.code === 'EMAIL_ALREADY_REGISTERED') {
      setFieldErrors({ email: error.message || '该邮箱已注册，请直接登录或使用其他邮箱' });
      setFormError('');
      return;
    }

    if (error.status === 429 || error.code === 'RATE_LIMITED') {
      const retryAfterSec = error.details.find(
        (detail) => typeof detail.retryAfterSec === 'number',
      )?.retryAfterSec;
      const waitText =
        typeof retryAfterSec === 'number' ? `（约 ${retryAfterSec} 秒后可重试）` : '';
      setFormError(`${error.message || '尝试过于频繁，请稍后再试'}${waitText}`);
      return;
    }

    setFormError(error.message || '服务暂时不可用，请稍后重试');
  };

  const handleSubmit = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (submitting) {
      return;
    }

    const trimmedEmail = email.trim();
    const nextErrors: FieldErrors = {};
    if (!trimmedEmail) {
      nextErrors.email = '请输入邮箱';
    }
    if (!password) {
      nextErrors.password = '请输入密码';
    }
    if (mode === 'register') {
      if (!confirmPassword) {
        nextErrors.confirmPassword = '请再次输入密码';
      } else if (confirmPassword !== password) {
        nextErrors.confirmPassword = '两次输入的密码不一致';
      }
    }
    if (Object.keys(nextErrors).length > 0) {
      setFieldErrors(nextErrors);
      setFormError('');
      return;
    }

    setSubmitting(true);
    setFieldErrors({});
    setFormError('');
    try {
      if (mode === 'register') {
        await register(trimmedEmail, password);
      } else {
        await login(trimmedEmail, password);
      }
      navigateAfterLogin(redirect);
    } catch (error) {
      applyAuthError(error);
    } finally {
      setSubmitting(false);
    }
  };

  const isRegister = mode === 'register';

  return (
    <div className="auth-shell">
      <section className="auth-card" aria-labelledby="auth-title">
        <p className="auth-eyebrow">FitPulse 账号</p>
        <h1 id="auth-title">{isRegister ? '创建账号' : '登录账号'}</h1>
        <p className="muted">
          登录后可跨端同步健康画像、训练计划与训练记录。本机只保存登录令牌，不保存密码与健康数据。
        </p>

        <div className="auth-tabs" role="tablist" aria-label="登录或注册">
          <button
            type="button"
            role="tab"
            aria-selected={!isRegister}
            className={`auth-tab${isRegister ? '' : ' is-active'}`}
            onClick={() => switchMode('login')}
          >
            登录
          </button>
          <button
            type="button"
            role="tab"
            aria-selected={isRegister}
            className={`auth-tab${isRegister ? ' is-active' : ''}`}
            onClick={() => switchMode('register')}
          >
            注册
          </button>
        </div>

        <form className="auth-form" onSubmit={(event) => void handleSubmit(event)} noValidate>
          <div className="field">
            <label className="field__label" htmlFor="auth-email">
              邮箱
            </label>
            <input
              id="auth-email"
              className={`input${fieldErrors.email ? ' input--invalid' : ''}`}
              type="email"
              name="email"
              autoComplete="email"
              inputMode="email"
              maxLength={254}
              placeholder="you@example.com"
              value={email}
              aria-invalid={fieldErrors.email ? true : undefined}
              aria-describedby={fieldErrors.email ? 'auth-email-error' : undefined}
              onChange={(event) => {
                setEmail(event.target.value);
                clearFieldError('email');
              }}
            />
            {fieldErrors.email ? (
              <p className="field__error" id="auth-email-error" role="alert">
                {fieldErrors.email}
              </p>
            ) : null}
          </div>

          <div className="field">
            <label className="field__label" htmlFor="auth-password">
              密码
            </label>
            <input
              id="auth-password"
              className={`input${fieldErrors.password ? ' input--invalid' : ''}`}
              type="password"
              name="password"
              autoComplete={isRegister ? 'new-password' : 'current-password'}
              maxLength={128}
              placeholder="请输入密码"
              value={password}
              aria-invalid={fieldErrors.password ? true : undefined}
              aria-describedby={
                fieldErrors.password
                  ? 'auth-password-error'
                  : isRegister
                    ? 'auth-password-hint'
                    : undefined
              }
              onChange={(event) => {
                setPassword(event.target.value);
                clearFieldError('password');
              }}
            />
            {fieldErrors.password ? (
              <p className="field__error" id="auth-password-error" role="alert">
                {fieldErrors.password}
              </p>
            ) : null}
            {isRegister ? (
              <p className="field__hint" id="auth-password-hint">
                密码规则以服务端校验为准：10–128 位，需同时包含字母与数字。
              </p>
            ) : null}
          </div>

          {isRegister ? (
            <div className="field">
              <label className="field__label" htmlFor="auth-confirm-password">
                确认密码
              </label>
              <input
                id="auth-confirm-password"
                className={`input${fieldErrors.confirmPassword ? ' input--invalid' : ''}`}
                type="password"
                name="confirmPassword"
                autoComplete="new-password"
                maxLength={128}
                placeholder="请再次输入密码"
                value={confirmPassword}
                aria-invalid={fieldErrors.confirmPassword ? true : undefined}
                aria-describedby={
                  fieldErrors.confirmPassword ? 'auth-confirm-password-error' : undefined
                }
                onChange={(event) => {
                  setConfirmPassword(event.target.value);
                  clearFieldError('confirmPassword');
                }}
              />
              {fieldErrors.confirmPassword ? (
                <p className="field__error" id="auth-confirm-password-error" role="alert">
                  {fieldErrors.confirmPassword}
                </p>
              ) : null}
            </div>
          ) : null}

          {formError ? (
            <p className="auth-error" role="alert">
              {formError}
            </p>
          ) : null}

          <button
            type="submit"
            className="button button--primary auth-submit"
            disabled={submitting}
          >
            {submitting
              ? isRegister
                ? '正在注册…'
                : '正在登录…'
              : isRegister
                ? '注册并登录'
                : '登录'}
          </button>

          <p className="muted auth-footnote">
            {isRegister ? '已有账号？切换到「登录」' : '首次使用？切换到「注册」创建账号'}
          </p>
        </form>
      </section>
    </div>
  );
}
