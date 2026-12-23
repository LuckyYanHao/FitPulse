import { Inject, Injectable, Logger } from '@nestjs/common';
import { randomUUID } from 'node:crypto';
import type { Pool, PoolClient } from 'pg';
import { PG_POOL } from '../../../database/database.module';
import { ApiError } from '../../../common/errors/api-error';
import { maskId } from '../../../common/logging/redaction';
import { FieldCipherService } from '../crypto/field-cipher.service';
import type {
  Profile,
  ProfileAccessEvent,
  ProfileWritableState,
  RiskEvaluationMetadata,
  RiskFlag,
  RiskHistoryEvent,
} from '../domain/profile.types';
import { RISK_HISTORY_WINDOW_MS, buildRiskHistoryEvent } from '../domain/risk-history';
import type { RiskEventAudit } from '../domain/risk-history';
import type {
  ProfileAuditContext,
  ProfileErasureCounts,
  ProfileErasureReceipt,
  ProfileUpdateResult,
  RiskMetadataRefresh,
  RiskMetadataRefreshResult,
} from '../profile.repository';
import { ERASURE_SCOPE, ProfileRepository } from '../profile.repository';
import { encodeSensitivePayload, mapRiskHistoryRow, mapRowToProfile } from './profile.mapper';
import type { ProfileRow, RiskFlagRow, RiskHistoryRow } from './profile.mapper';

const SELECT_COLUMNS = `
  id, user_id, status, goal, goal_cycle_weeks, experience_level, sessions_per_week, session_minutes,
  birth_year, sex, height_cm, weight_kg, body_fat_pct, waist_cm, resting_heart_rate,
  sensitive_payload, sensitive_key_version, sensitive_schema_version,
  data_processing_consent_version, sensitive_processing_consent_version, guardian_consent_version,
  consent_updated_at, risk_ruleset_version, risk_evaluated_at, risk_digest, version, created_at, updated_at
`;

const INSERT_PROFILE = `
  INSERT INTO profiles (
    id, user_id, status, goal, goal_cycle_weeks, experience_level, sessions_per_week, session_minutes,
    birth_year, sex, height_cm, weight_kg, body_fat_pct, waist_cm, resting_heart_rate,
    sensitive_payload, sensitive_key_version, sensitive_schema_version,
    data_processing_consent_version, sensitive_processing_consent_version, guardian_consent_version,
    consent_updated_at, risk_ruleset_version, risk_evaluated_at, risk_digest
  ) VALUES (
    $1, $2, 'active', $3, $4, $5, $6, $7,
    $8, $9, $10, $11, $12, $13, $14,
    $15, $16, $17,
    $18, $19, $20,
    $21, $22, $23, $24
  )
  RETURNING ${SELECT_COLUMNS}
`;

const UPDATE_PROFILE = `
  UPDATE profiles SET
    goal = $3,
    goal_cycle_weeks = $4,
    experience_level = $5,
    sessions_per_week = $6,
    session_minutes = $7,
    birth_year = $8,
    sex = $9,
    height_cm = $10,
    weight_kg = $11,
    body_fat_pct = $12,
    waist_cm = $13,
    resting_heart_rate = $14,
    sensitive_payload = $15,
    sensitive_key_version = $16,
    sensitive_schema_version = $17,
    data_processing_consent_version = $18,
    sensitive_processing_consent_version = $19,
    guardian_consent_version = $20,
    consent_updated_at = $21,
    risk_ruleset_version = $22,
    risk_evaluated_at = $23,
    risk_digest = $24,
    version = version + 1,
    updated_at = now()
  WHERE id = $1 AND user_id = $2 AND deleted_at IS NULL AND version = $25
  RETURNING ${SELECT_COLUMNS}
`;

const UNIQUE_VIOLATION = '23505';

/**
 * 自动重算写回：只更新风险元数据，不递增 version / 不修改 updated_at。
 * CAS（H-15）：同时匹配读取时的 version + risk_evaluated_at + risk_digest，
 * 任一被并发写入改变都不覆盖，避免滚动发布 last-writer-wins。
 */
const REFRESH_RISK_METADATA = `
  UPDATE profiles SET
    risk_ruleset_version = $3,
    risk_evaluated_at = $4,
    risk_digest = $5
  WHERE id = $1 AND user_id = $2 AND deleted_at IS NULL
    AND version = $6
    AND date_trunc('milliseconds', risk_evaluated_at) IS NOT DISTINCT FROM date_trunc('milliseconds', $7::timestamptz)
    AND risk_digest IS NOT DISTINCT FROM $8
  RETURNING ${SELECT_COLUMNS}
`;

const SELECT_RISK_HISTORY = `
  SELECT id, risk_ruleset_version, risk_evaluated_at, risk_digest,
         max_severity, requires_medical_clearance, risk_codes, source,
         trigger_reason, trigger_source, previous_risk_codes, previous_max_severity,
         previous_risk_digest, actor, request_id, created_at
    FROM profile_risk_events
   WHERE profile_id = $1 AND created_at >= $2
   ORDER BY created_at DESC, id DESC
`;

@Injectable()
export class PgProfileRepository extends ProfileRepository {
  private readonly logger = new Logger(PgProfileRepository.name);

  constructor(
    @Inject(PG_POOL) private readonly pool: Pool,
    private readonly cipher: FieldCipherService,
  ) {
    super();
  }

  async findByUserId(userId: string): Promise<Profile | null> {
    const result = await this.pool.query<ProfileRow>(
      `SELECT ${SELECT_COLUMNS} FROM profiles WHERE user_id = $1 AND deleted_at IS NULL`,
      [userId],
    );
    return this.hydrate(result.rows[0]);
  }

  async findByIdForOwner(profileId: string, userId: string): Promise<Profile | null> {
    const result = await this.pool.query<ProfileRow>(
      `SELECT ${SELECT_COLUMNS} FROM profiles
        WHERE id = $1 AND user_id = $2 AND deleted_at IS NULL`,
      [profileId, userId],
    );
    return this.hydrate(result.rows[0]);
  }

  async create(
    state: ProfileWritableState,
    flags: RiskFlag[],
    risk: RiskEvaluationMetadata,
    userId: string,
    audit: ProfileAuditContext,
  ): Promise<Profile> {
    const profileId = randomUUID();
    const encoded = encodeSensitivePayload(state, this.cipher, profileId);
    const client = await this.pool.connect();

    try {
      await client.query('BEGIN');
      const inserted = await client.query<ProfileRow>(INSERT_PROFILE, [
        profileId,
        userId,
        state.goal,
        state.goalCycleWeeks,
        state.experienceLevel,
        state.schedule.sessionsPerWeek,
        state.schedule.sessionMinutes,
        state.demographics.birthYear,
        state.demographics.sex,
        state.body.heightCm,
        state.body.weightKg,
        state.body.bodyFatPct,
        state.body.waistCm,
        state.body.restingHeartRate,
        encoded.payload,
        encoded.keyVersion,
        encoded.schemaVersion,
        state.consent.dataProcessingVersion,
        state.consent.sensitiveProcessingVersion,
        state.consent.guardianConsentVersion,
        state.consent.updatedAt,
        risk.riskRulesetVersion,
        risk.riskEvaluatedAt,
        risk.riskDigest,
      ]);

      await this.replaceRiskFlags(client, profileId, flags);
      const riskHistory = await this.appendRiskHistory(
        client,
        profileId,
        userId,
        flags,
        risk,
        'profile_created',
        {
          triggerReason: 'PROFILE_CREATED',
          triggerSource: 'profile_create',
          previousRiskCodes: [],
          previousMaxSeverity: 'none',
          previousRiskDigest: null,
          actor: userId,
          requestId: audit.requestId,
        },
      );
      await this.appendAudit(client, {
        profileId,
        actorUserId: userId,
        action: 'profile.created',
        changedFields: [],
        requestId: audit.requestId,
      });
      await client.query('COMMIT');

      const row = inserted.rows[0];
      if (!row) {
        throw new Error('创建画像后未返回记录');
      }
      this.logger.log(`画像已创建 profileId=${maskId(profileId)} actor=${maskId(userId)}`);
      return mapRowToProfile(row, toFlagRows(flags), this.cipher, riskHistory);
    } catch (error) {
      await safeRollback(client);
      if (isUniqueViolation(error)) {
        throw ApiError.profileAlreadyExists();
      }
      throw error;
    } finally {
      client.release();
    }
  }

  async update(
    profileId: string,
    userId: string,
    expectedVersion: number,
    state: ProfileWritableState,
    flags: RiskFlag[],
    risk: RiskEvaluationMetadata,
    audit: ProfileAuditContext,
  ): Promise<ProfileUpdateResult> {
    const encoded = encodeSensitivePayload(state, this.cipher, profileId);
    const client = await this.pool.connect();

    try {
      await client.query('BEGIN');
      const current = await client.query<{ version: number }>(
        `SELECT version FROM profiles
          WHERE id = $1 AND user_id = $2 AND deleted_at IS NULL
          FOR UPDATE`,
        [profileId, userId],
      );

      const currentRow = current.rows[0];
      if (!currentRow) {
        await client.query('ROLLBACK');
        return { status: 'not_found' };
      }
      if (currentRow.version !== expectedVersion) {
        await client.query('ROLLBACK');
        return { status: 'conflict', currentVersion: currentRow.version };
      }

      // 先读取旧风险摘要，再更新画像（否则 risk_digest 已被覆盖，审计会丢失重算前值）
      const previous = await this.readPreviousRiskSummary(client, profileId);

      const updated = await client.query<ProfileRow>(UPDATE_PROFILE, [
        profileId,
        userId,
        state.goal,
        state.goalCycleWeeks,
        state.experienceLevel,
        state.schedule.sessionsPerWeek,
        state.schedule.sessionMinutes,
        state.demographics.birthYear,
        state.demographics.sex,
        state.body.heightCm,
        state.body.weightKg,
        state.body.bodyFatPct,
        state.body.waistCm,
        state.body.restingHeartRate,
        encoded.payload,
        encoded.keyVersion,
        encoded.schemaVersion,
        state.consent.dataProcessingVersion,
        state.consent.sensitiveProcessingVersion,
        state.consent.guardianConsentVersion,
        state.consent.updatedAt,
        risk.riskRulesetVersion,
        risk.riskEvaluatedAt,
        risk.riskDigest,
        expectedVersion,
      ]);

      const row = updated.rows[0];
      if (!row) {
        await client.query('ROLLBACK');
        return { status: 'conflict', currentVersion: expectedVersion + 1 };
      }

      await this.replaceRiskFlags(client, profileId, flags);
      const riskHistory = await this.appendRiskHistory(
        client,
        profileId,
        userId,
        flags,
        risk,
        'profile_updated',
        {
          triggerReason: 'PROFILE_UPDATED',
          triggerSource: 'profile_update',
          previousRiskCodes: previous.codes,
          previousMaxSeverity: previous.maxSeverity,
          previousRiskDigest: previous.riskDigest,
          actor: userId,
          requestId: audit.requestId,
        },
      );
      await this.appendAudit(client, {
        profileId,
        actorUserId: userId,
        action: 'profile.updated',
        changedFields: audit.changedFields,
        requestId: audit.requestId,
      });
      await client.query('COMMIT');

      this.logger.log(`画像已更新 profileId=${maskId(profileId)} actor=${maskId(userId)}`);
      return {
        status: 'updated',
        profile: mapRowToProfile(row, toFlagRows(flags), this.cipher, riskHistory),
      };
    } catch (error) {
      await safeRollback(client);
      throw error;
    } finally {
      client.release();
    }
  }

  async recordAccess(event: ProfileAccessEvent): Promise<void> {
    await this.pool.query(
      `INSERT INTO profile_access_log (profile_id, actor_user_id, action, changed_fields, request_id)
       VALUES ($1, $2, $3, $4, $5)`,
      [event.profileId, event.actorUserId, event.action, event.changedFields, event.requestId],
    );
  }

  /**
   * 计划生成/训练开始前的自动重算写回（R-PLAN-003）：
   * - 风险标记整体替换为本次重算结果，画像业务字段不动；
   * - 追加一条 `auto_reevaluation` 风险历史，保留「何时、按什么版本重算、命中哪些风险码」的审计；
   * - version 不递增：自动重算不是用户画像变更，不得让既有计划变成 PROFILE_CHANGED；
   * - CAS 同时匹配 risk_evaluated_at / risk_digest，冲突时不覆盖，交由服务层重新读取判定。
   */
  async refreshRiskMetadata(input: RiskMetadataRefresh): Promise<RiskMetadataRefreshResult> {
    const client = await this.pool.connect();
    try {
      await client.query('BEGIN');
      const updated = await client.query<ProfileRow>(REFRESH_RISK_METADATA, [
        input.profileId,
        input.userId,
        input.risk.riskRulesetVersion,
        input.risk.riskEvaluatedAt,
        input.risk.riskDigest,
        input.expectedVersion,
        input.expectedRiskEvaluatedAt,
        input.expectedRiskDigest,
      ]);
      const row = updated.rows[0];
      if (!row) {
        await client.query('ROLLBACK');
        const current = await this.pool.query<{ version: number }>(
          `SELECT version FROM profiles
            WHERE id = $1 AND user_id = $2 AND deleted_at IS NULL`,
          [input.profileId, input.userId],
        );
        const currentRow = current.rows[0];
        if (!currentRow || currentRow.version !== input.expectedVersion) {
          return { status: 'not_found' };
        }
        return { status: 'cas_conflict' };
      }

      await this.replaceRiskFlags(client, input.profileId, input.flags);
      const riskHistory = await this.appendRiskHistory(
        client,
        input.profileId,
        input.userId,
        input.flags,
        input.risk,
        'auto_reevaluation',
        {
          triggerReason: input.audit.triggerReason,
          triggerSource: input.audit.triggerSource,
          previousRiskCodes: input.audit.previousRiskCodes,
          previousMaxSeverity: input.audit.previousMaxSeverity,
          previousRiskDigest: input.audit.previousRiskDigest,
          actor: input.audit.actor,
          requestId: input.audit.requestId,
        },
      );
      await client.query('COMMIT');

      this.logger.log(
        `风险元数据已自动重算 profileId=${maskId(input.profileId)} version=${input.expectedVersion} trigger=${input.audit.triggerSource} reason=${input.audit.triggerReason} flags=${input.flags.length}`,
      );
      return {
        status: 'updated',
        profile: mapRowToProfile(row, toFlagRows(input.flags), this.cipher, riskHistory),
      };
    } catch (error) {
      await safeRollback(client);
      throw error;
    } finally {
      client.release();
    }
  }

  /**
   * 画像硬删除（R-PROFILE-001 F-11）：
   * - 按 user_id 加事务级 advisory lock，串行化同一用户的并发删除，保证只写一条删除审计；
   * - 按 user_id 删除**全部**画像（含历史软删行），避免软删画像与派生训练数据残留（B-01）；
   * - profiles 物理删除后由外键 CASCADE 清理风险标记、访问日志、计划、会话、组记录与安全事件；
   * - 审计表 profile_erasure_log 无外键，画像删除后仍保留，且只含计数与追踪 ID（无健康值）。
   */
  async eraseByUserId(userId: string, requestId: string | null): Promise<ProfileErasureReceipt> {
    const client = await this.pool.connect();
    try {
      await client.query('BEGIN');
      await client.query('SELECT pg_advisory_xact_lock(hashtext($1)::bigint)', [userId]);

      const owned = await client.query<{ id: string; deleted_at: Date | null }>(
        `SELECT id, deleted_at FROM profiles
          WHERE user_id = $1
          FOR UPDATE`,
        [userId],
      );
      const requestedAt = new Date().toISOString();

      const ownedProfiles = owned.rows;
      if (ownedProfiles.length === 0) {
        const prior = await client.query<ErasureLogRow>(
          `SELECT id, profile_id, scope, deleted_profiles, deleted_plans, deleted_sessions,
                  deleted_set_logs, deleted_safety_events, created_at
             FROM profile_erasure_log
            WHERE user_id = $1
            ORDER BY created_at DESC
            LIMIT 1`,
          [userId],
        );
        await client.query('COMMIT');
        const row = prior.rows[0];
        if (!row) {
          const completedAt = new Date().toISOString();
          return {
            receiptId: null,
            profileId: null,
            erased: false,
            alreadyErased: true,
            requestedAt,
            completedAt,
            scope: [...ERASURE_SCOPE],
            deleted: emptyErasureCounts(),
          };
        }
        return {
          receiptId: row.id,
          profileId: row.profile_id,
          erased: false,
          alreadyErased: true,
          requestedAt: row.created_at.toISOString(),
          completedAt: row.created_at.toISOString(),
          scope: row.scope,
          deleted: {
            profiles: row.deleted_profiles,
            plans: row.deleted_plans,
            workoutSessions: row.deleted_sessions,
            workoutSetLogs: row.deleted_set_logs,
            workoutSafetyEvents: row.deleted_safety_events,
          },
        };
      }

      // 回执 profileId 优先取当前有效画像，无有效画像时退回任一画像 ID
      const profileId =
        ownedProfiles.find((row) => row.deleted_at === null)?.id ?? ownedProfiles[0]?.id ?? null;
      const profileIds = ownedProfiles.map((row) => row.id);
      // 级联删除前的行数统计：只写计数，不读取任何健康字段值
      const counted = await client.query<{
        plans: string;
        sessions: string;
        set_logs: string;
        safety_events: string;
      }>(
        `SELECT
           (SELECT count(*) FROM plans WHERE profile_id = ANY($1::uuid[])) AS plans,
           (SELECT count(*) FROM workout_sessions WHERE profile_id = ANY($1::uuid[])) AS sessions,
           (SELECT count(*) FROM workout_set_logs l
              JOIN workout_sessions s ON s.id = l.session_id
             WHERE s.profile_id = ANY($1::uuid[])) AS set_logs,
           (SELECT count(*) FROM workout_safety_events e
              JOIN workout_sessions s ON s.id = e.session_id
             WHERE s.profile_id = ANY($1::uuid[])) AS safety_events`,
        [profileIds],
      );
      const countedRow = counted.rows[0];
      const deleted: ProfileErasureCounts = {
        profiles: profileIds.length,
        plans: Number(countedRow?.plans ?? 0),
        workoutSessions: Number(countedRow?.sessions ?? 0),
        workoutSetLogs: Number(countedRow?.set_logs ?? 0),
        workoutSafetyEvents: Number(countedRow?.safety_events ?? 0),
      };

      // B-01：不区分 deleted_at，历史软删画像同样必须物理删除
      await client.query(`DELETE FROM profiles WHERE user_id = $1`, [userId]);

      const receiptId = randomUUID();
      await client.query(
        `INSERT INTO profile_erasure_log (
           id, user_id, profile_id, request_id, scope,
           deleted_profiles, deleted_plans, deleted_sessions, deleted_set_logs,
           deleted_safety_events, source
         ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, 'api')`,
        [
          receiptId,
          userId,
          profileId,
          requestId,
          [...ERASURE_SCOPE],
          deleted.profiles,
          deleted.plans,
          deleted.workoutSessions,
          deleted.workoutSetLogs,
          deleted.workoutSafetyEvents,
        ],
      );
      await client.query('COMMIT');

      this.logger.log(
        `画像已硬删除 userId=${maskId(userId)} receiptId=${receiptId} plans=${deleted.plans} sessions=${deleted.workoutSessions}`,
      );
      return {
        receiptId,
        profileId,
        erased: true,
        alreadyErased: false,
        requestedAt,
        completedAt: new Date().toISOString(),
        scope: [...ERASURE_SCOPE],
        deleted,
      };
    } catch (error) {
      await safeRollback(client);
      throw error;
    } finally {
      client.release();
    }
  }

  private async hydrate(row: ProfileRow | undefined): Promise<Profile | null> {
    if (!row) {
      return null;
    }
    const flags = await this.pool.query<RiskFlagRow>(
      `SELECT code, severity, message, requires_medical_clearance, requires_guardian_consent, source_fields
         FROM profile_risk_flags WHERE profile_id = $1 ORDER BY code`,
      [row.id],
    );
    const riskHistory = await this.loadRiskHistory(this.pool, row.id);
    return mapRowToProfile(row, flags.rows, this.cipher, riskHistory);
  }

  /** 追加一条风险评估历史（含空结果）；返回窗口内完整历史供本次响应使用 */
  private async appendRiskHistory(
    client: PoolClient,
    profileId: string,
    userId: string,
    flags: RiskFlag[],
    risk: RiskEvaluationMetadata,
    source: RiskHistoryEvent['source'],
    audit: RiskEventAudit,
  ): Promise<RiskHistoryEvent[]> {
    const event = buildRiskHistoryEvent({
      id: randomUUID(),
      flags,
      riskRulesetVersion: risk.riskRulesetVersion,
      riskEvaluatedAt: risk.riskEvaluatedAt,
      riskDigest: risk.riskDigest,
      source,
      audit,
    });
    await client.query(
      `INSERT INTO profile_risk_events (
         id, profile_id, user_id, risk_ruleset_version, risk_evaluated_at, risk_digest,
         max_severity, requires_medical_clearance, risk_codes, source,
         trigger_reason, trigger_source, previous_risk_codes, previous_max_severity,
         previous_risk_digest, actor, request_id, created_at
       ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15, $16, $17, $18)`,
      [
        event.id,
        profileId,
        userId,
        event.riskRulesetVersion,
        event.riskEvaluatedAt,
        event.riskDigest,
        event.maxSeverity,
        event.requiresMedicalClearance,
        event.riskCodes,
        event.source,
        event.triggerReason,
        event.triggerSource,
        event.previousRiskCodes,
        event.previousMaxSeverity,
        event.previousRiskDigest,
        event.actor,
        event.requestId,
        event.createdAt,
      ],
    );
    return this.loadRiskHistory(client, profileId);
  }

  /** 画像 PATCH 前读取旧风险摘要（仅码/等级/摘要，不含健康明文） */
  private async readPreviousRiskSummary(
    client: PoolClient,
    profileId: string,
  ): Promise<{
    codes: RiskHistoryEvent['riskCodes'];
    maxSeverity: RiskHistoryEvent['maxSeverity'];
    riskDigest: string | null;
  }> {
    const result = await client.query<{
      code: RiskHistoryEvent['riskCodes'][number];
      severity: 'info' | 'caution' | 'high';
    }>(`SELECT code, severity FROM profile_risk_flags WHERE profile_id = $1`, [profileId]);
    const profile = await client.query<{ risk_digest: string | null }>(
      `SELECT risk_digest FROM profiles WHERE id = $1`,
      [profileId],
    );
    const rank = { info: 1, caution: 2, high: 3 } as const;
    let maxSeverity: RiskHistoryEvent['maxSeverity'] = 'none';
    for (const row of result.rows) {
      if (rank[row.severity] > (maxSeverity === 'none' ? 0 : rank[maxSeverity])) {
        maxSeverity = row.severity;
      }
    }
    return {
      codes: [...new Set(result.rows.map((row) => row.code))].sort(),
      maxSeverity,
      riskDigest: profile.rows[0]?.risk_digest ?? null,
    };
  }

  private async loadRiskHistory(
    executor: Pool | PoolClient,
    profileId: string,
  ): Promise<RiskHistoryEvent[]> {
    const since = new Date(Date.now() - RISK_HISTORY_WINDOW_MS).toISOString();
    const result = await executor.query<RiskHistoryRow>(SELECT_RISK_HISTORY, [profileId, since]);
    return result.rows.map(mapRiskHistoryRow);
  }

  /** 风险标记整体重算，先删后插保证幂等（与 service 的计算结果一致） */
  private async replaceRiskFlags(
    client: PoolClient,
    profileId: string,
    flags: RiskFlag[],
  ): Promise<void> {
    await client.query('DELETE FROM profile_risk_flags WHERE profile_id = $1', [profileId]);
    for (const flag of flags) {
      await client.query(
        `INSERT INTO profile_risk_flags (
           profile_id, code, severity, message, requires_medical_clearance, requires_guardian_consent, source_fields
         ) VALUES ($1, $2, $3, $4, $5, $6, $7)`,
        [
          profileId,
          flag.code,
          flag.severity,
          flag.message,
          flag.requiresMedicalClearance,
          flag.requiresGuardianConsent,
          flag.sourceFields,
        ],
      );
    }
  }

  private async appendAudit(client: PoolClient, event: ProfileAccessEvent): Promise<void> {
    await client.query(
      `INSERT INTO profile_access_log (profile_id, actor_user_id, action, changed_fields, request_id)
       VALUES ($1, $2, $3, $4, $5)`,
      [event.profileId, event.actorUserId, event.action, event.changedFields, event.requestId],
    );
  }
}

interface ErasureLogRow {
  id: string;
  profile_id: string | null;
  scope: string[];
  deleted_profiles: number;
  deleted_plans: number;
  deleted_sessions: number;
  deleted_set_logs: number;
  deleted_safety_events: number;
  created_at: Date;
}

function emptyErasureCounts(): ProfileErasureCounts {
  return {
    profiles: 0,
    plans: 0,
    workoutSessions: 0,
    workoutSetLogs: 0,
    workoutSafetyEvents: 0,
  };
}

function toFlagRows(flags: RiskFlag[]): RiskFlagRow[] {
  return flags.map((flag) => ({
    code: flag.code,
    severity: flag.severity,
    message: flag.message,
    requires_medical_clearance: flag.requiresMedicalClearance,
    requires_guardian_consent: flag.requiresGuardianConsent,
    source_fields: flag.sourceFields,
  }));
}

/** 审计只记字段路径（不含值），便于定位修改范围又不泄露健康数据 */

function isUniqueViolation(error: unknown): boolean {
  return (
    typeof error === 'object' &&
    error !== null &&
    'code' in error &&
    (error as { code?: string }).code === UNIQUE_VIOLATION
  );
}

async function safeRollback(client: PoolClient): Promise<void> {
  try {
    await client.query('ROLLBACK');
  } catch {
    // 连接已断开时回滚会失败，忽略即可（事务已由数据库自动回滚）
  }
}
