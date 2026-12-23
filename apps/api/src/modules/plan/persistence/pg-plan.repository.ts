import { Inject, Injectable, Logger } from '@nestjs/common';
import type { Pool } from 'pg';
import { ApiError } from '../../../common/errors/api-error';
import { PG_POOL } from '../../../database/database.module';
import type { GeneratedPlan } from '../domain/plan.types';
import type { SavePlanInput, SavePlanOutcome } from '../plan.repository';
import { PlanRepository } from '../plan.repository';

interface PlanRow {
  plan_payload: GeneratedPlan;
}

const SELECT_PAYLOAD = 'SELECT plan_payload FROM plans';

/** 计划表相关唯一索引：并发冲突按幂等回放处理，不得泛化成 GENERATION_IN_PROGRESS */
const PLAN_UNIQUE_CONSTRAINTS = new Set([
  'plans_user_active_uq',
  'plans_user_idempotency_active_uq',
]);

@Injectable()
export class PgPlanRepository extends PlanRepository {
  private readonly logger = new Logger(PgPlanRepository.name);

  constructor(@Inject(PG_POOL) private readonly pool: Pool) {
    super();
  }

  async findActiveByUserId(userId: string): Promise<GeneratedPlan | null> {
    const result = await this.pool.query<PlanRow>(
      `${SELECT_PAYLOAD}
        WHERE user_id = $1 AND status = 'active' AND deleted_at IS NULL
        ORDER BY created_at DESC LIMIT 1`,
      [userId],
    );
    return result.rows[0]?.plan_payload ?? null;
  }

  async findByIdForOwner(planId: string, userId: string): Promise<GeneratedPlan | null> {
    const result = await this.pool.query<PlanRow>(
      `${SELECT_PAYLOAD}
        WHERE id = $1 AND user_id = $2 AND deleted_at IS NULL`,
      [planId, userId],
    );
    return result.rows[0]?.plan_payload ?? null;
  }

  async findReusable(
    userId: string,
    profileId: string,
    profileVersion: number,
    rulesetVersion: string,
    requestDigest: string,
    sinceIso: string,
  ): Promise<GeneratedPlan | null> {
    const result = await this.pool.query<PlanRow>(
      `${SELECT_PAYLOAD}
        WHERE user_id = $1 AND profile_id = $2 AND profile_version = $3
          AND ruleset_version = $4 AND request_digest = $5
          AND status = 'active' AND deleted_at IS NULL AND created_at >= $6
        ORDER BY created_at DESC LIMIT 1`,
      [userId, profileId, profileVersion, rulesetVersion, requestDigest, sinceIso],
    );
    return result.rows[0]?.plan_payload ?? null;
  }

  async findByIdempotencyKey(
    userId: string,
    idempotencyKey: string,
  ): Promise<GeneratedPlan | null> {
    const result = await this.pool.query<PlanRow>(
      `${SELECT_PAYLOAD}
        WHERE user_id = $1 AND idempotency_key = $2
          AND status = 'active' AND deleted_at IS NULL
        ORDER BY created_at DESC LIMIT 1`,
      [userId, idempotencyKey],
    );
    return result.rows[0]?.plan_payload ?? null;
  }

  async save(input: SavePlanInput): Promise<SavePlanOutcome> {
    const client = await this.pool.connect();
    try {
      await client.query('BEGIN');
      // 同一用户的计划写入串行化：避免并发事务把先写入的 active 计划再次 supersede，
      // 导致同键请求各自拿到不同 planId（B-07 幂等语义）
      await client.query('SELECT pg_advisory_xact_lock(hashtext($1)::bigint)', [input.userId]);
      if (input.idempotencyKey) {
        const existing = await client.query<PlanRow>(
          `${SELECT_PAYLOAD}
            WHERE user_id = $1 AND idempotency_key = $2 AND risk_snapshot_digest = $3
              AND profile_version = $4 AND status = 'active' AND deleted_at IS NULL
            LIMIT 1`,
          [input.userId, input.idempotencyKey, input.riskSnapshotDigest, input.profileVersion],
        );
        if (existing.rows[0]) {
          await client.query('COMMIT');
          return { plan: existing.rows[0].plan_payload, reused: true };
        }
      }
      await client.query(
        `UPDATE plans SET status = 'superseded', updated_at = now()
          WHERE user_id = $1 AND status = 'active' AND deleted_at IS NULL`,
        [input.userId],
      );
      await client.query(
        `INSERT INTO plans (
           id, user_id, profile_id, profile_version, status, generator,
           ruleset_version, prompt_version, generation_trace_id, input_digest,
           restriction_level, goal, goal_cycle_weeks, plan_payload,
           request_digest, risk_snapshot_digest, restriction_snapshot, idempotency_key,
           version, created_at, updated_at
         ) VALUES (
           $1, $2, $3, $4, 'active', $5,
           $6, $7, $8, $9,
           $10, $11, $12, $13::jsonb,
           $14, $15, $16::jsonb, $17, $18, $19, $19
         )`,
        [
          input.plan.id,
          input.userId,
          input.profileId,
          input.profileVersion,
          input.plan.generator,
          input.plan.generationMeta.rulesetVersion,
          input.plan.generationMeta.promptVersion,
          input.plan.generationMeta.generationTraceId,
          input.plan.generationMeta.inputDigest,
          input.plan.restrictionLevel,
          input.plan.goal,
          input.plan.goalCycleWeeks,
          JSON.stringify(input.plan),
          input.requestDigest,
          input.riskSnapshotDigest,
          input.plan.generationMeta.restrictionSnapshot
            ? JSON.stringify(input.plan.generationMeta.restrictionSnapshot)
            : null,
          input.idempotencyKey,
          input.plan.version,
          input.plan.createdAt,
        ],
      );
      await client.query('COMMIT');
      this.logger.log(`计划已保存 planId=${input.plan.id} version=${input.plan.version}`);
      return { plan: input.plan, reused: false };
    } catch (error) {
      await client.query('ROLLBACK').catch(() => undefined);
      // 并发唯一索引：只有计划表已知唯一约束才按幂等回放处理；
      // 其他 23505（如主键冲突/迁移遗留索引）不得误报 GENERATION_IN_PROGRESS（B-07）
      if (isPlanUniqueViolation(error)) {
        const existing = await this.findActiveByUserId(input.userId);
        if (existing && isSamePlanInput(existing, input)) {
          return { plan: existing, reused: true };
        }
        throw ApiError.generationInProgress();
      }
      throw error;
    } finally {
      client.release();
    }
  }

  async markSuperseded(planId: string, userId: string): Promise<void> {
    await this.pool.query(
      `UPDATE plans SET status = 'superseded', updated_at = now()
        WHERE id = $1 AND user_id = $2 AND status = 'active'`,
      [planId, userId],
    );
  }
}

function isPlanUniqueViolation(error: unknown): boolean {
  if (typeof error !== 'object' || error === null) {
    return false;
  }
  const candidate = error as { code?: string; constraint?: string; message?: string };
  if (candidate.code !== '23505') {
    return false;
  }
  if (candidate.constraint && PLAN_UNIQUE_CONSTRAINTS.has(candidate.constraint)) {
    return true;
  }
  return [...PLAN_UNIQUE_CONSTRAINTS].some((name) => candidate.message?.includes(name));
}

/** 并发冲突时仅当画像版本、规则版本与风险快照都一致才可幂等回放（B-07） */
function isSamePlanInput(existing: GeneratedPlan, input: SavePlanInput): boolean {
  return (
    existing.profileVersion === input.profileVersion &&
    existing.generationMeta.rulesetVersion === input.plan.generationMeta.rulesetVersion &&
    existing.generationMeta.riskSnapshotDigest === input.riskSnapshotDigest
  );
}
