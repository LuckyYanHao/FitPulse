import {
  buildSafetyTriggerManifest,
  computeManifestChecksum,
  maxSafetyLevel,
  symptomLevel,
  validateSafetyTriggerManifest,
} from './safety-manifest';

describe('安全触发清单 safety-trigger-baseline-v1', () => {
  it('清单包含基线全部症状码、疼痛规则与冷却策略，checksum 可复算', () => {
    const manifest = buildSafetyTriggerManifest();
    expect(manifest.version).toBe('safety-trigger-v1');
    expect(manifest.baselineVersion).toBe('safety-trigger-baseline-v1');
    expect(manifest.checksum).toMatch(/^sha256:[0-9a-f]{64}$/);
    expect(computeManifestChecksum(manifest)).toBe(manifest.checksum);
    expect(manifest.symptomCodes).toEqual(
      expect.arrayContaining(['chest_pain', 'syncope', 'stroke_signs', 'pregnancy_red_flag']),
    );
    expect(manifest.cooldownPolicy).toMatchObject({ hardBlockHours: 24, confirmUntilHours: 72 });
    expect(validateSafetyTriggerManifest(manifest)).toEqual({ valid: true, reasons: [] });
  });

  it('篡改症状等级后 checksum 失效，校验失败', () => {
    const manifest = buildSafetyTriggerManifest();
    manifest.symptomRules = manifest.symptomRules.map((rule) =>
      rule.code === 'chest_pain' ? { ...rule, level: 'L2' as const } : rule,
    );
    const result = validateSafetyTriggerManifest(manifest);
    expect(result.valid).toBe(false);
    expect(result.reasons).toEqual(expect.arrayContaining(['CHECKSUM_INVALID']));
  });

  it('删除基线症状码或降低疼痛规则一律视为失效（只加严）', () => {
    const manifest = buildSafetyTriggerManifest();
    manifest.symptomCodes = manifest.symptomCodes.filter((code) => code !== 'stroke_signs');
    manifest.painRules = manifest.painRules.map((rule) =>
      rule.min === 7 ? { ...rule, level: 'L2' as const } : rule,
    );
    manifest.checksum = computeManifestChecksum(manifest);
    const result = validateSafetyTriggerManifest(manifest);
    expect(result.valid).toBe(false);
    expect(result.reasons).toEqual(
      expect.arrayContaining(['BASELINE_SYMPTOM_MISSING:stroke_signs', 'PAIN_RULE_WEAKENED:7-10']),
    );
  });

  it('等级合并只升不降；未知症状按 L3', () => {
    expect(maxSafetyLevel('L1', 'L2')).toBe('L2');
    expect(maxSafetyLevel('L3', 'L1')).toBe('L3');
    expect(symptomLevel('chest_pain')).toBe('L3');
    expect(symptomLevel('palpitations')).toBe('L2');
    expect(symptomLevel('unknown_code')).toBe('L3');
  });
});
