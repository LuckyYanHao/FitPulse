import { assessRiskFreshness, riskFlagSignature } from './risk-freshness';
import type { RiskFreshnessPolicy } from './risk-freshness';
import { buildProfile } from '../../../../test/support/profile-fixture';

const policy: RiskFreshnessPolicy = {
  currentRiskRulesetVersion: 'risk-rules-v1',
  acceptedRiskRulesetVersions: ['risk-rules-v1'],
  ttlHours: 24,
};
const NOW = Date.parse('2026-12-23T12:00:00.000Z');

describe('风险元数据时效判定', () => {
  it('元数据完整且未过期：视为新鲜', () => {
    const profile = buildProfile({
      riskEvaluatedAt: new Date(NOW - 3_600_000).toISOString(),
      updatedAt: new Date(NOW - 4 * 3_600_000).toISOString(),
    });
    expect(assessRiskFreshness(profile, policy, NOW)).toEqual({ fresh: true, reason: null });
  });

  it('版本缺失 / 版本漂移：判为不新鲜并要求重算（不接受多版本白名单）', () => {
    expect(assessRiskFreshness(buildProfile({ riskRulesetVersion: null }), policy, NOW)).toEqual({
      fresh: false,
      reason: 'RISK_RULESET_VERSION_MISSING',
    });
    expect(
      assessRiskFreshness(buildProfile({ riskRulesetVersion: 'risk-rules-v0' }), policy, NOW),
    ).toEqual({ fresh: false, reason: 'RISK_RULESET_VERSION_DRIFT' });
    expect(
      assessRiskFreshness(buildProfile({ riskRulesetVersion: 'risk-rules-v0' }), {
        currentRiskRulesetVersion: 'risk-rules-v1',
        acceptedRiskRulesetVersions: ['risk-rules-v1', 'risk-rules-v0'],
        ttlHours: 24,
      }),
    ).toEqual({ fresh: false, reason: 'RISK_RULESET_VERSION_DRIFT' });
  });

  it('评估时间 / 摘要缺失或格式非法：判为不新鲜', () => {
    expect(assessRiskFreshness(buildProfile({ riskEvaluatedAt: null }), policy, NOW)).toEqual({
      fresh: false,
      reason: 'RISK_EVALUATED_AT_MISSING',
    });
    expect(assessRiskFreshness(buildProfile({ riskDigest: null }), policy, NOW)).toEqual({
      fresh: false,
      reason: 'RISK_DIGEST_MISSING',
    });
    expect(assessRiskFreshness(buildProfile({ riskDigest: 'not-a-digest' }), policy, NOW)).toEqual({
      fresh: false,
      reason: 'RISK_DIGEST_INVALID',
    });
    expect(
      assessRiskFreshness(buildProfile({ riskEvaluatedAt: 'not-a-time' }), policy, NOW),
    ).toEqual({ fresh: false, reason: 'RISK_EVALUATED_AT_INVALID' });
  });

  it('摘要内容校验失败（H-12）：即使格式与时间合法也判为不新鲜', () => {
    const profile = buildProfile({
      riskDigest: 'a'.repeat(64),
      riskEvaluatedAt: new Date(NOW - 3_600_000).toISOString(),
      updatedAt: new Date(NOW - 4 * 3_600_000).toISOString(),
    });
    expect(assessRiskFreshness(profile, policy, NOW, 'b'.repeat(64))).toEqual({
      fresh: false,
      reason: 'RISK_DIGEST_MISMATCH',
    });
    expect(assessRiskFreshness(profile, policy, NOW, 'a'.repeat(64))).toEqual({
      fresh: true,
      reason: null,
    });
  });

  it('超过 24h TTL 或早于画像更新时间：判为不新鲜', () => {
    expect(
      assessRiskFreshness(
        buildProfile({
          riskEvaluatedAt: new Date(NOW - 25 * 3_600_000).toISOString(),
          updatedAt: new Date(NOW - 26 * 3_600_000).toISOString(),
        }),
        policy,
        NOW,
      ),
    ).toEqual({ fresh: false, reason: 'RISK_EVALUATED_AT_EXPIRED' });

    expect(
      assessRiskFreshness(
        buildProfile({
          riskEvaluatedAt: new Date(NOW - 3_600_000).toISOString(),
          updatedAt: new Date(NOW).toISOString(),
        }),
        policy,
        NOW,
      ),
    ).toEqual({ fresh: false, reason: 'RISK_EVALUATED_BEFORE_PROFILE_UPDATE' });
  });

  it('60s 写入容差内不误判为「早于画像更新」', () => {
    const profile = buildProfile({
      riskEvaluatedAt: new Date(NOW - 30_000).toISOString(),
      updatedAt: new Date(NOW).toISOString(),
    });
    expect(assessRiskFreshness(profile, policy, NOW).fresh).toBe(true);
  });
});

describe('风险结果指纹', () => {
  it('只对安全相关字段敏感，与顺序无关', () => {
    const cardio = {
      code: 'RISK_CARDIOVASCULAR_HISTORY' as const,
      severity: 'high' as const,
      message: '提示 A',
      requiresMedicalClearance: true,
      requiresGuardianConsent: false,
      sourceFields: ['health.conditions'],
    };
    const bmi = {
      code: 'RISK_EXTREME_BMI' as const,
      severity: 'caution' as const,
      message: '提示 B',
      requiresMedicalClearance: false,
      requiresGuardianConsent: false,
      sourceFields: ['body.weightKg'],
    };
    expect(riskFlagSignature([cardio, bmi])).toBe(riskFlagSignature([bmi, cardio]));
    expect(riskFlagSignature([cardio])).not.toBe(
      riskFlagSignature([{ ...cardio, severity: 'caution' }]),
    );
  });
});
