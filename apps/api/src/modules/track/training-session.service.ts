import { Injectable, Logger } from '@nestjs/common';
import { randomUUID } from 'node:crypto';
import { ApiError } from '../../common/errors/api-error';
import type { GeneratedPlan } from '../plan/domain/plan.types';
import { resolveStartGate } from '../plan/domain/start-gate';
import { PlanService } from '../plan/plan.service';
import { RulesetService } from '../plan/rules/ruleset.service';
import { FieldCipherService } from '../profile/crypto/field-cipher.service';
import { ProfileRepository } from '../profile/profile.repository';
import type { FinishSessionDto } from './dto/finish-session.dto';
import type { RecordSetDto } from './dto/record-set.dto';
import type { StartSessionDto } from './dto/start-session.dto';
import { isValidCompletion, resolveCompletionRate } from './domain/completion';
import { isReplacementAllowed } from './domain/replacement';
import { triageSafety } from './domain/safety-triage';
import type { SafetyInput, SafetyTriageResult } from './domain/safety-triage';
import {
  SAFETY_TRIGGER_VERSION,
  TRACK_DISCLAIMER,
  TRACK_DISCLAIMER_VERSION,
  buildSessionSnapshot,
  countPlannedSets,
} from './domain/track.types';
import type {
  FinishResult,
  PainArea,
  SessionStatus,
  SymptomCode,
  TrainingSessionView,
  TrainingSetView,
  WorkoutSessionRecord,
  WorkoutSetRecord,
} from './domain/track.types';
import { TrainingSessionRepository } from './training-session.repository';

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
    completionRate: number;
  };
}

export interface FeedbackResult {
  level: SafetyTriageResult['level'];
  action: SafetyTriageResult['action'];
  messageCode: string | null;
  message: string | null;
  emergencyAdvice: boolean;
  sessionStatus: SessionStatus;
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

@Injectable()
export class TrainingSessionService {
  private readonly logger = new Logger(TrainingSessionService.name);

  constructor(
    private readonly sessions: TrainingSessionRepository,
    private readonly plans: PlanService,
    private readonly profiles: ProfileRepository,
    private readonly rulesets: RulesetService,
    private readonly cipher: FieldCipherService,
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
        return { session: this.toView(existing), reused: true };
      }
    }

    const active = await this.sessions.findActiveByUserId(userId);
    if (active) {
      throw ApiError.sessionInProgress(active.id);
    }

    const plan = await this.plans.getById(userId, dto.planId);
    if (plan.status !== 'active') {
      throw ApiError.sessionStateConflict('该计划已被新计划替代，请使用当前生效计划开始训练');
    }
    const ruleset = this.rulesets.assertReady();
    const profile = await this.profiles.findByUserId(userId);
    const gate = resolveStartGate(plan, {
      profileVersion: profile?.version ?? null,
      rulesetVersion: ruleset.rulesetVersion,
    });
    if (!gate.startAllowed) {
      this.logger.warn(
        `开始训练被准入拦截 userId=${maskId(userId)} planId=${plan.id} reasons=${gate.startBlockReasons.join(',')}`,
      );
      throw ApiError.startBlocked(gate.startBlockReasons);
    }

    const week = plan.weeks.find((item) => item.weekIndex === dto.weekIndex);
    if (!week) {
      throw ApiError.validation([
        { field: 'weekIndex', message: '计划中不存在该周' },
      ]);
    }
    const session = week.sessions.find((item) => item.dayOfWeek === dto.dayOfWeek);
    if (!session) {
      throw ApiError.validation([
        { field: 'dayOfWeek', message: '该周此日为休息日，没有可执行的训练' },
      ]);
    }

    const snapshot = buildSessionSnapshot(session);
    const plannedSets = countPlannedSets(snapshot);
    if (session.sessionType === 'training' && plannedSets === 0) {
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
      completionRate: 0,
      status: 'in_progress',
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
        return { session: this.toView(existing), reused: true };
      }
      throw ApiError.sessionStateConflict('会话创建冲突，请重试');
    }

    this.logger.log(
      `开始训练 sessionId=${outcome.session.id} planId=${plan.id} week=${dto.weekIndex} day=${dto.dayOfWeek} plannedSets=${plannedSets}`,
    );
    return { session: this.toView(outcome.session), reused: false };
  }

  /** 组记录：按 exerciseId+setIndex 幂等；替换动作仅允许 alternatives/白名单 */
  async recordSet(
    userId: string,
    sessionId: string,
    dto: RecordSetDto,
  ): Promise<RecordSetResult> {
    assertSessionId(sessionId);
    const session = await this.sessions.findByIdForOwner(sessionId, userId);
    if (!session) {
      throw new ApiError('NOT_FOUND', '未找到可访问的训练会话', 404);
    }
    if (session.status !== 'in_progress') {
      throw ApiError.sessionStateConflict('会话已结束，不能再记录组');
    }

    await this.refreshStaleFlags(session, userId);

    const exercise = session.snapshot.exercises.find(
      (item) => item.exerciseIndex === dto.exerciseIndex,
    );
    if (!exercise) {
      throw ApiError.validation([{ field: 'exerciseIndex', message: '动作下标不存在' }]);
    }
    if (dto.setIndex > exercise.sets) {
      throw ApiError.validation([
        { field: 'setIndex', message: `该动作只有 ${exercise.sets} 组` },
      ]);
    }

    const performedExerciseId = dto.performedExerciseId ?? exercise.exerciseId;
    if (!isReplacementAllowed(exercise, performedExerciseId)) {
      throw ApiError.replacementNotAllowed();
    }
    const replaced = performedExerciseId !== exercise.exerciseId;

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
      recordedAt: dto.recordedAt ?? new Date().toISOString(),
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
  async feedback(
    userId: string,
    sessionId: string,
    dto: FeedbackInput,
  ): Promise<FeedbackResult> {
    assertSessionId(sessionId);
    const session = await this.sessions.findByIdForOwner(sessionId, userId);
    if (!session) {
      throw new ApiError('NOT_FOUND', '未找到可访问的训练会话', 404);
    }
    if (session.status !== 'in_progress') {
      throw ApiError.sessionStateConflict('会话已结束，不能再上报不适');
    }

    const triage = triageSafety(dto);
    const occurredAt = dto.occurredAt ?? new Date().toISOString();
    const painAreaEnc = this.encrypt(
      dto.painArea ? JSON.stringify(dto.painArea) : null,
      `${session.id}:painArea`,
    );
    const symptomCodesEnc = this.encrypt(
      dto.symptomCodes && dto.symptomCodes.length > 0
        ? JSON.stringify(dto.symptomCodes)
        : null,
      `${session.id}:symptomCodes`,
    );

    await this.sessions.appendSafetyEvent({
      id: randomUUID(),
      sessionId: session.id,
      userId,
      eventType:
        dto.type ?? (dto.symptomCodes && dto.symptomCodes.length > 0 ? 'symptom' : 'pain'),
      level: triage.level,
      painScore: dto.painScore ?? null,
      painAreaEnc,
      symptomCodesEnc,
      action: triage.action,
      continuedAfterWarning: dto.continuedAfterWarning ?? false,
      occurredAt,
    });

    let status: SessionStatus = session.status;
    if (triage.level === 'L3') {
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
          painScore: dto.painScore ?? session.painScore,
          painAreaEnc: painAreaEnc ?? session.painAreaEnc,
          symptomCodesEnc: symptomCodesEnc ?? session.symptomCodesEnc,
        },
      });
      if (!aborted) {
        throw ApiError.sessionStateConflict('会话已结束，不能再上报不适');
      }
      status = 'aborted';
      this.logger.warn(
        `安全终止 sessionId=${session.id} level=${triage.level} code=${triage.messageCode ?? 'none'}`,
      );
    } else if (dto.sessionRpe !== undefined) {
      await this.sessions.updateMetrics({
        sessionId: session.id,
        userId,
        sessionRpe: dto.sessionRpe,
      });
    }

    return {
      level: triage.level,
      action: triage.action,
      messageCode: triage.messageCode,
      message: triage.message,
      emergencyAdvice: triage.emergencyAdvice,
      sessionStatus: status,
      recordedAt: occurredAt,
    };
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
    if (session.status !== 'in_progress') {
      if (session.idempotencyKey === idempotencyKey) {
        return buildFinishResult(session);
      }
      throw ApiError.sessionStateConflict('会话已结束，请勿重复打卡');
    }
    if (session.version !== dto.version) {
      throw ApiError.versionConflict(session.version);
    }

    const triage = triageSafety(dto);
    const safetyTriggered = triage.level === 'L2' || triage.level === 'L3';
    const finished = triage.level === 'L3';
    const endedAt = new Date().toISOString();
    const status: SessionStatus = finished ? 'aborted' : 'completed';
    const sets = await this.sessions.listSets(session.id);
    const completedSets = sets.filter((item) => item.status === 'completed').length;
    const completionRate = resolveCompletionRate(
      session.sessionType,
      status,
      completedSets,
      session.plannedSets,
    );
    const skippedSets = Math.max(session.plannedSets - completedSets, 0);
    const missing = listMissingSets(session, sets, endedAt);
    const painAreaEnc = this.encrypt(
      dto.painArea ? JSON.stringify(dto.painArea) : null,
      `${session.id}:painArea`,
    );
    const symptomCodesEnc = this.encrypt(
      dto.symptomCodes && dto.symptomCodes.length > 0
        ? JSON.stringify(dto.symptomCodes)
        : null,
      `${session.id}:symptomCodes`,
    );

    const outcome = await this.sessions.finish({
      sessionId: session.id,
      userId,
      expectedVersion: dto.version,
      patch: {
        status,
        endedAt,
        durationSec: elapsedSeconds(session.startedAt, endedAt),
        sessionRpe: dto.sessionRpe,
        painScore: dto.painScore,
        painAreaEnc,
        symptomCodesEnc,
        completedSets,
        skippedSets,
        completionRate,
        stopReason: finished ? 'red_flag' : null,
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

    if (triage.level !== 'none') {
      await this.sessions.appendSafetyEvent({
        id: randomUUID(),
        sessionId: session.id,
        userId,
        eventType: dto.symptomCodes && dto.symptomCodes.length > 0 ? 'symptom' : 'pain',
        level: triage.level,
        painScore: dto.painScore,
        painAreaEnc,
        symptomCodesEnc,
        action: finished ? 'aborted_session' : triage.action,
        continuedAfterWarning: false,
        occurredAt: endedAt,
      });
    }

    const result = buildFinishResult(outcome.session);
    this.logger.log(
      `训练打卡 sessionId=${session.id} status=${result.status} completed=${result.completedSets}/${result.plannedSets} rate=${result.completionRate} safety=${safetyTriggered}`,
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
        (row) => row.status === 'completed' && row.completionRate >= VALID_COMPLETION_TARGET,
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

  private async withDetails(session: WorkoutSessionRecord): Promise<TrainingSessionView> {
    const [sets, events] = await Promise.all([
      this.sessions.listSets(session.id),
      this.sessions.listSafetyEvents(session.id),
    ]);
    const view = this.toView(session);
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

  private toView(session: WorkoutSessionRecord): TrainingSessionView {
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
      return JSON.parse(this.cipher.decrypt(session.painAreaEnc, `${session.id}:painArea`)) as PainArea;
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

interface FeedbackInput extends SafetyInput {
  type?: 'pain' | 'symptom';
  sessionRpe?: number;
  continuedAfterWarning?: boolean;
  occurredAt?: string;
}

const UUID_PATTERN =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

function assertSessionId(sessionId: string): void {
  if (!UUID_PATTERN.test(sessionId)) {
    throw ApiError.validation([{ field: 'id', message: '会话 ID 必须是合法 UUID' }]);
  }
}

function normalizeIdempotencyKey(value?: string): string | null {  if (!value) {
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
    plannedSets: session.plannedSets,
    completedSets: session.completedSets,
    skippedSets: session.skippedSets,
    completionRate: session.completionRate,
    validCompletion: isValidCompletion(session.status, session.completionRate),
    durationSec: session.durationSec ?? 0,
    sessionRpe: session.sessionRpe ?? 0,
    endedAt: finishedAt,
    safetyTriggered: session.stopReason === 'red_flag' || (session.painScore ?? 0) >= 4,
    stopReason: session.stopReason,
    disclaimer: TRACK_DISCLAIMER,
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
