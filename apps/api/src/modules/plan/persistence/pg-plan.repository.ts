import { Inject, Injectable, Logger } from '@nestjs/common';
import type { Pool } from 'pg';
import { ApiError } from '../../../common/errors/api-error';
import { PG_POOL } from '../../../database/database.module';
import type { GeneratedPlan } from '../domain/plan.types';
import type { SavePlanInput } from '../plan.repository';
import { PlanRepository } from '../plan.repository';

interface PlanRow {
  plan_payload: GeneratedPlan;
}

const SELECT_PAYLOAD = 'SELECT plan_payload FROM plans';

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
        WHERE user_id = $1 AND idempotency_key = $2 AND deleted_at IS NULL
        ORDER BY created_at DESC LIMIT 1`,
      [userId, idempotencyKey],
    );
    return result.rows[0]?.plan_payload ?? null;
  }

  async save(input: SavePlanInput): Promise<GeneratedPlan> {
    const client = await this.pool.connect();
    try {
      await client.query('BEGIN');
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
           request_digest, idempotency_key, version, created_at, updated_at
         ) VALUES (
           $1, $2, $3, $4, 'active', $5,
           $6, $7, $8, $9,
           $10, $11, $12, $13::jsonb,
           $14, $15, $16, $17, $17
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
          input.idempotencyKey,
          input.plan.version,
          input.plan.createdAt,
        ],
      );
      await client.query('COMMIT');
      this.logger.log(`计划已保存 planId=${input.plan.id} version=${input.plan.version}`);
      return input.plan;
    } catch (error) {
      await client.query('ROLLBACK').catch(() => undefined);
      // 多实例并发兜底：唯一索引阻止第二条 active 计划，转成稳定业务错误
      if ((error as { code?: string }).code === '23505') {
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
