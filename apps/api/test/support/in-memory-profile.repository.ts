import { randomUUID } from 'node:crypto';
import type {
  Profile,
  ProfileAccessEvent,
  ProfileWritableState,
  RiskEvaluationMetadata,
  RiskFlag,
  RiskHistoryEvent,
} from '../../src/modules/profile/domain/profile.types';
import {
  buildRiskHistoryEvent,
  recentRiskHistory,
} from '../../src/modules/profile/domain/risk-history';
import type {
  ProfileAuditContext,
  ProfileErasureReceipt,
  ProfileUpdateResult,
  RiskMetadataRefresh,
  RiskMetadataRefreshResult,
} from '../../src/modules/profile/profile.repository';
import { ERASURE_SCOPE, ProfileRepository } from '../../src/modules/profile/profile.repository';

/**
 * 测试用内存仓储：
 * - 复刻 PgProfileRepository 的 owner 校验与乐观锁语义，但完全不触碰数据库；
 * - 仅用于单测与 HTTP e2e；真实 SQL 由 test/profile.db.e2e-spec.ts 覆盖。
 */
export class InMemoryProfileRepository extends ProfileRepository {
  readonly profiles = new Map<string, Profile>();
  readonly riskEvents = new Map<string, RiskHistoryEvent[]>();
  readonly accessLog: ProfileAccessEvent[] = [];
  readonly erasures = new Map<string, ProfileErasureReceipt>();

  async findByUserId(userId: string): Promise<Profile | null> {
    for (const profile of this.profiles.values()) {
      if (profile.userId === userId) {
        return this.withHistory(profile);
      }
    }
    return null;
  }

  async findByIdForOwner(profileId: string, userId: string): Promise<Profile | null> {
    const profile = this.profiles.get(profileId);
    if (!profile || profile.userId !== userId) {
      return null;
    }
    return this.withHistory(profile);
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
      riskHistory: [],
      riskRulesetVersion: risk.riskRulesetVersion,
      riskEvaluatedAt: risk.riskEvaluatedAt,
      riskDigest: risk.riskDigest,
      version: 1,
      createdAt: now,
      updatedAt: now,
    };
    this.profiles.set(profile.id, profile);
    this.riskEvents.set(profile.id, [
      buildRiskHistoryEvent({
        id: randomUUID(),
        flags,
        riskRulesetVersion: risk.riskRulesetVersion,
        riskEvaluatedAt: risk.riskEvaluatedAt,
        riskDigest: risk.riskDigest,
        source: 'profile_created',
        audit: {
          triggerReason: 'PROFILE_CREATED',
          triggerSource: 'profile_create',
          actor: userId,
          requestId: audit.requestId,
        },
        createdAt: now,
      }),
    ]);
    this.accessLog.push({
      profileId: profile.id,
      actorUserId: userId,
      action: 'profile.created',
      changedFields: audit.changedFields,
      requestId: audit.requestId,
    });
    return this.withHistory(profile);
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

    const previousCodes = current.riskFlags.map((flag) => flag.code).sort();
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
    const events = this.riskEvents.get(profileId) ?? [];
    events.push(
      buildRiskHistoryEvent({
        id: randomUUID(),
        flags,
        riskRulesetVersion: risk.riskRulesetVersion,
        riskEvaluatedAt: risk.riskEvaluatedAt,
        riskDigest: risk.riskDigest,
        source: 'profile_updated',
        audit: {
          triggerReason: 'PROFILE_UPDATED',
          triggerSource: 'profile_update',
          previousRiskCodes: previousCodes,
          previousMaxSeverity: summarizeSeverity(current.riskFlags),
          previousRiskDigest: current.riskDigest,
          actor: userId,
          requestId: audit.requestId,
        },
      }),
    );
    this.riskEvents.set(profileId, events);
    this.accessLog.push({
      profileId,
      actorUserId: userId,
      action: 'profile.updated',
      changedFields: audit.changedFields,
      requestId: audit.requestId,
    });
    return { status: 'updated', profile: this.withHistory(next) };
  }

  async recordAccess(event: ProfileAccessEvent): Promise<void> {
    this.accessLog.push(event);
  }

  /** 自动重算写回：与 PgProfileRepository 一致，version + 风险摘要三重 CAS，不递增版本/不改 updatedAt */
  async refreshRiskMetadata(input: RiskMetadataRefresh): Promise<RiskMetadataRefreshResult> {
    const current = this.profiles.get(input.profileId);
    if (!current || current.userId !== input.userId) {
      return { status: 'not_found' };
    }
    if (current.version !== input.expectedVersion) {
      return { status: 'not_found' };
    }
    if (
      current.riskEvaluatedAt !== input.expectedRiskEvaluatedAt ||
      current.riskDigest !== input.expectedRiskDigest
    ) {
      return { status: 'cas_conflict' };
    }

    const previousCodes = current.riskFlags.map((flag) => flag.code).sort();
    const next: Profile = {
      ...current,
      riskFlags: clone(input.flags),
      riskRulesetVersion: input.risk.riskRulesetVersion,
      riskEvaluatedAt: input.risk.riskEvaluatedAt,
      riskDigest: input.risk.riskDigest,
    };
    this.profiles.set(input.profileId, next);
    const events = this.riskEvents.get(input.profileId) ?? [];
    events.push(
      buildRiskHistoryEvent({
        id: randomUUID(),
        flags: input.flags,
        riskRulesetVersion: input.risk.riskRulesetVersion,
        riskEvaluatedAt: input.risk.riskEvaluatedAt,
        riskDigest: input.risk.riskDigest,
        source: 'auto_reevaluation',
        audit: {
          triggerReason: input.audit.triggerReason,
          triggerSource: input.audit.triggerSource,
          previousRiskCodes: previousCodes,
          previousMaxSeverity: summarizeSeverity(current.riskFlags),
          previousRiskDigest: current.riskDigest,
          actor: input.audit.actor,
          requestId: input.audit.requestId,
        },
      }),
    );
    this.riskEvents.set(input.profileId, events);
    return { status: 'updated', profile: this.withHistory(next) };
  }

  private withHistory(profile: Profile): Profile {
    return {
      ...clone(profile),
      riskHistory: clone(recentRiskHistory(this.riskEvents.get(profile.id) ?? [])),
    };
  }

  /** 内存版硬删除：只清理画像本身；计划/训练级联由真实 PostgreSQL e2e 覆盖 */
  async eraseByUserId(_userId: string, _requestId: string | null): Promise<ProfileErasureReceipt> {
    const profile = [...this.profiles.values()].find((item) => item.userId === _userId);
    const prior = this.erasures.get(_userId);
    if (!profile) {
      if (prior) {
        return { ...clone(prior), erased: false, alreadyErased: true };
      }
      const now = new Date().toISOString();
      return {
        receiptId: null,
        profileId: null,
        erased: false,
        alreadyErased: true,
        requestedAt: now,
        completedAt: now,
        scope: [...ERASURE_SCOPE],
        deleted: {
          profiles: 0,
          plans: 0,
          workoutSessions: 0,
          workoutSetLogs: 0,
          workoutSafetyEvents: 0,
        },
      };
    }

    this.profiles.delete(profile.id);
    this.riskEvents.delete(profile.id);
    for (let index = this.accessLog.length - 1; index >= 0; index -= 1) {
      if (this.accessLog[index]?.profileId === profile.id) {
        this.accessLog.splice(index, 1);
      }
    }
    const now = new Date().toISOString();
    const receipt: ProfileErasureReceipt = {
      receiptId: randomUUID(),
      profileId: profile.id,
      erased: true,
      alreadyErased: false,
      requestedAt: now,
      completedAt: now,
      scope: [...ERASURE_SCOPE],
      deleted: {
        profiles: 1,
        plans: 0,
        workoutSessions: 0,
        workoutSetLogs: 0,
        workoutSafetyEvents: 0,
      },
    };
    this.erasures.set(_userId, receipt);
    return clone(receipt);
  }
}

function clone<T>(value: T): T {
  return structuredClone(value);
}

function summarizeSeverity(flags: RiskFlag[]): Profile['riskHistory'][number]['maxSeverity'] {
  const rank = { info: 1, caution: 2, high: 3 } as const;
  let max: Profile['riskHistory'][number]['maxSeverity'] = 'none';
  for (const flag of flags) {
    if (rank[flag.severity] > (max === 'none' ? 0 : rank[max])) {
      max = flag.severity;
    }
  }
  return max;
}
