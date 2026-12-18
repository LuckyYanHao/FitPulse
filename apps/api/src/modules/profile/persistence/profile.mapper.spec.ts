import { ConfigService } from '@nestjs/config';
import type { AppConfig } from '../../../config/configuration';
import { FieldCipherService, sensitivePayloadAad } from '../crypto/field-cipher.service';
import { createEmptySpecialCategories } from '../domain/profile.types';
import { encodeSensitivePayload, mapRowToProfile } from './profile.mapper';
import type { ProfileRow } from './profile.mapper';

const KEY = Buffer.alloc(32, 7).toString('base64');

function createCipher(): FieldCipherService {
  const config = new ConfigService<AppConfig>({
    profileEncryptionKey: KEY,
    profileEncryptionKeyPrevious: null,
    profileEncryptionKeyVersion: 1,
  }) as unknown as ConfigService<AppConfig, true>;
  return new FieldCipherService(config);
}

const PROFILE_ID = '11111111-1111-4111-8111-111111111111';

function buildRow(overrides: Partial<ProfileRow> = {}): ProfileRow {
  return {
    id: PROFILE_ID,
    user_id: '22222222-2222-4222-8222-222222222222',
    status: 'active',
    goal: 'fat_loss',
    goal_cycle_weeks: 8,
    experience_level: 'beginner',
    sessions_per_week: 3,
    session_minutes: 45,
    birth_year: 1990,
    sex: 'female',
    height_cm: '170.0',
    weight_kg: '65.0',
    body_fat_pct: null,
    waist_cm: null,
    resting_heart_rate: null,
    sensitive_payload: null,
    sensitive_key_version: null,
    sensitive_schema_version: 1,
    data_processing_consent_version: 'v1',
    sensitive_processing_consent_version: null,
    guardian_consent_version: null,
    consent_updated_at: '2026-12-18T00:00:00.000Z',
    risk_ruleset_version: 'risk-rules-v1',
    risk_evaluated_at: '2026-12-18T00:00:00.000Z',
    risk_digest: null,
    version: 1,
    created_at: '2026-12-18T00:00:00.000Z',
    updated_at: '2026-12-18T00:00:00.000Z',
    ...overrides,
  };
}

describe('profile.mapper 向后兼容', () => {
  const cipher = createCipher();

  it('旧版加密 payload（无心血管症状字段）解码为空数组，不报错', () => {
    const legacyPayload = {
      health: {
        conditions: [{ code: 'hypertension', status: 'active', sinceYear: 2020, note: null }],
        medications: [],
        injuries: [],
        vitals: { systolicBp: null, diastolicBp: null, fastingGlucoseMmol: null },
        reproductive: { pregnancyStatus: null },
        eatingBehavior: { selfReportedDisorder: null },
      },
      specialCategories: {},
    };
    const row = buildRow({
      sensitive_payload: cipher.encrypt(
        JSON.stringify(legacyPayload),
        sensitivePayloadAad(PROFILE_ID),
      ),
      sensitive_key_version: 1,
    });

    const profile = mapRowToProfile(row, [], cipher);

    expect(profile.health.cardiovascularSymptoms).toEqual([]);
    expect(profile.health.doctorRestriction).toEqual({ restricted: null, note: null });
    expect(profile.health.surgeryRecencyWeeks).toBeNull();
    expect(profile.health.conditions).toHaveLength(1);
    expect(profile.goalCycleWeeks).toBe(8);
  });

  it('写入时症状随 S3 payload 加密，解密后保持一致', () => {
    const encoded = encodeSensitivePayload(
      {
        health: {
          conditions: [],
          medications: [],
          injuries: [],
          vitals: { systolicBp: null, diastolicBp: null, fastingGlucoseMmol: null },
          reproductive: { pregnancyStatus: null },
          eatingBehavior: { selfReportedDisorder: null },
          cardiovascularSymptoms: ['chest_pain', 'syncope'],
          doctorRestriction: { restricted: true, note: '医生说暂缓剧烈运动' },
          surgeryRecencyWeeks: 4,
        },
        specialCategories: createEmptySpecialCategories(),
      },
      cipher,
      PROFILE_ID,
    );

    expect(encoded.payload).not.toContain('chest_pain');
    expect(encoded.payload).not.toContain('医生说暂缓剧烈运动');
    expect(encoded.schemaVersion).toBe(3);
    const profile = mapRowToProfile(
      buildRow({
        sensitive_payload: encoded.payload,
        sensitive_key_version: encoded.keyVersion,
        sensitive_schema_version: encoded.schemaVersion,
      }),
      [],
      cipher,
    );
    expect(profile.health.cardiovascularSymptoms).toEqual(['chest_pain', 'syncope']);
    expect(profile.health.doctorRestriction).toEqual({
      restricted: true,
      note: '医生说暂缓剧烈运动',
    });
    expect(profile.health.surgeryRecencyWeeks).toBe(4);
  });

  it('目标周期只接受 4/8/12，异常历史值按未填写处理', () => {
    expect(
      mapRowToProfile(buildRow({ goal_cycle_weeks: 5 }), [], cipher).goalCycleWeeks,
    ).toBeNull();
    expect(
      mapRowToProfile(buildRow({ goal_cycle_weeks: null }), [], cipher).goalCycleWeeks,
    ).toBeNull();
    expect(mapRowToProfile(buildRow({ goal_cycle_weeks: 12 }), [], cipher).goalCycleWeeks).toBe(12);
  });
});
