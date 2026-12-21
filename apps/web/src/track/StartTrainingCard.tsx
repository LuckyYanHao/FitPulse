import { useId, useMemo, useState } from 'react';
import type { GeneratedPlan } from '../api/plan';
import type { StartBlockReason } from '../api/plan';
import { startTrainingSession, TrackApiError } from '../api/track';
import type { TrainingSession } from '../api/track';
import {
  createIdempotencyKey,
  type TrackErrorDetail,
  type TrackErrorCode,
} from '../api/track';
import { WEEKDAY_LABELS } from '../plan/constants';
import { TRACK_DISCLAIMER } from './constants';
import { resolvePlanDay, shanghaiLocalDate } from './plan-session';
import { persistStoredSessionId } from './session-storage';

const BLOCK_REASON_COPY: Record<StartBlockReason, string> = {
  MEDICAL_CLEARANCE_REQUIRED: '当前画像需要先取得医疗许可，暂不能开始训练。',
  PROFILE_CHANGED: '健康画像已更新，请重新生成计划后再开始。',
  RULESET_CHANGED: '安全规则已更新，请重新生成计划后再开始。',
};

function blockReasonText(reason: string): string {
  return BLOCK_REASON_COPY[reason as StartBlockReason] ?? `当前计划存在执行限制（${reason}）。`;
}

function detailOf(
  error: TrackApiError,
  field: string,
): TrackErrorDetail | undefined {
  return error.details.find((detail) => detail.field === field);
}

function requestIdSuffix(error: TrackApiError): string {
  return error.requestId ? `（请求 ID：${error.requestId}）` : '';
}

interface Banner {
  tone: 'ok' | 'info' | 'warn' | 'danger';
  message: string;
  detail?: string;
}

interface AckState {
  eventId: string;
  eventAt: string | null;
}

interface CooldownState {
  retryAfterSec: number;
  eventId: string | null;
  eventAt: string | null;
  /** 技术信息只在「技术详情」折叠区展示，不进入面向用户的提示 */
  code: string;
  requestId: string | null;
  window: '0_24h' | '24_72h' | null;
}

export interface StartTrainingCardProps {
  plan: GeneratedPlan;
  userId: string;
  /** 便于测试注入固定时间；默认当前时间 */
  now?: Date;
  onStarted?: (session: TrainingSession) => void;
}

/**
 * 计划页「开始训练」入口（R-TRACK-001 F-01/F-17/F-20）。
 *
 * 门禁顺序：
 * 1. 服务端 `startAllowed` 为 false → 按钮禁用并逐条展示 `startBlockReasons`，无绕过入口；
 * 2. 0–24h 冷却 → 服务端返回 SESSION_SAFETY_COOLDOWN，按钮禁用并展示剩余时间；
 * 3. 24–72h 冷却 → 服务端返回 SAFETY_ACK_REQUIRED，展示默认不勾选的确认项，
 *    重试必须携带 `safetyStopAcknowledged=true` 与 `acknowledgedSafetyEventId`。
 */
export function StartTrainingCard({ plan, userId, now, onStarted }: StartTrainingCardProps) {
  const at = useMemo(() => now ?? new Date(), [now]);
  const resolved = useMemo(() => resolvePlanDay(plan, at), [plan, at]);
  const [selectedDay, setSelectedDay] = useState<number | null>(resolved.session?.dayOfWeek ?? null);
  const [busy, setBusy] = useState(false);
  const [banner, setBanner] = useState<Banner | null>(null);
  const [ack, setAck] = useState<AckState | null>(null);
  const [ackChecked, setAckChecked] = useState(false);
  const [cooldown, setCooldown] = useState<CooldownState | null>(null);
  const [blockedReasons, setBlockedReasons] = useState<string[]>([]);
  const [inProgressSessionId, setInProgressSessionId] = useState<string | null>(null);
  const ackId = useId();

  const session =
    resolved.weekSessions.find((item) => item.dayOfWeek === selectedDay) ??
    resolved.session ??
    null;
  const planBlocked = plan.startAllowed === false;
  const blocked = planBlocked || blockedReasons.length > 0;
  const isRecovery = session?.sessionType === 'active_recovery';
  const cooldownBlocks = cooldown !== null && !isRecovery;
  /** 徽标只反映真实可开始状态：安全冷却或未确认时不得显示「可开始」 */
  const startable = !blocked && !cooldownBlocks && !(ack !== null && !ackChecked);
  const mainSets =
    session?.blocks
      .find((block) => block.type === 'main')
      ?.exercises?.reduce((total, exercise) => total + exercise.sets, 0) ?? 0;

  const start = async () => {
    if (!session || busy || blocked) {
      return;
    }
    setBusy(true);
    setBanner(null);
    setInProgressSessionId(null);
    try {
      const created = await startTrainingSession(
        {
          planId: plan.id,
          weekIndex: resolved.weekIndex,
          dayOfWeek: session.dayOfWeek,
          client: 'web',
          localDate: shanghaiLocalDate(at),
          ...(ack
            ? {
                safetyStopAcknowledged: true,
                acknowledgedSafetyEventId: ack.eventId,
              }
            : {}),
        },
        userId,
        createIdempotencyKey('start'),
      );
      setAck(null);
      setAckChecked(false);
      setCooldown(null);
      persistStoredSessionId(created.id);
      if (onStarted) {
        onStarted(created);
      } else if (typeof window !== 'undefined') {
        window.location.hash = '#/training';
      }
    } catch (error) {
      handleStartError(error);
    } finally {
      setBusy(false);
    }
  };

  const handleStartError = (error: unknown) => {
    if (!(error instanceof TrackApiError)) {
      setBanner({ tone: 'danger', message: '开始训练失败，请稍后重试。' });
      return;
    }
    const code: TrackErrorCode = error.code;
    switch (code) {
      case 'START_BLOCKED': {
        const reasons = error.details
          .filter((detail) => detail.field === 'startBlockReasons' && detail.reason)
          .map((detail) => detail.reason as string);
        setBlockedReasons(reasons.length > 0 ? reasons : ['MEDICAL_CLEARANCE_REQUIRED']);
        setBanner(null);
        return;
      }
      case 'SESSION_SAFETY_COOLDOWN': {
        const cooldownDetail =
          detailOf(error, 'retryAfterSec') ?? detailOf(error, 'sessionSafetyCooldown');
        const retryAfterSec = cooldownDetail?.retryAfterSec ?? 0;
        setCooldown({
          retryAfterSec,
          eventId: cooldownDetail?.safetyEventId ?? null,
          eventAt: cooldownDetail?.eventAt ?? null,
          code: error.code,
          requestId: error.requestId,
          window: cooldownDetail?.window ?? null,
        });
        // 冷却只需一条面向用户的提示；错误码与请求 ID 折叠到「技术详情」
        setBanner(null);
        return;
      }
      case 'SAFETY_ACK_REQUIRED': {
        const detail = detailOf(error, 'safetyStopAcknowledged');
        if (detail?.safetyEventId) {
          setAck({ eventId: detail.safetyEventId, eventAt: detail.eventAt ?? null });
          setAckChecked(false);
          setBanner({
            tone: 'warn',
            message: '最近一次训练因不适终止，需要先确认（400 SAFETY_ACK_REQUIRED）',
            detail: `请阅读下方说明并主动勾选确认；未确认不会创建训练会话。${requestIdSuffix(error)}`,
          });
        } else {
          setBanner({
            tone: 'warn',
            message: '安全确认信息缺失，请刷新计划后重试。',
            detail: requestIdSuffix(error),
          });
        }
        return;
      }
      case 'SAFETY_EVENT_CHANGED': {
        const detail = detailOf(error, 'acknowledgedSafetyEventId');
        setAck(null);
        setAckChecked(false);
        setBanner({
          tone: 'warn',
          message: '安全事件已更新，请重新确认（409 SAFETY_EVENT_CHANGED）',
          detail: `你确认的事件已不是最近一次 L3 事件${detail?.latestSafetyEventId ? `（最新事件：${detail.latestSafetyEventId}）` : ''}。请重新开始并在确认项出现后再次勾选。${requestIdSuffix(error)}`,
        });
        return;
      }
      case 'RECOVERY_PLAN_UNAVAILABLE': {
        setBanner({
          tone: 'warn',
          message: '今日仅建议休息（409 RECOVERY_PLAN_UNAVAILABLE）',
          detail: `计划中没有符合恢复训练安全要求的动作；系统不会回退到原训练。${requestIdSuffix(error)}`,
        });
        return;
      }
      case 'SESSION_IN_PROGRESS': {
        const detail = detailOf(error, 'sessionId');
        setInProgressSessionId(detail?.sessionId ?? null);
        setBanner({
          tone: 'info',
          message: '已有进行中的训练会话（409 SESSION_IN_PROGRESS）',
          detail: '同一用户同时只允许一场训练；请继续该会话或先在训练页结束它。',
        });
        return;
      }
      case 'UNAUTHENTICATED':
        setBanner({
          tone: 'danger',
          message: '身份校验失败（401 UNAUTHENTICATED）',
          detail: `请刷新页面重试；如仍无法访问，请联系支持。${requestIdSuffix(error)}`,
        });
        return;
      case 'RECORDING_UNAVAILABLE':
        setBanner({
          tone: 'danger',
          message: '训练记录服务暂不可用（503 RECORDING_UNAVAILABLE）',
          detail: `服务端 fail-closed，不会创建未校验的会话；请稍后重试。${requestIdSuffix(error)}`,
        });
        return;
      default:
        setBanner({
          tone: 'danger',
          message: error.message || '开始训练失败',
          detail: requestIdSuffix(error) || undefined,
        });
    }
  };

  return (
    <section className="start-card" aria-labelledby="start-card-title">
      <div className="start-card__head">
        <div>
          <h2 id="start-card-title">开始训练</h2>
          <p className="muted">
            第 {resolved.weekIndex} 周 ·{' '}
            {session ? `${WEEKDAY_LABELS[session.dayOfWeek] ?? `第 ${session.dayOfWeek} 天`} · ${session.title}` : '本周暂无可执行训练日'}
            {session ? ` · ${session.durationMinutes} 分钟 · ${mainSets} 组` : ''}
          </p>
        </div>
        <span className={`badge ${startable ? 'badge--ok' : 'badge--warn'}`}>
          {startable ? '可开始' : '不可开始'}
        </span>
      </div>

      {resolved.weekSessions.length > 1 ? (
        <label className="start-card__select">
          <span className="field__label">选择本周训练日</span>
          <select
            className="input"
            aria-label="选择本周训练日"
            value={session?.dayOfWeek ?? ''}
            onChange={(event) => setSelectedDay(Number(event.target.value))}
            disabled={busy}
          >
            {resolved.weekSessions.map((item) => (
              <option key={item.dayOfWeek} value={item.dayOfWeek}>
                {WEEKDAY_LABELS[item.dayOfWeek] ?? `第 ${item.dayOfWeek} 天`} · {item.title}
              </option>
            ))}
          </select>
        </label>
      ) : null}

      {planBlocked ? (
        <div className="alert alert--warn" role="status">
          <strong>当前计划不允许开始训练</strong>
          <span>
            {(plan.startBlockReasons ?? []).length > 0
              ? (plan.startBlockReasons ?? []).map(blockReasonText).join(' ')
              : '服务端执行准入未通过，请先更新画像或重新生成计划。'}
          </span>
        </div>
      ) : null}

      {blockedReasons.length > 0 ? (
        <div className="alert alert--danger" role="alert">
          <strong>开始训练被服务端拦截（409 START_BLOCKED）</strong>
          <span>{blockedReasons.map(blockReasonText).join(' ')}</span>
        </div>
      ) : null}

      {cooldownBlocks ? (
        <div className="alert alert--info" role="status">
          <strong>安全冷却中，暂不能开始常规训练</strong>
          <span>
            你最近一次训练因不适被终止，请先休息
            {cooldown.retryAfterSec > 0
              ? `，剩余约 ${Math.max(1, Math.ceil(cooldown.retryAfterSec / 60))} 分钟`
              : ''}
            。冷却期内只能开始服务端裁剪后的主动恢复课程。
          </span>
          <details className="alert__tech">
            <summary>技术详情</summary>
            <span>
              错误码 409 {cooldown.code}
              {cooldown.window ? ` · 冷却窗口 ${cooldown.window.replace('_', '–')}` : ''}
              {cooldown.eventAt
                ? ` · 事件时间 ${new Date(cooldown.eventAt).toLocaleString('zh-CN')}`
                : ''}
              {cooldown.eventId ? ` · 事件 ID ${cooldown.eventId}` : ''}
              {cooldown.requestId ? ` · 请求 ID：${cooldown.requestId}` : ''}
            </span>
          </details>
        </div>
      ) : null}

      {ack ? (
        <div className="start-card__ack" role="group" aria-label="24–72 小时安全确认">
          <p>{'你最近一次训练因不适终止。建议优先休息；如仍要训练，请只做低强度活动，并在不适时立即停止。如症状未缓解，请先咨询医生。'}</p>
          <label className="checkbox" htmlFor={ackId}>
            <input
              id={ackId}
              type="checkbox"
              checked={ackChecked}
              onChange={(event) => setAckChecked(event.target.checked)}
            />
            <span className="checkbox__body">
              <span>我已了解风险，确认开始低强度训练（默认不勾选）</span>
            </span>
          </label>
        </div>
      ) : null}

      {banner ? (
        <div
          className={`alert alert--${banner.tone}`}
          role={banner.tone === 'danger' ? 'alert' : 'status'}
        >
          <strong>{banner.message}</strong>
          {banner.detail ? <span>{banner.detail}</span> : null}
          {inProgressSessionId ? (
            <div className="alert__actions">
              <a className="button button--ghost" href="#/training">
                继续该会话
              </a>
            </div>
          ) : null}
        </div>
      ) : null}

      <div className="start-card__actions">
        <button
          type="button"
          className="button button--primary"
          onClick={() => void start()}
          disabled={
            busy || !session || blocked || cooldownBlocks || (ack !== null && !ackChecked)
          }
        >
          {busy
            ? '正在创建训练会话…'
            : ack
              ? '确认并开始低强度训练'
              : isRecovery
                ? '开始主动恢复'
                : '开始训练'}
        </button>
        <span className="muted">
          训练记录不可离线开始；服务端会重新校验执行准入与安全冷却。
        </span>
      </div>

      <p className="disclaimer" role="note">
        {TRACK_DISCLAIMER}
      </p>
    </section>
  );
}
