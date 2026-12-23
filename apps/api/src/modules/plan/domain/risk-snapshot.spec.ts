import { buildProfile, buildRiskFlag } from '../../../../test/support/profile-fixture';
import { buildRiskSnapshot, computeRiskSnapshotDigest } from './risk-snapshot';

describe('计划风险快照（B-07）', () => {
  const base = buildProfile({
    riskFlags: [buildRiskFlag('RISK_MUSCULOSKELETAL_INJURY', { severity: 'caution' })],
    riskDigest: 'a'.repeat(64),
    riskEvaluatedAt: '2026-12-23T00:00:00.000Z',
  });

  it('快照包含版本、评估时间、内容摘要与风险码', () => {
    const snapshot = buildRiskSnapshot(base, 'rules-v1');
    expect(snapshot).toEqual({
      riskRulesetVersion: 'risk-rules-v1',
      riskEvaluatedAt: '2026-12-23T00:00:00.000Z',
      riskDigest: 'a'.repeat(64),
      riskCodes: ['RISK_MUSCULOSKELETAL_INJURY'],
      maxSeverity: 'caution',
      requiresMedicalClearance: true,
      planRulesetVersion: 'rules-v1',
    });
  });

  it('自动重算后即使风险码不变，评估时间变化也会改变快照摘要', () => {
    const before = computeRiskSnapshotDigest(buildRiskSnapshot(base, 'rules-v1'), 'secret');
    const after = computeRiskSnapshotDigest(
      buildRiskSnapshot(
        { ...base, riskEvaluatedAt: '2026-12-23T01:00:00.000Z' },
        'rules-v1',
      ),
      'secret',
    );
    expect(after).not.toBe(before);
    expect(before).toMatch(/^[0-9a-f]{64}$/);
  });

  it('风险元数据不完整时拒绝构建快照', () => {
    expect(() => buildRiskSnapshot({ ...base, riskDigest: null }, 'rules-v1')).toThrow(
      /风险元数据不完整/,
    );
  });
});
