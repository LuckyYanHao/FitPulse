import { useState } from 'react';
import type { ProfileErasureReceipt } from '../api/profile';
import { ProfileApiError, eraseMyProfile } from '../api/profile';
import { formatDateTime } from '../lib/format';
import { Modal } from './ui';

/** 二次确认文案：必须与输入完全一致才允许提交（PRD SC-06 二次确认） */
export const ERASURE_CONFIRM_PHRASE = '删除我的健康数据';

const ERASURE_SCOPE_LABELS: Record<string, string> = {
  profile: '健康画像',
  profile_risk_flags: '风险标记',
  profile_access_log: '画像访问审计',
  plans: '训练计划',
  workout_sessions: '训练会话',
  workout_set_logs: '组记录',
  workout_safety_events: '安全事件',
};

function describeError(error: unknown): { message: string; detail?: string } {
  if (error instanceof ProfileApiError) {
    if (error.code === 'UNAUTHENTICATED') {
      return {
        message: '身份校验失败（401 UNAUTHENTICATED），未删除任何数据。',
        detail: '请确认开发态身份是合法 UUID 后重试。',
      };
    }
    return {
      message: `删除请求未完成（${error.code}），数据尚未删除，请稍后重试。`,
      detail: error.requestId ? `请求 ID：${error.requestId}` : undefined,
    };
  }
  return { message: '删除请求未完成，数据尚未删除，请稍后重试。' };
}

function receiptCounts(receipt: ProfileErasureReceipt): string {
  const { deleted } = receipt;
  return [
    `画像 ${deleted.profiles} 条`,
    `计划 ${deleted.plans} 条`,
    `训练会话 ${deleted.workoutSessions} 条`,
    `组记录 ${deleted.workoutSetLogs} 条`,
    `安全事件 ${deleted.workoutSafetyEvents} 条`,
  ].join(' · ');
}

/**
 * 危险区：撤回授权并删除健康数据（R-PROFILE-001 F-11）。
 *
 * - 二次确认要求逐字输入确认文案，避免误触；
 * - 成功后由调用方清理本地画像/训练状态并回首页；
 * - 重复删除按服务端回执展示「此前已删除」，不重复删除也不报错。
 */
export function DataDeletionCard({
  userId,
  onErased,
}: {
  userId: string;
  onErased: (receipt: ProfileErasureReceipt) => void;
}) {
  const [open, setOpen] = useState(false);
  const [phrase, setPhrase] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<{ message: string; detail?: string } | null>(null);
  const [receipt, setReceipt] = useState<ProfileErasureReceipt | null>(null);

  const close = () => {
    if (busy) {
      return;
    }
    setOpen(false);
    setPhrase('');
    setError(null);
  };

  const confirm = async () => {
    if (phrase.trim() !== ERASURE_CONFIRM_PHRASE || busy) {
      return;
    }
    setBusy(true);
    setError(null);
    try {
      const result = await eraseMyProfile(userId);
      setReceipt(result);
      setOpen(false);
      setPhrase('');
      if (result.erased) {
        onErased(result);
      }
    } catch (caught) {
      setError(describeError(caught));
    } finally {
      setBusy(false);
    }
  };

  return (
    <section className="card danger-zone" aria-labelledby="danger-zone-title">
      <div className="danger-zone__head">
        <div>
          <h2 id="danger-zone-title">危险区 · 删除我的健康数据</h2>
          <p className="muted">
            撤回授权并物理删除当前身份的健康画像，同时级联删除风险标记、访问审计、训练计划、
            训练会话、组记录与安全事件。删除不可撤销，需要重新建档才能再次生成计划。
          </p>
        </div>
        <button type="button" className="button button--danger" onClick={() => setOpen(true)}>
          删除我的健康数据
        </button>
      </div>

      {receipt ? (
        <div
          className={`alert ${receipt.alreadyErased ? 'alert--info' : 'alert--ok'}`}
          role="status"
        >
          <strong>
            {receipt.alreadyErased
              ? '此前已删除：本次未再次删除任何数据（幂等回放）'
              : '健康数据已删除'}
          </strong>
          <span>
            回执 ID：{receipt.receiptId ?? '—'} · 完成时间：{formatDateTime(receipt.completedAt)}
          </span>
          <span>删除范围：{receiptCounts(receipt)}</span>
        </div>
      ) : null}

      {open ? (
        <Modal
          title="确认删除我的健康数据"
          actions={
            <>
              <button type="button" className="button button--ghost" onClick={close} disabled={busy}>
                取消
              </button>
              <button
                type="button"
                className="button button--danger"
                disabled={busy || phrase.trim() !== ERASURE_CONFIRM_PHRASE}
                onClick={() => void confirm()}
              >
                {busy ? '正在删除…' : error ? '重试删除' : '确认删除'}
              </button>
            </>
          }
        >
          <p>
            此操作会<strong>物理删除</strong>你的健康画像及其级联数据，删除后不可恢复。
            删除范围包括：
          </p>
          <ul className="danger-zone__scope">
            {Object.values(ERASURE_SCOPE_LABELS).map((label) => (
              <li key={label}>{label}</li>
            ))}
          </ul>
          <p className="muted">
            删除回执只记录删除范围与行数，不包含任何健康字段值；重复删除会返回同一份回执。
          </p>
          {error ? (
            <div className="alert alert--danger" role="alert">
              <strong>{error.message}</strong>
              {error.detail ? <span>{error.detail}</span> : null}
            </div>
          ) : null}
          <label className="field">
            <span className="field__label">
              请输入「{ERASURE_CONFIRM_PHRASE}」以确认<span className="field__req">必填</span>
            </span>
            <input
              className="input"
              aria-label="删除确认文案"
              autoComplete="off"
              value={phrase}
              onChange={(event) => setPhrase(event.target.value)}
              disabled={busy}
            />
          </label>
          <p className="muted">
            删除成功后会清理本地身份与画像状态并返回首页；如需再次使用，请重新建档。
          </p>
        </Modal>
      ) : null}
    </section>
  );
}
