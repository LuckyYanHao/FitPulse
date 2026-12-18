import { randomUUID } from 'node:crypto';
import type {
  Profile,
  ProfileAccessEvent,
  ProfileWritableState,
  RiskEvaluationMetadata,
  RiskFlag,
} from '../../src/modules/profile/domain/profile.types';
import type {
  ProfileAuditContext,
  ProfileUpdateResult,
} from '../../src/modules/profile/profile.repository';
import { ProfileRepository } from '../../src/modules/profile/profile.repository';

/**
 * 测试用内存仓储：
 * - 复刻 PgProfileRepository 的 owner 校验与乐观锁语义，但完全不触碰数据库；
 * - 仅用于单测与 HTTP e2e；真实 SQL 由 test/profile.db.e2e-spec.ts 覆盖。
 */
export class InMemoryProfileRepository extends ProfileRepository {
  readonly profiles = new Map<string, Profile>();
  readonly accessLog: ProfileAccessEvent[] = [];

  async findByUserId(userId: string): Promise<Profile | null> {
    for (const profile of this.profiles.values()) {
      if (profile.userId === userId) {
        return clone(profile);
      }
    }
    return null;
  }

  async findByIdForOwner(profileId: string, userId: string): Promise<Profile | null> {
    const profile = this.profiles.get(profileId);
    if (!profile || profile.userId !== userId) {
      return null;
    }
    return clone(profile);
  }

  async create(
    state: ProfileWritableState,
    flags: RiskFlag[],
    risk: RiskEvaluationMetadata,
    userId: string,
    audit: ProfileAuditContext,
  ): Promise<Profile> {
    const now = new Date().toISOString();
    const profile: Profile = {
      id: randomUUID(),
      userId,
      status: 'active',
      ...clone(state),
      riskFlags: clone(flags),
      riskRulesetVersion: risk.riskRulesetVersion,
      riskEvaluatedAt: risk.riskEvaluatedAt,
      riskDigest: risk.riskDigest,
      version: 1,
      createdAt: now,
      updatedAt: now,
    };
    this.profiles.set(profile.id, profile);
    this.accessLog.push({
      profileId: profile.id,
      actorUserId: userId,
      action: 'profile.created',
      changedFields: audit.changedFields,
      requestId: audit.requestId,
    });
    return clone(profile);
  }

  async update(
    profileId: string,
    userId: string,
    expectedVersion: number,
    state: ProfileWritableState,
    flags: RiskFlag[],
    risk: RiskEvaluationMetadata,
    audit: ProfileAuditContext,
  ): Promise<ProfileUpdateResult> {
    const current = this.profiles.get(profileId);
    if (!current || current.userId !== userId) {
      return { status: 'not_found' };
    }
    if (current.version !== expectedVersion) {
      return { status: 'conflict', currentVersion: current.version };
    }

    const next: Profile = {
      ...current,
      ...clone(state),
      riskFlags: clone(flags),
      riskRulesetVersion: risk.riskRulesetVersion,
      riskEvaluatedAt: risk.riskEvaluatedAt,
      riskDigest: risk.riskDigest,
      version: current.version + 1,
      updatedAt: new Date().toISOString(),
    };
    this.profiles.set(profileId, next);
    this.accessLog.push({
      profileId,
      actorUserId: userId,
      action: 'profile.updated',
      changedFields: audit.changedFields,
      requestId: audit.requestId,
    });
    return { status: 'updated', profile: clone(next) };
  }

  async recordAccess(event: ProfileAccessEvent): Promise<void> {
    this.accessLog.push(event);
  }
}

function clone<T>(value: T): T {
  return structuredClone(value);
}
