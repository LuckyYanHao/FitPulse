import { useCallback, useEffect, useMemo, useState } from 'react';
import type { ProfileErasureReceipt, ProfileView, RiskFlag } from '../api/profile';
import { ProfileApiError, createProfile, fetchMyProfile, updateProfile } from '../api/profile';
import { setFlash } from '../lib/flash';
import { formatDateTime } from '../lib/format';
import { clearUserId, loadUserId, persistUserId } from '../lib/identity';
import { clearStoredSessionId } from '../track/session-storage';
import { AccountErasureCard } from './AccountErasureCard';
import { DataDeletionCard } from './DataDeletionCard';
import { ProfileForm } from './ProfileForm';
import { ProfileSummary } from './ProfileSummary';
import { IdentityBar, RiskNoticeDialog } from './ui';
import {
  buildCreateInput,
  buildUpdateInput,
  completenessFromProfile,
  completenessFromValues,
  createEmptyFormValues,
  initFormValues,
  mapServerDetails,
  type ProfileFormValues,
} from './form-model';
import type { FormErrors } from './validation';

type PageMode = 'loading' | 'view' | 'create' | 'edit' | 'error';

interface Banner {
  tone: 'ok' | 'info' | 'warn' | 'danger';
  message: string;
  detail?: string;
}

/**
 * 健康画像页面：建档 / 查看 / 编辑。
 *
 * 数据流：
 * - 读取：GET /api/v1/profiles/me（默认掩码）→ 查看态；
 * - 编辑：显式操作后再以 includeSensitive=true 读取明文（服务端记审计）；
 * - 保存：POST（无画像时）/ PATCH（携带 version 乐观锁）。
 * 错误按稳定 code 分支处理：401 / 409（重复建档、版本冲突）/ 400（字段级校验、同意缺失）。
 */
export function ProfilePage() {
  const [userId, setUserId] = useState(() => loadUserId());
  const [mode, setMode] = useState<PageMode>('loading');
  const [profile, setProfile] = useState<ProfileView | null>(null);
  const [formValues, setFormValues] = useState<ProfileFormValues | null>(null);
  const [formVersion, setFormVersion] = useState(0);
  const [saving, setSaving] = useState(false);
  const [editLoading, setEditLoading] = useState(false);
  const [banner, setBanner] = useState<Banner | null>(null);
  const [serverErrors, setServerErrors] = useState<FormErrors>({});
  const [conflictVersion, setConflictVersion] = useState<number | null>(null);
  const [riskFlags, setRiskFlags] = useState<RiskFlag[] | null>(null);

  const resetTransientState = () => {
    setBanner(null);
    setServerErrors({});
    setConflictVersion(null);
    setRiskFlags(null);
  };

  const loadProfile = useCallback(async (id: string) => {
    setMode('loading');
    resetTransientState();
    setProfile(null);
    setFormValues(null);
    try {
      const data = await fetchMyProfile(id);
      setProfile(data);
      setMode('view');
    } catch (error) {
      if (error instanceof ProfileApiError) {
        if (error.code === 'PROFILE_NOT_FOUND') {
          setMode('create');
          setFormValues(createEmptyFormValues());
          setBanner({
            tone: 'info',
            message: '当前身份尚未建档。请完成简版必填信息（约 2 分钟），增强画像可跳过。',
          });
          return;
        }
        if (error.code === 'UNAUTHENTICATED') {
          setMode('error');
          setBanner({
            tone: 'danger',
            message: '身份校验失败（401 UNAUTHENTICATED）',
            detail: '请刷新页面重试；如仍无法访问，请联系支持。',
          });
          return;
        }
      }
      setMode('error');
      setBanner(describeError(error));
    }
  }, []);

  useEffect(() => {
    void loadProfile(userId);
  }, [loadProfile, userId]);

  /** 进入编辑：有敏感同意时读取明文（服务端会记录 profile.read_sensitive 审计） */
  const enterEdit = useCallback(
    async (base: ProfileView, notice?: Banner) => {
      setEditLoading(true);
      setServerErrors({});
      setConflictVersion(null);
      setBanner(notice ?? null);
      try {
        let source = base;
        if (base.consent.sensitiveProcessingVersion) {
          source = await fetchMyProfile(userId, { includeSensitive: true });
        }
        setProfile(base);
        setFormValues(initFormValues(source));
        setFormVersion(source.version);
        setMode('edit');
        if (!notice) {
          setBanner({
            tone: 'info',
            message: base.consent.sensitiveProcessingVersion
              ? '编辑模式：已读取健康史明文用于回填，本次读取已记录审计日志。'
              : '编辑模式：当前画像未包含健康史明文。',
          });
        }
      } catch (error) {
        if (error instanceof ProfileApiError && error.code === 'SENSITIVE_CONSENT_REQUIRED') {
          setBanner({
            tone: 'danger',
            message: '无法读取健康史明文（403 SENSITIVE_CONSENT_REQUIRED）',
            detail: '为避免覆盖已有健康数据，已取消编辑。请先完成健康数据单独同意。',
          });
        } else {
          setBanner(describeError(error));
        }
      } finally {
        setEditLoading(false);
      }
    },
    [userId],
  );

  const startEdit = async () => {
    if (!profile) {
      return;
    }
    await enterEdit(profile);
  };

  const handleSave = async (values: ProfileFormValues) => {
    if (mode !== 'create' && !profile) {
      return;
    }
    setSaving(true);
    setServerErrors({});
    setConflictVersion(null);
    setBanner(null);

    try {
      if (mode === 'create') {
        const created = await createProfile(buildCreateInput(values), userId);
        const completeness = completenessFromValues(values);
        setProfile(created);
        setFormVersion(created.version);
        setMode('view');
        setBanner({
          tone: 'ok',
          message: `建档完成：当前版本 v${created.version}，画像完整度 ${completeness.score} 分。`,
        });
        showRiskNotice(created);
      } else if (profile) {
        const updated = await updateProfile(
          profile.id,
          buildUpdateInput(values, formVersion, {
            sensitiveConsentRecorded: Boolean(profile.consent.sensitiveProcessingVersion),
            guardianConsentRecorded: Boolean(profile.consent.guardianConsentVersion),
          }),
          userId,
        );
        setProfile(updated);
        setFormVersion(updated.version);
        setMode('view');
        setBanner({
          tone: 'ok',
          message: `修改已保存：版本 v${updated.version}。风险标记已按最新画像重新计算。`,
        });
        showRiskNotice(updated);
      }
    } catch (error) {
      await handleSaveError(error);
    } finally {
      setSaving(false);
    }
  };

  const handleSaveError = async (error: unknown) => {
    if (!(error instanceof ProfileApiError)) {
      setBanner(describeError(error));
      return;
    }

    if (error.code === 'PROFILE_ALREADY_EXISTS') {
      try {
        const existing = await fetchMyProfile(userId);
        await enterEdit(existing, {
          tone: 'warn',
          message: '该身份已存在健康画像（409 PROFILE_ALREADY_EXISTS），已自动切换到编辑模式。',
        });
      } catch (reloadError) {
        setBanner(describeError(reloadError));
      }
      return;
    }

    if (error.code === 'VERSION_CONFLICT') {
      const currentVersion =
        error.details.find((detail) => detail.field === 'version')?.currentVersion ?? null;
      setConflictVersion(currentVersion);
      setBanner({
        tone: 'warn',
        message: '画像已被其他端更新（409 VERSION_CONFLICT）。',
        detail:
          currentVersion === null
            ? '请重新加载最新画像后再提交，避免覆盖其他设备的修改。'
            : `服务端当前版本为 v${currentVersion}，你的提交基于 v${formVersion}。请重新加载后再提交。`,
      });
      return;
    }

    if (error.code === 'VALIDATION_ERROR' || error.code === 'CONSENT_REQUIRED') {
      setServerErrors(mapServerDetails(error.details));
      setBanner({
        tone: 'warn',
        message:
          error.code === 'CONSENT_REQUIRED'
            ? '缺少必要的同意版本（400 CONSENT_REQUIRED），请勾选健康数据单独同意后重试。'
            : '服务端校验未通过（400 VALIDATION_ERROR），已定位到首个错误字段。',
        detail: error.details
          .slice(0, 3)
          .map((detail) => `${detail.field}：${detail.message}`)
          .join('；'),
      });
      return;
    }

    if (error.code === 'PROFILE_NOT_FOUND') {
      setBanner({
        tone: 'danger',
        message: '画像已不存在（404 PROFILE_NOT_FOUND），可能已被删除，请重新建档。',
      });
      setProfile(null);
      setFormValues(createEmptyFormValues());
      setMode('create');
      return;
    }

    setBanner(describeError(error));
  };

  const showRiskNotice = (saved: ProfileView) => {
    const highRisk = saved.riskFlags.filter((flag) => flag.severity === 'high');
    if (highRisk.length > 0) {
      setRiskFlags(highRisk);
    }
  };

  const applyIdentity = (nextUserId: string) => {
    persistUserId(nextUserId);
    setUserId(nextUserId);
  };

  /**
   * 删除成功：清理本地身份与画像状态、训练会话提示后回首页。
   * 页面级画像数据、表单草稿与风险弹层在此一并清除；再次进入会按新身份重新建档，
   * 重复删除仍由服务端幂等回执兜底。
   */
  const handleErased = (receipt: ProfileErasureReceipt) => {
    clearStoredSessionId();
    clearUserId();
    setProfile(null);
    setFormValues(null);
    setServerErrors({});
    setConflictVersion(null);
    setRiskFlags(null);
    setBanner(null);
    setMode('loading');
    setFlash(
      `回执 ID：${receipt.receiptId ?? '—'} · 完成时间：${formatDateTime(receipt.completedAt)} · ` +
        `已删除画像 ${receipt.deleted.profiles} 条、计划 ${receipt.deleted.plans} 条、` +
        `训练会话 ${receipt.deleted.workoutSessions} 条。本地画像状态已清理（登录状态保留）。`,
    );
    window.location.hash = '#/health';
  };

  const summaryCompleteness = useMemo(
    () => (profile ? completenessFromProfile(profile) : null),
    [profile],
  );

  return (
    <div className="profile-page">
      <header className="profile-head">
        <div>
          <h1>健康画像</h1>
          <p className="muted">
            分步建档与编辑；健康数据单独同意与风险提示为合规必选项。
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
          {conflictVersion !== null || banner.tone === 'danger' ? (
            <div className="alert__actions">
              {conflictVersion !== null ? (
                <button
                  type="button"
                  className="button button--ghost"
                  onClick={() => void loadProfile(userId)}
                >
                  重新加载最新画像
                </button>
              ) : null}
              {banner.tone === 'danger' ? (
                <button
                  type="button"
                  className="button button--ghost"
                  onClick={() => void loadProfile(userId)}
                >
                  重试
                </button>
              ) : null}
            </div>
          ) : null}
        </div>
      ) : null}

      {mode === 'loading' ? (
        <section className="card">
          <p className="muted">正在读取健康画像…</p>
        </section>
      ) : null}

      {mode === 'error' ? (
        <section className="card">
          <h2>无法加载画像</h2>
          <p className="muted">请稍后重试；如果仍然失败，请刷新页面或联系支持。</p>
        </section>
      ) : null}

      {mode === 'view' && profile && summaryCompleteness ? (
        <ProfileSummary
          profile={profile}
          completeness={summaryCompleteness}
          onEdit={() => void startEdit()}
          onReload={() => void loadProfile(userId)}
          busy={editLoading}
        />
      ) : null}

      {mode === 'create' && formValues ? (
        <>
          <section className="card">
            <h2>开始建档</h2>
            <p className="muted">
              分 4 步完成：前置同意 → 基础信息 → 健康史与禁忌 → 目标与训练安排。健康史细节与增强字段可跳过，
              保存后可在本页继续补全。
            </p>
          </section>
          <ProfileForm
            key={`create-${userId}`}
            mode="create"
            initialValues={formValues}
            recordedConsent={null}
            saving={saving}
            serverErrors={serverErrors}
            onSubmit={(values) => void handleSave(values)}
          />
        </>
      ) : null}

      {mode === 'edit' && formValues && profile ? (
        <ProfileForm
          key={`edit-${profile.id}-${formVersion}`}
          mode="edit"
          initialValues={formValues}
          recordedConsent={profile.consent}
          saving={saving}
          serverErrors={serverErrors}
          onSubmit={(values) => void handleSave(values)}
          onCancel={() => {
            setMode('view');
            setBanner(null);
            setServerErrors({});
            setConflictVersion(null);
          }}
        />
      ) : null}

      {/* 危险区只在查看态出现：建档 / 编辑过程中与「下一步」「保存」按钮分离，避免误触 */}
      {mode === 'view' && profile ? (
        <DataDeletionCard userId={userId} onErased={handleErased} />
      ) : null}

      {/* 账号注销不依赖画像：查看态与尚未建档时都可达；编辑态隐藏，避免与保存操作混淆 */}
      {mode === 'view' || mode === 'create' ? <AccountErasureCard /> : null}

      {riskFlags ? (
        <RiskNoticeDialog flags={riskFlags} onAcknowledge={() => setRiskFlags(null)} />
      ) : null}
    </div>
  );
}

function describeError(error: unknown): Banner {
  if (error instanceof ProfileApiError) {
    switch (error.code) {
      case 'UNAUTHENTICATED':
        return {
          tone: 'danger',
          message: '身份校验失败（401 UNAUTHENTICATED），请刷新页面重试。',
        };
      case 'SENSITIVE_CONSENT_REQUIRED':
        return {
          tone: 'warn',
          message: '无权读取健康史明文（403 SENSITIVE_CONSENT_REQUIRED）。',
        };
      case 'INTERNAL_ERROR':
        return {
          tone: 'danger',
          message: '服务暂时不可用（500 INTERNAL_ERROR），请稍后重试；你的草稿尚未提交。',
        };
      case 'TIMEOUT':
        return { tone: 'warn', message: '请求超时，请检查网络后重试。' };
      case 'NETWORK_ERROR':
        return {
          tone: 'danger',
          message: '无法连接画像服务，请检查网络连接后重试。',
          detail: error.message,
        };
      default:
        return { tone: 'danger', message: error.message || '画像服务返回未知错误' };
    }
  }
  return { tone: 'danger', message: '发生未知错误，请稍后重试。' };
}
