import { useCallback, useEffect, useState } from 'react';
import type { GeneratedPlan } from '../api/plan';
import { PlanApiError, fetchCurrentPlan, fetchPlanById, generatePlan } from '../api/plan';
import type { ProfileView } from '../api/profile';
import { ProfileApiError, fetchMyProfile } from '../api/profile';
import { loadUserId, persistUserId } from '../lib/identity';
import { IdentityBar } from '../profile/ui';
import { StartTrainingCard } from '../track/StartTrainingCard';
import { GOAL_LABELS } from './constants';
import { PlanView } from './PlanView';

type PageStatus = 'loading' | 'empty' | 'plan' | 'error';
type Busy = 'load' | 'generate' | 'refresh' | null;
type RequestContext = 'load' | 'generate' | 'refresh';
type RecoveryAction = 'load' | 'generate' | 'regenerate' | 'refresh';

interface Banner {
  tone: 'ok' | 'info' | 'warn' | 'danger';
  message: string;
  detail?: string;
  actions?: RecoveryAction[];
  profileLink?: boolean;
}

const RECOVERY_LABELS: Record<RecoveryAction, string> = {
  load: '重新加载计划',
  generate: '重试生成',
  regenerate: '重新读取画像并生成',
  refresh: '刷新计划',
};

function retryFor(context: RequestContext): RecoveryAction {
  if (context === 'generate') {
    return 'generate';
  }
  return context === 'refresh' ? 'refresh' : 'load';
}

function withRequestId(detail: string, requestId: string | null): string {
  return requestId ? `${detail}（请求 ID：${requestId}）` : detail;
}

/** 错误码 → 用户可见提示与可执行的重试路径；不解析自由文本 message 做分支 */
function toBanner(error: unknown, context: RequestContext): Banner {
  if (error instanceof ProfileApiError) {
    if (error.code === 'PROFILE_NOT_FOUND') {
      return {
        tone: 'warn',
        message: '尚未完成健康画像（404 PROFILE_NOT_FOUND）',
        detail: withRequestId('请先完成健康画像，再生成训练计划。', error.requestId),
        profileLink: true,
      };
    }
    if (error.code === 'UNAUTHENTICATED') {
      return {
        tone: 'danger',
        message: '身份校验失败（401 UNAUTHENTICATED）',
        detail: withRequestId(
          '请确认开发态身份是合法 UUID，且后端以 AUTH_MODE=header 启动。',
          error.requestId,
        ),
        actions: ['load'],
      };
    }
    if (error.code === 'TIMEOUT' || error.code === 'NETWORK_ERROR') {
      return {
        tone: error.code === 'TIMEOUT' ? 'warn' : 'danger',
        message: error.code === 'TIMEOUT' ? '读取画像超时' : '无法连接画像服务',
        detail: withRequestId('请检查网络与 API 服务后重试。', error.requestId),
        actions: ['load'],
      };
    }
    return {
      tone: 'danger',
      message: error.message || '读取健康画像失败',
      detail: error.requestId ? `请求 ID：${error.requestId}` : undefined,
      actions: ['load'],
    };
  }

  if (!(error instanceof PlanApiError)) {
    return { tone: 'danger', message: '发生未知错误，请稍后重试。', actions: [retryFor(context)] };
  }

  switch (error.code) {
    case 'PROFILE_CHANGED':
      return {
        tone: 'warn',
        message: '画像已更新，请重新生成（409 PROFILE_CHANGED）',
        detail: withRequestId(
          '本次生成基于旧画像版本。重新读取最新画像后再生成，避免使用过期健康信息。',
          error.requestId,
        ),
        actions: ['regenerate'],
        profileLink: true,
      };
    case 'RULESET_CHANGED':
      return {
        tone: 'warn',
        message: '安全规则已更新（409 RULESET_CHANGED）',
        detail: withRequestId(
          '旧计划已失效，服务端不会继续提供未按新规则校验的计划。请基于当前画像重新生成。',
          error.requestId,
        ),
        actions: ['regenerate'],
      };
    case 'RISK_BLOCKED':
      return {
        tone: 'danger',
        message: '当前情况暂不支持生成计划（409 RISK_BLOCKED）',
        detail: withRequestId(
          `${error.message} 系统不会绕过安全校验；请先咨询专业医生，并在获得许可后更新健康画像再试。`,
          error.requestId,
        ),
        profileLink: true,
      };
    case 'PLAN_GENERATION_UNAVAILABLE':
      return {
        tone: 'danger',
        message: '计划生成暂时不可用（503 PLAN_GENERATION_UNAVAILABLE）',
        detail: withRequestId(
          '安全规则校验未完成时，服务端不会返回未校验的计划。请稍后重试。',
          error.requestId,
        ),
        actions: [retryFor(context)],
      };
    case 'NOT_FOUND':
      return {
        tone: 'warn',
        message: '未找到可访问的训练计划（404 NOT_FOUND）',
        detail: withRequestId(
          '计划可能已被重新生成或不属于当前身份。可重新加载当前计划。',
          error.requestId,
        ),
        actions: ['load'],
      };
    case 'PROFILE_NOT_FOUND':
      return {
        tone: 'warn',
        message: '尚未完成健康画像（404 PROFILE_NOT_FOUND）',
        detail: withRequestId('请先完成健康画像，再生成训练计划。', error.requestId),
        profileLink: true,
      };
    case 'GENERATION_IN_PROGRESS':
      return {
        tone: 'warn',
        message: '计划正在生成中（409 GENERATION_IN_PROGRESS）',
        detail: withRequestId('请稍候重新获取当前计划，避免重复提交。', error.requestId),
        actions: ['load'],
      };
    case 'RISK_EVALUATION_MISSING':
      return {
        tone: 'warn',
        message: '安全校验尚未完成（409 RISK_EVALUATION_MISSING）',
        detail: withRequestId('风险标记未就绪，请稍后重试生成。', error.requestId),
        actions: ['generate'],
      };
    case 'PROFILE_INCOMPLETE':
      return {
        tone: 'warn',
        message: '画像信息不完整（409 PROFILE_INCOMPLETE）',
        detail: withRequestId(
          '请补全目标、运动基础、训练频次与单次时长后再生成。',
          error.requestId,
        ),
        profileLink: true,
      };
    case 'GUARDIAN_CONSENT_REQUIRED':
      return {
        tone: 'warn',
        message: '未满 18 周岁需监护人同意（409 GUARDIAN_CONSENT_REQUIRED）',
        detail: withRequestId('请在健康画像中补充监护人同意后再生成。', error.requestId),
        profileLink: true,
      };
    case 'CONSENT_REQUIRED':
      return {
        tone: 'warn',
        message: '需先完成健康数据授权（400 CONSENT_REQUIRED）',
        detail: withRequestId('请在健康画像中完成必要同意后再生成。', error.requestId),
        profileLink: true,
      };
    case 'PROFILE_INACTIVE':
      return {
        tone: 'warn',
        message: '当前画像不可用（409 PROFILE_INACTIVE）',
        detail: withRequestId('画像已归档或非有效状态，请重新建档。', error.requestId),
        profileLink: true,
      };
    case 'AGE_NOT_SUPPORTED':
      return {
        tone: 'warn',
        message: '当前年龄暂不支持生成计划（409 AGE_NOT_SUPPORTED）',
        detail: withRequestId('请核对画像中的出生年份；如有疑问请联系客服。', error.requestId),
        profileLink: true,
      };
    case 'UNAUTHENTICATED':
      return {
        tone: 'danger',
        message: '身份校验失败（401 UNAUTHENTICATED）',
        detail: withRequestId(
          '请确认开发态身份是合法 UUID，且后端以 AUTH_MODE=header 启动。',
          error.requestId,
        ),
        actions: ['load'],
      };
    case 'VALIDATION_ERROR':
      return {
        tone: 'warn',
        message: '请求参数有误（400 VALIDATION_ERROR）',
        detail: withRequestId(
          error.details.map((item) => `${item.field}：${item.message}`).join('；') ||
            '请重新读取画像后重试。',
          error.requestId,
        ),
        actions: [retryFor(context)],
      };
    case 'TIMEOUT':
      return {
        tone: 'warn',
        message: '请求超时',
        detail: '网络较慢或生成耗时较长，请稍后重试。',
        actions: [retryFor(context)],
      };
    case 'NETWORK_ERROR':
      return {
        tone: 'danger',
        message: '无法连接计划服务',
        detail: withRequestId('请确认 API 已启动且 Vite 代理可用。', error.requestId),
        actions: [retryFor(context)],
      };
    case 'INTERNAL_ERROR':
      return {
        tone: 'danger',
        message: '服务暂时不可用（500 INTERNAL_ERROR）',
        detail: withRequestId('请稍后重试；你的健康数据不会被写入日志。', error.requestId),
        actions: [retryFor(context)],
      };
    default:
      return {
        tone: 'danger',
        message: error.message || '计划服务返回未知错误',
        detail: error.requestId ? `请求 ID：${error.requestId}` : undefined,
        actions: [retryFor(context)],
      };
  }
}

/**
 * 训练计划页面（R-PLAN-001）。
 *
 * 数据流：
 * - 进入：GET /api/v1/plans/current；404 时读取画像（版本号）进入空态；
 * - 生成：POST /api/v1/plans，请求体仅 { profileVersion }；
 * - 刷新：GET /api/v1/plans/{planId}，重新读取可执行状态与过期提示。
 * 错误按稳定 code 分支：409（画像/规则/风险/并发）、503（fail-closed）、404 均有明确重试路径。
 */
export function PlanPage() {
  const [userId, setUserId] = useState(() => loadUserId());
  const [status, setStatus] = useState<PageStatus>('loading');
  const [busy, setBusy] = useState<Busy>('load');
  const [plan, setPlan] = useState<GeneratedPlan | null>(null);
  const [profile, setProfile] = useState<ProfileView | null>(null);
  const [banner, setBanner] = useState<Banner | null>(null);

  /** 读取画像当前版本，用于生成请求与空态展示 */
  const loadProfile = useCallback(async (): Promise<ProfileView | null> => {
    try {
      const current = await fetchMyProfile(userId);
      setProfile(current);
      return current;
    } catch (error) {
      setProfile(null);
      setStatus('error');
      setBanner(toBanner(error, 'load'));
      return null;
    }
  }, [userId]);

  const loadCurrent = useCallback(async () => {
    setBusy('load');
    setStatus('loading');
    setBanner(null);
    setPlan(null);
    try {
      const current = await fetchCurrentPlan(userId);
      setPlan(current);
      setStatus('plan');
    } catch (error) {
      if (error instanceof PlanApiError && error.code === 'NOT_FOUND') {
        const latest = await loadProfile();
        if (latest) {
          setStatus('empty');
        }
        return;
      }
      if (error instanceof PlanApiError && error.code === 'RULESET_CHANGED') {
        const latest = await loadProfile();
        if (latest) {
          setStatus('empty');
          setBanner({
            tone: 'warn',
            message: '安全规则已更新（409 RULESET_CHANGED）',
            detail: '旧计划已失效，请基于当前画像重新生成计划。',
          });
        }
        return;
      }
      setStatus('error');
      setBanner(toBanner(error, 'load'));
    } finally {
      setBusy(null);
    }
  }, [userId, loadProfile]);

  useEffect(() => {
    void loadCurrent();
  }, [loadCurrent]);

  const runGenerate = useCallback(
    async (versionOverride?: number) => {
      setBusy('generate');
      setBanner(null);
      let version = versionOverride ?? profile?.version;
      if (!version) {
        const latest = await loadProfile();
        if (!latest) {
          setBusy(null);
          return;
        }
        version = latest.version;
      }

      try {
        const generated = await generatePlan(version, userId);
        setPlan(generated);
        setStatus('plan');
        setBanner({
          tone: 'ok',
          message:
            generated.generator === 'rule_baseline' ? '已生成标准安全模板计划' : '训练计划已生成',
          detail: '计划已通过安全规则校验；健康画像更新后可重新生成。',
        });
      } catch (error) {
        setBanner(toBanner(error, 'generate'));
      } finally {
        setBusy(null);
      }
    },
    [loadProfile, profile, userId],
  );

  /** 画像变更 / 规则变更后的重试：先拉最新画像版本，再生成 */
  const regenerateFromLatestProfile = useCallback(async () => {
    const latest = await loadProfile();
    if (!latest) {
      return;
    }
    await runGenerate(latest.version);
  }, [loadProfile, runGenerate]);

  const refreshDetail = useCallback(async () => {
    if (!plan) {
      await loadCurrent();
      return;
    }
    setBusy('refresh');
    setBanner(null);
    try {
      const latest = await fetchPlanById(plan.id, userId);
      setPlan(latest);
      setStatus('plan');
      setBanner({ tone: 'info', message: '已刷新计划状态' });
    } catch (error) {
      setBanner(toBanner(error, 'refresh'));
    } finally {
      setBusy(null);
    }
  }, [plan, userId, loadCurrent]);

  const runRecovery = (action: RecoveryAction) => {
    switch (action) {
      case 'load':
        void loadCurrent();
        break;
      case 'generate':
        void runGenerate();
        break;
      case 'regenerate':
        void regenerateFromLatestProfile();
        break;
      case 'refresh':
        void refreshDetail();
        break;
      default:
        break;
    }
  };

  const applyIdentity = (nextUserId: string) => {
    persistUserId(nextUserId);
    setUserId(nextUserId);
  };

  const cycleWeeks = profile ? (profile.goalCycleWeeks ?? 8) : null;

  return (
    <div className="plan-page">
      <header className="profile-head">
        <div>
          <h1>训练计划</h1>
          <p className="muted">
            R-PLAN-001 ·
            基于画像当前版本生成周期化计划；全部强度与限制经安全规则引擎校验，不构成医疗建议。
          </p>
        </div>
        <span className="stage-tag">阶段 1 · MVP</span>
      </header>

      <IdentityBar userId={userId} onApply={applyIdentity} />

      {banner ? (
        <div
          className={`alert alert--${banner.tone}`}
          role={banner.tone === 'danger' ? 'alert' : 'status'}
        >
          <strong>{banner.message}</strong>
          {banner.detail ? <span>{banner.detail}</span> : null}
          {banner.actions?.length || banner.profileLink ? (
            <div className="alert__actions">
              {banner.actions?.map((action) => (
                <button
                  key={action}
                  type="button"
                  className={`button ${action === 'regenerate' ? 'button--primary' : 'button--ghost'}`}
                  onClick={() => runRecovery(action)}
                  disabled={busy !== null}
                >
                  {RECOVERY_LABELS[action]}
                </button>
              ))}
              {banner.profileLink ? (
                <a className="button button--ghost" href="#/profile">
                  去健康画像
                </a>
              ) : null}
            </div>
          ) : null}
        </div>
      ) : null}

      {status === 'loading' ? (
        <section className="card" aria-live="polite">
          <p className="muted">正在读取当前训练计划…</p>
        </section>
      ) : null}

      {status === 'error' ? (
        <section className="card">
          <h2>无法加载训练计划</h2>
          <p className="muted">
            请检查 API 是否启动、代理配置是否正确，或更换开发态身份后重试；错误详情见上方提示。
          </p>
          <div className="plan-empty__actions">
            <button
              type="button"
              className="button button--primary"
              onClick={() => void loadCurrent()}
              disabled={busy !== null}
            >
              重新加载
            </button>
          </div>
        </section>
      ) : null}

      {status === 'empty' ? (
        <section className="plan-empty" aria-labelledby="plan-empty-title">
          <div className="plan-empty__main">
            <span className="badge badge--muted">暂无当前计划</span>
            <h2 id="plan-empty-title">还没有训练计划</h2>
            {profile ? (
              <p className="muted">
                将基于健康画像 v{profile.version}（{GOAL_LABELS[profile.goal] ?? profile.goal} ·{' '}
                {cycleWeeks} 周）生成周期化计划
                {profile.goalCycleWeeks === null
                  ? '；目标周期尚未填写，服务端将默认 8 周并在依据中说明'
                  : ''}
                。
              </p>
            ) : (
              <p className="muted">请先完成健康画像。</p>
            )}
            <ul className="plan-empty__points">
              <li>服务端读取当前画像，端侧只提交画像版本，不上传健康数据。</li>
              <li>生成前经过 rules-v1 安全规则引擎校验，高风险情况只生成低强度计划或拒绝生成。</li>
              <li>通常 5 秒内完成；超时或服务不可用时可重试，不会返回未校验计划。</li>
            </ul>
            <div className="plan-empty__actions">
              <button
                type="button"
                className="button button--primary"
                onClick={() => void runGenerate()}
                disabled={busy !== null || !profile}
              >
                {busy === 'generate' ? '正在生成计划…' : '生成训练计划'}
              </button>
              <a className="button button--ghost" href="#/profile">
                查看健康画像
              </a>
            </div>
            {busy === 'generate' ? (
              <p className="muted" aria-live="polite">
                正在生成，最多约 5 秒；若等待超时可在本页重试。
              </p>
            ) : null}
          </div>
          <ol className="plan-empty__steps" aria-label="生成流程">
            <li>
              <span>1</span>
              <div>
                <strong>读取画像</strong>
                <em>目标、周期、频次与风险标记</em>
              </div>
            </li>
            <li>
              <span>2</span>
              <div>
                <strong>安全校验</strong>
                <em>禁忌、强度上限与替代动作</em>
              </div>
            </li>
            <li>
              <span>3</span>
              <div>
                <strong>生成处方</strong>
                <em>周计划、动作组次与依据</em>
              </div>
            </li>
          </ol>
        </section>
      ) : null}

      {status === 'plan' && plan ? (
        <>
          <StartTrainingCard plan={plan} userId={userId} />
          <PlanView
            plan={plan}
            onRefresh={() => void refreshDetail()}
            onRegenerate={() => void regenerateFromLatestProfile()}
            busy={busy !== null}
          />
        </>
      ) : null}
    </div>
  );
}
