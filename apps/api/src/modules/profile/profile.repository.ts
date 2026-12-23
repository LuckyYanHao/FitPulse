import type {
  Profile,
  ProfileAccessEvent,
  ProfileWritableState,
  RiskEvaluationMetadata,
  RiskEventTriggerSource,
  RiskFlag,
  RiskCode,
  RiskSeverityLevel,
} from './domain/profile.types';

export interface ProfileAuditContext {
  requestId: string | null;
  /** 仅记录发生变化的区块名（不含值），用于审计追溯 */
  changedFields: string[];
}

export type ProfileUpdateResult =
  | { status: 'updated'; profile: Profile }
  | { status: 'conflict'; currentVersion: number }
  | { status: 'not_found' };

/**
 * 风险元数据就地重算写入（R-PLAN-003）。
 * 只更新评估元数据与风险标记，不修改画像业务字段、不递增 version、不触碰 updated_at：
 * 自动重算不是用户画像变更，不得让已有计划误判为 PROFILE_CHANGED。
 *
 * CAS（H-15）：`expectedVersion` 之外还必须同时匹配读取时的 `riskEvaluatedAt` 与
 * `riskDigest`，避免滚动发布期间两个实例各自重算后 last-writer-wins。
 */
export interface RiskMetadataRefresh {
  profileId: string;
  userId: string;
  expectedVersion: number;
  expectedRiskEvaluatedAt: string | null;
  expectedRiskDigest: string | null;
  flags: RiskFlag[];
  risk: RiskEvaluationMetadata;
  audit: RiskReevaluationAudit;
}

/** 自动重算审计上下文（B-08）：只记录风险码与触发原因，不含健康明文 */
export interface RiskReevaluationAudit {
  triggerReason: string;
  triggerSource: RiskEventTriggerSource;
  previousRiskCodes: RiskCode[];
  previousMaxSeverity: RiskSeverityLevel;
  previousRiskDigest: string | null;
  actor: string;
  requestId: string | null;
}

export type RiskMetadataRefreshResult =
  | { status: 'updated'; profile: Profile }
  | { status: 'not_found' }
  /** version 未变，但 riskEvaluatedAt/riskDigest 已被其他实例更新 */
  | { status: 'cas_conflict' };

/** 删除范围（写审计与回执，不含任何健康字段值） */
export const ERASURE_SCOPE = [
  'profile',
  'profile_risk_flags',
  'profile_access_log',
  'plans',
  'workout_sessions',
  'workout_set_logs',
  'workout_safety_events',
] as const;

export interface ProfileErasureCounts {
  profiles: number;
  plans: number;
  workoutSessions: number;
  workoutSetLogs: number;
  workoutSafetyEvents: number;
}

/**
 * 画像删除回执（R-PROFILE-001 F-11 / AC-10）。
 * 重复删除返回同一 receiptId，`erased=false` 且 `alreadyErased=true`，保证幂等。
 */
export interface ProfileErasureReceipt {
  receiptId: string | null;
  /** 被删除的画像 ID；从未建档时为 null */
  profileId: string | null;
  erased: boolean;
  alreadyErased: boolean;
  requestedAt: string;
  completedAt: string;
  scope: string[];
  deleted: ProfileErasureCounts;
}

/**
 * 画像仓储端口。所有读写都强制 `user_id` 条件（owner 校验下沉到数据访问层），
 * 保证即使上层漏判也无法读到他人画像。
 */
export abstract class ProfileRepository {
  abstract findByUserId(userId: string): Promise<Profile | null>;

  abstract findByIdForOwner(profileId: string, userId: string): Promise<Profile | null>;

  abstract create(
    state: ProfileWritableState,
    flags: RiskFlag[],
    risk: RiskEvaluationMetadata,
    userId: string,
    audit: ProfileAuditContext,
  ): Promise<Profile>;

  abstract update(
    profileId: string,
    userId: string,
    expectedVersion: number,
    state: ProfileWritableState,
    flags: RiskFlag[],
    risk: RiskEvaluationMetadata,
    audit: ProfileAuditContext,
  ): Promise<ProfileUpdateResult>;

  abstract recordAccess(event: ProfileAccessEvent): Promise<void>;

  /**
   * 就地写回重算后的风险标记与评估元数据（append 一条 auto_reevaluation 风险历史）。
   * `cas_conflict` 表示版本未变但风险元数据已被其他实例写入，调用方必须重新读取后决定；
   * `not_found` 表示画像不存在或版本已被并发 PATCH 修改。
   */
  abstract refreshRiskMetadata(input: RiskMetadataRefresh): Promise<RiskMetadataRefreshResult>;

  /**
   * 硬删除当前用户画像并级联计划/训练数据，写不含健康值的删除审计。
   * 幂等：无画像时也返回成功回执（不抛 404）。
   */
  abstract eraseByUserId(userId: string, requestId: string | null): Promise<ProfileErasureReceipt>;
}
