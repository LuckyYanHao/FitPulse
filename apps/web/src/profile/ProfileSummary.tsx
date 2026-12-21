import type { ProfileView } from '../api/profile';
import { isHealthRevealed } from '../api/profile';
import { formatDateTime } from '../lib/format';
import {
  EXPERIENCE_OPTIONS,
  GOAL_OPTIONS,
  PREGNANCY_OPTIONS,
  RISK_SEVERITY_LABELS,
  SEX_OPTIONS,
} from './constants';
import type { Completeness } from './form-model';

export interface ProfileSummaryProps {
  profile: ProfileView;
  completeness: Completeness;
  onEdit: () => void;
  onReload: () => void;
  busy: boolean;
}

function labelOf(
  options: ReadonlyArray<{ value: string; label: string }>,
  value: string | null,
): string {
  if (!value) {
    return '—';
  }
  return options.find((option) => option.value === value)?.label ?? value;
}

/** 画像只读摘要：默认展示掩码后的健康信息，不展示 S3 明文 */
export function ProfileSummary({
  profile,
  completeness,
  onEdit,
  onReload,
  busy,
}: ProfileSummaryProps) {
  const health = profile.health;
  const revealed = isHealthRevealed(health);
  const birthYear = profile.demographics.birthYear;
  const age = birthYear === null ? null : new Date().getFullYear() - birthYear;
  const bmi =
    profile.body.heightCm !== null && profile.body.weightKg !== null
      ? profile.body.weightKg / (profile.body.heightCm / 100) ** 2
      : null;

  const healthRows = revealed
    ? [
        {
          label: '慢病史',
          value: health.conditions.length === 0 ? '未填写' : `${health.conditions.length} 条`,
        },
        {
          label: '用药',
          value: health.medications.length === 0 ? '未填写' : `${health.medications.length} 条`,
        },
        {
          label: '伤病',
          value: health.injuries.length === 0 ? '未填写' : `${health.injuries.length} 条`,
        },
        {
          label: '体征',
          value:
            health.vitals.systolicBp !== null ||
            health.vitals.diastolicBp !== null ||
            health.vitals.fastingGlucoseMmol !== null
              ? '已填写'
              : '未填写',
        },
        {
          label: '孕产状态',
          value: labelOf(PREGNANCY_OPTIONS, health.reproductive.pregnancyStatus),
        },
        {
          label: '进食行为自述',
          value: health.eatingBehavior.selfReportedDisorder === true ? '已自述' : '未填写',
        },
        {
          label: '心血管症状',
          value:
            health.cardiovascularSymptoms.length === 0
              ? '未填写'
              : `${health.cardiovascularSymptoms.length} 项`,
        },
        {
          label: '医生限制运动',
          value:
            health.doctorRestriction.restricted === true
              ? '受限（说明已记录）'
              : health.doctorRestriction.restricted === false
                ? '无限制'
                : '未填写',
        },
        {
          label: '术后周数',
          value:
            health.surgeryRecencyWeeks === null ? '未填写' : `${health.surgeryRecencyWeeks} 周`,
        },
      ]
    : [
        {
          label: '慢病史',
          value: health.conditions.present
            ? `${health.conditions.count ?? 0} 条（已掩码）`
            : '未填写',
        },
        {
          label: '用药',
          value: health.medications.present
            ? `${health.medications.count ?? 0} 条（已掩码）`
            : '未填写',
        },
        {
          label: '伤病',
          value: health.injuries.present ? `${health.injuries.count ?? 0} 条（已掩码）` : '未填写',
        },
        { label: '体征', value: health.vitals.present ? '已填写（已掩码）' : '未填写' },
        { label: '孕产状态', value: health.reproductive.present ? '已填写（已掩码）' : '未填写' },
        {
          label: '进食行为自述',
          value: health.eatingBehavior.present ? '已填写（已掩码）' : '未填写',
        },
        {
          label: '心血管症状',
          value: health.cardiovascularSymptoms.present
            ? `${health.cardiovascularSymptoms.count ?? 0} 项（已掩码）`
            : '未填写',
        },
        {
          label: '医生限制运动',
          value: health.doctorRestriction.present ? '已记录（已掩码）' : '未填写',
        },
        {
          label: '术后周数',
          value: health.surgeryRecencyWeeks.present ? '已填写（已掩码）' : '未填写',
        },
      ];

  return (
    <section className="summary" aria-label="健康画像摘要">
      <h2 className="summary__title">健康画像摘要</h2>
      <header className="summary__head">
        <div>
          <span className={`badge badge--${profile.status === 'active' ? 'ok' : 'muted'}`}>
            {profile.status === 'active' ? '生效中' : '已归档'}
          </span>
          <span className="badge badge--muted">版本 v{profile.version}</span>
          <span className="muted">更新于 {formatDateTime(profile.updatedAt)}</span>
        </div>
        <div className="summary__actions">
          <a className="button button--primary" href="#/plan">
            训练计划
          </a>
          <button type="button" className="button button--ghost" onClick={onEdit} disabled={busy}>
            编辑画像
          </button>
          <button type="button" className="button button--ghost" onClick={onReload} disabled={busy}>
            {busy ? '加载中…' : '重新加载'}
          </button>
        </div>
      </header>

      <p className="muted">
        {profile.consent.sensitiveProcessingVersion
          ? '编辑画像会读取健康史明文以支持修改，本次读取将记录审计日志。'
          : '当前仅有基础信息与训练安排，健康史尚未填写。'}
      </p>

      <dl className="summary-grid">
        <div>
          <dt>主目标</dt>
          <dd>{labelOf(GOAL_OPTIONS, profile.goal)}</dd>
        </div>
        <div>
          <dt>目标周期</dt>
          <dd>{profile.goalCycleWeeks === null ? '—' : `${profile.goalCycleWeeks} 周`}</dd>
        </div>
        <div>
          <dt>运动基础</dt>
          <dd>{labelOf(EXPERIENCE_OPTIONS, profile.experienceLevel)}</dd>
        </div>
        <div>
          <dt>性别</dt>
          <dd>{labelOf(SEX_OPTIONS, profile.demographics.sex)}</dd>
        </div>
        <div>
          <dt>年龄</dt>
          <dd>{age === null ? '—' : `${age} 岁`}</dd>
        </div>
        <div>
          <dt>身高 / 体重</dt>
          <dd>
            {profile.body.heightCm === null ? '—' : `${profile.body.heightCm} cm`} /{' '}
            {profile.body.weightKg === null ? '—' : `${profile.body.weightKg} kg`}
          </dd>
        </div>
        <div>
          <dt>BMI</dt>
          <dd>{bmi === null ? '—' : bmi.toFixed(1)}</dd>
        </div>
        <div>
          <dt>每周训练</dt>
          <dd>{profile.schedule.sessionsPerWeek} 天</dd>
        </div>
        <div>
          <dt>单次时长</dt>
          <dd>{profile.schedule.sessionMinutes} 分钟</dd>
        </div>
      </dl>

      <div className="summary-block">
        <h3>健康史（默认掩码展示）</h3>
        <dl className="summary-grid summary-grid--compact">
          {healthRows.map((row) => (
            <div key={row.label}>
              <dt>{row.label}</dt>
              <dd>{row.value}</dd>
            </div>
          ))}
        </dl>
        {profile.specialCategories.present ? (
          <p className="muted">特殊类别信息：已记录（仅写不读，页面永不展示明文）。</p>
        ) : null}
      </div>

      <div className="summary-block">
        <h3>风险标记</h3>
        {profile.riskFlags.length === 0 ? (
          <p className="muted">未命中风险标记。</p>
        ) : (
          <ul className="risk-list">
            {profile.riskFlags.map((flag) => (
              <li key={flag.code} className={`risk risk--${flag.severity}`}>
                <span className={`risk__badge risk__badge--${flag.severity}`}>
                  {RISK_SEVERITY_LABELS[flag.severity]}
                </span>
                <span>{flag.message}</span>
                {flag.requiresMedicalClearance ? (
                  <span className="risk__tag">需医疗许可</span>
                ) : null}
                {flag.requiresGuardianConsent ? (
                  <span className="risk__tag">需监护人同意</span>
                ) : null}
              </li>
            ))}
          </ul>
        )}
        <p className="muted">风险标记只用于安全提示，不构成医疗诊断，用户不能自行解除。</p>
      </div>

      <div className="summary-block">
        <h3>完整度</h3>
        <div className="completeness">
          <div className="completeness__bar" aria-hidden="true">
            <span style={{ width: `${completeness.score}%` }} />
          </div>
          <p className="muted">
            {completeness.score} 分（必填 {completeness.requiredFilled}/{completeness.requiredTotal}
            ， 增强 {completeness.optionalFilled}/{completeness.optionalTotal}）
          </p>
        </div>
      </div>

      <div className="summary-block">
        <h3>同意记录</h3>
        <dl className="summary-grid summary-grid--compact">
          <div>
            <dt>个人信息处理</dt>
            <dd>{profile.consent.dataProcessingVersion}</dd>
          </div>
          <div>
            <dt>健康数据单独同意</dt>
            <dd>{profile.consent.sensitiveProcessingVersion ?? '未同意'}</dd>
          </div>
          <div>
            <dt>监护人同意</dt>
            <dd>{profile.consent.guardianConsentVersion ?? '不适用'}</dd>
          </div>
        </dl>
      </div>

      <p className="disclaimer" role="note">
        {profile.disclaimer}
      </p>
      <p className="muted summary__meta">
        画像 ID：<code>{profile.id}</code>
      </p>
    </section>
  );
}
