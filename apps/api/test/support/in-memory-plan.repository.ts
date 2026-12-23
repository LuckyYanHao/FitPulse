import type { GeneratedPlan } from '../../src/modules/plan/domain/plan.types';
import type { SavePlanInput, SavePlanOutcome } from '../../src/modules/plan/plan.repository';
import { PlanRepository } from '../../src/modules/plan/plan.repository';

/**
 * 测试用内存计划仓储：复刻 PgPlanRepository 的 owner 校验、active 覆盖与复用窗口语义。
 * 真实 SQL 由 test/plan.db.e2e-spec.ts 覆盖。
 */
export class InMemoryPlanRepository extends PlanRepository {
  readonly plans = new Map<string, GeneratedPlan>();
  readonly owners = new Map<string, string>();
  readonly requestDigests = new Map<string, string>();
  readonly idempotencyKeys = new Map<string, string>();
  /** 模拟并发唯一索引冲突时返回的既有计划（reused=true） */
  conflictPlan: GeneratedPlan | null = null;
  /** 测试用：强制同输入复用未命中，用于覆盖 save 的并发冲突分支 */
  disableReuse = false;

  async findActiveByUserId(userId: string): Promise<GeneratedPlan | null> {
    const active = [...this.plans.values()]
      .filter((plan) => this.owners.get(plan.id) === userId && plan.status === 'active')
      .sort((left, right) => right.createdAt.localeCompare(left.createdAt));
    return active[0] ? clone(active[0]) : null;
  }

  async findByIdForOwner(planId: string, userId: string): Promise<GeneratedPlan | null> {
    const plan = this.plans.get(planId);
    if (!plan || this.owners.get(planId) !== userId) {
      return null;
    }
    return clone(plan);
  }

  async findReusable(
    userId: string,
    profileId: string,
    profileVersion: number,
    rulesetVersion: string,
    requestDigest: string,
    sinceIso: string,
  ): Promise<GeneratedPlan | null> {
    if (this.disableReuse) {
      return null;
    }
    for (const plan of this.plans.values()) {
      if (
        this.owners.get(plan.id) === userId &&
        plan.profileId === profileId &&
        plan.profileVersion === profileVersion &&
        plan.status === 'active' &&
        plan.generationMeta.rulesetVersion === rulesetVersion &&
        this.requestDigests.get(plan.id) === requestDigest &&
        plan.createdAt >= sinceIso
      ) {
        return clone(plan);
      }
    }
    return null;
  }

  async findByIdempotencyKey(
    userId: string,
    idempotencyKey: string,
  ): Promise<GeneratedPlan | null> {
    const matches = [...this.plans.values()]
      .filter(
        (plan) =>
          this.owners.get(plan.id) === userId &&
          plan.status === 'active' &&
          this.idempotencyKeys.get(plan.id) === idempotencyKey,
      )
      .sort((left, right) => right.createdAt.localeCompare(left.createdAt));
    return matches[0] ? clone(matches[0]) : null;
  }

  async save(input: SavePlanInput): Promise<SavePlanOutcome> {
    if (this.conflictPlan) {
      const winner = clone(this.conflictPlan);
      this.conflictPlan = null;
      return { plan: winner, reused: true };
    }
    for (const [id, plan] of this.plans) {
      if (this.owners.get(id) === input.userId && plan.status === 'active') {
        this.plans.set(id, { ...plan, status: 'superseded' });
      }
    }
    this.plans.set(input.plan.id, clone(input.plan));
    this.owners.set(input.plan.id, input.userId);
    this.requestDigests.set(input.plan.id, input.requestDigest);
    if (input.idempotencyKey) {
      this.idempotencyKeys.set(input.plan.id, input.idempotencyKey);
    }
    return { plan: clone(input.plan), reused: false };
  }

  async markSuperseded(planId: string, userId: string): Promise<void> {
    const plan = this.plans.get(planId);
    if (plan && this.owners.get(planId) === userId) {
      this.plans.set(planId, { ...plan, status: 'superseded' });
    }
  }
}

function clone<T>(value: T): T {
  return structuredClone(value);
}
