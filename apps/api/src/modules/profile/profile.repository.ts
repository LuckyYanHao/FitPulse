import type {
  Profile,
  ProfileAccessEvent,
  ProfileWritableState,
  RiskEvaluationMetadata,
  RiskFlag,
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
   * 硬删除当前用户画像并级联计划/训练数据，写不含健康值的删除审计。
   * 幂等：无画像时也返回成功回执（不抛 404）。
   */
  abstract eraseByUserId(userId: string, requestId: string | null): Promise<ProfileErasureReceipt>;
}
