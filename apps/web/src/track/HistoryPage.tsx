import { useCallback, useEffect, useMemo, useState } from 'react';
import type {
  TrainingHistoryItem,
  TrainingHistoryPage,
  TrainingHistoryStatus,
  TrainingSession,
  TrainingSet,
} from '../api/track';
import { TrackApiError, fetchTrainingHistory, fetchTrainingSession } from '../api/track';
import { formatDateTime, formatDuration } from '../lib/format';
import { loadUserId, persistUserId } from '../lib/identity';
import { IdentityBar } from '../profile/ui';
import {
  PAIN_AREA_LABELS,
  SAFETY_LEVEL_LABELS,
  SESSION_STATUS_LABELS,
  SESSION_TYPE_LABELS,
  SKIP_REASON_LABELS,
  SYMPTOM_LABELS,
  TRACK_DISCLAIMER,
} from './constants';

/** 每页 20 条（PRD HI-01），游标由服务端返回，端侧不使用 offset */
const PAGE_SIZE = 20;

type RangeValue = '4w' | '12w' | 'all';

const RANGE_OPTIONS: Array<{ value: RangeValue; label: string; days: number | null }> = [
  { value: '4w', label: '最近 4 周', days: 28 },
  { value: '12w', label: '最近 12 周', days: 84 },
  { value: 'all', label: '全部时间', days: null },
];

/** 历史列表只允许已结束状态（PRD HI-03） */
const STATUS_OPTIONS: TrainingHistoryStatus[] = ['completed', 'aborted', 'skipped', 'auto_closed'];

const STATUS_TONES: Record<TrainingHistoryStatus, string> = {
  completed: 'ok',
  aborted: 'danger',
  skipped: 'muted',
  auto_closed: 'muted',
};

function rangeToFrom(range: RangeValue, now = Date.now()): string | null {
  const option = RANGE_OPTIONS.find((item) => item.value === range);
  if (!option || option.days === null) {
    return null;
  }
  return new Date(now - option.days * 86_400_000).toISOString();
}

function formatRate(rate: number | null): string {
  if (rate === null) {
    return '—（不按组计）';
  }
  return `${(rate * 100).toFixed(1).replace(/\.0$/, '')}%`;
}

function formatDurationOrDash(seconds: number | null): string {
  return seconds === null ? '—' : formatDuration(seconds);
}

function describeError(error: unknown): { message: string; detail?: string } {
  if (error instanceof TrackApiError) {
    if (error.code === 'UNAUTHENTICATED') {
      return {
        message: '身份校验失败（401 UNAUTHENTICATED）',
        detail: '请确认开发态身份是合法 UUID，且后端以 AUTH_HEADER 模式启动。',
      };
    }
    if (error.code === 'VALIDATION_ERROR') {
      return {
        message: '筛选或分页参数未通过校验（400 VALIDATION_ERROR）',
        detail: error.details.map((item) => `${item.field}：${item.message}`).join('；'),
      };
    }
    return {
      message: error.message || '训练历史服务返回错误',
      detail: error.requestId ? `请求 ID：${error.requestId}` : undefined,
    };
  }
  return { message: '发生未知错误，请稍后重试。' };
}

function setSummary(set: TrainingSet): string {
  const parts: string[] = [];
  if (set.actualReps !== null) {
    parts.push(`${set.actualReps} 次`);
  }
  if (set.actualDurationSec !== null) {
    parts.push(`${set.actualDurationSec} 秒`);
  }
  if (set.actualLoadKg !== null) {
    parts.push(`${set.actualLoadKg} kg`);
  }
  if (set.rpe !== null) {
    parts.push(`RPE ${set.rpe}`);
  }
  return parts.join(' · ');
}

/** 历史详情（PRD 11.2）：只还原事实，不做解释、不提供修改入口 */
function HistoryDetail({ session, onBack }: { session: TrainingSession; onBack: () => void }) {
  const sets = session.sets ?? [];
  const painReported = session.painScore !== null && session.painScore > 0;
  const symptomCodes = session.symptomCodes ?? [];
  const safetyTriggered =
    session.status === 'aborted' ||
    session.effectiveLevel !== null ||
    session.latestSafetyEvent !== null;

  const groups = session.exercises.map((exercise) => ({
    exercise,
    sets: sets.filter((item) => item.exerciseIndex === exercise.exerciseIndex),
  }));

  return (
    <section className="history-detail" aria-label="训练历史详情">
      <div className="history-detail__head">
        <button type="button" className="button button--ghost" onClick={onBack}>
          返回历史列表
        </button>
        <div className="history-detail__badges">
          <span className={`badge badge--${STATUS_TONES[session.status as TrainingHistoryStatus] ?? 'muted'}`}>
            {SESSION_STATUS_LABELS[session.status]}
          </span>
          <span className="badge badge--muted">{SESSION_TYPE_LABELS[session.sessionType]}</span>
          {session.planSuperseded ? (
            <span className="badge badge--muted">旧计划 v{session.planVersion}</span>
          ) : null}
        </div>
      </div>

      <section className="card">
        <h2>{session.sessionTitle}</h2>
        <p className="muted">
          第 {session.weekIndex} 周 · 第 {session.dayOfWeek} 天 · 开始于{' '}
          {formatDateTime(session.startedAt)}
          {session.endedAt ? ` · 结束于 ${formatDateTime(session.endedAt)}` : ''}
        </p>
        <dl className="track-result__grid">
          <div>
            <dt>完成度</dt>
            <dd>{formatRate(session.completionRate)}</dd>
          </div>
          <div>
            <dt>完成组 / 计划组</dt>
            <dd>
              {session.completedSets} / {session.plannedSets}
            </dd>
          </div>
          <div>
            <dt>跳过组</dt>
            <dd>{session.skippedSets}</dd>
          </div>
          <div>
            <dt>训练时长</dt>
            <dd>{formatDurationOrDash(session.durationSec)}</dd>
          </div>
          <div>
            <dt>整体 RPE</dt>
            <dd>{session.sessionRpe ?? '—'}</dd>
          </div>
          <div>
            <dt>安全等级</dt>
            <dd>{session.effectiveLevel ? SAFETY_LEVEL_LABELS[session.effectiveLevel] : '无安全事件'}</dd>
          </div>
        </dl>
      </section>

      <section className="card" aria-labelledby="history-safety-title">
        <h3 id="history-safety-title">安全事件</h3>
        {safetyTriggered ? (
          <>
            {session.status === 'aborted' ? (
              <p className="history-safety__stop">
                本次训练因你上报的不适而终止，已记录的组已保存。
              </p>
            ) : null}
            <dl className="track-result__grid">
              <div>
                <dt>上报疼痛</dt>
                <dd>
                  {painReported
                    ? `${session.painScore} / 10 · ${
                        session.painArea ? PAIN_AREA_LABELS[session.painArea] : '未填写部位'
                      }`
                    : '未上报疼痛'}
                </dd>
              </div>
              <div>
                <dt>上报症状</dt>
                <dd>
                  {symptomCodes.length === 0
                    ? '未上报症状'
                    : symptomCodes
                        .map((code) => SYMPTOM_LABELS[code as keyof typeof SYMPTOM_LABELS] ?? '其他不适')
                        .join('、')}
                </dd>
              </div>
              <div>
                <dt>最近安全事件时间</dt>
                <dd>
                  {session.latestSafetyEvent
                    ? formatDateTime(session.latestSafetyEvent.serverRecordedAt)
                    : '—'}
                </dd>
              </div>
            </dl>
            <p className="muted">
              如不适仍持续或加重，请及时就医。本页只还原你当时上报的事实，
              <strong>不做解释或推断</strong>，也不构成医疗诊断。
            </p>
          </>
        ) : (
          <p className="muted">本次训练未记录安全事件。</p>
        )}
      </section>

      <section className="card" aria-labelledby="history-sets-title">
        <div className="plan-section__head">
          <h3 id="history-sets-title">动作与组记录</h3>
          <span className="muted">只读展示；未记录组按服务端落库结果呈现</span>
        </div>
        {groups.length === 0 ? (
          <p className="muted">本次会话没有动作记录。</p>
        ) : (
          groups.map((group) => (
            <article className="track-exercise" key={group.exercise.exerciseId}>
              <header className="track-exercise__head">
                <div>
                  <h4 className="history-exercise__title">
                    {group.exercise.exerciseIndex + 1}. {group.exercise.name}
                  </h4>
                  <p className="muted">
                    {group.exercise.sets} 组 · 休息 {group.exercise.restSec} 秒 ·
                    已记录 {group.sets.length} 组
                  </p>
                </div>
              </header>
              <ul className="track-sets">
                {group.sets.length === 0 ? (
                  <li className="muted">没有组记录</li>
                ) : (
                  group.sets.map((set) => (
                    <li className="track-set" key={`${set.exerciseId}:${set.setIndex}`}>
                      <span className="track-set__index">第 {set.setIndex} 组</span>
                      <span
                        className={`badge ${set.status === 'completed' ? 'badge--ok' : 'badge--muted'}`}
                      >
                        {set.status === 'completed' ? '已完成' : '已跳过'}
                      </span>
                      {set.status === 'completed' ? (
                        <span className="muted">{setSummary(set) || '未填写实际数据'}</span>
                      ) : (
                        <span className="muted">
                          {set.skipReason ? SKIP_REASON_LABELS[set.skipReason] : '未填写跳过原因'}
                        </span>
                      )}
                      {set.performedExerciseId ? (
                        <span className="muted">· 替换为 {set.performedExerciseId}</span>
                      ) : null}
                    </li>
                  ))
                )}
              </ul>
            </article>
          ))
        )}
      </section>

      <section className="card" aria-labelledby="history-version-title">
        <h3 id="history-version-title">版本信息</h3>
        <dl className="track-result__grid">
          <div>
            <dt>计划 ID</dt>
            <dd>
              <code>{session.planId}</code>
            </dd>
          </div>
          <div>
            <dt>计划版本</dt>
            <dd>v{session.planVersion}</dd>
          </div>
          <div>
            <dt>画像版本</dt>
            <dd>v{session.profileVersion}</dd>
          </div>
          <div>
            <dt>规则集版本</dt>
            <dd>{session.rulesetVersion}</dd>
          </div>
          <div>
            <dt>会话 ID</dt>
            <dd>
              <code>{session.id}</code>
            </dd>
          </div>
        </dl>
        {session.planSuperseded ? (
          <p className="muted">该记录属于已被重新生成替代的旧计划，不参与当前周统计。</p>
        ) : null}
      </section>

      <p className="disclaimer" role="note">
        {session.disclaimer || TRACK_DISCLAIMER}
      </p>
    </section>
  );
}

/**
 * 训练历史页（R-TRACK-001 F-10）。
 *
 * - 列表：GET /training-sessions/history，keyset 游标分页（倒序 startedAt DESC, id DESC）；
 * - 详情：复用 GET /training-sessions/{id}，只读展示组记录、安全事件与免责声明；
 * - 列表接口只返回摘要，不含疼痛/症状明细；筛选 from/status 由服务端解释。
 */
export function HistoryPage() {
  const [userId, setUserId] = useState(() => loadUserId());
  const [range, setRange] = useState<RangeValue>('4w');
  const [status, setStatus] = useState<TrainingHistoryStatus | ''>('');
  const [items, setItems] = useState<TrainingHistoryItem[]>([]);
  const [page, setPage] = useState<TrainingHistoryPage | null>(null);
  const [state, setState] = useState<'loading' | 'ready' | 'empty' | 'error'>('loading');
  const [error, setError] = useState<{ message: string; detail?: string } | null>(null);
  const [moreError, setMoreError] = useState<string | null>(null);
  const [loadingMore, setLoadingMore] = useState(false);
  const [reloadToken, setReloadToken] = useState(0);
  const [detailId, setDetailId] = useState<string | null>(null);
  const [detail, setDetail] = useState<TrainingSession | null>(null);
  const [detailState, setDetailState] = useState<'loading' | 'ready' | 'error'>('loading');
  const [detailError, setDetailError] = useState<{ message: string; detail?: string } | null>(null);

  const from = useMemo(() => rangeToFrom(range), [range]);

  useEffect(() => {
    let active = true;
    const run = async () => {
      setState('loading');
      setError(null);
      setMoreError(null);
      setItems([]);
      setPage(null);
      try {
        const result = await fetchTrainingHistory(
          {
            limit: PAGE_SIZE,
            from: from ?? undefined,
            status: status || undefined,
          },
          userId,
        );
        if (!active) {
          return;
        }
        setPage(result);
        setItems(result.items);
        setState(result.items.length === 0 ? 'empty' : 'ready');
      } catch (caught) {
        if (!active) {
          return;
        }
        setState('error');
        setError(describeError(caught));
      }
    };
    void run();
    return () => {
      active = false;
    };
  }, [from, reloadToken, status, userId]);

  const loadDetail = useCallback(
    async (id: string) => {
      setDetailState('loading');
      setDetailError(null);
      setDetail(null);
      try {
        const session = await fetchTrainingSession(id, userId);
        setDetail(session);
        setDetailState('ready');
      } catch (caught) {
        setDetailState('error');
        setDetailError(describeError(caught));
      }
    },
    [userId],
  );

  useEffect(() => {
    if (detailId) {
      void loadDetail(detailId);
    }
  }, [detailId, loadDetail]);

  const loadMore = async () => {
    if (!page?.nextCursor || loadingMore) {
      return;
    }
    setLoadingMore(true);
    setMoreError(null);
    try {
      const next = await fetchTrainingHistory(
        {
          cursor: page.nextCursor,
          limit: PAGE_SIZE,
          from: from ?? undefined,
          status: status || undefined,
        },
        userId,
      );
      setItems((current) => {
        const seen = new Set(current.map((item) => item.id));
        return [...current, ...next.items.filter((item) => !seen.has(item.id))];
      });
      setPage(next);
    } catch (caught) {
      setMoreError(describeError(caught).message);
    } finally {
      setLoadingMore(false);
    }
  };

  const applyIdentity = (nextUserId: string) => {
    persistUserId(nextUserId);
    setUserId(nextUserId);
    setDetailId(null);
  };

  const openDetail = (id: string) => {
    setDetailId(id);
  };

  if (detailId) {
    return (
      <div className="history-page">
        <header className="profile-head">
          <div>
            <h1>训练历史 · 详情</h1>
            <p className="muted">
              R-TRACK-001 F-10 · 只读记录，不支持修改；数据以服务端会话快照为准。
            </p>
          </div>
          <span className="stage-tag">阶段 1 · MVP</span>
        </header>

        <IdentityBar userId={userId} onApply={applyIdentity} />

        {detailState === 'loading' ? (
          <section className="card" aria-live="polite">
            <p className="muted">正在读取会话详情…</p>
          </section>
        ) : null}

        {detailState === 'error' ? (
          <section className="card">
            <h2>无法加载会话详情</h2>
            <p className="muted">{detailError?.message}</p>
            {detailError?.detail ? <p className="muted">{detailError.detail}</p> : null}
            <div className="track-terminal__actions">
              <button type="button" className="button button--primary" onClick={() => void loadDetail(detailId)}>
                重试
              </button>
              <button type="button" className="button button--ghost" onClick={() => setDetailId(null)}>
                返回历史列表
              </button>
            </div>
          </section>
        ) : null}

        {detailState === 'ready' && detail ? (
          <HistoryDetail session={detail} onBack={() => setDetailId(null)} />
        ) : null}
      </div>
    );
  }

  return (
    <div className="history-page">
      <header className="profile-head">
        <div>
          <h1>训练历史</h1>
          <p className="muted">
            R-TRACK-001 F-10 · 仅展示已结束会话，按开始时间倒序；列表为摘要，点击查看只读详情。
          </p>
        </div>
        <span className="stage-tag">阶段 1 · MVP</span>
      </header>

      <IdentityBar userId={userId} onApply={applyIdentity} />

      <section className="card history-filters" aria-label="历史筛选">
        <label className="field">
          <span className="field__label">时间范围</span>
          <select
            className="input"
            aria-label="历史时间范围"
            value={range}
            onChange={(event) => setRange(event.target.value as RangeValue)}
          >
            {RANGE_OPTIONS.map((option) => (
              <option key={option.value} value={option.value}>
                {option.label}
              </option>
            ))}
          </select>
        </label>
        <label className="field">
          <span className="field__label">状态</span>
          <select
            className="input"
            aria-label="历史状态筛选"
            value={status}
            onChange={(event) => setStatus(event.target.value as TrainingHistoryStatus | '')}
          >
            <option value="">全部已结束状态</option>
            {STATUS_OPTIONS.map((option) => (
              <option key={option} value={option}>
                {SESSION_STATUS_LABELS[option]}
              </option>
            ))}
          </select>
        </label>
        <button
          type="button"
          className="button button--ghost"
          onClick={() => setReloadToken((current) => current + 1)}
        >
          刷新
        </button>
      </section>

      {state === 'loading' ? (
        <section className="card" aria-live="polite">
          <p className="muted">正在读取训练历史…</p>
        </section>
      ) : null}

      {state === 'error' ? (
        <section className="card">
          <h2>无法加载训练历史</h2>
          <p className="muted">{error?.message}</p>
          {error?.detail ? <p className="muted">{error.detail}</p> : null}
          <button
            type="button"
            className="button button--primary"
            onClick={() => setReloadToken((current) => current + 1)}
          >
            重试
          </button>
        </section>
      ) : null}

      {state === 'empty' ? (
        <section className="card">
          <h2>还没有训练历史</h2>
          <p className="muted">
            完成一次训练并结束打卡后，这里会按时间倒序展示记录。当前筛选条件下没有已结束的会话。
          </p>
          <div className="track-terminal__actions">
            <a className="button button--primary" href="#/plan">
              去训练
            </a>
            <button
              type="button"
              className="button button--ghost"
              onClick={() => setReloadToken((current) => current + 1)}
            >
              重新加载
            </button>
          </div>
        </section>
      ) : null}

      {state === 'ready' ? (
        <>
          <section className="card" aria-label="训练历史列表">
            <div className="history-list__head">
              <h2>已结束会话</h2>
              <span className="muted">
                已加载 {items.length} 条{page?.hasMore ? ' · 还有更多' : ' · 已到底'}
              </span>
            </div>
            <ul className="history-list">
              {items.map((item) => (
                <li key={item.id}>
                  <button
                    type="button"
                    className="history-item"
                    aria-label={`查看「${item.sessionTitle}」详情`}
                    onClick={() => openDetail(item.id)}
                  >
                    <div className="history-item__main">
                      <span className="history-item__date">{formatDateTime(item.startedAt)}</span>
                      <strong className="history-item__title">{item.sessionTitle}</strong>
                      <span className="muted">
                        第 {item.weekIndex} 周 · 第 {item.dayOfWeek} 天 ·{' '}
                        {SESSION_TYPE_LABELS[item.sessionType]} · 计划 v{item.planVersion}
                        {item.planSuperseded ? '（旧计划）' : ''}
                      </span>
                    </div>
                    <div className="history-item__meta">
                      <span className={`badge badge--${STATUS_TONES[item.status]}`}>
                        {SESSION_STATUS_LABELS[item.status]}
                      </span>
                      {item.planSuperseded ? (
                        <span className="badge badge--muted">旧计划 v{item.planVersion}</span>
                      ) : null}
                      <span>完成度 {formatRate(item.completionRate)}</span>
                      <span>时长 {formatDurationOrDash(item.durationSec)}</span>
                      <span>RPE {item.sessionRpe ?? '—'}</span>
                      {item.hasSafetyEvent ? (
                        <span className="badge badge--warn">
                          安全事件
                          {item.effectiveLevel ? ` · ${SAFETY_LEVEL_LABELS[item.effectiveLevel]}` : ''}
                        </span>
                      ) : (
                        <span className="badge badge--muted">无安全事件</span>
                      )}
                    </div>
                  </button>
                </li>
              ))}
            </ul>

            {moreError ? (
              <div className="alert alert--warn" role="alert">
                <strong>加载更多失败</strong>
                <span>{moreError}</span>
              </div>
            ) : null}

            {page?.hasMore ? (
              <div className="history-list__more">
                <button
                  type="button"
                  className="button button--primary"
                  disabled={loadingMore}
                  onClick={() => void loadMore()}
                >
                  {loadingMore ? '正在加载…' : moreError ? '重试加载更多' : '加载更多'}
                </button>
              </div>
            ) : null}
          </section>

          <p className="disclaimer" role="note">
            {page?.disclaimer || TRACK_DISCLAIMER}
          </p>
        </>
      ) : null}
    </div>
  );
}
