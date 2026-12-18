import { ApiError } from '../../common/errors/api-error';
import { InMemoryProfileRepository } from '../../../test/support/in-memory-profile.repository';
import type { CreateProfileDto } from './dto/create-profile.dto';
import { ProfileService } from './profile.service';

const USER_ID = '22222222-2222-4222-8222-222222222222';
const OTHER_USER_ID = '33333333-3333-4333-8333-333333333333';

function createDto(overrides: Partial<CreateProfileDto> = {}): CreateProfileDto {
  return {
    goal: 'fat_loss',
    experienceLevel: 'beginner',
    schedule: { sessionsPerWeek: 3, sessionMinutes: 45 },
    consent: { dataProcessingVersion: 'v1' },
    ...overrides,
  };
}

function healthWithHypertension(): CreateProfileDto['health'] {
  return {
    conditions: [{ code: 'hypertension', status: 'active', sinceYear: 2020 }],
  };
}

describe('ProfileService', () => {
  let repository: InMemoryProfileRepository;
  let service: ProfileService;

  beforeEach(() => {
    repository = new InMemoryProfileRepository();
    service = new ProfileService(repository);
  });

  it('创建最小画像：版本为 1，无敏感数据，写入创建审计', async () => {
    const profile = await service.create(USER_ID, createDto(), 'req-1');

    expect(profile.version).toBe(1);
    expect(profile.userId).toBe(USER_ID);
    expect(profile.goal).toBe('fat_loss');
    expect(profile.health.conditions).toEqual([]);
    expect(profile.riskFlags).toEqual([]);
    await expect(service.getMine(USER_ID, false, null)).resolves.toMatchObject({
      id: profile.id,
    });
    expect(repository.accessLog[0]).toMatchObject({
      action: 'profile.created',
      actorUserId: USER_ID,
      requestId: 'req-1',
    });
  });

  it('提交 S3 数据但缺少敏感数据同意时拒绝并指明字段', async () => {
    await expect(
      service.create(USER_ID, createDto({ health: healthWithHypertension() }), null),
    ).rejects.toMatchObject({
      code: 'CONSENT_REQUIRED',
      details: [{ field: 'consent.sensitiveProcessingVersion' }],
    });
  });

  it('提交 S3 数据且具有同意时创建成功并生成风险标记', async () => {
    const profile = await service.create(
      USER_ID,
      createDto({
        health: healthWithHypertension(),
        consent: { dataProcessingVersion: 'v1', sensitiveProcessingVersion: 'v1' },
      }),
      null,
    );

    expect(profile.riskFlags.map((flag) => flag.code)).toEqual(['RISK_CARDIOVASCULAR_HISTORY']);
    expect(profile.consent.sensitiveProcessingVersion).toBe('v1');
  });

  it('未成年必须有监护人同意，缺少时拒绝', async () => {
    await expect(
      service.create(USER_ID, createDto({ demographics: { birthYear: 2012 } }), null),
    ).rejects.toMatchObject({ code: 'CONSENT_REQUIRED' });

    const profile = await service.create(
      USER_ID,
      createDto({
        demographics: { birthYear: 2012 },
        consent: { dataProcessingVersion: 'v1', guardianConsentVersion: 'v1' },
      }),
      null,
    );
    expect(profile.riskFlags[0]).toMatchObject({
      code: 'RISK_UNDERAGE',
      requiresGuardianConsent: true,
    });
  });

  it('非本人画像统一按不存在处理，避免枚举', async () => {
    const profile = await service.create(USER_ID, createDto(), null);

    await expect(service.getById(OTHER_USER_ID, profile.id, false, null)).rejects.toMatchObject({
      code: 'PROFILE_NOT_FOUND',
    });
    await expect(
      service.update(OTHER_USER_ID, profile.id, { version: 1, goal: 'endurance' }, null),
    ).rejects.toMatchObject({ code: 'PROFILE_NOT_FOUND' });
  });

  it('未同意敏感数据处理时禁止读取 S3 明文，且不写读取审计', async () => {
    const profile = await service.create(USER_ID, createDto(), null);

    await expect(service.getMine(USER_ID, true, null)).rejects.toMatchObject({
      code: 'SENSITIVE_CONSENT_REQUIRED',
    });
    expect(
      repository.accessLog.filter((entry) => entry.action === 'profile.read_sensitive'),
    ).toHaveLength(0);

    const updated = await service.update(
      USER_ID,
      profile.id,
      { version: 1, consent: { dataProcessingVersion: 'v1', sensitiveProcessingVersion: 'v1' } },
      null,
    );
    expect(updated.consent.sensitiveProcessingVersion).toBe('v1');

    await expect(service.getMine(USER_ID, true, 'req-read')).resolves.toMatchObject({
      id: profile.id,
    });
    expect(repository.accessLog.at(-1)).toMatchObject({
      action: 'profile.read_sensitive',
      requestId: 'req-read',
      changedFields: [],
    });
  });

  it('PATCH 按键合并区块：只改一个字段不覆盖其他字段', async () => {
    const profile = await service.create(
      USER_ID,
      createDto({ body: { heightCm: 170, weightKg: 65, bodyFatPct: 22 } }),
      null,
    );

    const updated = await service.update(
      USER_ID,
      profile.id,
      { version: 1, body: { bodyFatPct: 20.5 } },
      'req-2',
    );

    expect(updated.body).toEqual({
      heightCm: 170,
      weightKg: 65,
      bodyFatPct: 20.5,
      waistCm: null,
      restingHeartRate: null,
    });
    expect(updated.version).toBe(2);
    expect(repository.accessLog.at(-1)).toMatchObject({
      action: 'profile.updated',
      changedFields: ['body'],
      requestId: 'req-2',
    });
  });

  it('PATCH 显式 null 清空字段，区块传 null 整块清空', async () => {
    const profile = await service.create(
      USER_ID,
      createDto({ body: { heightCm: 170, weightKg: 65 } }),
      null,
    );

    const cleared = await service.update(
      USER_ID,
      profile.id,
      { version: 1, body: { heightCm: null } },
      null,
    );
    expect(cleared.body).toEqual({
      heightCm: null,
      weightKg: 65,
      bodyFatPct: null,
      waistCm: null,
      restingHeartRate: null,
    });

    const emptied = await service.update(USER_ID, profile.id, { version: 2, body: null }, null);
    expect(emptied.body.heightCm).toBeNull();
    expect(emptied.body.weightKg).toBeNull();
  });

  it('PATCH 数组整体替换，health 传 null 清空 S3 并重算风险标记', async () => {
    const profile = await service.create(
      USER_ID,
      createDto({
        health: healthWithHypertension(),
        consent: { dataProcessingVersion: 'v1', sensitiveProcessingVersion: 'v1' },
      }),
      null,
    );

    const replaced = await service.update(
      USER_ID,
      profile.id,
      { version: 1, health: { conditions: [] } },
      null,
    );
    expect(replaced.health.conditions).toEqual([]);
    expect(replaced.riskFlags).toEqual([]);

    const restored = await service.update(
      USER_ID,
      profile.id,
      { version: 2, health: healthWithHypertension() },
      null,
    );
    expect(restored.riskFlags.map((flag) => flag.code)).toEqual(['RISK_CARDIOVASCULAR_HISTORY']);

    const cleared = await service.update(USER_ID, profile.id, { version: 3, health: null }, null);
    expect(cleared.health.conditions).toEqual([]);
    expect(cleared.riskFlags).toEqual([]);
  });

  it('版本不一致时返回冲突并带上最新版本', async () => {
    const profile = await service.create(USER_ID, createDto(), null);
    await service.update(USER_ID, profile.id, { version: 1, goal: 'endurance' }, null);

    await expect(
      service.update(USER_ID, profile.id, { version: 1, goal: 'muscle_gain' }, null),
    ).rejects.toMatchObject({
      code: 'VERSION_CONFLICT',
      details: [{ field: 'version', currentVersion: 2 }],
    });
  });

  it('不允许清空必填字段，返回字段级校验错误', async () => {
    const profile = await service.create(USER_ID, createDto(), null);

    await expect(
      service.update(USER_ID, profile.id, { version: 1, goal: null }, null),
    ).rejects.toMatchObject({
      code: 'VALIDATION_ERROR',
      details: [{ field: 'goal' }],
    });

    await expect(
      service.update(USER_ID, profile.id, { version: 1, schedule: null }, null),
    ).rejects.toMatchObject({ code: 'VALIDATION_ERROR' });

    await expect(
      service.update(USER_ID, profile.id, { version: 1, consent: null }, null),
    ).rejects.toMatchObject({ code: 'VALIDATION_ERROR' });
  });

  it('更新已有画像时若新增 S3 数据仍要求敏感数据同意', async () => {
    const profile = await service.create(USER_ID, createDto(), null);

    await expect(
      service.update(USER_ID, profile.id, { version: 1, health: healthWithHypertension() }, null),
    ).rejects.toBeInstanceOf(ApiError);
  });

  it('创建后读取返回副本，调用方修改不影响仓储状态', async () => {
    const created = await service.create(USER_ID, createDto(), null);
    created.body.heightCm = 999;

    const reloaded = await service.getMine(USER_ID, false, null);
    expect(reloaded.body.heightCm).toBeNull();
  });
});
