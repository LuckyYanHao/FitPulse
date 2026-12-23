import { ApiError } from '../../common/errors/api-error';
import { createEmptyHealth } from './domain/profile.types';
import type { Profile, RiskFlag } from './domain/profile.types';
import type { RiskFreshnessPolicy } from './domain/risk-freshness';
import { ProfileRepository } from './profile.repository';
import {
  RiskReevaluationService,
  RiskReevaluationUnavailableError,
} from './risk-reevaluation.service';
import { buildProfile, buildRiskFlag } from '../../../test/support/profile-fixture';

const policy: RiskFreshnessPolicy = {
  acceptedRiskRulesetVersions: ['risk-rules-v1'],
  ttlHours: 24,
};

function withRiskFlags(profile: Profile, flags: RiskFlag[]): Profile {
  return { ...profile, riskFlags: flags };
}

function staleProfile(overrides: Partial<Profile> = {}): Profile {
  return buildProfile({
    riskEvaluatedAt: new Date(Date.now() - 25 * 3_600_000).toISOString(),
    updatedAt: new Date(Date.now() - 26 * 3_600_000).toISOString(),
    ...overrides,
  });
}

/** 可注入失败的最小仓储：只覆盖 ensureFresh 关心的方法 */
class StubProfileRepository extends ProfileRepository {
  reads = 0;
  refreshes = 0;
  refreshResult: Profile | null = null;
  refreshError: Error | null = null;
  lastRefresh: Parameters<ProfileRepository['refreshRiskMetadata']>[0] | null = null;

  constructor(private readonly profile: Profile | null) {
    super();
  }

  async findByUserId(): Promise<Profile | null> {
    this.reads += 1;
    return this.profile;
  }

  async findByIdForOwner(): Promise<Profile | null> {
    return this.profile;
  }

  async create(): Promise<Profile> {
    throw new Error('not used');
  }

  async update(): Promise<never> {
    throw new Error('not used');
  }

  async recordAccess(): Promise<void> {
    // no-op
  }

  async refreshRiskMetadata(input: Parameters<ProfileRepository['refreshRiskMetadata']>[0]) {
    this.refreshes += 1;
    this.lastRefresh = input;
    if (this.refreshError) {
      throw this.refreshError;
    }
    return this.refreshResult;
  }

  async eraseByUserId(): Promise<never> {
    throw new Error('not used');
  }
}

describe('RiskReevaluationService', () => {
  it('元数据新鲜：不触发重算，也不写库', async () => {
    const profile = buildProfile();
    const repository = new StubProfileRepository(profile);
    const service = new RiskReevaluationService(repository);

    const outcome = await service.ensureFresh(profile, policy);

    expect(outcome).toEqual({ profile, reevaluated: false, reason: null, riskChanged: false });
    expect(repository.refreshes).toBe(0);
  });

  it('元数据过期：用当前画像重算并写回，version 不变，结果变化被标记', async () => {
    const profile = staleProfile({
      health: {
        ...createEmptyHealth(),
        conditions: [{ code: 'hypertension', status: 'active', sinceYear: null, note: null }],
      },
      riskFlags: [],
    });
    const repository = new StubProfileRepository(profile);
    repository.refreshResult = withRiskFlags(profile, [
      buildRiskFlag('RISK_CARDIOVASCULAR_HISTORY'),
    ]);
    const service = new RiskReevaluationService(repository);

    const outcome = await service.ensureFresh(profile, policy);

    expect(outcome.reevaluated).toBe(true);
    expect(outcome.reason).toBe('RISK_EVALUATED_AT_EXPIRED');
    expect(outcome.riskChanged).toBe(true);
    expect(repository.refreshes).toBe(1);
    expect(repository.lastRefresh).toMatchObject({
      profileId: profile.id,
      userId: profile.userId,
      expectedVersion: profile.version,
      risk: { riskRulesetVersion: 'risk-rules-v1' },
    });
    expect(repository.lastRefresh?.risk.riskDigest).toMatch(/^[0-9a-f]{64}$/);
    expect(repository.lastRefresh?.flags.map((flag) => flag.code)).toContain(
      'RISK_CARDIOVASCULAR_HISTORY',
    );
  });

  it('版本漂移 / 版本缺失：重算后写回当前 risk-rules-v1', async () => {
    for (const version of ['risk-rules-v0', null]) {
      const profile = staleProfile({ riskRulesetVersion: version });
      const repository = new StubProfileRepository(profile);
      repository.refreshResult = profile;
      const service = new RiskReevaluationService(repository);

      const outcome = await service.ensureFresh(profile, policy);

      expect(outcome.reevaluated).toBe(true);
      expect(repository.lastRefresh?.risk.riskRulesetVersion).toBe('risk-rules-v1');
    }
  });

  it('重算结果与旧标记一致：riskChanged=false，可继续沿用旧计划', async () => {
    const flags = [buildRiskFlag('RISK_MUSCULOSKELETAL_INJURY', { severity: 'caution' })];
    const profile = staleProfile({
      riskFlags: flags,
      health: {
        ...createEmptyHealth(),
        injuries: [{ area: 'knee', code: 'meniscus_tear', status: 'recovering', sinceYear: null }],
      },
    });
    const repository = new StubProfileRepository(profile);
    repository.refreshResult = withRiskFlags(profile, flags);
    const service = new RiskReevaluationService(repository);

    const outcome = await service.ensureFresh(profile, policy);

    expect(outcome.riskChanged).toBe(false);
  });

  it('当前规则集不接受实现版本：fail-closed（RiskReevaluationUnavailableError）', async () => {
    const profile = staleProfile();
    const repository = new StubProfileRepository(profile);
    const service = new RiskReevaluationService(repository);

    await expect(
      service.ensureFresh(profile, {
        acceptedRiskRulesetVersions: ['risk-rules-v0'],
        ttlHours: 24,
      }),
    ).rejects.toBeInstanceOf(RiskReevaluationUnavailableError);
    expect(repository.refreshes).toBe(0);
  });

  it('写回失败：fail-closed（RiskReevaluationUnavailableError）', async () => {
    const profile = staleProfile();
    const repository = new StubProfileRepository(profile);
    repository.refreshError = new Error('数据库不可用');
    const service = new RiskReevaluationService(repository);

    await expect(service.ensureFresh(profile, policy)).rejects.toBeInstanceOf(
      RiskReevaluationUnavailableError,
    );
  });

  it('并发 PATCH 导致版本变化：按 PROFILE_CHANGED 拒绝，不继续', async () => {
    const profile = staleProfile();
    const repository = new StubProfileRepository(profile);
    repository.refreshResult = null;
    const service = new RiskReevaluationService(repository);

    await expect(service.ensureFresh(profile, policy)).rejects.toMatchObject({
      code: 'PROFILE_CHANGED',
    });
    await expect(service.ensureFresh(profile, policy)).rejects.toBeInstanceOf(ApiError);
  });
});
