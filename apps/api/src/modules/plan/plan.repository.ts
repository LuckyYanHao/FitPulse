import type { GeneratedPlan } from './domain/plan.types';

export interface SavePlanInput {
  userId: string;
  profileId: string;
  profileVersion: number;
  requestDigest: string;
  /** 生成时风险快照摘要（B-07），落库列供幂等/复用绑定与审计 */
  riskSnapshotDigest: string;
  idempotencyKey: string | null;
  plan: GeneratedPlan;
}

/**
 * 保存结果：
 * - reused=false：本次真正写入新计划；
 * - reused=true：并发唯一索引冲突，但已有计划与本次风险快照/画像/规则版本一致，
 *   按幂等回放返回，不得误报 GENERATION_IN_PROGRESS（B-07）。
 */
export interface SavePlanOutcome {
  plan: GeneratedPlan;
  reused: boolean;
}

/**
 * 计划仓储端口。
 * 所有查询强制 user_id 条件（owner 校验下沉），避免上层漏判读到他人计划。
 */
export abstract class PlanRepository {
  abstract findActiveByUserId(userId: string): Promise<GeneratedPlan | null>;

  abstract findByIdForOwner(planId: string, userId: string): Promise<GeneratedPlan | null>;

  /** 同画像版本 + 同参数 + 同规则版本，且生成时间在窗口内 → 复用 */
  abstract findReusable(
    userId: string,
    profileId: string,
    profileVersion: number,
    rulesetVersion: string,
    requestDigest: string,
    sinceIso: string,
  ): Promise<GeneratedPlan | null>;

  abstract findByIdempotencyKey(
    userId: string,
    idempotencyKey: string,
  ): Promise<GeneratedPlan | null>;

  abstract save(input: SavePlanInput): Promise<SavePlanOutcome>;

  abstract markSuperseded(planId: string, userId: string): Promise<void>;
}
