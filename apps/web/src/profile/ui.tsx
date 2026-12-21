import { useEffect, useId, useState } from 'react';
import type { ReactNode } from 'react';
import type { RiskFlag } from '../api/profile';
import { generateUserId, isDevIdentityEnabled, isValidUserId } from '../lib/identity';
import { DISCLAIMER_TEXT, RISK_SEVERITY_LABELS, SENSITIVE_CONSENT_POINTS } from './constants';

/** 通用弹层：不响应点击遮罩关闭，避免高危告知被误关 */
export function Modal({
  title,
  children,
  actions,
}: {
  title: string;
  children: ReactNode;
  actions: ReactNode;
}) {
  const titleId = useId();
  return (
    <div className="modal-backdrop">
      <div className="modal" role="dialog" aria-modal="true" aria-labelledby={titleId}>
        <h2 className="modal__title" id={titleId}>
          {title}
        </h2>
        <div className="modal__body">{children}</div>
        <div className="modal__actions">{actions}</div>
      </div>
    </div>
  );
}

/** 健康数据单独同意告知（PRD 13.1：不与主协议捆绑，需独立确认） */
export function ConsentDetailDialog({
  onAgree,
  onClose,
}: {
  onAgree: () => void;
  onClose: () => void;
}) {
  return (
    <Modal
      title="健康数据单独同意"
      actions={
        <>
          <button type="button" className="button button--ghost" onClick={onClose}>
            暂不同意
          </button>
          <button type="button" className="button button--primary" onClick={onAgree}>
            我已阅读并同意
          </button>
        </>
      }
    >
      <p className="muted">
        健康数据属于敏感个人信息。我们遵循最小必要原则，仅在你主动填写时采集，并采取加密存储、
        访问审计与展示掩码等措施。你可以拒绝或随时撤回，拒绝不影响浏览基础内容，但无法保存健康信息。
      </p>
      <dl className="consent-points">
        {SENSITIVE_CONSENT_POINTS.map((point) => (
          <div key={point.title}>
            <dt>{point.title}</dt>
            <dd>{point.detail}</dd>
          </div>
        ))}
      </dl>
      <p className="disclaimer" role="note">
        {DISCLAIMER_TEXT}
      </p>
    </Modal>
  );
}

/** 高危风险告知：独立弹窗 + 主动确认，确认后才能关闭（PRD 9.2 / AC-03） */
export function RiskNoticeDialog({
  flags,
  onAcknowledge,
}: {
  flags: RiskFlag[];
  onAcknowledge: () => void;
}) {
  const [confirmed, setConfirmed] = useState(false);
  if (flags.length === 0) {
    return null;
  }
  return (
    <Modal
      title="风险告知（高危）"
      actions={
        <button
          type="button"
          className="button button--danger"
          disabled={!confirmed}
          onClick={onAcknowledge}
        >
          我已知悉并继续
        </button>
      }
    >
      <p>
        系统根据你填写的健康信息识别到以下需要关注的情况。这些标记只用于安全提示，
        <strong>不构成医疗诊断</strong>，也不能自行关闭。
      </p>
      <ul className="risk-list">
        {flags.map((flag) => (
          <li key={flag.code} className={`risk risk--${flag.severity}`}>
            <span className={`risk__badge risk__badge--${flag.severity}`}>
              {RISK_SEVERITY_LABELS[flag.severity]}
            </span>
            <span>{flag.message}</span>
          </li>
        ))}
      </ul>
      <p className="muted">
        在专业人士评估许可前，系统不会为你生成中高强度训练计划；你仍可保存画像并查看低强度内容。
        如需修改健康信息，请重新提交并再次确认风险。
      </p>
      <label className="checkbox" htmlFor="risk-ack">
        <input
          id="risk-ack"
          type="checkbox"
          checked={confirmed}
          onChange={(event) => setConfirmed(event.target.checked)}
        />
        <span className="checkbox__body">
          <span>我已知悉上述风险，并理解需要先咨询专业医生或取得医疗许可。</span>
        </span>
      </label>
      <p className="disclaimer" role="note">
        {DISCLAIMER_TEXT}
      </p>
    </Modal>
  );
}

export function Disclaimer({ text = DISCLAIMER_TEXT }: { text?: string }) {
  return (
    <p className="disclaimer" role="note">
      <strong>免责声明：</strong>
      {text}
    </p>
  );
}

/**
 * 开发态身份输入（过渡方案）：仅本地联调时用 `X-User-Id` 切换身份。
 *
 * - 仅 `DEV` 且显式设置 `VITE_ENABLE_DEV_IDENTITY=true` 时渲染；
 * - 默认折叠，只在需要切换身份时展开；
 * - 真实登录态下由 `Authorization: Bearer` 识别用户，本组件仅本地联调使用。
 */
export function IdentityBar({
  userId,
  onApply,
}: {
  userId: string;
  onApply: (nextUserId: string) => void;
}) {
  const [draft, setDraft] = useState(userId);
  const [error, setError] = useState('');

  useEffect(() => {
    setDraft(userId);
  }, [userId]);

  if (!isDevIdentityEnabled()) {
    return null;
  }

  const apply = () => {
    const next = draft.trim().toLowerCase();
    if (!isValidUserId(next)) {
      setError('请输入合法的 UUID（8-4-4-4-12 十六进制）');
      return;
    }
    setError('');
    onApply(next);
  };

  const regenerate = () => {
    const next = generateUserId();
    setDraft(next);
    setError('');
    onApply(next);
  };

  return (
    <details className="identity" aria-label="开发态身份">
      <summary className="identity__summary">
        <strong>开发态身份</strong>
        <span className="muted">仅开发环境可见 · 当前 {userId.slice(0, 8)}…</span>
      </summary>
      <div className="identity__body">
        <p className="muted">
          真实登录态使用 <code>Authorization: Bearer</code>；此处仅在开发环境切换
          <code>X-User-Id</code> 以便本地联调。
        </p>
        <div className="identity__row">
          <input
            className="input"
            aria-label="开发态用户 ID"
            value={draft}
            spellCheck={false}
            onChange={(event) => setDraft(event.target.value)}
          />
          <button type="button" className="button button--ghost" onClick={apply}>
            应用
          </button>
          <button type="button" className="button button--ghost" onClick={regenerate}>
            生成新身份
          </button>
        </div>
        {error ? (
          <p className="field__error" role="alert">
            {error}
          </p>
        ) : null}
      </div>
    </details>
  );
}
