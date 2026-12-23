import { useId, useState } from 'react';
import { AuthApiError, eraseMyAccount } from '../api/auth';
import { navigateToLogin } from '../auth/navigation';
import { clearSession } from '../auth/token-storage';
import { Modal } from './ui';

/** 二次确认文案：必须与输入完全一致才允许提交（R-USER-002 账号注销） */
export const ACCOUNT_ERASURE_CONFIRM_PHRASE = '注销我的账号';

/** 与服务端 ACCOUNT_ERASURE_SCOPE 对齐的展示文案，只描述范围，不含任何健康字段值 */
const ACCOUNT_ERASURE_SCOPE_LABELS = [
  '账号与登录凭据',
  '健康画像',
  '风险标记',
  '训练计划',
  '训练会话与组记录',
  '安全事件',
];

function describeError(error: unknown): { message: string; detail?: string } {
  if (error instanceof AuthApiError) {
    switch (error.code) {
      case 'UNAUTHENTICATED':
        return {
          message: '身份校验失败（401 UNAUTHENTICATED），账号尚未注销。',
          detail: '请重新登录后再试；本次未删除任何数据。',
        };
      case 'RATE_LIMITED':
        return {
          message: '操作过于频繁（429 RATE_LIMITED），账号尚未注销。',
          detail: '请稍后再试；本次未删除任何数据。',
        };
      case 'TIMEOUT':
        return {
          message: '注销请求超时，账号状态以服务端为准。',
          detail: '可稍后重试：若此前已注销成功，服务端会返回同一幂等回执。',
        };
      case 'NETWORK_ERROR':
        return {
          message: '无法连接账号服务，账号尚未注销。',
          detail: '请检查网络后重试；本次未删除任何数据。',
        };
      case 'INTERNAL_ERROR':
        return {
          message: '服务暂时不可用（500 INTERNAL_ERROR），账号尚未注销。',
          detail: '请稍后重试；本次未删除任何数据。',
        };
      default:
        return {
          message: `注销请求未完成（${error.code}），账号尚未注销，请稍后重试。`,
          detail: error.requestId ? `请求 ID：${error.requestId}` : undefined,
        };
    }
  }
  return { message: '注销请求未完成，账号尚未注销，请稍后重试。' };
}

/**
 * 危险区：注销账号（R-USER-002）。
 *
 * - 需勾选「我已知晓不可恢复」并逐字输入确认文案，双重显式确认后才会发请求；
 * - 成功后清空本地令牌（clearSession 会通知 AuthProvider 同步未登录态）并跳转登录页；
 * - 服务端幂等：重复调用返回 `alreadyErased=true`，端侧同样按成功清理并跳转；
 * - 注销范围包含健康画像、训练计划与训练记录，文案明确告知不可恢复。
 */
export function AccountErasureCard() {
  const checkboxId = useId();
  const [open, setOpen] = useState(false);
  const [phrase, setPhrase] = useState('');
  const [acknowledged, setAcknowledged] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<{ message: string; detail?: string } | null>(null);

  const canSubmit = acknowledged && phrase.trim() === ACCOUNT_ERASURE_CONFIRM_PHRASE && !busy;

  const close = () => {
    if (busy) {
      return;
    }
    setOpen(false);
    setPhrase('');
    setAcknowledged(false);
    setError(null);
  };

  const confirm = async () => {
    if (!canSubmit) {
      return;
    }
    setBusy(true);
    setError(null);
    try {
      // 成功与 alreadyErased=true 都是 200：账号已不存在，继续清理本地登录态即可
      await eraseMyAccount();
      clearSession();
      navigateToLogin();
    } catch (caught) {
      setError(describeError(caught));
    } finally {
      setBusy(false);
    }
  };

  return (
    <section className="card danger-zone" aria-labelledby="account-erasure-title">
      <div className="danger-zone__head">
        <div>
          <h2 id="account-erasure-title">危险区 · 注销账号</h2>
          <p className="muted">
            永久删除当前账号及其健康画像、训练计划与训练记录（含训练会话、组记录与安全事件），
            同时吊销登录凭据。注销不可恢复，完成后会退出登录并回到登录页。
          </p>
        </div>
        <button type="button" className="button button--danger" onClick={() => setOpen(true)}>
          注销账号
        </button>
      </div>

      {open ? (
        <Modal
          title="确认注销账号"
          actions={
            <>
              <button
                type="button"
                className="button button--ghost"
                onClick={close}
                disabled={busy}
              >
                取消
              </button>
              <button
                type="button"
                className="button button--danger"
                disabled={!canSubmit}
                onClick={() => void confirm()}
              >
                {busy ? '正在注销…' : error ? '重试注销' : '确认注销'}
              </button>
            </>
          }
        >
          <p>
            此操作会<strong>永久删除</strong>你的账号与全部健康数据，删除后不可恢复。 注销范围包括：
          </p>
          <ul className="danger-zone__scope">
            {ACCOUNT_ERASURE_SCOPE_LABELS.map((label) => (
              <li key={label}>{label}</li>
            ))}
          </ul>
          <p className="muted">
            注销会同时吊销所有设备的登录凭据；回执只记录删除范围与行数，不包含邮箱、密码或任何健康字段值。
          </p>
          {error ? (
            <div className="alert alert--danger" role="alert">
              <strong>{error.message}</strong>
              {error.detail ? <span>{error.detail}</span> : null}
            </div>
          ) : null}
          <label className="checkbox" htmlFor={checkboxId}>
            <input
              id={checkboxId}
              type="checkbox"
              checked={acknowledged}
              disabled={busy}
              onChange={(event) => setAcknowledged(event.target.checked)}
            />
            <span className="checkbox__body">
              <span>我已知晓：注销后账号、健康画像、训练计划与训练记录将永久删除且不可恢复。</span>
            </span>
          </label>
          <label className="field">
            <span className="field__label">
              请输入「{ACCOUNT_ERASURE_CONFIRM_PHRASE}」以确认
              <span className="field__req">必填</span>
            </span>
            <input
              className="input"
              aria-label="注销确认文案"
              autoComplete="off"
              value={phrase}
              onChange={(event) => setPhrase(event.target.value)}
              disabled={busy}
            />
          </label>
          <p className="muted">
            注销成功后会清空本机登录令牌并跳转登录页；同一邮箱可重新注册，但历史数据无法找回。
          </p>
        </Modal>
      ) : null}
    </section>
  );
}
