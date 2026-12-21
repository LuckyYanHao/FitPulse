import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { fetchWeeklyStats } from '../api/track';
import type {
  FeedbackRequest,
  FeedbackResult,
  FinishRequest,
  FinishResult,
  PainArea,
  SafetyLevel,
  SessionExercise,
  SkipReason,
  TrainingSession,
  TrainingSet,
  WeeklyStats,
} from '../api/track';
import {
  finishTrainingSession,
  fetchCurrentTrainingSession,
  fetchTrainingSession,
  recordTrainingSet,
  submitTrainingFeedback,
  TrackApiError,
  createIdempotencyKey,
} from '../api/track';
import { loadUserId, persistUserId } from '../lib/identity';
import { formatDateTime } from '../lib/format';
import { IdentityBar } from '../profile/ui';
import {
  L3_COPY,
  PAIN_AREA_LABELS,
  RPE_LABELS,
  SAFETY_LEVEL_LABELS,
  SESSION_STATUS_LABELS,
  SESSION_TYPE_LABELS,
  SKIP_REASON_LABELS,
  SYMPTOM_LABELS,
  TRACK_DISCLAIMER,
} from './constants';
import { clearStoredSessionId, loadStoredSessionId, persistStoredSessionId } from './session-storage';
import { evaluateSafety, maxSafetyLevel } from './safety';
import type { SafetyPopulation } from './safety';

type PageStatus = 'loading' | 'empty' | 'active' | 'terminal' | 'error';

interface Banner {
  tone: 'ok' | 'info' | 'warn' | 'danger';
  message: string;
  detail?: string;
}

interface RestState {
  exerciseId: string;
  exerciseName: string;
  setIndex: number;
  restSec: number;
  endsAt: number;
  extendedSec: number;
}

interface SafetyStopState {
  level: SafetyLevel;
  messageCode: string | null;
  message: string;
  pendingSync: boolean;
}

interface Level2State {
  messageCode: string | null;
  message: string;
  confirmContinue: boolean;
}

function formatPercent(rate: number | null): string {
  if (rate === null) {
    return '—（不按组计）';
  }
  return `${(rate * 100).toFixed(1).replace(/\.0$/, '')}%`;
}

function formatDuration(seconds: number | null): string {
  if (seconds === null || !Number.isFinite(seconds)) {
    return '—';
  }
  const minutes = Math.floor(seconds / 60);
  const rest = Math.round(seconds % 60);
  return minutes > 0 ? `${minutes} 分 ${rest} 秒` : `${rest} 秒`;
}

function setKey(exerciseId: string, setIndex: number): string {
  return `${exerciseId}:${setIndex}`;
}

function detailOf(error: TrackApiError, field: string) {
  return error.details.find((detail) => detail.field === field);
}

function requestIdSuffix(error: TrackApiError): string {
  return error.requestId ? `（请求 ID：${error.requestId}）` : '';
}

/** 组间休息：只按目标结束时间戳计算，setInterval 仅用于重绘（PRD TM-02/03） */
function RestTimer({
  rest,
  onSkip,
  onExtend,
}: {
  rest: RestState;
  onSkip: () => void;
  onExtend: () => void;
}) {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    setNow(Date.now());
    const timer = setInterval(() => setNow(Date.now()), 500);
    return () => clearInterval(timer);
  }, [rest.endsAt]);
  const remaining = Math.max(0, Math.ceil((rest.endsAt - now) / 1000));
  const done = remaining <= 0;

  return (
    <section className={`rest-timer${done ? ' is-done' : ''}`} aria-live="polite">
      <div className="rest-timer__body">
        <span className="rest-timer__label">
          {done ? '休息结束，请确认开始下一组' : '组间休息'}
        </span>
        <strong className="rest-timer__value">
          {done ? '休息结束' : `${String(Math.floor(remaining / 60)).padStart(2, '0')}:${String(remaining % 60).padStart(2, '0')}`}
        </strong>
        <span className="muted">
          {rest.exerciseName} 第 {rest.setIndex} 组后 · 计划休息 {rest.restSec} 秒
          {rest.extendedSec > 0 ? ` · 已加时 ${rest.extendedSec} 秒` : ''}
        </span>
      </div>
      <div className="rest-timer__actions">
        <button type="button" className="button button--ghost" onClick={onSkip}>
          跳过休息
        </button>
        <button
          type="button"
          className="button button--ghost"
          onClick={onExtend}
          disabled={rest.extendedSec >= 60}
        >
          +15 秒
        </button>
      </div>
    </section>
  );
}

function ExerciseCard({
  exercise,
  sets,
  active,
  replacement,
  skipReasons,
  savingKey,
  onReplacementChange,
  onSkipReasonChange,
  onRecord,
}: {
  exercise: SessionExercise;
  sets: TrainingSet[];
  active: boolean;
  replacement: string;
  skipReasons: Record<string, SkipReason>;
  savingKey: string | null;
  onReplacementChange: (exerciseId: string, value: string) => void;
  onSkipReasonChange: (key: string, value: SkipReason) => void;
  onRecord: (
    exercise: SessionExercise,
    setIndex: number,
    status: 'completed' | 'skipped',
    performedExerciseId?: string,
    skipReason?: SkipReason,
  ) => void;
}) {
  const setMap = useMemo(
    () =>
      new Map(
        sets
          .filter((item) => item.exerciseId === exercise.exerciseId)
          .map((item) => [item.setIndex, item]),
      ),
    [exercise.exerciseId, sets],
  );
  const prescription = exercise.reps
    ? `${exercise.reps.min}–${exercise.reps.max} 次`
    : exercise.durationSec !== null
      ? `${exercise.durationSec} 秒`
      : '按体感完成';
  const replacementName =
    exercise.alternatives.find((item) => item.exerciseId === replacement)?.name ?? null;

  return (
    <article className="track-exercise" aria-label={exercise.name}>
      <header className="track-exercise__head">
        <div>
          <h3>
            {exercise.exerciseIndex + 1}. {exercise.name}
          </h3>
          <p className="muted">
            {exercise.sets} 组 · {prescription} · 休息 {exercise.restSec} 秒
            {replacementName ? ` · 本次替换为 ${replacementName}` : ''}
          </p>
        </div>
        <span className="badge badge--muted">
          {setMap.size}/{exercise.sets} 组已记录
        </span>
      </header>

      {active && exercise.alternatives.length > 0 ? (
        <label className="track-exercise__replace">
          <span className="field__label">替换动作（仅可选计划内的替代动作）</span>
          <select
            className="input"
            aria-label={`${exercise.name} 替换动作`}
            value={replacement}
            onChange={(event) => onReplacementChange(exercise.exerciseId, event.target.value)}
          >
            <option value={exercise.exerciseId}>按原动作执行</option>
            {exercise.alternatives.map((alternative) => (
              <option key={alternative.exerciseId} value={alternative.exerciseId}>
                {alternative.name}
              </option>
            ))}
          </select>
        </label>
      ) : null}

      <ul className="track-sets">
        {Array.from({ length: exercise.sets }, (_, index) => index + 1).map((setIndex) => {
          const recorded = setMap.get(setIndex);
          const key = setKey(exercise.exerciseId, setIndex);
          const saving = savingKey === key;
          const reason = skipReasons[key] ?? 'other';
          return (
            <li className="track-set" key={key}>
              <span className="track-set__index">第 {setIndex} 组</span>
              {recorded ? (
                <div className="track-set__recorded">
                  <span
                    className={`badge ${recorded.status === 'completed' ? 'badge--ok' : 'badge--muted'}`}
                  >
                    {recorded.status === 'completed' ? '已完成' : '已跳过'}
                  </span>
                  {recorded.status === 'completed' ? (
                    <span className="muted">
                      {recorded.actualReps !== null ? `${recorded.actualReps} 次` : ''}
                      {recorded.actualDurationSec !== null
                        ? ` ${recorded.actualDurationSec} 秒`
                        : ''}
                      {recorded.actualLoadKg !== null ? ` · ${recorded.actualLoadKg} kg` : ''}
                      {recorded.rpe !== null ? ` · RPE ${recorded.rpe}` : ''}
                    </span>
                  ) : (
                    <span className="muted">
                      {recorded.skipReason
                        ? SKIP_REASON_LABELS[recorded.skipReason]
                        : '未填写原因'}
                    </span>
                  )}
                  {recorded.performedExerciseId ? (
                    <span className="muted">· 替换动作 {recorded.performedExerciseId}</span>
                  ) : null}
                </div>
              ) : active ? (
                <div className="track-set__actions">
                  <button
                    type="button"
                    className="button button--primary button--small track-set__complete"
                    disabled={saving}
                    onClick={() =>
                      onRecord(
                        exercise,
                        setIndex,
                        'completed',
                        replacement === exercise.exerciseId ? undefined : replacement,
                      )
                    }
                  >
                    {saving ? '保存中…' : '完成本组'}
                  </button>
                  {/* 跳过与跳过原因同一区域、与「完成本组」拉开间距，降低误触 */}
                  <div className="track-set__skip">
                    <label className="track-set__skip-reason">
                      <span>跳过原因</span>
                      <select
                        className="input select--mini"
                        aria-label={`第 ${setIndex} 组跳过原因`}
                        value={reason}
                        onChange={(event) =>
                          onSkipReasonChange(key, event.target.value as SkipReason)
                        }
                        disabled={saving}
                      >
                        {Object.entries(SKIP_REASON_LABELS).map(([value, label]) => (
                          <option key={value} value={value}>
                            {label}
                          </option>
                        ))}
                      </select>
                    </label>
                    <button
                      type="button"
                      className="button button--ghost button--small"
                      disabled={saving}
                      onClick={() => onRecord(exercise, setIndex, 'skipped', undefined, reason)}
                    >
                      跳过本组
                    </button>
                  </div>
                </div>
              ) : (
                <span className="muted">训练未进行</span>
              )}
            </li>
          );
        })}
      </ul>
    </article>
  );
}

function WeeklyStatsCard({ stats }: { stats: WeeklyStats | null }) {
  if (!stats) {
    return (
      <section className="track-weekly" aria-label="周统计">
        <h3>周统计</h3>
        <p className="muted">正在读取周统计…</p>
      </section>
    );
  }
  const current = stats.weeks.find((week) => week.isCurrent) ?? null;
  return (
    <section className="track-weekly" aria-label="周统计">
      <div className="track-weekly__head">
        <h3>周统计</h3>
        <span className="badge badge--muted">
          连续活跃 {stats.streak.currentWeeks} 周 · 最长 {stats.streak.longestWeeks} 周
        </span>
      </div>
      {current ? (
        <dl className="track-weekly__grid">
          <div>
            <dt>本周计划</dt>
            <dd>{current.plannedSessions} 次</dd>
          </div>
          <div>
            <dt>完成训练</dt>
            <dd>{current.completedSessions} 次</dd>
          </div>
          <div>
            <dt>有效完成次数</dt>
            <dd>{current.validCompletedSessions} 次</dd>
          </div>
          <div>
            <dt>本周完成率</dt>
            <dd>{formatPercent(current.completionRate)}</dd>
          </div>
          <div>
            <dt>完成组数</dt>
            <dd>{current.totalCompletedSets} 组</dd>
          </div>
          <div>
            <dt>平均 RPE</dt>
            <dd>{current.averageRpe ?? '—'}</dd>
          </div>
        </dl>
      ) : (
        <p className="muted">当前自然周暂无统计。</p>
      )}
      <p className="muted track-weekly__basis">
        本表按自然周统计：本周完成率 = 本周「有效完成」次数 ÷ 本周计划次数；单场完成度不计入该比率的分子。
      </p>
      <p className="muted">{stats.disclaimer}</p>
    </section>
  );
}

function FinishPanel({
  session,
  busy,
  onSubmit,
}: {
  session: TrainingSession;
  busy: boolean;
  onSubmit: (payload: { sessionRpe: number; painScore: number; painArea?: PainArea; symptomCodes: string[] }) => void;
}) {
  const [sessionRpe, setSessionRpe] = useState<number | null>(null);
  const [painScore, setPainScore] = useState(0);
  const [painArea, setPainArea] = useState<PainArea>('knee');
  const [symptoms, setSymptoms] = useState<string[]>([]);

  const toggleSymptom = (code: string) => {
    setSymptoms((current) =>
      current.includes(code) ? current.filter((item) => item !== code) : [...current, code],
    );
  };

  return (
    <section className="track-finish" aria-labelledby="track-finish-title">
      <div className="track-finish__head">
        <h3 id="track-finish-title">结束打卡</h3>
        <span className="muted">
          计划 {session.plannedSets} 组 · 已记录 {session.completedSets + session.skippedSets} 组；
          未记录组将按跳过落库
        </span>
      </div>

      <div className="track-finish__grid">
        <label className="field">
          <span className="field__label">
            本次整体 RPE<span className="field__req">必填</span>
          </span>
          <select
            className="input"
            aria-label="本次整体 RPE"
            value={sessionRpe ?? ''}
            onChange={(event) =>
              setSessionRpe(event.target.value === '' ? null : Number(event.target.value))
            }
          >
            <option value="">请选择 1–10</option>
            {Array.from({ length: 10 }, (_, index) => index + 1).map((value) => (
              <option key={value} value={value}>
                {value} · {RPE_LABELS[value]}
              </option>
            ))}
          </select>
        </label>

        <label className="field">
          <span className="field__label">疼痛评分（0 = 无痛）</span>
          <select
            className="input"
            aria-label="疼痛评分"
            value={painScore}
            onChange={(event) => setPainScore(Number(event.target.value))}
          >
            {Array.from({ length: 11 }, (_, value) => (
              <option key={value} value={value}>
                {value}
              </option>
            ))}
          </select>
        </label>

        <label className="field">
          <span className="field__label">疼痛部位（有疼痛时）</span>
          <select
            className="input"
            aria-label="疼痛部位"
            value={painArea}
            onChange={(event) => setPainArea(event.target.value as PainArea)}
          >
            {Object.entries(PAIN_AREA_LABELS).map(([value, label]) => (
              <option key={value} value={value}>
                {label}
              </option>
            ))}
          </select>
        </label>
      </div>

      <fieldset className="track-symptoms">
        <legend>是否有异常症状（可多选；无则不选）</legend>
        <div className="check-grid">
          {Object.entries(SYMPTOM_LABELS).map(([code, label]) => (
            <label className="checkbox" key={code}>
              <input
                type="checkbox"
                checked={symptoms.includes(code)}
                onChange={() => toggleSymptom(code)}
              />
              <span className="checkbox__body">
                <span>{label}</span>
              </span>
            </label>
          ))}
        </div>
      </fieldset>

      <div className="track-finish__actions">
        <button
          type="button"
          className="button button--primary"
          disabled={busy || sessionRpe === null}
          onClick={() =>
            sessionRpe !== null &&
            onSubmit({ sessionRpe, painScore, painArea, symptomCodes: symptoms })
          }
        >
          {busy ? '正在保存打卡…' : '结束并打卡'}
        </button>
        <span className="muted">
          打卡前服务端会先复核疼痛/症状；命中红旗不会记为完成。
        </span>
      </div>
      <p className="disclaimer" role="note">
        {TRACK_DISCLAIMER}系统不对你的健康状况作出判断。
      </p>
    </section>
  );
}

/** 终止层内可聚焦元素；Tab 在首尾之间循环，焦点不允许逃到被 inert 的底层页面 */
const FOCUSABLE_SELECTOR = [
  'a[href]',
  'button:not([disabled])',
  'input:not([disabled]):not([type="hidden"])',
  'select:not([disabled])',
  'textarea:not([disabled])',
  '[tabindex]:not([tabindex="-1"])',
].join(',');

/**
 * L3 终止层焦点陷阱（R-TRACK-005）：
 * - 挂载即把焦点移入层内，Tab / Shift+Tab 在层内循环；
 * - 锁定 body 滚动；
 * - 只在卸载（关闭/离开）时恢复焦点与滚动，层存在期间底层始终不可操作。
 */
function useSafetyStopFocusTrap() {
  const layerRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    const layer = layerRef.current;
    if (!layer) {
      return;
    }
    const previouslyFocused =
      document.activeElement instanceof HTMLElement ? document.activeElement : null;
    const bodyOverflow = document.body.style.overflow;
    document.body.style.overflow = 'hidden';
    layer.focus({ preventScroll: true });

    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key !== 'Tab') {
        return;
      }
      const focusables = Array.from(
        layer.querySelectorAll<HTMLElement>(FOCUSABLE_SELECTOR),
      ).filter((element) => !element.hasAttribute('disabled'));
      if (focusables.length === 0) {
        event.preventDefault();
        layer.focus({ preventScroll: true });
        return;
      }
      const first = focusables[0] as HTMLElement;
      const last = focusables[focusables.length - 1] as HTMLElement;
      const active = document.activeElement;
      if (!layer.contains(active)) {
        event.preventDefault();
        first.focus();
        return;
      }
      if (event.shiftKey && (active === first || active === layer)) {
        event.preventDefault();
        last.focus();
        return;
      }
      if (!event.shiftKey && active === last) {
        event.preventDefault();
        first.focus();
      }
    };

    document.addEventListener('keydown', handleKeyDown, true);
    return () => {
      document.removeEventListener('keydown', handleKeyDown, true);
      document.body.style.overflow = bodyOverflow;
      if (previouslyFocused && document.contains(previouslyFocused)) {
        previouslyFocused.focus({ preventScroll: true });
      }
    };
  }, []);

  return layerRef;
}

function SafetyStopOverlay({
  stop,
  onRefresh,
}: {
  stop: SafetyStopState;
  onRefresh: () => void;
}) {
  const layerRef = useSafetyStopFocusTrap();

  return (
    <div
      ref={layerRef}
      className="safety-stop"
      role="alertdialog"
      aria-modal="true"
      aria-labelledby="safety-stop-title"
      aria-describedby="safety-stop-copy"
      tabIndex={-1}
    >
      <div className="safety-stop__panel">
        <span className="badge badge--danger">L3 · 强制终止</span>
        <h2 id="safety-stop-title">已为你停止本次训练</h2>
        <p className="safety-stop__copy" id="safety-stop-copy">
          {stop.message ||
            L3_COPY.SAFETY_STOP_UNKNOWN_SYMPTOM}
        </p>
        <p className="muted">
          已记录的组不会丢失；本次会话已按安全原因终止，不提供继续训练入口。
          {stop.pendingSync ? ' 不适记录暂未同步成功，联网后会按安全停止标记补传。' : ''}
        </p>
        <p className="disclaimer" role="note">
          {TRACK_DISCLAIMER}
        </p>
        <div className="safety-stop__actions">
          <button type="button" className="button button--ghost" onClick={onRefresh}>
            刷新会话状态
          </button>
          <a className="button button--primary" href="#/plan">
            返回计划
          </a>
        </div>
      </div>
    </div>
  );
}

function TerminalResult({ session }: { session: TrainingSession }) {
  const aborted = session.status === 'aborted';
  return (
    <section className={`terminal${aborted ? ' terminal--danger' : ''}`}>
      <span className={`badge ${aborted ? 'badge--danger' : 'badge--ok'}`}>
        {SESSION_STATUS_LABELS[session.status]}
      </span>
      <h2>{aborted ? '本次训练已因不适终止' : '本次训练已结束'}</h2>
      <p className="muted">
        第 {session.weekIndex} 周 · 第 {session.dayOfWeek} 天 · {session.sessionTitle} ·{' '}
        {SESSION_TYPE_LABELS[session.sessionType]}
      </p>
      <dl className="track-result__grid">
        <div>
          <dt>本次完成度</dt>
          <dd>{formatPercent(session.completionRate)}</dd>
          <span className="track-result__basis">
            只统计这一场：完成 {session.completedSets} / 计划 {session.plannedSets} 组
          </span>
        </div>
        <div>
          <dt>跳过组</dt>
          <dd>{session.skippedSets}</dd>
        </div>
        <div>
          <dt>训练时长</dt>
          <dd>{formatDuration(session.durationSec)}</dd>
        </div>
        <div>
          <dt>整体 RPE</dt>
          <dd>{session.sessionRpe ?? '—'}</dd>
        </div>
        <div>
          <dt>安全等级</dt>
          <dd>{session.effectiveLevel ? SAFETY_LEVEL_LABELS[session.effectiveLevel] : '无'}</dd>
        </div>
      </dl>
      <p className="disclaimer" role="note">
        {TRACK_DISCLAIMER}
      </p>
      <div className="track-terminal__actions">
        <a className="button button--ghost" href="#/plan">
          返回计划
        </a>
      </div>
    </section>
  );
}

function FinishResultCard({ result }: { result: FinishResult }) {
  return (
    <section className="track-result" aria-labelledby="track-result-title">
      <h2 id="track-result-title">本次训练已完成并打卡</h2>
      {result.safetyNotice ? (
        <div className="alert alert--warn" role="status">
          <strong>本次打卡已记录不适（{result.effectiveLevel ?? 'L2'}）</strong>
          <span>{result.safetyNotice}</span>
        </div>
      ) : null}
      <dl className="track-result__grid">
        <div>
          <dt>本次完成度</dt>
          <dd>{formatPercent(result.completionRate)}</dd>
          <span className="track-result__basis">
            只统计这一场：完成 {result.completedSets} / 计划 {result.plannedSets} 组
          </span>
        </div>
        <div>
          <dt>是否计入「有效完成」</dt>
          <dd>{result.validCompletion ? '计入' : '不计入'}</dd>
          <span className="track-result__basis">
            {result.validCompletion
              ? '单场完成度达到 80%，本次计入周统计与连续活跃'
              : '单场完成度未达 80%，仅记录本次，不计入周统计'}
          </span>
        </div>
        <div>
          <dt>跳过组</dt>
          <dd>{result.skippedSets}</dd>
        </div>
        <div>
          <dt>训练时长</dt>
          <dd>{formatDuration(result.durationSec)}</dd>
        </div>
        <div>
          <dt>整体 RPE</dt>
          <dd>{result.sessionRpe}</dd>
        </div>
        <div>
          <dt>安全等级</dt>
          <dd>{result.effectiveLevel ? SAFETY_LEVEL_LABELS[result.effectiveLevel] : '无'}</dd>
        </div>
        <div>
          <dt>打卡时间</dt>
          <dd>{formatDateTime(result.endedAt)}</dd>
        </div>
      </dl>
      <p className="track-result__explain">
        「本次完成度」是这一场训练的完成组 ÷ 计划组；「有效完成」按单场完成度 ≥ 80%
        判定；下方「本周完成率」是本周有效完成次数 ÷ 本周计划次数。三者口径不同，数值接近 0
        或偏低只代表本次或本周记录，不代表训练无效。
      </p>
      <p className="disclaimer" role="note">
        {result.disclaimer}
      </p>
      <div className="track-terminal__actions">
        <a className="button button--primary" href="#/plan">
          返回计划
        </a>
      </div>
    </section>
  );
}

/**
 * 训练执行页（R-TRACK-001 F-02/F-03/F-06/F-08/F-09）。
 *
 * - 进入先读 `GET /training-sessions/current`，恢复进行中会话与已记录组；
 * - 逐组完成/跳过/替换只调用服务端接口，完成度以响应为准；
 * - 不适上报先端侧同步判定，L3 立即全屏停止，不等网络；
 * - 结束打卡由服务端红旗判定器复核，命中 L3 不展示打卡成功。
 */
export function TrainingPage() {
  const [userId, setUserId] = useState(() => loadUserId());
  const [status, setStatus] = useState<PageStatus>('loading');
  const [session, setSession] = useState<TrainingSession | null>(null);
  const [sets, setSets] = useState<TrainingSet[]>([]);
  const [banner, setBanner] = useState<Banner | null>(null);
  const [rest, setRest] = useState<RestState | null>(null);
  const [savingKey, setSavingKey] = useState<string | null>(null);
  const [replacements, setReplacements] = useState<Record<string, string>>({});
  const [skipReasons, setSkipReasons] = useState<Record<string, SkipReason>>({});
  const [feedbackOpen, setFeedbackOpen] = useState(false);
  const [feedbackPain, setFeedbackPain] = useState<number | null>(null);
  const [feedbackArea, setFeedbackArea] = useState<PainArea>('knee');
  const [feedbackSymptoms, setFeedbackSymptoms] = useState<string[]>([]);
  const [feedbackRpe, setFeedbackRpe] = useState<number | null>(null);
  const [feedbackError, setFeedbackError] = useState<string | null>(null);
  const [safetyStop, setSafetyStop] = useState<SafetyStopState | null>(null);
  const [level2, setLevel2] = useState<Level2State | null>(null);
  const [finishing, setFinishing] = useState(false);
  const [finishResult, setFinishResult] = useState<FinishResult | null>(null);
  const [weekly, setWeekly] = useState<WeeklyStats | null>(null);
  const finishKeyRef = useRef<string | null>(null);
  const contentRef = useRef<HTMLDivElement | null>(null);

  // L3 终止层存在期间，底层页面整体 inert：不可聚焦、不可点击、不可被辅助技术读到
  useEffect(() => {
    const node = contentRef.current;
    if (!node) {
      return;
    }
    if (safetyStop) {
      node.setAttribute('inert', '');
      return () => node.removeAttribute('inert');
    }
    node.removeAttribute('inert');
  }, [safetyStop]);

  const loadWeekly = useCallback(async () => {
    try {
      setWeekly(await fetchWeeklyStats(userId));
    } catch {
      setWeekly(null);
    }
  }, [userId]);

  const applySession = useCallback(
    (loaded: TrainingSession) => {
      setSession(loaded);
      setSets(loaded.sets ?? []);
      persistStoredSessionId(loaded.id);
      if (loaded.status === 'in_progress') {
        setStatus('active');
      } else {
        setStatus('terminal');
        void loadWeekly();
      }
    },
    [loadWeekly],
  );

  const loadSession = useCallback(async () => {
    setStatus('loading');
    setBanner(null);
    setFinishResult(null);
    setSafetyStop(null);
    setLevel2(null);
    try {
      const current = await fetchCurrentTrainingSession(userId);
      applySession(current);
      return;
    } catch (error) {
      if (error instanceof TrackApiError && error.code === 'NOT_FOUND') {
        const stored = loadStoredSessionId();
        if (stored) {
          try {
            const detail = await fetchTrainingSession(stored, userId);
            applySession(detail);
            return;
          } catch (storedError) {
            if (!(storedError instanceof TrackApiError) || storedError.code !== 'NOT_FOUND') {
              setStatus('error');
              setBanner({
                tone: 'danger',
                message: '读取训练会话失败',
                detail: storedError instanceof TrackApiError ? storedError.message : undefined,
              });
              return;
            }
            clearStoredSessionId();
          }
        }
        setStatus('empty');
        return;
      }
      setStatus('error');
      setBanner({
        tone: 'danger',
        message:
          error instanceof TrackApiError && error.code === 'UNAUTHENTICATED'
            ? '身份校验失败（401 UNAUTHENTICATED）'
            : '无法读取训练会话',
        detail:
          error instanceof TrackApiError
            ? `${error.message}${requestIdSuffix(error)}`
            : undefined,
      });
    }
  }, [applySession, userId]);
  useEffect(() => {
    void loadSession();
  }, [loadSession]);

  const population: SafetyPopulation | null = null;

  const startRest = (exercise: SessionExercise, setIndex: number) => {
    if (exercise.restSec <= 0) {
      return;
    }
    setRest({
      exerciseId: exercise.exerciseId,
      exerciseName: exercise.name,
      setIndex,
      restSec: exercise.restSec,
      endsAt: Date.now() + exercise.restSec * 1000,
      extendedSec: 0,
    });
  };

  const refreshSession = useCallback(async () => {
    if (!session) {
      await loadSession();
      return;
    }
    try {
      const latest = await fetchTrainingSession(session.id, userId);
      applySession(latest);
      if (latest.effectiveLevel === 'L3') {
        setSafetyStop({
          level: 'L3',
          messageCode: null,
          message: L3_COPY.SAFETY_STOP_HIGH_PAIN ?? '已为你停止本次训练。',
          pendingSync: false,
        });
      }
    } catch (error) {
      setBanner({
        tone: 'danger',
        message: '刷新会话失败',
        detail: error instanceof TrackApiError ? error.message : undefined,
      });
    }
  }, [applySession, loadSession, session, userId]);

  const record = async (
    exercise: SessionExercise,
    setIndex: number,
    setStatusValue: 'completed' | 'skipped',
    performedExerciseId?: string,
    skipReason?: SkipReason,
  ) => {
    if (!session || status !== 'active') {
      return;
    }
    const key = setKey(exercise.exerciseId, setIndex);
    setSavingKey(key);
    setBanner(null);
    try {
      const result = await recordTrainingSet(
        session.id,
        {
          exerciseIndex: exercise.exerciseIndex,
          setIndex,
          status: setStatusValue,
          ...(performedExerciseId ? { performedExerciseId } : {}),
          ...(setStatusValue === 'skipped' && skipReason ? { skipReason } : {}),
        },
        userId,
      );
      setSets((current) => {
        const next = current.filter(
          (item) =>
            !(item.exerciseId === result.set.exerciseId && item.setIndex === result.set.setIndex),
        );
        return [...next, result.set];
      });
      setSession((current) =>
        current
          ? {
              ...current,
              ...result.progress,
            }
          : current,
      );
      if (setStatusValue === 'completed') {
        startRest(exercise, setIndex);
      }
    } catch (error) {
      if (!(error instanceof TrackApiError)) {
        setBanner({ tone: 'danger', message: '组记录保存失败，请重试。' });
        return;
      }
      if (error.code === 'REPLACEMENT_NOT_ALLOWED') {
        const detail = detailOf(error, 'performedExerciseId');
        setBanner({
          tone: 'warn',
          message: '该替代动作未通过服务端复核（409 REPLACEMENT_NOT_ALLOWED）',
          detail: `${detail?.reason ? `原因码 ${detail.reason}。` : ''}请选择其他计划内替代动作，或直接跳过该动作。${requestIdSuffix(error)}`,
        });
        return;
      }
      if (error.code === 'SESSION_STATE_CONFLICT') {
        const detail = detailOf(error, 'sessionId');
        setBanner({
          tone: 'warn',
          message: '本次训练已结束，不能继续记录（409 SESSION_STATE_CONFLICT）',
          detail: `${detail?.reason ? `原因码 ${detail.reason}。` : ''}已停止写入，保留当前页面的记录摘要。${requestIdSuffix(error)}`,
        });
        await refreshSession();
        return;
      }
      if (error.code === 'RECORDING_UNAVAILABLE') {
        setBanner({
          tone: 'warn',
          message: '该组暂未保存成功（503 RECORDING_UNAVAILABLE）',
          detail: `已完成组仅在本页内存保留，请勿关闭页面；恢复后重试。${requestIdSuffix(error)}`,
        });
        return;
      }
      setBanner({
        tone: 'danger',
        message: error.message || '组记录保存失败',
        detail: requestIdSuffix(error) || undefined,
      });
    } finally {
      setSavingKey(null);
    }
  };

  const toggleFeedbackSymptom = (code: string) => {
    setFeedbackSymptoms((current) =>
      current.includes(code) ? current.filter((item) => item !== code) : [...current, code],
    );
  };

  const handleFeedback = async () => {
    if (!session) {
      return;
    }
    // 空反馈拦截：疼痛分值（含 0）/ 症状 / RPE 至少显式填写一项；全空时服务端只会返回 recorded=false
    const hasFeedbackContent =
      feedbackPain !== null || feedbackSymptoms.length > 0 || feedbackRpe !== null;
    if (!hasFeedbackContent) {
      setFeedbackError(
        '请至少填写一项后再提交：疼痛评分（0–10）、异常症状或本次整体 RPE。未填写任何内容不会被记录。',
      );
      return;
    }
    setFeedbackError(null);
    const evaluation = evaluateSafety({
      painScore: feedbackPain,
      painArea: feedbackPain !== null && feedbackPain > 0 ? feedbackArea : null,
      symptomCodes: feedbackSymptoms,
      population,
    });
    setFeedbackOpen(false);
    setBanner(null);
    const payload: FeedbackRequest = {
      ...(feedbackSymptoms.length > 0
        ? { type: 'symptom' as const }
        : feedbackPain !== null
          ? { type: 'pain' as const }
          : {}),
      ...(feedbackPain !== null ? { painScore: feedbackPain } : {}),
      ...(feedbackPain !== null && feedbackPain > 0 ? { painArea: feedbackArea } : {}),
      symptomCodes: feedbackSymptoms,
      ...(feedbackRpe !== null ? { sessionRpe: feedbackRpe } : {}),
      clientLevel: evaluation.level,
      continuedAfterWarning: false,
    };

    if (evaluation.level === 'L3') {
      // 端侧先停：不等待网络（PRD SEC-13）
      setSafetyStop({
        level: 'L3',
        messageCode: evaluation.messageCode,
        message: evaluation.message,
        pendingSync: true,
      });
      setRest(null);
      setSession((current) =>
        current ? { ...current, status: 'aborted', effectiveLevel: 'L3' } : current,
      );
      try {
        const response: FeedbackResult = await submitTrainingFeedback(
          session.id,
          payload,
          userId,
        );
        setSafetyStop({
          level: 'L3',
          messageCode: response.messageCode ?? evaluation.messageCode,
          message: response.message ?? evaluation.message,
          pendingSync: response.sessionUpdatePending,
        });
      } catch {
        setSafetyStop((current) =>
          current ? { ...current, pendingSync: true } : current,
        );
      }
      return;
    }

    try {
      const response = await submitTrainingFeedback(session.id, payload, userId);
      const effective = maxSafetyLevel(evaluation.level, response.effectiveLevel);
      if (effective === 'L3') {
        setSafetyStop({
          level: 'L3',
          messageCode: response.messageCode,
          message: response.message ?? evaluation.message,
          pendingSync: response.sessionUpdatePending,
        });
        setRest(null);
        setSession((current) =>
          current ? { ...current, status: 'aborted', effectiveLevel: 'L3' } : current,
        );
        return;
      }
      if (effective === 'L2') {
        setLevel2({
          messageCode: response.messageCode,
          message: response.message ?? evaluation.message,
          confirmContinue: false,
        });
        return;
      }
      if (effective === 'L1') {
        setBanner({
          tone: 'warn',
          message: '已记录轻度不适（L1）',
          detail: response.message ?? evaluation.message,
        });
        return;
      }
      if (!response.recorded) {
        // 服务端判定无有效内容（recorded=false）：绝不展示"已记录"
        setBanner({
          tone: 'warn',
          message: '本次不适反馈未记录',
          detail:
            '服务端未检测到可落库的疼痛或症状内容，没有写入任何记录；如仍有不适，请补充后重新提交。',
        });
        return;
      }
      setBanner({ tone: 'ok', message: '已记录本次反馈' });
    } catch (error) {
      if (error instanceof TrackApiError && error.code === 'EMPTY_FEEDBACK') {
        setBanner({
          tone: 'danger',
          message: '不适反馈内容为空，未记录（400 EMPTY_FEEDBACK）',
          detail: `请至少填写疼痛评分（0–10）、异常症状或本次整体 RPE 之一后重新提交。${requestIdSuffix(error)}`,
        });
        return;
      }
      if (error instanceof TrackApiError && error.code === 'SESSION_STATE_CONFLICT') {
        setBanner({
          tone: 'warn',
          message: '本次训练已结束，不适记录未提交',
          detail: requestIdSuffix(error),
        });
        await refreshSession();
        return;
      }
      setBanner({
        tone: 'danger',
        message: '不适记录暂未保存成功，请检查网络后重试',
        detail: error instanceof TrackApiError ? `${error.message}${requestIdSuffix(error)}` : undefined,
      });
    }
  };

  const submitFinish = async (payload: {
    sessionRpe: number;
    painScore: number;
    painArea?: PainArea;
    symptomCodes: string[];
  }) => {
    if (!session) {
      return;
    }
    const evaluation = evaluateSafety({
      painScore: payload.painScore,
      painArea: payload.painScore > 0 ? payload.painArea : null,
      symptomCodes: payload.symptomCodes,
      population,
    });
    const request: FinishRequest = {
      sessionRpe: payload.sessionRpe,
      painScore: payload.painScore,
      ...(payload.painScore > 0 && payload.painArea ? { painArea: payload.painArea } : {}),
      ...(payload.symptomCodes.length > 0 ? { symptomCodes: payload.symptomCodes } : {}),
      client: 'web',
      version: session.version,
    };
    if (!finishKeyRef.current) {
      finishKeyRef.current = createIdempotencyKey('finish');
    }
    setFinishing(true);
    setBanner(null);
    try {
      const result = await finishTrainingSession(
        session.id,
        request,
        userId,
        finishKeyRef.current,
      );
      if (evaluation.level === 'L3') {
        // 防御：即使服务端返回成功，端侧命中红旗也不展示打卡成功
        setSafetyStop({
          level: 'L3',
          messageCode: evaluation.messageCode,
          message: evaluation.message,
          pendingSync: false,
        });
        return;
      }
      setFinishResult(result);
      setSession((current) =>
        current
          ? {
              ...current,
              status: result.status,
              sessionCompleted: result.sessionCompleted,
              completedSets: result.completedSets,
              skippedSets: result.skippedSets,
              completionRate: result.completionRate,
              durationSec: result.durationSec,
              sessionRpe: result.sessionRpe,
              endedAt: result.endedAt,
              effectiveLevel: result.effectiveLevel,
              version: current.version + 1,
            }
          : current,
      );
      setStatus('terminal');
      clearStoredSessionId();
      void loadWeekly();
    } catch (error) {
      if (!(error instanceof TrackApiError)) {
        setBanner({ tone: 'danger', message: '打卡失败，请稍后重试。' });
        return;
      }
      if (error.code === 'SESSION_STATE_CONFLICT') {
        const detail = detailOf(error, 'effectiveLevel');
        if (detail?.reason === 'FINISH_SAFETY_STOP' || detail?.effectiveLevel === 'L3') {
          // finish 命中红旗：展示 L3 终止页，绝不显示打卡成功
          setSafetyStop({
            level: 'L3',
            messageCode: evaluation.messageCode,
            message: evaluation.message,
            pendingSync: detail?.sessionUpdatePending ?? false,
          });
          setSession((current) =>
            current ? { ...current, status: 'aborted', effectiveLevel: 'L3' } : current,
          );
          return;
        }
        setBanner({
          tone: 'warn',
          message: '会话状态已变化，无法打卡（409 SESSION_STATE_CONFLICT）',
          detail: `${detail?.reason ? `原因码 ${detail.reason}。` : ''}请刷新会话后查看服务端结果。${requestIdSuffix(error)}`,
        });
        await refreshSession();
        return;
      }
      if (error.code === 'VERSION_CONFLICT') {
        setBanner({
          tone: 'warn',
          message: '会话版本已变化（409 VERSION_CONFLICT）',
          detail: `已重新读取最新会话，请确认后再次打卡。${requestIdSuffix(error)}`,
        });
        await refreshSession();
        return;
      }
      if (error.code === 'RECORDING_UNAVAILABLE') {
        setBanner({
          tone: 'danger',
          message: '打卡暂未保存成功（503 RECORDING_UNAVAILABLE）',
          detail: `未获得服务端确认前不计统计、不展示打卡成功；请稍后重试。${requestIdSuffix(error)}`,
        });
        return;
      }
      setBanner({
        tone: 'danger',
        message: error.message || '打卡失败',
        detail: requestIdSuffix(error) || undefined,
      });
    } finally {
      setFinishing(false);
    }
  };

  const applyIdentity = (nextUserId: string) => {
    persistUserId(nextUserId);
    setUserId(nextUserId);
  };

  const progressPercent =
    session && session.plannedSets > 0
      ? Math.min(100, Math.round((session.completedSets / session.plannedSets) * 100))
      : 0;

  return (
    <div className="track-page" ref={contentRef}>
      <header className="profile-head">
        <div>
          <h1>训练执行与记录</h1>
          <p className="muted">
            逐组记录 / 组间休息 / 不适上报 / 结束打卡；完成度与安全等级由服务端计算。
          </p>
        </div>
      </header>

      <IdentityBar userId={userId} onApply={applyIdentity} />

      {banner ? (
        <div
          className={`alert alert--${banner.tone}`}
          role={banner.tone === 'danger' ? 'alert' : 'status'}
        >
          <strong>{banner.message}</strong>
          {banner.detail ? <span>{banner.detail}</span> : null}
        </div>
      ) : null}

      {status === 'loading' ? (
        <section className="card" aria-live="polite">
          <p className="muted">正在读取训练会话…</p>
        </section>
      ) : null}

      {status === 'empty' ? (
        <section className="card">
          <h2>当前没有进行中的训练</h2>
          <p className="muted">
            开始训练必须由服务端复算执行准入与安全冷却；请回到计划页选择训练日。
          </p>
          <div className="track-terminal__actions">
            <a className="button button--primary" href="#/plan">
              去训练计划
            </a>
            <button type="button" className="button button--ghost" onClick={() => void loadSession()}>
              重新检查
            </button>
          </div>
        </section>
      ) : null}

      {status === 'error' ? (
        <section className="card">
          <h2>无法加载训练会话</h2>
          <p className="muted">请稍后重试；如果仍然失败，请刷新页面或联系支持。</p>
          <button type="button" className="button button--primary" onClick={() => void loadSession()}>
            重新加载
          </button>
        </section>
      ) : null}

      {status === 'active' && session ? (
        <>
          <section className="track-hero" aria-label="当前训练会话">
            <div>
              <div className="track-hero__badges">
                <span className="badge badge--ok">{SESSION_STATUS_LABELS[session.status]}</span>
                <span className="badge badge--muted">{SESSION_TYPE_LABELS[session.sessionType]}</span>
                {session.safetyCooldownNotice ? (
                  <span className="badge badge--warn">不适终止后已二次确认</span>
                ) : null}
                {session.recoveryTrimmed ? (
                  <span className="badge badge--muted">已按恢复白名单裁剪</span>
                ) : null}
              </div>
              <h2 className="track-hero__title">{session.sessionTitle}</h2>
              <p className="muted">
                第 {session.weekIndex} 周 · 第 {session.dayOfWeek} 天 · 开始于{' '}
                {formatDateTime(session.startedAt)} · 计划 {session.plannedSets} 组
              </p>
              <div className="track-progress" aria-label={`完成进度 ${session.completedSets}/${session.plannedSets}`}>
                <div className="track-progress__bar">
                  <span style={{ width: `${progressPercent}%` }} />
                </div>
                <span>
                  已完成 {session.completedSets} / {session.plannedSets} 组 · 跳过{' '}
                  {session.skippedSets} 组
                </span>
              </div>
            </div>
            <div className="track-hero__actions">
              <button
                type="button"
                className="button button--danger"
                onClick={() => {
                  setFeedbackError(null);
                  setFeedbackOpen(true);
                }}
              >
                我不舒服
              </button>
              <button type="button" className="button button--ghost" onClick={() => void refreshSession()}>
                刷新
              </button>
            </div>
          </section>

          <p className="disclaimer" role="note">
            {session.disclaimer || TRACK_DISCLAIMER}
          </p>

          {rest ? (
            <RestTimer
              rest={rest}
              onSkip={() => setRest(null)}
              onExtend={() =>
                setRest((current) =>
                  current
                    ? {
                        ...current,
                        extendedSec: Math.min(current.extendedSec + 15, 60),
                        endsAt: current.endsAt + 15_000,
                      }
                    : current,
                )
              }
            />
          ) : null}

          {level2 ? (
            <div className="alert alert--warn" role="alert">
              <strong>建议停止当前动作（L2）</strong>
              <span>
                {level2.message}。再次出现同类症状将直接按 L3 强制终止。
              </span>
              <div className="alert__actions">
                <button
                  type="button"
                  className="button button--primary"
                  onClick={() => {
                    setLevel2(null);
                    setBanner({ tone: 'info', message: '已建议结束本次训练，请填写打卡信息。' });
                    window.setTimeout(() => {
                      document.getElementById('track-finish-title')?.scrollIntoView?.();
                    }, 0);
                  }}
                >
                  好，停止本次训练
                </button>
                {level2.confirmContinue ? (
                  <button
                    type="button"
                    className="button button--ghost"
                    onClick={() => {
                      setLevel2(null);
                      setBanner({
                        tone: 'warn',
                        message: '已确认继续训练',
                        detail: '请降低负荷并密切观察；如症状加重请立即停止并就医。',
                      });
                    }}
                  >
                    确认继续（二次确认）
                  </button>
                ) : (
                  <button
                    type="button"
                    className="button button--ghost"
                    onClick={() => setLevel2((current) => (current ? { ...current, confirmContinue: true } : current))}
                  >
                    我已缓解，继续
                  </button>
                )}
              </div>
            </div>
          ) : null}

          <section className="track-exercises" aria-labelledby="track-exercises-title">
            <div className="plan-section__head">
              <h3 id="track-exercises-title">今日动作</h3>
              <span className="muted">只展示服务端会话快照；组数、强度与休息不可在端侧修改</span>
            </div>
            {session.exercises.length === 0 ? (
              <p className="muted">本次会话没有主训练动作。</p>
            ) : (
              session.exercises.map((exercise) => (
                <ExerciseCard
                  key={exercise.exerciseId}
                  exercise={exercise}
                  sets={sets}
                  active={!safetyStop && status === 'active'}
                  replacement={replacements[exercise.exerciseId] ?? exercise.exerciseId}
                  skipReasons={skipReasons}
                  savingKey={savingKey}
                  onReplacementChange={(exerciseId, value) =>
                    setReplacements((current) => ({ ...current, [exerciseId]: value }))
                  }
                  onSkipReasonChange={(key, value) =>
                    setSkipReasons((current) => ({ ...current, [key]: value }))
                  }
                  onRecord={(item, setIndex, value, performed, reason) =>
                    void record(item, setIndex, value, performed, reason)
                  }
                />
              ))
            )}
          </section>

          {feedbackOpen ? (
            <section className="track-feedback" role="dialog" aria-modal="true" aria-labelledby="track-feedback-title">
              <div className="track-feedback__panel">
                <h2 id="track-feedback-title">上报不适</h2>
                <p className="muted">
                  只记录你主动上报的事实，不构成诊断。红旗症状或疼痛 ≥7 会立即停止训练。
                </p>
                <label className="field">
                  <span className="field__label">疼痛评分（0 = 无痛）</span>
                  <select
                    className="input"
                    aria-label="反馈疼痛评分"
                    value={feedbackPain ?? ''}
                    onChange={(event) =>
                      setFeedbackPain(event.target.value === '' ? null : Number(event.target.value))
                    }
                  >
                    <option value="">请选择 0–10</option>
                    {Array.from({ length: 11 }, (_, value) => (
                      <option key={value} value={value}>
                        {value}
                      </option>
                    ))}
                  </select>
                </label>
                {feedbackPain !== null && feedbackPain > 0 ? (
                  <label className="field">
                    <span className="field__label">疼痛部位</span>
                    <select
                      className="input"
                      aria-label="反馈疼痛部位"
                      value={feedbackArea}
                      onChange={(event) => setFeedbackArea(event.target.value as PainArea)}
                    >
                      {Object.entries(PAIN_AREA_LABELS).map(([value, label]) => (
                        <option key={value} value={value}>
                          {label}
                        </option>
                      ))}
                    </select>
                  </label>
                ) : null}
                <label className="field">
                  <span className="field__label">本次整体 RPE（可选）</span>
                  <select
                    className="input"
                    aria-label="反馈本次整体 RPE"
                    value={feedbackRpe ?? ''}
                    onChange={(event) =>
                      setFeedbackRpe(event.target.value === '' ? null : Number(event.target.value))
                    }
                  >
                    <option value="">未填写</option>
                    {Array.from({ length: 10 }, (_, index) => index + 1).map((value) => (
                      <option key={value} value={value}>
                        {value} · {RPE_LABELS[value]}
                      </option>
                    ))}
                  </select>
                </label>
                <fieldset className="track-symptoms">
                  <legend>异常症状（可多选）</legend>
                  <div className="check-grid">
                    {Object.entries(SYMPTOM_LABELS).map(([code, label]) => (
                      <label className="checkbox" key={code}>
                        <input
                          type="checkbox"
                          checked={feedbackSymptoms.includes(code)}
                          onChange={() => toggleFeedbackSymptom(code)}
                        />
                        <span className="checkbox__body">
                          <span>{label}</span>
                        </span>
                      </label>
                    ))}
                  </div>
                </fieldset>
                {feedbackError ? (
                  <p className="alert alert--danger" role="alert">
                    <strong>无法提交不适反馈</strong>
                    <span>{feedbackError}</span>
                  </p>
                ) : null}
                <div className="track-feedback__actions">
                  <button
                    type="button"
                    className="button button--ghost"
                    onClick={() => {
                      setFeedbackError(null);
                      setFeedbackOpen(false);
                    }}
                  >
                    取消
                  </button>
                  <button type="button" className="button button--danger" onClick={() => void handleFeedback()}>
                    提交并立即处置
                  </button>
                </div>
              </div>
            </section>
          ) : null}

          <FinishPanel session={session} busy={finishing} onSubmit={(payload) => void submitFinish(payload)} />
        </>
      ) : null}

      {status === 'terminal' && session && !finishResult ? <TerminalResult session={session} /> : null}
      {finishResult ? <FinishResultCard result={finishResult} /> : null}
      {(finishResult || status === 'terminal') && weekly !== null ? (
        <WeeklyStatsCard stats={weekly} />
      ) : null}

      {/* 终止层挂在 body 下，避免被底层 inert 影响；层存在期间底层不可交互 */}
      {safetyStop
        ? createPortal(
            <SafetyStopOverlay stop={safetyStop} onRefresh={() => void refreshSession()} />,
            document.body,
          )
        : null}
    </div>
  );
}
