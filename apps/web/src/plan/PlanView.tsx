import { useEffect, useRef, useState } from 'react';
import type {
  GeneratedPlan,
  PlanExercise,
  PlanIntensity,
  PlanSession,
  PlanWeek,
} from '../api/plan';
import { formatDateTime } from '../lib/format';
import {
  EQUIPMENT_LABELS,
  EXPLANATION_SOURCE_LABELS,
  GENERATOR_LABELS,
  GOAL_LABELS,
  PATTERN_LABELS,
  PHASE_LABELS,
  RESTRICTION_LEVEL_LABELS,
  RPE_HINT,
  SAFETY_TAG_LABELS,
  SESSION_TYPE_LABELS,
  WEEKDAY_LABELS,
} from './constants';

export interface PlanViewProps {
  plan: GeneratedPlan;
  onRefresh: () => void;
  onRegenerate: () => void;
  busy: boolean;
}

function formatNumber(value: number): string {
  return Number.isInteger(value) ? String(value) : value.toFixed(1);
}

function formatSeconds(seconds: number): string {
  if (!Number.isFinite(seconds) || seconds <= 0) {
    return '—';
  }
  if (seconds < 60) {
    return `${Math.round(seconds)} 秒`;
  }
  const minutes = Math.round(seconds / 60);
  return `${minutes} 分钟`;
}

function formatIntensity(intensity: PlanIntensity): string {
  const range = `${formatNumber(intensity.min)}–${formatNumber(intensity.max)}`;
  switch (intensity.type) {
    case 'rpe':
      return `RPE ${range}`;
    case 'hr_zone':
      return `心率 ${range}% HRmax`;
    case 'percent_1rm':
      return `1RM ${range}%`;
    default:
      return range;
  }
}

function formatVolume(exercise: PlanExercise): string {
  if (exercise.reps) {
    const { min, max } = exercise.reps;
    return min === max ? `${min} 次` : `${min}–${max} 次`;
  }
  if (typeof exercise.durationSec === 'number') {
    return formatSeconds(exercise.durationSec);
  }
  return '—';
}

function formatRest(restSec: number): string {
  return restSec <= 0 ? '—' : `${restSec} 秒`;
}

function safetyLabels(flags: string[]): string[] {
  return flags.map((flag) => SAFETY_TAG_LABELS[flag] ?? flag);
}

function ExerciseRow({ exercise }: { exercise: PlanExercise }) {
  const alternatives = exercise.alternatives.map((item) => item.name).join('、');
  const flags = safetyLabels(exercise.contraindicationFlags);
  return (
    <tr>
      <td>
        <div className="exercise__name">{exercise.name}</div>
        <div className="exercise__tags">
          <span>{EQUIPMENT_LABELS[exercise.equipment]}</span>
          <span>{PATTERN_LABELS[exercise.pattern]}</span>
          {exercise.tempo ? <span>节奏 {exercise.tempo}</span> : null}
        </div>
        {exercise.notes ? <p className="exercise__note">{exercise.notes}</p> : null}
        {alternatives ? <p className="exercise__alt">替代动作：{alternatives}</p> : null}
        {flags.length > 0 ? <p className="exercise__flags">安全限制：{flags.join('、')}</p> : null}
      </td>
      <td data-label="组数">{exercise.sets} 组</td>
      <td data-label="次数 / 时长">{formatVolume(exercise)}</td>
      <td data-label="强度">{formatIntensity(exercise.intensity)}</td>
      <td data-label="休息">{formatRest(exercise.restSec)}</td>
    </tr>
  );
}

function SessionCard({ session }: { session: PlanSession }) {
  const mainBlock = session.blocks.find((block) => block.type === 'main');
  const exercises = mainBlock?.exercises ?? [];
  return (
    <article
      className="session-card"
      aria-label={`${WEEKDAY_LABELS[session.dayOfWeek] ?? ''} ${session.title}`}
    >
      <header className="session-card__head">
        <span className="session-card__day">
          {WEEKDAY_LABELS[session.dayOfWeek] ?? `第 ${session.dayOfWeek} 天`}
        </span>
        <div className="session-card__title">
          <h4>{session.title}</h4>
          <div className="session-card__meta">
            <span>{session.durationMinutes} 分钟</span>
            <span
              className={`badge ${
                session.sessionType === 'training' ? 'badge--ok' : 'badge--muted'
              }`}
            >
              {SESSION_TYPE_LABELS[session.sessionType]}
            </span>
          </div>
        </div>
      </header>

      {session.blocks.map((block, index) => {
        if (block.type === 'main') {
          return (
            <div className="session-block" key={`${block.type}-${index}`}>
              <div className="session-block__head">
                <h5>主训练</h5>
                <span className="muted">{block.durationMinutes} 分钟</span>
              </div>
              {exercises.length === 0 ? (
                <p className="muted">主训练动作待补充。</p>
              ) : (
                <div className="exercise-table-wrap">
                  <table className="exercise-table">
                    <caption className="sr-only">
                      {WEEKDAY_LABELS[session.dayOfWeek] ?? ''} {session.title} 动作处方
                    </caption>
                    <thead>
                      <tr>
                        <th scope="col">动作</th>
                        <th scope="col">组数</th>
                        <th scope="col">次数 / 时长</th>
                        <th scope="col">强度</th>
                        <th scope="col">休息</th>
                      </tr>
                    </thead>
                    <tbody>
                      {exercises.map((exercise) => (
                        <ExerciseRow key={exercise.exerciseId} exercise={exercise} />
                      ))}
                    </tbody>
                  </table>
                </div>
              )}
            </div>
          );
        }

        return (
          <div className="session-block" key={`${block.type}-${index}`}>
            <div className="session-block__head">
              <h5>{block.type === 'warmup' ? '热身' : '冷身'}</h5>
              <span className="muted">{block.durationMinutes} 分钟</span>
            </div>
            <ul className="session-items">
              {(block.items ?? []).map((item) => (
                <li key={`${block.type}-${item.name}`}>
                  <span>{item.name}</span>
                  <span className="session-items__time">{formatSeconds(item.durationSec)}</span>
                </li>
              ))}
            </ul>
          </div>
        );
      })}
    </article>
  );
}

function WeekSchedule({ week }: { week: PlanWeek }) {
  return (
    <div className="plan-week" aria-label={`第 ${week.weekIndex} 周训练安排`}>
      <div className="plan-week__meta">
        <span className="badge badge--muted">{PHASE_LABELS[week.phase]}</span>
        <span>目标 RPE {formatNumber(week.targetRpe)}</span>
        <span>容量系数 {formatNumber(week.volumeFactor)}×</span>
        <span>{week.sessions.length} 个训练日</span>
      </div>
      <div className="session-grid">
        {week.sessions.map((session) => (
          <SessionCard key={`${week.weekIndex}-${session.dayOfWeek}`} session={session} />
        ))}
      </div>
    </div>
  );
}

/** 计划只读视图：所有强度、限制与依据均直接展示服务端字段，端侧不复算规则 */
export function PlanView({ plan, onRefresh, onRegenerate, busy }: PlanViewProps) {
  const [activeWeek, setActiveWeek] = useState(plan.weeks[0]?.weekIndex ?? 1);
  const weekTabRefs = useRef<Record<number, HTMLButtonElement | null>>({});
  const executable = plan.executable !== false;
  const week = plan.weeks.find((item) => item.weekIndex === activeWeek) ?? plan.weeks[0];
  const generatorNote =
    plan.generator === 'rule_baseline'
      ? '个性化生成暂不可用，已为你提供标准安全模板；该模板同样通过安全规则引擎校验。'
      : null;

  // 周切换条在窄屏会横向滚动：保证当前选中周始终可见
  const currentWeekIndex = week?.weekIndex;
  useEffect(() => {
    if (currentWeekIndex === undefined) {
      return;
    }
    weekTabRefs.current[currentWeekIndex]?.scrollIntoView?.({
      block: 'nearest',
      inline: 'nearest',
    });
  }, [currentWeekIndex]);

  return (
    <div className="plan-view">
      <section className="plan-hero" aria-label="计划概览">
        <div className="plan-hero__main">
          <div className="plan-hero__badges">
            <span className={`badge ${executable ? 'badge--ok' : 'badge--warn'}`}>
              {executable ? '可直接执行' : '需重新生成'}
            </span>
            <span className="badge badge--muted">{GENERATOR_LABELS[plan.generator]}</span>
            {plan.status === 'superseded' ? (
              <span className="badge badge--muted">历史版本</span>
            ) : null}
            {plan.restrictionLevel !== 'none' ? (
              <span className="badge badge--warn">
                {RESTRICTION_LEVEL_LABELS[plan.restrictionLevel]}
              </span>
            ) : null}
          </div>
          <h2 className="plan-hero__title">{GOAL_LABELS[plan.goal] ?? plan.goal}训练计划</h2>
          <p className="muted plan-hero__lead">
            共 {plan.weeks.length} 周，每周安排训练日与热身 / 主训练 /
            冷身；动作、组次、强度与休息均为服务端处方。
          </p>
          <div className="plan-hero__meta">
            <span>
              规则集 <code>{plan.rulesetVersion}</code>
            </span>
            <span>
              画像版本 <code>v{plan.profileVersion}</code>
            </span>
            <span>
              计划版本 <code>v{plan.version}</code>
            </span>
            <span>生成于 {formatDateTime(plan.generationMeta.generatedAt)}</span>
          </div>
          <div className="plan-hero__actions">
            <button
              type="button"
              className="button button--ghost"
              onClick={onRefresh}
              disabled={busy}
            >
              {busy ? '刷新中…' : '刷新计划'}
            </button>
          </div>
        </div>
        <div className="plan-hero__cycle" aria-label={`计划周期 ${plan.goalCycleWeeks} 周`}>
          <span className="plan-hero__cycle-value">{plan.goalCycleWeeks}</span>
          <span className="plan-hero__cycle-unit">周计划</span>
          <span className="plan-hero__cycle-caption">
            {plan.weeks.filter((item) => item.phase === 'deload').length} 个减量周
          </span>
        </div>
      </section>

      {!executable ? (
        <div className="alert alert--warn" role="status">
          <strong>此计划不可直接执行</strong>
          <span>{plan.staleNotice ?? '画像已更新，建议重新生成'}</span>
          <div className="alert__actions">
            <button
              type="button"
              className="button button--primary"
              onClick={onRegenerate}
              disabled={busy}
            >
              重新生成计划
            </button>
            <button
              type="button"
              className="button button--ghost"
              onClick={onRefresh}
              disabled={busy}
            >
              刷新状态
            </button>
          </div>
        </div>
      ) : null}

      {generatorNote ? <p className="plan-generator-note">{generatorNote}</p> : null}

      {plan.restrictionLevel !== 'none' ? (
        <section className="plan-section" aria-labelledby="plan-restrictions-title">
          <div className="plan-section__head">
            <h3 id="plan-restrictions-title">安全限制</h3>
            <span className="badge badge--warn">
              {RESTRICTION_LEVEL_LABELS[plan.restrictionLevel]}
            </span>
          </div>
          <p className="muted">
            以下限制由安全规则引擎按最严格一档合并生成，用于保护训练安全；页面只做展示，无法在端侧调整。
          </p>
          {plan.restrictions.length === 0 ? (
            <p className="muted">本计划已整体降低强度，具体安排见动作处方与调整依据。</p>
          ) : (
            <ul className="plan-restrictions">
              {plan.restrictions.map((restriction) => (
                <li key={restriction.code}>
                  <div className="plan-restrictions__body">
                    <strong>{restriction.message}</strong>
                    <code>{restriction.code}</code>
                  </div>
                  <span className="plan-restrictions__cap">
                    {[
                      typeof restriction.maxRpe === 'number'
                        ? `RPE ≤ ${formatNumber(restriction.maxRpe)}`
                        : null,
                      typeof restriction.maxHrPct === 'number'
                        ? `心率 ≤ ${formatNumber(restriction.maxHrPct)}% HRmax`
                        : null,
                    ]
                      .filter(Boolean)
                      .join(' · ')}
                  </span>
                </li>
              ))}
            </ul>
          )}
        </section>
      ) : null}

      <section className="plan-section" aria-labelledby="plan-explanations-title">
        <div className="plan-section__head">
          <h3 id="plan-explanations-title">为什么这样安排</h3>
          <span className="badge badge--muted">{plan.explanations.length} 条依据</span>
        </div>
        <ol className="plan-explanations">
          {plan.explanations.map((explanation, index) => (
            <li key={`${explanation.code}-${index}`}>
              <span className="plan-explanations__index" aria-hidden="true">
                {index + 1}
              </span>
              <div>
                <p>{explanation.text}</p>
                <span className="plan-explanations__meta">
                  {EXPLANATION_SOURCE_LABELS[explanation.source]} · <code>{explanation.code}</code>
                </span>
              </div>
            </li>
          ))}
        </ol>
      </section>

      <section className="plan-section" aria-labelledby="plan-schedule-title">
        <div className="plan-section__head">
          <h3 id="plan-schedule-title">每周安排</h3>
          <span className="muted">每 4 周一个中周期，第 4 周为减量周</span>
        </div>

        <div className="plan-weeks-wrap">
          <div className="plan-weeks" role="group" aria-label="选择计划周">
            {plan.weeks.map((item) => (
              <button
                key={item.weekIndex}
                type="button"
                ref={(node) => {
                  weekTabRefs.current[item.weekIndex] = node;
                }}
                className={`plan-week-tab${item.weekIndex === week?.weekIndex ? ' is-active' : ''}`}
                aria-pressed={item.weekIndex === week?.weekIndex}
                onClick={() => setActiveWeek(item.weekIndex)}
              >
                <span className="plan-week-tab__index">第 {item.weekIndex} 周</span>
                <span className="plan-week-tab__phase">{PHASE_LABELS[item.phase]}</span>
              </button>
            ))}
          </div>
        </div>
        <p className="plan-weeks__hint">周切换条可左右滑动，当前周会保持可见。</p>

        {week ? <WeekSchedule week={week} /> : <p className="muted">计划暂无周安排。</p>}
        <p className="plan-rpe-hint">{RPE_HINT}</p>
      </section>

      <footer className="plan-footer">
        <dl className="plan-footer__meta">
          <div>
            <dt>生成来源</dt>
            <dd>{GENERATOR_LABELS[plan.generator]}</dd>
          </div>
          <div>
            <dt>规则集版本</dt>
            <dd>
              <code>{plan.rulesetVersion}</code>
            </dd>
          </div>
          <div>
            <dt>提示词版本</dt>
            <dd>
              <code>{plan.generationMeta.promptVersion}</code>
            </dd>
          </div>
          <div>
            <dt>计划 ID</dt>
            <dd>
              <code>{plan.id}</code>
            </dd>
          </div>
        </dl>
        <p className="disclaimer" role="note">
          <strong>免责声明：</strong>
          {plan.disclaimer}
        </p>
        <p className="muted">
          本页仅展示服务端同一份计划，不在端侧复算强度、风险或禁忌；如需调整计划，请更新健康画像后重新生成。
        </p>
      </footer>
    </div>
  );
}
