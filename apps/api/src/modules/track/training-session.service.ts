import { Injectable, Logger } from '@nestjs/common';
import { randomUUID } from 'node:crypto';
import { ApiError } from '../../common/errors/api-error';
import type {
  GeneratedPlan,
  PlanConstraints,
  RestrictionSnapshot,
} from '../plan/domain/plan.types';
import {
  evaluateConstraints,
  requiresMedicalClearanceForProfile,
} from '../plan/domain/constraint.engine';
import { resolveStartGate } from '../plan/domain/start-gate';
import { PlanService } from '../plan/plan.service';
import { RulesetService } from '../plan/rules/ruleset.service';
import { FieldCipherService } from '../profile/crypto/field-cipher.service';
import { ProfileRepository } from '../profile/profile.repository';
import type { Profile } from '../profile/domain/profile.types';
import type { RiskFreshnessPolicy } from '../profile/domain/risk-freshness';
import {
  RiskReevaluationService,
  RiskReevaluationUnavailableError,
} from '../profile/risk-reevaluation.service';
import type { FinishSessionDto } from './dto/finish-session.dto';
import type { HistoryQueryDto } from './dto/history-query.dto';
import type { RecordSetDto } from './dto/record-set.dto';
import type { StartSessionDto } from './dto/start-session.dto';
import { resolveCompletionRate, isValidCompletion } from './domain/completion';
import { resolveSafetyCooldown } from './domain/cooldown';
import { decodeHistoryCursor, encodeHistoryCursor } from './domain/history-cursor';
import { trimRecoverySession } from './domain/recovery';
import { validateReplacement } from './domain/replacement';
import {
  buildSafetyTriggerManifest,
  isManifestIntegrityFailure,
  maxSafetyLevel,
  validateSafetyTriggerManifest,
} from './domain/safety-manifest';
import { triageSafety } from './domain/safety-triage';
import type { SafetyInput, SafetyPopulation, SafetyTriageResult } from './domain/safety-triage';
import {
  SAFETY_COPY_VERSION,
  SAFETY_TRIGGER_VERSION,
  TRACK_DISCLAIMER,
  TRACK_DISCLAIMER_VERSION,
  buildSessionSnapshot,
  countPlannedSets,
} from './domain/track.types';
import type {
  FinishResult,
  HistoryStatus,
  PainArea,
  SafetyLevel,
  SafetyLevelSource,
  SessionStatus,
  SessionType,
  SymptomCode,
  TrainingSessionView,
  TrainingSetView,
  WorkoutSafetyEventRecord,
  WorkoutSessionRecord,
  WorkoutSetRecord,
} from './domain/track.types';
import type { SafetyCooldownDecision } from './domain/cooldown';
import { TrainingSessionRepository } from './training-session.repository';
import type { LatestSafetyEventRow, SessionHistoryRow } from './training-session.repository';

const IDEMPOTENCY_PATTERN = /^[A-Za-z0-9._:-]{8,128}$/;
const WEEK_MS = 7 * 24 * 60 * 60 * 1000;
const SHANGHAI_OFFSET_MS = 8 * 60 * 60 * 1000;
const VALID_COMPLETION_TARGET = 0.8;

export interface StartSessionResult {
  session: TrainingSessionView;
  reused: boolean;
}

export interface RecordSetResult {
  set: TrainingSetView;
  progress: {
    plannedSets: number;
    completedSets: number;
    skippedSets: number;
    completionRate: number | null;
  };
}

export interface FeedbackResult {
  eventId: string;
  clientLevel: SafetyLevel | null;
  serverLevel: SafetyLevel;
  effectiveLevel: SafetyLevel;
  levelSource: SafetyLevelSource | null;
  action: SafetyTriageResult['action'];
  messageCode: string | null;
  message: string | null;
  emergencyAdvice: boolean;
  safetyTriggerVersion: string;
  safetyCopyVersion: string;
  sessionStatus: SessionStatus;
  recorded: boolean;
  /** 事件已提交但会话更新失败，服务端后台重试（N-02） */
  sessionUpdatePending: boolean;
  recordedAt: string;
}

export interface WeeklySessionStat {
  weekStart: string;
  weekEnd: string;
  planWeekIndex: number | null;
  plannedSessions: number;
  completedSessions: number;
  validCompletedSessions: number;
  completionRate: number | null;
  totalDurationSec: number;
  totalCompletedSets: number;
  averageRpe: number | null;
  hasSafetyEvent: boolean;
  isCurrent: boolean;
}

export interface WeeklyStatsResult {
  planId: string | null;
  planVersion: number | null;
  goal: GeneratedPlan['goal'] | null;
  weekCount: number;
  weeks: WeeklySessionStat[];
  streak: { currentWeeks: number; longestWeeks: number };
  disclaimer: string;
}

/** 历史列表摘要（PRD HI-02）：不含疼痛/症状明细，详情走 GET /training-sessions/{id} */
export interface SessionHistoryItem {
  id: string;
  startedAt: string;
  endedAt: string | null;
  planId: string;
  planVersion: number;
  weekIndex: number;
  dayOfWeek: number;
  sessionTitle: string;
  sessionType: SessionType;
  status: SessionStatus;
  completionRate: number | null;
  plannedSets: number;
  completedSets: number;
  durationSec: number | null;
  sessionRpe: number | null;
  hasSafetyEvent: boolean;
  effectiveLevel: SafetyLevel | null;
  planSuperseded: boolean;
}

export interface SessionHistoryPage {
  items: SessionHistoryItem[];
  limit: number;
  hasMore: boolean;
  /** 下一页游标；无更多数据为 null */
  nextCursor: string | null;
  /** 本次查询生效的筛选条件（回显，便于端侧校验） */
  filters: {
    from: string | null;
    to: string | null;
    status: HistoryStatus | null;
  };
  disclaimer: string;
}

const DEFAULT_HISTORY_LIMIT = 20;

@Injectable()
export class TrainingSessionService {
  private readonly logger = new Logger(TrainingSessionService.name);

  constructor(
    private readonly sessions: TrainingSessionRepository,
    private readonly plans: PlanService,
    private readonly profiles: ProfileRepository,
    private readonly rulesets: RulesetService,
    private readonly cipher: FieldCipherService,
    private readonly riskReevaluation: RiskReevaluationService,
  ) {}

  /** 开始训练：服务端独立复算 startAllowed，阻断时 409 + 稳定码（R-TRACK-001 A1） */
  async start(
    userId: string,
    dto: StartSessionDto,
    idempotencyKeyRaw?: string,
  ): Promise<StartSessionResult> {
    const idempotencyKey = normalizeIdempotencyKey(idempotencyKeyRaw);
    if (idempotencyKey) {
      const existing = await this.sessions.findByIdempotencyKey(userId, idempotencyKey);
      if (existing) {
        return { session: await this.toViewWithContext(existing), reused: true };
      }
    }

    let plan: GeneratedPlan;
    try {
      plan = await this.plans.getById(userId, dto.planId);
    } catch (error) {
      if (error instanceof ApiError) {
        throw error;
      }
      this.logger.error(
        `开始训练前读取计划失败 userId=${maskId(userId)} reason=${
          error instanceof Error ? error.message : 'unknown'
        }`,
      );
      throw ApiError.recordingUnavailable('安全校验暂不可用，请稍后重试');
    }
    if (plan.status !== 'active') {
      throw ApiError.sessionStateConflict('该计划已被新计划替代，请使用当前生效计划开始训练');
    }
    const ruleset = this.rulesets.assertReady();
    let profile = await this.loadProfileSafely(userId);

    // 风险元数据缺失/过期/版本漂移：用当前画像 + 当前 rules-v1 就地重算后继续；
    // 若重算后风险结果变为受限，下方 resolveStartGate 会立即 START_BLOCKED。
    // 画像版本已与计划不一致时不做重算，直接交给 gate 返回 PROFILE_CHANGED（两种拒绝不混淆）。
    try {
      if (profile && profile.version === plan.profileVersion) {
        const policy: RiskFreshnessPolicy = {
          currentRiskRulesetVersion: ruleset.recomputePolicy.currentRiskRulesetVersion,
          acceptedRiskRulesetVersions: ruleset.riskFlagIntegrity.acceptedRiskRulesetVersions,
          ttlHours: ruleset.riskFlagIntegrity.ttlHours,
        };
        const freshness = await this.riskReevaluation.ensureFresh(profile, policy, {
          triggerSource: 'training_start',
          actor: 'system:risk-reevaluation',
          requestId: null,
        });
        profile = freshness.profile;
        if (freshness.reevaluated) {
          this.logger.warn(
            `开始训练前风险元数据自动重算 userId=${maskId(userId)} planId=${plan.id} riskChanged=${freshness.riskChanged}`,
          );
        }
      }
    } catch (error) {
      if (error instanceof RiskReevaluationUnavailableError) {
        this.logger.error(
          `开始训练前风险重算不可用 userId=${maskId(userId)} planId=${plan.id} reason=${error.reason}`,
        );
        throw ApiError.recordingUnavailable('安全校验暂不可用，请稍后重试');
      }
      throw error;
    }

    // N-11：开始训练必须比对计划绑定的风险快照与当前快照，
    // 否则 caution 级加严（如 RPE 8→6）后旧计划仍可按旧强度执行。
    let constraints: PlanConstraints | null = null;
    let currentRiskSnapshotDigest: string | null = null;
    let currentRestrictionSnapshot: RestrictionSnapshot | null = null;
    if (profile) {
      try {
        constraints = evaluateConstraints(profile, ruleset);
      } catch {
        constraints = null;
      }
      try {
        const binding = this.plans.currentRiskBinding(profile, ruleset, constraints);
        currentRiskSnapshotDigest = binding.riskSnapshotDigest;
        currentRestrictionSnapshot = binding.restrictionSnapshot;
      } catch (error) {
        this.logger.error(
          `开始训练前风险快照计算失败 userId=${maskId(userId)} planId=${plan.id} reason=${
            error instanceof Error ? error.message : 'unknown'
          }`,
        );
        throw ApiError.recordingUnavailable('安全校验暂不可用，请稍后重试');
      }
    }

    const gate = resolveStartGate(plan, {
      profileVersion: profile?.version ?? null,
      rulesetVersion: ruleset.rulesetVersion,
      profileRequiresMedicalClearance: profile
        ? requiresMedicalClearanceForProfile(profile, ruleset)
        : false,
      currentRiskSnapshotDigest,
      currentRestrictionSnapshot,
    });
    if (!gate.startAllowed) {
      this.logger.warn(
        `开始训练被准入拦截 userId=${maskId(userId)} planId=${plan.id} reasons=${gate.startBlockReasons.join(',')}`,
      );
      throw ApiError.startBlocked(gate.startBlockReasons);
    }

    const week = plan.weeks.find((item) => item.weekIndex === dto.weekIndex);
    if (!week) {
      throw ApiError.validation([{ field: 'weekIndex', message: '计划中不存在该周' }]);
    }
    const session = week.sessions.find((item) => item.dayOfWeek === dto.dayOfWeek);
    if (!session) {
      throw ApiError.validation([
        { field: 'dayOfWeek', message: '该周此日为休息日，没有可执行的训练' },
      ]);
    }

    // 触发清单完整性自校验（N-01）：
    // - checksum 不一致 = 服务端内容损坏/被篡改，fail-closed 拒绝开始（沿用 v0.2 要求）；
    // - 签名失败/keyId 未知/规则缺口 = 回退内置基线：下发降级清单让端侧丢弃，
    //   服务端判定器始终以基线常量执行（未知症状码仍 L3），不阻断开始。
    const manifest = buildSafetyTriggerManifest();
    const manifestCheck = validateSafetyTriggerManifest(manifest);
    let deliveredManifest = manifest;
    if (!manifestCheck.valid) {
      if (isManifestIntegrityFailure(manifestCheck)) {
        this.logger.error(
          `安全触发清单 checksum 校验失败，拒绝开始 planId=${plan.id} reasons=${manifestCheck.reasons.join(',')}`,
        );
        throw ApiError.recordingUnavailable('安全触发清单校验失败，暂不能开始训练');
      }
      this.logger.error(
        `trigger_manifest_invalid：回退内置基线 planId=${plan.id} reasons=${manifestCheck.reasons.join(',')}`,
      );
      deliveredManifest = { ...manifest, degraded: true };
    }

    // 冷却唯一数据源：最近一次 L3 安全事件的 server_recorded_at（N-02），
    // 不读会话 status/endedAt/abortedAt；无事件即无冷却。
    const latestSafetyEvent = await this.sessions.findLatestSafetyEvent(userId);
    let cooldown: SafetyCooldownDecision = { mode: 'none' };
    if (latestSafetyEvent) {
      cooldown = resolveSafetyCooldown(latestSafetyEvent.serverRecordedAt);
    }

    const population = buildSafetyPopulation(profile?.riskFlags ?? []);

    let safetyCooldownNotice = false;
    let continuedAfterSafetyStop = false;
    let safetyStopAcknowledgedAt: string | null = null;
    let acknowledgedSafetyEventId: string | null = null;

    if (latestSafetyEvent && cooldown.mode === 'hard_block') {
      if (session.sessionType === 'training') {
        this.logger.warn(
          `安全冷却拦截 userId=${maskId(userId)} eventId=${latestSafetyEvent.eventId} retryAfterSec=${cooldown.retryAfterSec}`,
        );
        throw ApiError.safetyCooldown({
          retryAfterSec: cooldown.retryAfterSec,
          eventAt: latestSafetyEvent.serverRecordedAt,
          eventId: latestSafetyEvent.eventId,
          effectiveLevel: latestSafetyEvent.effectiveLevel,
        });
      }
      // 0–24h 仅允许裁剪后的 active_recovery
      safetyCooldownNotice = true;
      continuedAfterSafetyStop = true;
    } else if (latestSafetyEvent && cooldown.mode === 'confirm') {
      // 24–72h：必须显式确认并绑定最近 L3 事件（N-03）
      if (dto.safetyStopAcknowledged !== true) {
        throw ApiError.safetyAckRequired({
          eventId: latestSafetyEvent.eventId,
          eventAt: latestSafetyEvent.serverRecordedAt,
        });
      }
      if (
        dto.acknowledgedSafetyEventId &&
        dto.acknowledgedSafetyEventId !== latestSafetyEvent.eventId
      ) {
        throw ApiError.safetyEventChanged({
          latestEventId: latestSafetyEvent.eventId,
          requestedEventId: dto.acknowledgedSafetyEventId,
        });
      }
      safetyCooldownNotice = true;
      continuedAfterSafetyStop = true;
      safetyStopAcknowledgedAt = new Date().toISOString();
      acknowledgedSafetyEventId = latestSafetyEvent.eventId;
    } else if (
      dto.acknowledgedSafetyEventId &&
      dto.acknowledgedSafetyEventId !== (latestSafetyEvent?.eventId ?? null)
    ) {
      // >72h 仍校验绑定：传入的事件必须仍是最近 L3 事件
      throw ApiError.safetyEventChanged({
        latestEventId: latestSafetyEvent?.eventId ?? null,
        requestedEventId: dto.acknowledgedSafetyEventId,
      });
    }

    // 冷却优先于“已有进行中会话”：杀进程/abort 失败留下的 in_progress 不得掩盖冷却（AC-36）
    const active = await this.sessions.findActiveByUserId(userId);
    if (active) {
      throw ApiError.sessionInProgress(active.id);
    }

    // active_recovery 服务端白名单裁剪（AR-01～AR-08）：无合规动作即 409，不得回退原训练
    let snapshot = buildSessionSnapshot(session);
    let plannedSets = countPlannedSets(snapshot);
    let recoveryTrimmed = false;
    let recoveryPolicyVersion: string | null = null;
    let trimmedExerciseIds: string[] = [];
    if (session.sessionType === 'active_recovery') {
      const trim = trimRecoverySession({ snapshot, constraints, population });
      if (trim.snapshot.exercises.length === 0) {
        this.logger.warn(
          `恢复训练无可执行动作 userId=${maskId(userId)} planId=${plan.id} policy=${trim.policyVersion}`,
        );
        throw ApiError.recoveryPlanUnavailable();
      }
      snapshot = trim.snapshot;
      // 恢复日不做组记录：plannedSets=0、completionRate=null（PRD 10.2 / AR-08）
      plannedSets = 0;
      recoveryTrimmed = trim.trimmed;
      recoveryPolicyVersion = trim.policyVersion;
      trimmedExerciseIds = trim.trimmedExerciseIds;
      this.logger.log(
        `恢复训练裁剪 sessionType=active_recovery original=${snapshot.exercises.length} trimmed=${trim.trimmedExerciseIds.length} policy=${trim.policyVersion}`,
      );
    } else if (plannedSets === 0) {
      throw new ApiError('INTERNAL_ERROR', '计划数据异常，请重新生成计划', 500);
    }

    const record: WorkoutSessionRecord = {
      id: randomUUID(),
      userId,
      planId: plan.id,
      planRowVersion: plan.version,
      profileId: plan.profileId,
      profileVersion: plan.profileVersion,
      rulesetVersion: plan.rulesetVersion,
      weekIndex: dto.weekIndex,
      dayOfWeek: dto.dayOfWeek,
      sessionKey: `${plan.id}:${dto.weekIndex}:${dto.dayOfWeek}`,
      sessionType: session.sessionType,
      sessionTitle: session.title,
      snapshot,
      plannedSets,
      completedSets: 0,
      skippedSets: 0,
      completionRate: null,
      status: 'in_progress',
      sessionCompleted: false,
      safetyEventId: null,
      startedAt: new Date().toISOString(),
      endedAt: null,
      durationSec: null,
      sessionRpe: null,
      painScore: null,
      painAreaEnc: null,
      symptomCodesEnc: null,
      stopReason: null,
      staleDuringSession: false,
      profileChangedDuring: false,
      rulesetChangedDuring: false,
      planSuperseded: false,
      client: dto.client ?? 'unknown',
      disclaimerVersion: TRACK_DISCLAIMER_VERSION,
      safetyTriggerVersion: SAFETY_TRIGGER_VERSION,
      safetyCopyVersion: SAFETY_COPY_VERSION,
      effectiveLevel: null,
      levelSource: null,
      continuedAfterSafetyStop,
      safetyCooldownNotice,
      safetyStopAcknowledgedAt,
      acknowledgedSafetyEventId,
      recoveryTrimmed,
      recoveryPolicyVersion,
      trimmedExerciseIds,
      version: 1,
      idempotencyKey,
    };

    const outcome = await this.sessions.create(record);
    if (outcome.status === 'active_exists') {
      const current = await this.sessions.findActiveByUserId(userId);
      if (current) {
        throw ApiError.sessionInProgress(current.id);
      }
      throw ApiError.sessionInProgress('');
    }
    if (outcome.status === 'idempotency_conflict') {
      const existing = idempotencyKey
        ? await this.sessions.findByIdempotencyKey(userId, idempotencyKey)
        : null;
      if (existing) {
        return { session: await this.toViewWithContext(existing), reused: true };
      }
      throw ApiError.sessionStateConflict('会话创建冲突，请重试');
    }

    this.logger.log(
      `开始训练 sessionId=${outcome.session.id} planId=${plan.id} week=${dto.weekIndex} day=${dto.dayOfWeek} plannedSets=${plannedSets}`,
    );
    return {
      session: this.toView(outcome.session, {
        manifest: deliveredManifest,
        latestSafetyEvent,
        cooldown,
      }),
      reused: false,
    };
  }

  /** 组记录：按 exerciseId+setIndex 幂等；替换动作仅允许 alternatives/白名单 */
  async recordSet(userId: string, sessionId: string, dto: RecordSetDto): Promise<RecordSetResult> {
    assertSessionId(sessionId);
    const session = await this.sessions.findByIdForOwner(sessionId, userId);
    if (!session) {
      throw new ApiError('NOT_FOUND', '未找到可访问的训练会话', 404);
    }
    if (session.status === 'auto_closed') {
      // CK-02：自动关闭 ≤24h 需先 reopen 才能补传，MVP 保守拒绝
      throw ApiError.sessionStateConflict('会话已自动结束，暂不支持继续记录', [
        { field: 'sessionId', message: '需要先恢复会话', reason: 'CK-02' },
      ]);
    }
    if (session.status !== 'in_progress' && session.effectiveLevel === 'L3') {
      // CK-04：L3 终态不可回退，拒绝新增完成组
      throw ApiError.sessionStateConflict('本次训练已因不适终止，不能再记录组', [
        { field: 'sessionId', message: 'L3 安全终止不可回退', reason: 'CK-04' },
      ]);
    }
    if (session.status !== 'in_progress') {
      // CK-03：终态只接受安全事件补传，不接受组记录
      throw ApiError.sessionStateConflict('会话已结束，不能再记录组', [
        { field: 'sessionId', message: '上次训练已结束', reason: 'CK-03' },
      ]);
    }
    if (session.effectiveLevel === 'L3') {
      throw ApiError.sessionStateConflict('本次训练已因不适终止，不能再记录组', [
        { field: 'sessionId', message: 'L3 安全终止不可回退', reason: 'CK-04' },
      ]);
    }
    // CK-08 / RP-10：强度、组数、安全等级必须由服务端计算
    const forbiddenFields = ['intensity', 'sets', 'safetyLevel'].filter(
      (field) => (dto as unknown as Record<string, unknown>)[field] !== undefined,
    );
    if (forbiddenFields.length > 0) {
      throw ApiError.clientPayloadInvalid(forbiddenFields);
    }

    await this.refreshStaleFlags(session, userId);

    const exercise = session.snapshot.exercises.find(
      (item) => item.exerciseIndex === dto.exerciseIndex,
    );
    if (!exercise) {
      throw ApiError.validation([{ field: 'exerciseIndex', message: '动作下标不存在' }]);
    }
    if (dto.setIndex > exercise.sets) {
      throw ApiError.validation([{ field: 'setIndex', message: `该动作只有 ${exercise.sets} 组` }]);
    }

    const existingSets = await this.sessions.listSets(session.id);
    const existingSet =
      existingSets.find(
        (item) => item.exerciseId === exercise.exerciseId && item.setIndex === dto.setIndex,
      ) ?? null;
    const performedExerciseId = dto.performedExerciseId ?? exercise.exerciseId;
    const replaced = performedExerciseId !== exercise.exerciseId;
    if (replaced || existingSet?.status === 'completed') {
      await this.assertReplacementAllowed(
        userId,
        session,
        exercise,
        performedExerciseId,
        existingSet,
      );
    }

    // CK-11：未来 >5 分钟或早于会话开始 24h 的时间按服务端时间落库
    const recordedAt = normalizeRecordedAt(dto.recordedAt, session.startedAt);

    const set: WorkoutSetRecord = {
      sessionId: session.id,
      exerciseIndex: exercise.exerciseIndex,
      exerciseId: exercise.exerciseId,
      exerciseName: exercise.name,
      setIndex: dto.setIndex,
      status: dto.status,
      actualReps:
        dto.status === 'completed'
          ? (dto.actualReps ?? defaultReps(exercise.reps, exercise.durationSec))
          : null,
      actualDurationSec:
        dto.status === 'completed' ? (dto.actualDurationSec ?? exercise.durationSec ?? null) : null,
      actualLoadKg: dto.status === 'completed' ? (dto.actualLoadKg ?? null) : null,
      rpe: dto.status === 'completed' ? (dto.rpe ?? null) : null,
      performedExerciseId: replaced ? performedExerciseId : null,
      replacedFromExerciseId: replaced ? exercise.exerciseId : null,
      skipReason: dto.status === 'skipped' ? (dto.skipReason ?? null) : null,
      recordedAt: recordedAt.value,
      timestampCorrected: recordedAt.corrected,
    };

    const outcome = await this.sessions.recordSet({ sessionId: session.id, userId, set });
    if (outcome.status === 'not_found') {
      throw new ApiError('NOT_FOUND', '未找到可访问的训练会话', 404);
    }
    if (outcome.status === 'state_conflict') {
      throw ApiError.sessionStateConflict('会话已结束，不能再记录组');
    }

    return {
      set: toSetView(outcome.set),
      progress: {
        plannedSets: outcome.session.plannedSets,
        completedSets: outcome.session.completedSets,
        skippedSets: outcome.session.skippedSets,
        completionRate: outcome.session.completionRate,
      },
    };
  }

  /** 不适上报：红旗/疼痛≥7 触发终止，返回可解释处置 */
  async feedback(userId: string, sessionId: string, dto: FeedbackInput): Promise<FeedbackResult> {
    assertSessionId(sessionId);
    const session = await this.sessions.findByIdForOwner(sessionId, userId);
    if (!session) {
      throw new ApiError('NOT_FOUND', '未找到可访问的训练会话', 404);
    }
    const eventId = dto.eventId ?? randomUUID();
    if (dto.eventId) {
      const prior = await this.sessions.findSafetyEventById(session.id, eventId);
      if (prior) {
        return buildFeedbackResult(prior, session.status);
      }
    }
    if (session.status === 'auto_closed') {
      throw ApiError.sessionStateConflict('会话已自动结束，暂不支持补传', [
        { field: 'sessionId', message: '需要先恢复会话', reason: 'CK-02' },
      ]);
    }
    if (session.status === 'aborted') {
      // CK-04 / CK-13：L3 终态只接受幂等重放，不接受新事件或打卡
      throw ApiError.sessionStateConflict('本次训练已因不适终止', [
        { field: 'sessionId', message: 'L3 安全终止不可回退', reason: 'CK-04' },
      ]);
    }
    if (session.status !== 'in_progress') {
      throw ApiError.sessionStateConflict('会话已结束，不能再上报不适', [
        { field: 'sessionId', message: '上次训练已结束', reason: 'CK-03' },
      ]);
    }

    // CK-12：离线只允许安全停止标记，标记中不得夹带 S3 明文（CK-08）
    const markerOnly = dto.symptomDetailLost === true;
    if (markerOnly) {
      const leaked = [
        dto.painScore !== undefined ? 'painScore' : null,
        dto.painArea !== undefined ? 'painArea' : null,
        dto.symptomCodes && dto.symptomCodes.length > 0 ? 'symptomCodes' : null,
        dto.sessionRpe !== undefined ? 'sessionRpe' : null,
      ].filter((field): field is string => field !== null);
      if (leaked.length > 0) {
        throw ApiError.clientPayloadInvalid(leaked);
      }
    }

    // P1-04：无疼痛、无 RPE、无症状视为空反馈，返回 400 而不是 recorded:false 假成功
    if (!hasFeedbackContent(dto)) {
      throw ApiError.emptyFeedback();
    }

    const profile = await this.profiles.findByUserId(userId);
    const population = buildSafetyPopulation(profile?.riskFlags ?? []);
    const existingEvents = await this.sessions.listSafetyEvents(session.id);
    const priorL2Count = existingEvents.filter((event) => event.level === 'L2').length;
    const triage = markerOnly
      ? triageSafety({
          clientLevel: dto.clientLevel ?? 'L3',
          population,
          priorL2Count,
        })
      : triageSafety({ ...dto, population, priorL2Count });
    const occurredAt = dto.occurredAt ?? new Date().toISOString();
    const painAreaEnc = markerOnly
      ? null
      : this.encrypt(dto.painArea ? JSON.stringify(dto.painArea) : null, `${session.id}:painArea`);
    const symptomCodesEnc =
      markerOnly || !dto.symptomCodes || dto.symptomCodes.length === 0
        ? null
        : this.encrypt(JSON.stringify(dto.symptomCodes), `${session.id}:symptomCodes`);

    const serverRecordedAt = new Date().toISOString();
    const shouldRecord = triage.level !== 'none';
    // N-02：L3 事件先以独立事务提交（appendSafetyEvent 为独立写），再更新会话；
    // 事件提交后会话更新失败/进程被杀/auto_closed 均不回滚事件，冷却仍生效。
    if (shouldRecord) {
      await this.commitSafetyEvent({
        id: eventId,
        sessionId: session.id,
        userId,
        eventType:
          dto.type ?? (dto.symptomCodes && dto.symptomCodes.length > 0 ? 'symptom' : 'pain'),
        level: triage.level,
        effectiveLevel: triage.level,
        clientLevel: triage.clientLevel === 'none' ? null : triage.clientLevel,
        serverLevel: triage.serverLevel,
        levelSource: triage.levelSource,
        messageCode: triage.messageCode,
        painScore: markerOnly ? null : (dto.painScore ?? null),
        painAreaEnc,
        symptomCodesEnc,
        action: triage.action,
        continuedAfterWarning: dto.continuedAfterWarning ?? false,
        symptomDetailLost: markerOnly,
        reasonCategory: dto.reasonCategory ?? null,
        clientSeq: dto.clientSeq ?? null,
        eventKey: `feedback:${session.id}:${eventId}`,
        source: markerOnly ? 'offline_sync' : 'feedback',
        occurredAt,
        serverRecordedAt,
      });
    }

    let status: SessionStatus = session.status;
    let sessionUpdatePending = false;
    const effectiveLevel = maxSafetyLevel(session.effectiveLevel ?? 'none', triage.level);
    try {
      if (triage.level !== 'none') {
        // 等级只升不降：即使会话已是 L2，也不会被本次 L1 覆盖
        await this.sessions.escalateSafetyLevel({
          sessionId: session.id,
          userId,
          level: triage.level,
          source: triage.levelSource,
        });
      }

      if (effectiveLevel === 'L3') {
        const endedAt = new Date().toISOString();
        const aborted = await this.sessions.abort({
          sessionId: session.id,
          userId,
          patch: {
            endedAt,
            durationSec: elapsedSeconds(session.startedAt, endedAt),
            stopReason: 'red_flag',
            completedSets: session.completedSets,
            skippedSets: Math.max(session.plannedSets - session.completedSets, 0),
            completionRate: resolveCompletionRate(
              session.sessionType,
              'aborted',
              session.completedSets,
              session.plannedSets,
            ),
            sessionRpe: dto.sessionRpe ?? session.sessionRpe,
            painScore: markerOnly ? session.painScore : (dto.painScore ?? session.painScore),
            painAreaEnc: painAreaEnc ?? session.painAreaEnc,
            symptomCodesEnc: symptomCodesEnc ?? session.symptomCodesEnc,
            effectiveLevel: 'L3',
            levelSource: triage.levelSource,
            safetyEventId: eventId,
          },
        });
        if (!aborted) {
          throw new Error('会话已结束，无法置 aborted');
        }
        status = 'aborted';
        this.logger.warn(
          `安全终止 sessionId=${session.id} level=${effectiveLevel} source=${triage.levelSource ?? 'server'} code=${triage.messageCode ?? 'none'}`,
        );
      } else if (dto.sessionRpe !== undefined) {
        await this.sessions.updateMetrics({
          sessionId: session.id,
          userId,
          sessionRpe: dto.sessionRpe,
        });
      }
    } catch (error) {
      // 事件已提交：返回 200 + sessionUpdatePending，交由后台重试，不返回 503
      sessionUpdatePending = true;
      this.logger.error(
        `安全事件已提交但会话更新失败 sessionId=${session.id} eventId=${eventId} reason=${(error as Error).message}`,
      );
    }

    return {
      eventId,
      clientLevel: triage.clientLevel === 'none' ? null : triage.clientLevel,
      serverLevel: triage.serverLevel,
      effectiveLevel,
      levelSource: triage.levelSource,
      action: triage.action,
      messageCode: triage.messageCode,
      message: triage.message,
      emergencyAdvice: triage.emergencyAdvice,
      safetyTriggerVersion: session.safetyTriggerVersion,
      safetyCopyVersion: session.safetyCopyVersion,
      sessionStatus: status,
      recorded: shouldRecord,
      sessionUpdatePending,
      recordedAt: occurredAt,
    };
  }

  /**
   * 提交安全事件（独立事务）：失败即整个上报失败，返回 503（FN-07 / N-02）。
   * 成功后事件立即成为冷却基准，不依赖会话是否成功更新。
   */
  private async commitSafetyEvent(event: WorkoutSafetyEventRecord): Promise<void> {
    try {
      await this.sessions.appendSafetyEvent(event);
    } catch (error) {
      this.logger.error(
        `安全事件写入失败 sessionId=${event.sessionId} eventId=${event.id} reason=${(error as Error).message}`,
      );
      throw ApiError.recordingUnavailable('不适记录暂未保存成功，请稍后重试');
    }
  }

  /** 结束打卡：未记录组按 skipped 落库，返回打卡结果（幂等键 + 版本校验） */
  async finish(
    userId: string,
    sessionId: string,
    dto: FinishSessionDto,
    idempotencyKeyRaw?: string,
  ): Promise<FinishResult> {
    assertSessionId(sessionId);
    const idempotencyKey = normalizeIdempotencyKey(idempotencyKeyRaw);
    if (!idempotencyKey) {
      throw ApiError.validation([
        { field: 'Idempotency-Key', message: '结束打卡必须提供 Idempotency-Key' },
      ]);
    }

    const session = await this.sessions.findByIdForOwner(sessionId, userId);
    if (!session) {
      throw new ApiError('NOT_FOUND', '未找到可访问的训练会话', 404);
    }
    // L3 终态不可下调：存在未处理 L3 事件时 finish 一律拒绝（独立事务，不回写 completed）
    const events = await this.sessions.listSafetyEvents(session.id);
    const unresolvedL3 = events.find((event) => event.level === 'L3');
    if (unresolvedL3) {
      throw ApiError.sessionStateConflict('本次训练已因安全原因终止，请先完成安全确认。', [
        {
          field: 'effectiveLevel',
          message: '存在未处理 L3 安全事件',
          effectiveLevel: 'L3',
          sessionStatus: session.status,
          safetyEventId: unresolvedL3.id,
        },
      ]);
    }
    if (session.status !== 'in_progress') {
      if (session.idempotencyKey === idempotencyKey) {
        return buildFinishResult(session);
      }
      throw ApiError.sessionStateConflict('会话已结束，请勿重复打卡');
    }

    const sets = await this.sessions.listSets(session.id);
    const completedSets = sets.filter((item) => item.status === 'completed').length;
    const profile = await this.profiles.findByUserId(userId);
    const population = buildSafetyPopulation(profile?.riskFlags ?? []);
    const priorL2Count = events.filter((event) => event.level === 'L2').length;
    // FN-01：finish 携带的疼痛/症状必须先过与 feedback 同一版本的红旗判定器
    const triage = triageSafety({ ...dto, population, priorL2Count });
    const endedAt = new Date().toISOString();
    const painAreaEnc = this.encrypt(
      dto.painArea ? JSON.stringify(dto.painArea) : null,
      `${session.id}:painArea`,
    );
    const symptomCodesEnc = this.encrypt(
      dto.symptomCodes && dto.symptomCodes.length > 0 ? JSON.stringify(dto.symptomCodes) : null,
      `${session.id}:symptomCodes`,
    );

    // FN-02：命中 L3 → 不得 completed。先以独立事务提交 L3 事件，再置 aborted，
    // 最后返回 409；会话更新失败不回滚已提交事件（冷却仍生效）。
    if (triage.level === 'L3') {
      const eventId = randomUUID();
      await this.commitSafetyEvent({
        id: eventId,
        sessionId: session.id,
        userId,
        eventType: dto.symptomCodes && dto.symptomCodes.length > 0 ? 'symptom' : 'pain',
        level: 'L3',
        effectiveLevel: 'L3',
        clientLevel: null,
        serverLevel: 'L3',
        levelSource: triage.levelSource,
        messageCode: triage.messageCode,
        painScore: dto.painScore,
        painAreaEnc,
        symptomCodesEnc,
        action: 'aborted_session',
        continuedAfterWarning: false,
        symptomDetailLost: false,
        reasonCategory: 'finish_scan',
        clientSeq: null,
        eventKey: `finish:${session.id}:${idempotencyKey}`,
        source: 'finish',
        occurredAt: endedAt,
        serverRecordedAt: endedAt,
      });
      let sessionStatus: SessionStatus = session.status;
      let sessionUpdatePending = false;
      try {
        await this.sessions.escalateSafetyLevel({
          sessionId: session.id,
          userId,
          level: 'L3',
          source: triage.levelSource,
        });
        const aborted = await this.sessions.abort({
          sessionId: session.id,
          userId,
          patch: {
            endedAt,
            durationSec: elapsedSeconds(session.startedAt, endedAt),
            stopReason: 'red_flag',
            completedSets,
            skippedSets: Math.max(session.plannedSets - completedSets, 0),
            completionRate: resolveCompletionRate(
              session.sessionType,
              'aborted',
              completedSets,
              session.plannedSets,
            ),
            sessionRpe: dto.sessionRpe,
            painScore: dto.painScore,
            painAreaEnc,
            symptomCodesEnc,
            effectiveLevel: 'L3',
            levelSource: triage.levelSource,
            safetyEventId: eventId,
          },
        });
        if (aborted) {
          sessionStatus = 'aborted';
        } else {
          sessionUpdatePending = true;
        }
      } catch (error) {
        sessionUpdatePending = true;
        this.logger.error(
          `finish L3 事件已提交但会话更新失败 sessionId=${session.id} eventId=${eventId} reason=${(error as Error).message}`,
        );
      }
      this.logger.warn(
        `finish 命中红旗拒绝打卡 sessionId=${session.id} eventId=${eventId} code=${triage.messageCode ?? 'none'}`,
      );
      throw ApiError.sessionStateConflict('你上报的症状需要立即停止训练，本次打卡未完成。', [
        {
          field: 'effectiveLevel',
          message: '本次上报触发 L3 安全终止',
          reason: 'FINISH_SAFETY_STOP',
          action: 'abort_session',
          effectiveLevel: 'L3',
          sessionStatus,
          sessionCompleted: false,
          safetyEventId: eventId,
          sessionUpdatePending,
        },
      ]);
    }

    if (session.version !== dto.version) {
      throw ApiError.versionConflict(session.version);
    }

    // FN-03/FN-04：L2 允许完成但必须留事件；L1/有症状同样留痕。
    // 事件先提交，再置 completed，避免“先完成再补事件”（FN-07）。
    let finishSafetyEventId: string | null = null;
    if (triage.level !== 'none') {
      finishSafetyEventId = randomUUID();
      await this.commitSafetyEvent({
        id: finishSafetyEventId,
        sessionId: session.id,
        userId,
        eventType: dto.symptomCodes && dto.symptomCodes.length > 0 ? 'symptom' : 'pain',
        level: triage.level,
        effectiveLevel: triage.level,
        clientLevel: null,
        serverLevel: triage.serverLevel,
        levelSource: 'server',
        messageCode: triage.messageCode,
        painScore: dto.painScore,
        painAreaEnc,
        symptomCodesEnc,
        action: triage.action,
        continuedAfterWarning: false,
        symptomDetailLost: false,
        reasonCategory: 'finish_scan',
        clientSeq: null,
        eventKey: `finish:${session.id}:${idempotencyKey}`,
        source: 'finish',
        occurredAt: endedAt,
        serverRecordedAt: endedAt,
      });
    }

    const status: SessionStatus = 'completed';
    const completionRate = resolveCompletionRate(
      session.sessionType,
      status,
      completedSets,
      session.plannedSets,
    );
    const skippedSets = Math.max(session.plannedSets - completedSets, 0);
    const missing = listMissingSets(session, sets, endedAt);

    // 等级只升不降：先提升会话等级，finish 返回值才能带上 effectiveLevel（FN-03）
    if (triage.level !== 'none') {
      await this.sessions.escalateSafetyLevel({
        sessionId: session.id,
        userId,
        level: triage.level,
        source: 'server',
      });
    }

    const outcome = await this.sessions.finish({
      sessionId: session.id,
      userId,
      expectedVersion: dto.version,
      patch: {
        status,
        sessionCompleted: true,
        endedAt,
        durationSec: elapsedSeconds(session.startedAt, endedAt),
        sessionRpe: dto.sessionRpe,
        painScore: dto.painScore,
        painAreaEnc,
        symptomCodesEnc,
        completedSets,
        skippedSets,
        completionRate,
        stopReason: null,
        safetyEventId: finishSafetyEventId,
        idempotencyKey,
      },
      skippedSets: missing,
    });

    if (outcome.status === 'not_found') {
      throw new ApiError('NOT_FOUND', '未找到可访问的训练会话', 404);
    }
    if (outcome.status === 'state_conflict') {
      throw ApiError.sessionStateConflict('会话状态已变化，请刷新后重试');
    }
    if (outcome.status === 'version_conflict') {
      throw ApiError.versionConflict(outcome.currentVersion);
    }

    const result = buildFinishResult(outcome.session);
    result.safetyNotice = triage.level === 'L2' ? triage.message : null;
    this.logger.log(
      `训练打卡 sessionId=${session.id} status=${result.status} completed=${result.completedSets}/${result.plannedSets} rate=${result.completionRate} safety=${triage.level}`,
    );
    return result;
  }

  async getCurrent(userId: string): Promise<TrainingSessionView> {
    const session = await this.sessions.findActiveByUserId(userId);
    if (!session) {
      throw new ApiError('NOT_FOUND', '当前没有进行中的训练会话', 404);
    }
    return this.withDetails(session);
  }

  async getById(userId: string, sessionId: string): Promise<TrainingSessionView> {
    assertSessionId(sessionId);
    const session = await this.sessions.findByIdForOwner(sessionId, userId);
    if (!session) {
      throw new ApiError('NOT_FOUND', '未找到可访问的训练会话', 404);
    }
    return this.withDetails(session);
  }

  /**
   * 历史列表（PRD 11.1 / API-09）：
   * - 仅已结束会话，按 `startedAt` 倒序 keyset 分页（游标不透明，禁止 offset）；
   * - 时间范围为左闭右开 `[from, to)`，与周统计口径一致；
   * - 摘要不返回疼痛/症状明文，详情复用 GET /training-sessions/{id}。
   */
  async history(userId: string, query: HistoryQueryDto): Promise<SessionHistoryPage> {
    const limit = query.limit ?? DEFAULT_HISTORY_LIMIT;
    const from = query.from ?? null;
    const to = query.to ?? null;
    if (from && to && Date.parse(from) >= Date.parse(to)) {
      throw ApiError.validation([{ field: 'from', message: 'from 必须早于 to' }]);
    }

    let cursor: ReturnType<typeof decodeHistoryCursor> = null;
    if (query.cursor) {
      cursor = decodeHistoryCursor(query.cursor);
      if (!cursor) {
        throw ApiError.validation([
          { field: 'cursor', message: 'cursor 无效，请使用上一页返回的 nextCursor' },
        ]);
      }
    }

    const rows = await this.sessions.listHistory({
      userId,
      fromIso: from,
      toIso: to,
      status: query.status ?? null,
      cursor,
      limit: limit + 1,
    });
    const hasMore = rows.length > limit;
    const pageRows = hasMore ? rows.slice(0, limit) : rows;
    const last = pageRows[pageRows.length - 1];

    return {
      items: pageRows.map(toHistoryItem),
      limit,
      hasMore,
      nextCursor:
        hasMore && last ? encodeHistoryCursor({ startedAt: last.startedAt, id: last.id }) : null,
      filters: { from, to, status: query.status ?? null },
      disclaimer: TRACK_DISCLAIMER,
    };
  }

  /**
   * 周统计（PRD 10.4 / 11.3）：
   * - 计划周以计划创建时间所在自然周（周一，Asia/Shanghai）为第 1 周锚点（TBD-09 默认）；
   * - 仅统计当前 active 计划；完成率分母为该周计划训练次数，未完成记 0（保守口径）。
   */
  async weekly(userId: string, weeks = 8): Promise<WeeklyStatsResult> {
    const plan = await this.getPlanOrNull(userId);
    const weekStarts = recentWeekStarts(weeks);
    if (!plan) {
      return {
        planId: null,
        planVersion: null,
        goal: null,
        weekCount: weeks,
        weeks: weekStarts.map((start, index) => emptyWeek(start, index === weekStarts.length - 1)),
        streak: { currentWeeks: 0, longestWeeks: 0 },
        disclaimer: TRACK_DISCLAIMER,
      };
    }

    const from = new Date(weekStarts[0] as number).toISOString();
    const lastStart = weekStarts[weekStarts.length - 1] as number;
    const to = new Date(lastStart + WEEK_MS).toISOString();
    const rows = await this.sessions.listForStats(userId, plan.id, from, to);
    const planStart = startOfShanghaiWeek(plan.createdAt);

    const weeksView = weekStarts.map((start, index) => {
      const end = start + WEEK_MS;
      const inWeek = rows.filter((row) => {
        const time = Date.parse(row.startedAt);
        return time >= start && time < end;
      });
      const planWeekIndex = Math.floor((start - planStart) / WEEK_MS) + 1;
      const planWeek = plan.weeks.find((item) => item.weekIndex === planWeekIndex);
      const plannedSessions = planWeek ? planWeek.sessions.length : 0;
      const completedSessions = inWeek.filter((row) => row.status === 'completed').length;
      const validCompletedSessions = inWeek.filter(
        (row) =>
          row.status === 'completed' &&
          row.completionRate !== null &&
          row.completionRate >= VALID_COMPLETION_TARGET,
      ).length;
      const durations = inWeek
        .filter((row) => row.status === 'completed' || row.status === 'aborted')
        .map((row) => row.durationSec ?? 0);
      const rpes = inWeek
        .map((row) => row.sessionRpe)
        .filter((value): value is number => typeof value === 'number');
      return {
        weekStart: new Date(start).toISOString(),
        weekEnd: new Date(end).toISOString(),
        planWeekIndex: planWeek ? planWeekIndex : null,
        plannedSessions,
        completedSessions,
        validCompletedSessions,
        completionRate:
          plannedSessions > 0
            ? Math.round((validCompletedSessions / plannedSessions) * 10_000) / 10_000
            : null,
        totalDurationSec: durations.reduce((total, value) => total + value, 0),
        totalCompletedSets: inWeek.reduce((total, row) => total + row.completedSets, 0),
        averageRpe:
          rpes.length > 0
            ? Math.round((rpes.reduce((total, value) => total + value, 0) / rpes.length) * 10) / 10
            : null,
        hasSafetyEvent: inWeek.some(
          (row) => row.status === 'aborted' || (row.painScore !== null && row.painScore >= 4),
        ),
        isCurrent: index === weekStarts.length - 1,
      };
    });

    let currentWeeks = 0;
    for (let index = weeksView.length - 1; index >= 0; index -= 1) {
      const week = weeksView[index];
      if (!week || week.validCompletedSessions < 1) {
        break;
      }
      currentWeeks += 1;
    }
    let longestWeeks = 0;
    let running = 0;
    for (const week of weeksView) {
      if (week.validCompletedSessions >= 1) {
        running += 1;
        longestWeeks = Math.max(longestWeeks, running);
      } else {
        running = 0;
      }
    }

    return {
      planId: plan.id,
      planVersion: plan.version,
      goal: plan.goal,
      weekCount: weeks,
      weeks: weeksView,
      streak: { currentWeeks, longestWeeks },
      disclaimer: TRACK_DISCLAIMER,
    };
  }

  private async getPlanOrNull(userId: string): Promise<GeneratedPlan | null> {
    try {
      return await this.plans.getCurrent(userId);
    } catch (error) {
      if (error instanceof ApiError) {
        if (
          error.code === 'NOT_FOUND' ||
          error.code === 'PROFILE_CHANGED' ||
          error.code === 'RULESET_CHANGED'
        ) {
          return null;
        }
      }
      throw error;
    }
  }

  /** 读取画像：加密数据不可读或存储异常时 fail-closed 503，禁止按「无风险」继续 */
  private async loadProfileSafely(userId: string): Promise<Profile | null> {
    try {
      return await this.profiles.findByUserId(userId);
    } catch (error) {
      this.logger.error(
        `画像读取失败（加密数据不可读或存储异常） userId=${maskId(userId)} reason=${
          error instanceof Error ? error.message : 'unknown'
        }`,
      );
      throw ApiError.recordingUnavailable('安全校验暂不可用，请稍后重试');
    }
  }

  /** 会话期间画像/规则变化：标记但不中断（PRD 7.3），仅记录一次 */
  private async refreshStaleFlags(session: WorkoutSessionRecord, userId: string): Promise<void> {
    if (session.staleDuringSession) {
      return;
    }
    const profile = await this.profiles.findByUserId(userId);
    const rulesetVersion = this.rulesets.assertReady().rulesetVersion;
    const profileChanged = !profile || profile.version !== session.profileVersion;
    const rulesetChanged = rulesetVersion !== session.rulesetVersion;
    let planSuperseded = false;
    try {
      const plan = await this.plans.getById(userId, session.planId);
      planSuperseded = plan.status !== 'active';
    } catch {
      planSuperseded = true;
    }
    if (!profileChanged && !rulesetChanged && !planSuperseded) {
      return;
    }
    await this.sessions.markStale({
      sessionId: session.id,
      userId,
      profileChanged,
      rulesetChanged,
      planSuperseded,
    });
  }

  /** 替换动作全量重验（RP-01～RP-10）：不信任计划 alternatives 自带信息与端侧 */
  private async assertReplacementAllowed(
    userId: string,
    session: WorkoutSessionRecord,
    exercise: WorkoutSessionRecord['snapshot']['exercises'][number],
    performedExerciseId: string,
    existingSet: WorkoutSetRecord | null,
  ): Promise<void> {
    const profile = await this.profiles.findByUserId(userId);
    let constraints: PlanConstraints | null = null;
    try {
      if (profile) {
        constraints = evaluateConstraints(profile, this.rulesets.assertReady());
      }
    } catch {
      constraints = null;
    }
    if (!profile || !constraints) {
      throw ApiError.replacementNotAllowed('RP-07', '画像或安全规则不可用，禁止替换动作');
    }

    const decision = validateReplacement({
      performedExerciseId,
      alternativeIds: exercise.alternatives.map((item) => item.exerciseId),
      original: {
        exerciseId: exercise.exerciseId,
        pattern: exercise.pattern,
        equipment: exercise.equipment,
        intensity: exercise.intensity ?? null,
      },
      forbiddenTags: constraints.forbiddenTags,
      restrictionLevel: constraints.restrictionLevel,
      sessionStatus: session.status,
      existingSet: existingSet
        ? { status: existingSet.status, performedExerciseId: existingSet.performedExerciseId }
        : null,
    });
    if (!decision.allowed) {
      this.logger.warn(
        `替换动作被拒 sessionId=${session.id} exerciseId=${exercise.exerciseId} alt=${performedExerciseId} code=${decision.code}`,
      );
      if (decision.code === 'RP-10') {
        throw ApiError.clientPayloadInvalid(['performedExerciseId']);
      }
      throw ApiError.replacementNotAllowed(decision.code, decision.message);
    }
  }

  private async withDetails(session: WorkoutSessionRecord): Promise<TrainingSessionView> {
    const [sets, events] = await Promise.all([
      this.sessions.listSets(session.id),
      this.sessions.listSafetyEvents(session.id),
    ]);
    const view = await this.toViewWithContext(session);
    const highestPain = events.reduce(
      (max, event) => Math.max(max, event.painScore ?? 0),
      session.painScore ?? 0,
    );
    return {
      ...view,
      painScore: highestPain > 0 ? highestPain : view.painScore,
      sets: sets.map(toSetView),
    };
  }

  /** 读取时补充冷却上下文：最近 L3 事件 + 冷却窗口 + 清单 */
  private async toViewWithContext(session: WorkoutSessionRecord): Promise<TrainingSessionView> {
    const latest = await this.sessions.findLatestSafetyEvent(session.userId);
    const cooldown: SafetyCooldownDecision = latest
      ? resolveSafetyCooldown(latest.serverRecordedAt)
      : { mode: 'none' };
    return this.toView(session, {
      manifest: buildSafetyTriggerManifest(),
      latestSafetyEvent: latest,
      cooldown,
    });
  }

  private toView(session: WorkoutSessionRecord, context?: SessionViewContext): TrainingSessionView {
    const latest = context?.latestSafetyEvent ?? null;
    const cooldown = context?.cooldown ?? { mode: 'none' as const };
    return {
      id: session.id,
      sessionId: session.id,
      sessionKey: session.sessionKey,
      status: session.status,
      planId: session.planId,
      planVersion: session.planRowVersion,
      profileVersion: session.profileVersion,
      rulesetVersion: session.rulesetVersion,
      weekIndex: session.weekIndex,
      dayOfWeek: session.dayOfWeek,
      sessionTitle: session.sessionTitle,
      sessionType: session.sessionType,
      plannedSets: session.plannedSets,
      completedSets: session.completedSets,
      skippedSets: session.skippedSets,
      completionRate: session.completionRate,
      startedAt: session.startedAt,
      endedAt: session.endedAt,
      durationSec: session.durationSec,
      sessionRpe: session.sessionRpe,
      painScore: session.painScore,
      painArea: this.decryptPainArea(session),
      symptomCodes: this.decryptSymptoms(session),
      stopReason: session.stopReason,
      staleDuringSession: session.staleDuringSession,
      profileChangedDuring: session.profileChangedDuring,
      rulesetChangedDuring: session.rulesetChangedDuring,
      planSuperseded: session.planSuperseded,
      client: session.client,
      disclaimer: TRACK_DISCLAIMER,
      disclaimerVersion: session.disclaimerVersion,
      safetyTriggerVersion: session.safetyTriggerVersion,
      safetyCopyVersion: session.safetyCopyVersion,
      safetyTriggerManifest: context?.manifest ?? buildSafetyTriggerManifest(),
      sessionCompleted: session.sessionCompleted,
      effectiveLevel: session.effectiveLevel,
      levelSource: session.levelSource,
      continuedAfterSafetyStop: session.continuedAfterSafetyStop,
      safetyCooldownNotice: session.safetyCooldownNotice,
      safetyStopAcknowledgedAt: session.safetyStopAcknowledgedAt,
      acknowledgedSafetyEventId: session.acknowledgedSafetyEventId,
      latestSafetyEvent: latest
        ? {
            id: latest.eventId,
            effectiveLevel: latest.effectiveLevel as SafetyLevel,
            serverRecordedAt: latest.serverRecordedAt,
          }
        : null,
      safetyCooldown: {
        window:
          cooldown.mode === 'hard_block'
            ? '0_24h'
            : cooldown.mode === 'confirm'
              ? '24_72h'
              : 'none',
        eventId: latest?.eventId ?? null,
        retryAfterSec: cooldown.mode === 'hard_block' ? cooldown.retryAfterSec : 0,
      },
      recoveryTrimmed: session.recoveryTrimmed,
      recoveryPolicyVersion: session.recoveryPolicyVersion,
      trimmedExerciseIds: session.trimmedExerciseIds,
      version: session.version,
      exercises: session.snapshot.exercises,
    };
  }

  private encrypt(value: string | null, aad: string): string | null {
    return value === null ? null : this.cipher.encrypt(value, aad);
  }

  private decryptPainArea(session: WorkoutSessionRecord): PainArea | null {
    if (!session.painAreaEnc) {
      return null;
    }
    try {
      return JSON.parse(
        this.cipher.decrypt(session.painAreaEnc, `${session.id}:painArea`),
      ) as PainArea;
    } catch {
      this.logger.warn(`疼痛部位解密失败 sessionId=${session.id}`);
      return null;
    }
  }

  private decryptSymptoms(session: WorkoutSessionRecord): SymptomCode[] {
    if (!session.symptomCodesEnc) {
      return [];
    }
    try {
      const parsed = JSON.parse(
        this.cipher.decrypt(session.symptomCodesEnc, `${session.id}:symptomCodes`),
      ) as SymptomCode[];
      return Array.isArray(parsed) ? parsed : [];
    } catch {
      this.logger.warn(`症状解密失败 sessionId=${session.id}`);
      return [];
    }
  }
}

interface SessionViewContext {
  manifest: ReturnType<typeof buildSafetyTriggerManifest>;
  latestSafetyEvent: LatestSafetyEventRow | null;
  cooldown: SafetyCooldownDecision;
}

interface FeedbackInput extends SafetyInput {
  type?: 'pain' | 'symptom';
  sessionRpe?: number;
  continuedAfterWarning?: boolean;
  occurredAt?: string;
  eventId?: string;
  symptomDetailLost?: boolean;
  reasonCategory?: string;
  clientSeq?: string;
}

const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

function assertSessionId(sessionId: string): void {
  if (!UUID_PATTERN.test(sessionId)) {
    throw ApiError.validation([{ field: 'id', message: '会话 ID 必须是合法 UUID' }]);
  }
}

function normalizeIdempotencyKey(value?: string): string | null {
  if (!value) {
    return null;
  }
  const trimmed = value.trim();
  if (!IDEMPOTENCY_PATTERN.test(trimmed)) {
    throw ApiError.validation([
      {
        field: 'Idempotency-Key',
        message: 'Idempotency-Key 必须是 8-128 位字母、数字或 . _ : -',
      },
    ]);
  }
  return trimmed;
}

/** 反馈内容判定：离线安全停止标记也算有效内容 */
function hasFeedbackContent(dto: FeedbackInput): boolean {
  return (
    dto.symptomDetailLost === true ||
    dto.painScore !== undefined ||
    dto.painArea !== undefined ||
    (dto.symptomCodes?.length ?? 0) > 0 ||
    dto.sessionRpe !== undefined ||
    dto.clientLevel !== undefined
  );
}

function buildSafetyPopulation(riskFlags: Array<{ code: string }>): SafetyPopulation {
  const codes = new Set(riskFlags.map((flag) => flag.code));
  return {
    cardiovascular: codes.has('RISK_CARDIOVASCULAR_HISTORY'),
    pregnant: codes.has('RISK_PREGNANCY_OR_POSTPARTUM'),
    postSurgery: codes.has('RISK_POST_SURGERY'),
    respiratory: codes.has('RISK_RESPIRATORY_CONDITION'),
    underage: codes.has('RISK_UNDERAGE'),
  };
}

/** CK-11：端侧时间异常校正（仅影响记录事实，不阻断） */
function normalizeRecordedAt(
  value: string | undefined,
  startedAt: string,
  now: number = Date.now(),
): { value: string; corrected: boolean } {
  if (!value) {
    return { value: new Date(now).toISOString(), corrected: false };
  }
  const recorded = Date.parse(value);
  const started = Date.parse(startedAt);
  if (
    Number.isNaN(recorded) ||
    recorded > now + 5 * 60_000 ||
    (Number.isFinite(started) && recorded < started - 24 * 3600_000)
  ) {
    return { value: new Date(now).toISOString(), corrected: true };
  }
  return { value, corrected: false };
}

function buildFeedbackResult(
  event: WorkoutSafetyEventRecord,
  sessionStatus: SessionStatus,
): FeedbackResult {
  return {
    eventId: event.id,
    clientLevel: event.clientLevel,
    serverLevel: event.serverLevel,
    effectiveLevel: event.effectiveLevel,
    levelSource: event.levelSource,
    action: event.action,
    messageCode: event.messageCode,
    message: null,
    emergencyAdvice: event.level === 'L3',
    safetyTriggerVersion: SAFETY_TRIGGER_VERSION,
    safetyCopyVersion: SAFETY_COPY_VERSION,
    sessionStatus,
    recorded: true,
    sessionUpdatePending: false,
    recordedAt: event.occurredAt,
  };
}

function defaultReps(
  reps: { min: number; max: number } | null,
  _durationSec: number | null,
): number | null {
  return reps ? Math.round((reps.min + reps.max) / 2) : null;
}

function elapsedSeconds(startedAt: string, endedAt: string): number {
  return Math.max(0, Math.round((Date.parse(endedAt) - Date.parse(startedAt)) / 1000));
}

function listMissingSets(
  session: WorkoutSessionRecord,
  recorded: WorkoutSetRecord[],
  recordedAt: string,
): WorkoutSetRecord[] {
  const recordedKeys = new Set(recorded.map((set) => `${set.exerciseId}:${set.setIndex}`));
  const missing: WorkoutSetRecord[] = [];
  for (const exercise of session.snapshot.exercises) {
    for (let setIndex = 1; setIndex <= exercise.sets; setIndex += 1) {
      if (recordedKeys.has(`${exercise.exerciseId}:${setIndex}`)) {
        continue;
      }
      missing.push({
        sessionId: session.id,
        exerciseIndex: exercise.exerciseIndex,
        exerciseId: exercise.exerciseId,
        exerciseName: exercise.name,
        setIndex,
        status: 'skipped',
        actualReps: null,
        actualDurationSec: null,
        actualLoadKg: null,
        rpe: null,
        performedExerciseId: null,
        replacedFromExerciseId: null,
        skipReason: null,
        recordedAt,
        timestampCorrected: false,
      });
    }
  }
  return missing;
}

function buildFinishResult(session: WorkoutSessionRecord): FinishResult {
  const finishedAt = session.endedAt ?? new Date().toISOString();
  return {
    sessionId: session.id,
    status: session.status,
    sessionCompleted: session.status === 'completed',
    plannedSets: session.plannedSets,
    completedSets: session.completedSets,
    skippedSets: session.skippedSets,
    completionRate: session.completionRate,
    validCompletion: isValidCompletion(session.status, session.completionRate),
    durationSec: session.durationSec ?? 0,
    sessionRpe: session.sessionRpe ?? 0,
    endedAt: finishedAt,
    effectiveLevel: session.effectiveLevel,
    safetyTriggered:
      session.effectiveLevel === 'L2' ||
      session.effectiveLevel === 'L3' ||
      session.stopReason === 'red_flag',
    safetyNotice: null,
    stopReason: session.stopReason,
    safetyTriggerVersion: session.safetyTriggerVersion,
    safetyCopyVersion: session.safetyCopyVersion,
    disclaimer: TRACK_DISCLAIMER,
  };
}

function toHistoryItem(row: SessionHistoryRow): SessionHistoryItem {
  return {
    id: row.id,
    startedAt: row.startedAt,
    endedAt: row.endedAt,
    planId: row.planId,
    planVersion: row.planVersion,
    weekIndex: row.weekIndex,
    dayOfWeek: row.dayOfWeek,
    sessionTitle: row.sessionTitle,
    sessionType: row.sessionType,
    status: row.status,
    completionRate: row.completionRate,
    plannedSets: row.plannedSets,
    completedSets: row.completedSets,
    durationSec: row.durationSec,
    sessionRpe: row.sessionRpe,
    // 安全事件标记只暴露「是否发生 + 最高等级」，不返回症状/疼痛明细（详情接口 owner 校验后返回）
    hasSafetyEvent:
      row.effectiveLevel !== null || row.safetyEventId !== null || row.stopReason === 'red_flag',
    effectiveLevel: row.effectiveLevel,
    planSuperseded: row.planSuperseded,
  };
}

function toSetView(set: WorkoutSetRecord): TrainingSetView {
  return {
    exerciseIndex: set.exerciseIndex,
    exerciseId: set.exerciseId,
    exerciseName: set.exerciseName,
    setIndex: set.setIndex,
    status: set.status,
    actualReps: set.actualReps,
    actualDurationSec: set.actualDurationSec,
    actualLoadKg: set.actualLoadKg,
    rpe: set.rpe,
    performedExerciseId: set.performedExerciseId,
    replacedFromExerciseId: set.replacedFromExerciseId,
    skipReason: set.skipReason,
    recordedAt: set.recordedAt,
    timestampCorrected: set.timestampCorrected,
  };
}

function maskId(value: string): string {
  return value.length <= 8 ? '***' : `${value.slice(0, 4)}***${value.slice(-4)}`;
}

/** Asia/Shanghai 自然周（周一 00:00）起点，返回 epoch ms */
function startOfShanghaiWeek(iso: string): number {
  const local = Date.parse(iso) + SHANGHAI_OFFSET_MS;
  const day = new Date(local).getUTCDay();
  const diff = (day + 6) % 7;
  const localStart = Math.floor(local / 86_400_000) * 86_400_000 - diff * 86_400_000;
  return localStart - SHANGHAI_OFFSET_MS;
}

/** 最近 N 个自然周（含当前周）的起点，升序 */
function recentWeekStarts(count: number): number[] {
  const current = startOfShanghaiWeek(new Date().toISOString());
  const starts: number[] = [];
  for (let index = count - 1; index >= 0; index -= 1) {
    starts.push(current - index * WEEK_MS);
  }
  return starts;
}

function emptyWeek(start: number, isCurrent: boolean): WeeklySessionStat {
  return {
    weekStart: new Date(start).toISOString(),
    weekEnd: new Date(start + WEEK_MS).toISOString(),
    planWeekIndex: null,
    plannedSessions: 0,
    completedSessions: 0,
    validCompletedSessions: 0,
    completionRate: null,
    totalDurationSec: 0,
    totalCompletedSets: 0,
    averageRpe: null,
    hasSafetyEvent: false,
    isCurrent,
  };
}
