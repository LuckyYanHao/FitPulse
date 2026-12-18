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
} from '../domain/profile.types';
import type { ProfileAuditContext, ProfileUpdateResult } from '../profile.repository';
import { ProfileRepository } from '../profile.repository';
import { encodeSensitivePayload, mapRowToProfile } from './profile.mapper';
import type { ProfileRow, RiskFlagRow } from './profile.mapper';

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
      return mapRowToProfile(row, toFlagRows(flags), this.cipher);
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
      await this.appendAudit(client, {
        profileId,
        actorUserId: userId,
        action: 'profile.updated',
        changedFields: audit.changedFields,
        requestId: audit.requestId,
      });
      await client.query('COMMIT');

      this.logger.log(`画像已更新 profileId=${maskId(profileId)} actor=${maskId(userId)}`);
      return { status: 'updated', profile: mapRowToProfile(row, toFlagRows(flags), this.cipher) };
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

  private async hydrate(row: ProfileRow | undefined): Promise<Profile | null> {
    if (!row) {
      return null;
    }
    const flags = await this.pool.query<RiskFlagRow>(
      `SELECT code, severity, message, requires_medical_clearance, requires_guardian_consent, source_fields
         FROM profile_risk_flags WHERE profile_id = $1 ORDER BY code`,
      [row.id],
    );
    return mapRowToProfile(row, flags.rows, this.cipher);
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
