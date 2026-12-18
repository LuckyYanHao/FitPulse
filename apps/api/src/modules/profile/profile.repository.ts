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
}
