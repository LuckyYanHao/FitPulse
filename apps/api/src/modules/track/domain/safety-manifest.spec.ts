import {
  buildSafetyTriggerManifest,
  computeManifestChecksum,
  maxSafetyLevel,
  signManifest,
  symptomLevel,
  validateSafetyTriggerManifest,
  verifyManifestSignature,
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

  it('N-01：清单带签名元数据与红旗全量，验签通过', () => {
    const manifest = buildSafetyTriggerManifest();
    expect(manifest.signatureAlgorithm).toBe('Ed25519');
    expect(manifest.keyId).toBe('safety-key-2026-01');
    expect(manifest.signature).toMatch(/^base64:/);
    expect(manifest.issuedAt).toBeTruthy();
    expect(manifest.degraded).toBe(false);
    expect(manifest.redFlags.map((rule) => rule.code)).toEqual(
      expect.arrayContaining(['chest_pain', 'syncope', 'pregnancy_red_flag']),
    );
    expect(verifyManifestSignature(manifest)).toEqual({ valid: true, errorType: null });
  });

  it('N-01：签名被篡改 / keyId 未知时验签失败', () => {
    const tampered = buildSafetyTriggerManifest();
    tampered.signature = `${tampered.signature?.slice(0, -4)}AAAA`;
    expect(verifyManifestSignature(tampered)).toEqual({
      valid: false,
      errorType: 'SIGNATURE_INVALID',
    });

    const unknownKey = buildSafetyTriggerManifest();
    unknownKey.keyId = 'unknown-key';
    expect(verifyManifestSignature(unknownKey)).toEqual({ valid: false, errorType: 'KEY_UNKNOWN' });
  });

  it('N-01：疼痛 0–10 覆盖缺口与清单超 64KB 均视为无效', () => {
    const gap = buildSafetyTriggerManifest();
    gap.painRules = gap.painRules.filter((rule) => rule.max !== 10);
    gap.checksum = computeManifestChecksum(gap);
    const result = validateSafetyTriggerManifest(signManifest(gap));
    expect(result.valid).toBe(false);
    expect(result.reasons).toEqual(expect.arrayContaining(['PAIN_COVERAGE_GAP:10']));

    const oversized = buildSafetyTriggerManifest();
    oversized.symptomRules = [
      ...oversized.symptomRules,
      ...Array.from({ length: 2000 }, (_, index) => ({
        code: `extra_symptom_${index}`,
        level: 'L3' as const,
      })),
    ];
    oversized.checksum = computeManifestChecksum(oversized);
    const oversizedResult = validateSafetyTriggerManifest(signManifest(oversized));
    expect(oversizedResult.reasons).toContain('MANIFEST_TOO_LARGE');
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
