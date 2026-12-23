import type { Pool } from 'pg';
import { ApiError } from '../../../common/errors/api-error';
import type { GeneratedPlan } from '../domain/plan.types';
import { PgPlanRepository } from './pg-plan.repository';

function buildPlan(overrides: Partial<GeneratedPlan> = {}): GeneratedPlan {
  const now = new Date().toISOString();
  return {
    id: '11111111-1111-4111-8111-111111111111',
    profileId: '22222222-2222-4222-8222-222222222222',
    profileVersion: 1,
    status: 'active',
    generator: 'rule_baseline',
    generationMeta: {
      rulesetVersion: 'rules-v1',
      promptVersion: 'prompt-v1',
      generationTraceId: 'trace',
      generatedAt: now,
      inputDigest: 'b'.repeat(64),
      generator: 'rule_baseline',
      generationSource: 'rule_baseline',
      riskSnapshotDigest: 'a'.repeat(64),
    },
    rulesetVersion: 'rules-v1',
    goal: 'fat_loss',
    goalCycleWeeks: 8,
    restrictionLevel: 'none',
    restrictions: [],
    weeks: [],
    explanations: [],
    disclaimer: '不构成医疗诊断',
    version: 1,
    createdAt: now,
    updatedAt: now,
    ...overrides,
  };
}

function buildInput(plan: GeneratedPlan) {
  return {
    userId: '33333333-3333-4333-8333-333333333333',
    profileId: plan.profileId,
    profileVersion: plan.profileVersion,
    requestDigest: 'c'.repeat(64),
    riskSnapshotDigest: plan.generationMeta.riskSnapshotDigest!,
    idempotencyKey: 'idem-key-0001',
    plan,
  };
}

/** 只实现 save 路径需要的连接与查询 */
function buildPool(options: {
  insertError?: { code: string; constraint?: string; message?: string };
  activePlan?: GeneratedPlan | null;
  precheckPlan?: GeneratedPlan | null;
}): Pool {
  const client = {
    query: jest.fn(async (sql: string) => {
      if (sql.includes('idempotency_key = $2 AND risk_snapshot_digest = $3')) {
        return { rows: options.precheckPlan ? [{ plan_payload: options.precheckPlan }] : [] };
      }
      if (sql.includes('INSERT INTO plans')) {
        throw options.insertError ?? new Error('unexpected insert');
      }
      if (sql.includes('SELECT plan_payload')) {
        return { rows: options.activePlan ? [{ plan_payload: options.activePlan }] : [] };
      }
      return { rows: [] };
    }),
    release: jest.fn(),
  };
  return {
    connect: jest.fn(async () => client),
    query: jest.fn(async (sql: string) => ({
      rows:
        options.activePlan && sql.includes('SELECT plan_payload')
          ? [{ plan_payload: options.activePlan }]
          : [],
    })),
  } as unknown as Pool;
}

describe('PgPlanRepository 并发唯一索引处理（B-07）', () => {
  it('同一用户串行化后已存在同键同快照 active 计划：直接幂等回放，不覆盖', async () => {
    const plan = buildPlan();
    const existing = buildPlan({ id: '77777777-7777-4777-8777-777777777777' });
    const repository = new PgPlanRepository(
      buildPool({ precheckPlan: existing, activePlan: existing }),
    );

    const outcome = await repository.save(buildInput(plan));

    expect(outcome.reused).toBe(true);
    expect(outcome.plan.id).toBe(existing.id);
  });

  it('同风险快照的 active 唯一冲突：按幂等回放返回既有计划，不报 GENERATION_IN_PROGRESS', async () => {
    const plan = buildPlan();
    const existing = buildPlan({ id: '44444444-4444-4444-8444-444444444444' });
    const repository = new PgPlanRepository(
      buildPool({
        insertError: { code: '23505', constraint: 'plans_user_active_uq' },
        activePlan: existing,
      }),
    );

    const outcome = await repository.save(buildInput(plan));

    expect(outcome.reused).toBe(true);
    expect(outcome.plan.id).toBe(existing.id);
  });

  it('同幂等键的 active 唯一冲突：按幂等回放返回既有计划', async () => {
    const plan = buildPlan();
    const existing = buildPlan({ id: '55555555-5555-4555-8555-555555555555' });
    const repository = new PgPlanRepository(
      buildPool({
        insertError: { code: '23505', constraint: 'plans_user_idempotency_active_uq' },
        activePlan: existing,
      }),
    );

    const outcome = await repository.save(buildInput(plan));

    expect(outcome.reused).toBe(true);
    expect(outcome.plan.id).toBe(existing.id);
  });

  it('风险快照不一致的并发冲突：不得回放旧计划，按并发生成拒绝', async () => {
    const plan = buildPlan();
    const incompatible = buildPlan({
      id: '66666666-6666-4666-8666-666666666666',
      generationMeta: {
        ...buildPlan().generationMeta,
        riskSnapshotDigest: 'd'.repeat(64),
      },
    });
    const repository = new PgPlanRepository(
      buildPool({
        insertError: { code: '23505', constraint: 'plans_user_active_uq' },
        activePlan: incompatible,
      }),
    );

    await expect(repository.save(buildInput(plan))).rejects.toMatchObject({
      code: 'GENERATION_IN_PROGRESS',
    });
  });

  it('非计划唯一索引的 23505：原样抛出，不误报 GENERATION_IN_PROGRESS', async () => {
    const plan = buildPlan();
    const repository = new PgPlanRepository(
      buildPool({
        insertError: { code: '23505', constraint: 'plans_pkey', message: 'duplicate key' },
        activePlan: null,
      }),
    );

    await expect(repository.save(buildInput(plan))).rejects.not.toBeInstanceOf(ApiError);
  });
});

describe('PgPlanRepository 幂等查询（N-15）', () => {
  it('findByIdempotencyKey 只命中 active 计划，避免回放 superseded 计划', async () => {
    const query = jest.fn(async () => ({ rows: [] }));
    const repository = new PgPlanRepository({ query } as unknown as Pool);

    await repository.findByIdempotencyKey(
      '33333333-3333-4333-8333-333333333333',
      'idem-key-0001',
    );

    const sql = (query.mock.calls[0] as unknown as [string])[0];
    expect(sql).toContain("status = 'active'");
  });
});
