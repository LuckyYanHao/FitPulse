import type { GeneratedPlan } from './domain/plan.types';

export interface SavePlanInput {
  userId: string;
  profileId: string;
  profileVersion: number;
  requestDigest: string;
  idempotencyKey: string | null;
  plan: GeneratedPlan;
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

  abstract save(input: SavePlanInput): Promise<GeneratedPlan>;

  abstract markSuperseded(planId: string, userId: string): Promise<void>;
}
