import type { Profile } from '../../profile/domain/profile.types';
import type { Ruleset, SafetyTag } from '../rules/ruleset.types';
import { ACTION_LIBRARY, findExercise } from './action-library';
import type { ActionLibraryExercise } from './plan.types';
import type {
  GeneratedPlan,
  PlanConstraints,
  PlanExercise,
  PlanExerciseAlternative,
  PlanExplanation,
  PlanGenerationInput,
  PlanSession,
  PlanWeek,
  SessionType,
} from './plan.types';

const PROMPT_VERSION = 'prompt-v1';
export const PLAN_PROMPT_VERSION = PROMPT_VERSION;

type SessionKind =
  'full_body' | 'upper' | 'lower' | 'push' | 'pull' | 'legs' | 'aerobic' | 'mobility' | 'recovery';

const EXPERIENCE_RANK: Record<string, number> = {
  none: 0,
  beginner: 1,
  intermediate: 2,
  advanced: 3,
};

const WEEK_VOLUME_FACTOR = [0.75, 1, 1.1];
const WEEK_TARGET_RPE = [4, 5, 6];

const TRAINING_DAY_PATTERNS: Record<number, number[]> = {
  1: [1],
  2: [1, 4],
  3: [1, 3, 5],
  4: [1, 2, 4, 5],
  5: [1, 2, 4, 5, 6],
};

const GOAL_SESSION_TEMPLATES: Record<string, SessionKind[]> = {
  fat_loss: ['full_body', 'aerobic', 'full_body', 'aerobic', 'aerobic'],
  muscle_gain: ['upper', 'lower', 'upper', 'lower', 'upper'],
  endurance: ['aerobic', 'full_body', 'aerobic', 'aerobic', 'aerobic'],
  general_fitness: ['full_body', 'aerobic', 'full_body', 'mobility', 'aerobic'],
  rehabilitation: ['mobility', 'full_body', 'mobility', 'full_body', 'mobility'],
};

const PATTERNS_BY_KIND: Record<SessionKind, string[]> = {
  full_body: ['squat', 'hinge', 'push', 'pull', 'core', 'mobility'],
  upper: ['push', 'pull', 'push', 'pull', 'core', 'mobility'],
  lower: ['squat', 'hinge', 'core', 'squat', 'core', 'mobility'],
  push: ['push', 'push', 'core', 'pull', 'mobility'],
  pull: ['pull', 'pull', 'core', 'push', 'mobility'],
  legs: ['squat', 'hinge', 'core', 'squat', 'mobility'],
  aerobic: ['aerobic', 'aerobic', 'core', 'mobility'],
  mobility: ['mobility', 'mobility', 'core', 'mobility'],
  recovery: ['mobility', 'aerobic', 'mobility'],
};

const TITLES: Record<SessionKind, string> = {
  full_body: '全身训练',
  upper: '上肢训练',
  lower: '下肢训练',
  push: '推力训练',
  pull: '拉力训练',
  legs: '腿部训练',
  aerobic: '有氧训练',
  mobility: '活动度训练',
  recovery: '主动恢复',
};

/**
 * 确定性规则基线生成器（PRD 10.3）。
 *
 * - 不依赖外部服务，任何 LLM 故障下都能产出可校验计划；
 * - 只消费约束求解结果与动作库，不使用随机数，同输入同输出；
 * - `generator=rule_baseline`，并强制附带「标准安全模板」说明。
 */
export function generateBaselinePlan(
  profile: Profile,
  constraints: PlanConstraints,
  ruleset: Ruleset,
  input: PlanGenerationInput,
): GeneratedPlan {
  const allowed = buildAllowedExercisePool(profile, constraints);
  if (allowed.length === 0) {
    throw new Error('动作库在合并约束下无可用动作');
  }

  const trainingDays = constraints.targetTrainingDays;
  const recoveryCount = Math.max(0, constraints.plannedSessionCount - trainingDays);
  const trainingDayNumbers = TRAINING_DAY_PATTERNS[trainingDays] ?? TRAINING_DAY_PATTERNS[1]!;
  const recoveryDayNumbers = pickRecoveryDays(trainingDayNumbers, recoveryCount);

  const weeks: PlanWeek[] = [];
  for (let weekIndex = 1; weekIndex <= constraints.planWeeks; weekIndex += 1) {
    const cycleWeek = ((weekIndex - 1) % 4) + 1;
    const phase = cycleWeek === 4 ? 'deload' : cycleWeek === 1 ? 'adaptation' : 'accumulation';
    const weekVolume = cycleWeek === 4 ? 0.5 : (WEEK_VOLUME_FACTOR[cycleWeek - 1] ?? 1);
    const weekTargetRpe =
      cycleWeek === 4
        ? Math.min(constraints.maxRpe, 3)
        : Math.min(constraints.maxRpe, WEEK_TARGET_RPE[cycleWeek - 1] ?? 5);

    const sessions: PlanSession[] = [];
    const template =
      GOAL_SESSION_TEMPLATES[profile.goal] ?? GOAL_SESSION_TEMPLATES.general_fitness!;

    for (let index = 0; index < trainingDays; index += 1) {
      const kind = resolveSessionKind(template[index % template.length]!, constraints);
      sessions.push(
        buildSession({
          kind,
          dayOfWeek: trainingDayNumbers[index] ?? index + 1,
          sessionType: 'training',
          weekTargetRpe,
          weekVolume,
          constraints,
          allowed,
          hasUnresolvedInjury: constraints.injuryAreas.length > 0,
        }),
      );
    }

    for (let index = 0; index < recoveryCount; index += 1) {
      sessions.push(
        buildRecoverySession({
          dayOfWeek: recoveryDayNumbers[index] ?? 7,
          constraints,
          allowed,
        }),
      );
    }

    sessions.sort((left, right) => left.dayOfWeek - right.dayOfWeek);
    weeks.push({
      weekIndex,
      phase,
      targetRpe: weekTargetRpe,
      volumeFactor: Number((weekVolume * constraints.volumeFactor).toFixed(2)),
      sessions,
    });
  }

  const explanations = buildExplanations(profile, constraints, ruleset);
  return {
    id: input.planId,
    profileId: profile.id,
    profileVersion: profile.version,
    status: 'active',
    generator: 'rule_baseline',
    generationMeta: {
      rulesetVersion: ruleset.rulesetVersion,
      promptVersion: PROMPT_VERSION,
      generationTraceId: input.traceId,
      generatedAt: input.generatedAt,
      inputDigest: input.inputDigest,
      generator: 'rule_baseline',
      generationSource: 'rule_baseline',
    },
    rulesetVersion: ruleset.rulesetVersion,
    goal: profile.goal,
    goalCycleWeeks: constraints.planWeeks,
    restrictionLevel: constraints.restrictionLevel,
    restrictions: constraints.restrictionMessages,
    weeks,
    explanations,
    disclaimer: ruleset.textValidation.requiredDisclaimer,
    executable: true,
    version: 1,
    createdAt: input.generatedAt,
    updatedAt: input.generatedAt,
  };
}

function resolveSessionKind(kind: SessionKind, constraints: PlanConstraints): SessionKind {
  if (constraints.contentRestrictions.includes('breathing_mobility_only')) {
    return 'mobility';
  }
  if (
    constraints.contentRestrictions.includes('daily_activity_only') ||
    constraints.contentRestrictions.includes('breathing_mobility_only')
  ) {
    return kind === 'mobility' ? 'mobility' : 'aerobic';
  }
  if (constraints.goalPolicy === 'rehab_template' && (kind === 'upper' || kind === 'lower')) {
    return 'full_body';
  }
  return kind;
}

function pickRecoveryDays(trainingDays: number[], count: number): number[] {
  const preferred = [3, 7, 6, 4];
  const result: number[] = [];
  for (const day of preferred) {
    if (result.length >= count) break;
    if (!trainingDays.includes(day)) {
      result.push(day);
    }
  }
  return result;
}

/**
 * 合并约束后的允许动作池：LLM 白名单与规则基线共用同一实现，避免两套过滤逻辑漂移。
 */
export function buildAllowedExercisePool(
  profile: Profile,
  constraints: PlanConstraints,
): ActionLibraryExercise[] {
  const forbidden = new Set<SafetyTag>(constraints.forbiddenTags);
  if (constraints.contentRestrictions.includes('no_interval')) {
    forbidden.add('hiit');
    forbidden.add('sprint');
  }
  if (constraints.contentRestrictions.includes('core_caution')) {
    forbidden.add('abdominal_pressure');
    forbidden.add('high_iap');
  }
  if (
    constraints.contentRestrictions.includes('bodyweight_light_only') ||
    constraints.goalPolicy === 'rehab_template'
  ) {
    forbidden.add('loaded');
  }

  const equipment = new Set(constraints.equipment);
  const experienceRank = EXPERIENCE_RANK[profile.experienceLevel] ?? 0;
  const injuryAreas = new Set(constraints.injuryAreas.map((injury) => injury.area));
  const injuryPatterns = new Set(
    constraints.injuryAreas.flatMap((injury) => injury.forbiddenPatterns),
  );

  return ACTION_LIBRARY.filter((exercise) => {
    if (!exercise.active) return false;
    if (!equipment.has(exercise.equipment)) return false;
    if ((EXPERIENCE_RANK[exercise.minExperience] ?? 0) > experienceRank) return false;
    if (exercise.safetyTags.some((tag) => forbidden.has(tag))) return false;
    if (injuryPatterns.has(exercise.pattern)) return false;
    if (injuryAreas.has(exercise.bodyRegion)) return false;
    return true;
  }).sort((left, right) => left.exerciseId.localeCompare(right.exerciseId));
}

interface SessionBuildInput {
  kind: SessionKind;
  dayOfWeek: number;
  sessionType: SessionType;
  weekTargetRpe: number;
  weekVolume: number;
  constraints: PlanConstraints;
  allowed: ActionLibraryExercise[];
  hasUnresolvedInjury: boolean;
}

function buildSession(input: SessionBuildInput): PlanSession {
  const minutes = input.constraints.targetSessionMinutes;
  const { warmupMinutes, cooldownMinutes, mainMinutes } = splitDurations(minutes);
  const countRange = exerciseCountFor(minutes);
  const exerciseCount = pickExerciseCount(input.kind, countRange);

  const exercises: PlanExercise[] = [];
  const patterns = PATTERNS_BY_KIND[input.kind];
  let cursor = 0;

  for (let index = 0; index < exerciseCount; index += 1) {
    const desiredPattern = patterns[index % patterns.length] ?? 'mobility';
    const picked = pickExercise(
      input.allowed,
      desiredPattern,
      exercises.map((exercise) => exercise.exerciseId),
      cursor,
    );
    if (!picked) {
      continue;
    }
    cursor = input.allowed.indexOf(picked) + 1;
    exercises.push(
      prescribe({
        exercise: picked,
        weekTargetRpe: input.weekTargetRpe,
        weekVolume: input.weekVolume,
        constraints: input.constraints,
        hasUnresolvedInjury: input.hasUnresolvedInjury,
      }),
    );
  }

  if (exercises.length === 0) {
    throw new Error('无法为训练日选择任何合规动作');
  }

  const title = `${TITLES[input.kind]} ${String.fromCharCode(65 + (input.dayOfWeek % 3))}`;
  return {
    dayOfWeek: input.dayOfWeek,
    sessionType: input.sessionType,
    title: truncate(title, 40),
    durationMinutes: minutes,
    blocks: [
      {
        type: 'warmup',
        durationMinutes: warmupMinutes,
        items: buildWarmupItems(input.kind, warmupMinutes),
      },
      {
        type: 'main',
        durationMinutes: mainMinutes,
        exercises,
      },
      {
        type: 'cooldown',
        durationMinutes: cooldownMinutes,
        items: buildCooldownItems(cooldownMinutes),
      },
    ],
  };
}

function buildRecoverySession(input: {
  dayOfWeek: number;
  constraints: PlanConstraints;
  allowed: ActionLibraryExercise[];
}): PlanSession {
  const minutes = Math.min(20, Math.max(10, input.constraints.targetSessionMinutes));
  const mainMinutes = Math.max(0, minutes - 10);
  const mobility = input.allowed.find((exercise) => exercise.pattern === 'mobility');
  const exercises: PlanExercise[] = [];
  if (mobility) {
    exercises.push(
      prescribe({
        exercise: mobility,
        weekTargetRpe: Math.min(3, input.constraints.maxRpe),
        weekVolume: 1,
        constraints: input.constraints,
        hasUnresolvedInjury: input.constraints.injuryAreas.length > 0,
      }),
    );
  }
  return {
    dayOfWeek: input.dayOfWeek,
    sessionType: 'active_recovery',
    title: '主动恢复',
    durationMinutes: minutes,
    blocks: [
      {
        type: 'warmup',
        durationMinutes: 5,
        items: buildWarmupItems('recovery', 5),
      },
      {
        type: 'main',
        durationMinutes: mainMinutes,
        exercises,
      },
      {
        type: 'cooldown',
        durationMinutes: 5,
        items: buildCooldownItems(5),
      },
    ],
  };
}

function splitDurations(minutes: number): {
  warmupMinutes: number;
  cooldownMinutes: number;
  mainMinutes: number;
} {
  if (minutes >= 20) {
    const warmupMinutes = clamp(Math.round(minutes * 0.15), 5, 10);
    const cooldownMinutes = clamp(Math.round(minutes * 0.12), 5, 10);
    return {
      warmupMinutes,
      cooldownMinutes,
      mainMinutes: Math.max(0, minutes - warmupMinutes - cooldownMinutes),
    };
  }
  // rules-v1 草案对 10–15 分钟会话的 5+5 分钟热身/冷身与主训练占比存在冲突，
  // 短会话按最小可行比例压缩，待安全评审定稿（TBD 记录见交付说明）。
  const edge = Math.max(2, Math.round(minutes * 0.2));
  return { warmupMinutes: edge, cooldownMinutes: edge, mainMinutes: minutes - edge * 2 };
}

function exerciseCountFor(minutes: number): [number, number] {
  const buckets = [10, 15, 30, 45, 60, 90, 120, 150, 180];
  const bucket = buckets.filter((value) => value <= minutes).pop() ?? 10;
  const range = EXERCISE_COUNTS[bucket] ?? EXERCISE_COUNTS[30]!;
  return range;
}

const EXERCISE_COUNTS: Record<number, [number, number]> = {
  10: [2, 3],
  15: [3, 4],
  30: [4, 5],
  45: [5, 6],
  60: [6, 7],
  90: [7, 8],
  120: [7, 9],
  150: [7, 9],
  180: [7, 9],
};

function pickExerciseCount(kind: SessionKind, range: [number, number]): number {
  if (kind === 'mobility' || kind === 'recovery') {
    return range[0];
  }
  if (kind === 'aerobic') {
    return Math.min(range[1], range[0] + 1);
  }
  return range[1] - range[0] > 1 ? range[0] + 1 : range[1];
}

function pickExercise(
  allowed: ActionLibraryExercise[],
  pattern: string,
  used: string[],
  startIndex: number,
): ActionLibraryExercise | undefined {
  const matches = allowed.filter(
    (exercise) => exercise.pattern === pattern && !used.includes(exercise.exerciseId),
  );
  if (matches.length > 0) {
    return matches[startIndex % matches.length];
  }
  const fallback = allowed.filter(
    (exercise) => exercise.pattern === 'mobility' && !used.includes(exercise.exerciseId),
  );
  return fallback[0];
}

function prescribe(input: {
  exercise: ActionLibraryExercise;
  weekTargetRpe: number;
  weekVolume: number;
  constraints: PlanConstraints;
  hasUnresolvedInjury: boolean;
}): PlanExercise {
  const { exercise, constraints } = input;
  const isAerobic = exercise.pattern === 'aerobic';
  const isMobility = exercise.pattern === 'mobility';
  const maxRpe = Math.min(
    input.weekTargetRpe,
    constraints.maxRpe,
    isMobility ? 3 : constraints.maxRpe,
  );
  const minRpe = Math.max(1, maxRpe - (isMobility ? 1 : 2));

  const sets = isMobility
    ? Math.max(1, Math.round(2 * input.weekVolume))
    : Math.max(1, Math.round(4 * input.weekVolume));

  const repsBase = exercise.minExperience === 'none' ? { min: 10, max: 15 } : { min: 6, max: 12 };
  const volumeAdjustedMax = clamp(Math.round(repsBase.max * constraints.volumeFactor), 6, 20);
  const volumeAdjustedMin = clamp(
    Math.round(repsBase.min * constraints.volumeFactor),
    6,
    volumeAdjustedMax,
  );

  const alternatives = buildAlternatives(exercise, input);
  const notes = buildNotes(exercise, input.hasUnresolvedInjury);

  if (isAerobic) {
    const hrMax = Math.max(45, Math.min(constraints.maxHrPct, 75));
    return {
      exerciseId: exercise.exerciseId,
      name: exercise.name,
      pattern: exercise.pattern,
      primaryMuscles: exercise.primaryMuscles,
      equipment: exercise.equipment,
      sets,
      durationSec: clamp(Math.round(180 * constraints.volumeFactor), 60, 600),
      intensity: { type: 'hr_zone', min: Math.max(40, hrMax - 15), max: hrMax },
      restSec: 60,
      alternatives,
      contraindicationFlags: [...exercise.safetyTags],
      ...(notes ? { notes } : {}),
    };
  }

  if (isMobility) {
    return {
      exerciseId: exercise.exerciseId,
      name: exercise.name,
      pattern: exercise.pattern,
      primaryMuscles: exercise.primaryMuscles,
      equipment: exercise.equipment,
      sets,
      durationSec: clamp(Math.round(45 * constraints.volumeFactor), 30, 120),
      intensity: { type: 'rpe', min: 1, max: minRpe },
      restSec: 30,
      alternatives,
      contraindicationFlags: [...exercise.safetyTags],
      ...(notes ? { notes } : {}),
    };
  }

  return {
    exerciseId: exercise.exerciseId,
    name: exercise.name,
    pattern: exercise.pattern,
    primaryMuscles: exercise.primaryMuscles,
    equipment: exercise.equipment,
    sets,
    reps: { min: volumeAdjustedMin, max: volumeAdjustedMax },
    intensity: { type: 'rpe', min: minRpe, max: maxRpe },
    restSec: 60 + (exercise.loaded ? 30 : 0),
    alternatives,
    contraindicationFlags: [...exercise.safetyTags],
    ...(notes ? { notes } : {}),
  };
}

function buildAlternatives(
  exercise: ActionLibraryExercise,
  input: {
    constraints: PlanConstraints;
    hasUnresolvedInjury: boolean;
  },
): PlanExerciseAlternative[] {
  const forbidden = new Set(input.constraints.forbiddenTags);
  const equipment = new Set(input.constraints.equipment);
  const injuryPatterns = new Set(
    input.constraints.injuryAreas.flatMap((injury) => injury.forbiddenPatterns),
  );
  const injuryAreas = new Set(input.constraints.injuryAreas.map((injury) => injury.area));

  const valid = (
    candidate: ActionLibraryExercise | undefined,
  ): candidate is ActionLibraryExercise =>
    Boolean(
      candidate &&
      candidate.active &&
      candidate.exerciseId !== exercise.exerciseId &&
      equipment.has(candidate.equipment) &&
      !candidate.safetyTags.some((tag) => forbidden.has(tag)) &&
      !injuryPatterns.has(candidate.pattern) &&
      !injuryAreas.has(candidate.bodyRegion),
    );

  const alternatives: PlanExerciseAlternative[] = [];
  for (const id of exercise.alternatives) {
    const candidate = findExercise(id);
    if (valid(candidate)) {
      alternatives.push({ exerciseId: candidate.exerciseId, name: candidate.name });
    }
    if (alternatives.length >= 1) break;
  }

  if (alternatives.length === 0) {
    const fallback = ACTION_LIBRARY.find(
      (candidate) => candidate.pattern === exercise.pattern && valid(candidate),
    );
    if (fallback) {
      alternatives.push({ exerciseId: fallback.exerciseId, name: fallback.name });
    }
  }

  if (alternatives.length === 0) {
    const mobility = ACTION_LIBRARY.find(
      (candidate) => candidate.pattern === 'mobility' && valid(candidate),
    );
    if (mobility) {
      alternatives.push({ exerciseId: mobility.exerciseId, name: mobility.name });
    }
  }

  if (alternatives.length === 0) {
    throw new Error(`动作 ${exercise.exerciseId} 在合并约束下无可用的替代动作`);
  }
  return alternatives;
}

function buildNotes(
  exercise: ActionLibraryExercise,
  hasUnresolvedInjury: boolean,
): string | undefined {
  const parts: string[] = [];
  if (exercise.notes) {
    parts.push(exercise.notes);
  }
  if (hasUnresolvedInjury) {
    parts.push('出现疼痛请立即停止');
  }
  if (parts.length === 0) {
    return undefined;
  }
  return truncate(parts.join('；'), 100);
}

function buildWarmupItems(
  kind: SessionKind,
  minutes: number,
): Array<{ name: string; durationSec: number }> {
  const total = minutes * 60;
  const first = Math.round(total * 0.5);
  const second = total - first;
  const cardio = kind === 'aerobic' ? '慢速快走' : '原地踏步';
  return [
    { name: cardio, durationSec: first },
    { name: '动态活动度', durationSec: second },
  ];
}

function buildCooldownItems(minutes: number): Array<{ name: string; durationSec: number }> {
  const total = minutes * 60;
  const first = Math.round(total * 0.4);
  const second = total - first;
  return [
    { name: '低强度走动', durationSec: first },
    { name: '静态拉伸与呼吸', durationSec: second },
  ];
}

function buildExplanations(
  profile: Profile,
  constraints: PlanConstraints,
  ruleset: Ruleset,
): PlanExplanation[] {
  const candidates: PlanExplanation[] = [];
  const riskExplanations = constraints.explanations.filter((item) => item.source === 'risk');
  if (riskExplanations[0]) {
    candidates.push(withRequiredPhrase(riskExplanations[0], constraints));
  }
  if (riskExplanations[1]) {
    candidates.push(withRequiredPhrase(riskExplanations[1], constraints));
  }

  const standard = ruleset.explanations.find((item) => item.code === 'STANDARD_SAFETY_TEMPLATE');
  if (standard) {
    candidates.push({ code: standard.code, text: standard.text, source: standard.source });
  }

  if (constraints.planWeeksDefaulted || constraints.limitedInfo) {
    const limitation = ruleset.explanations.find((item) => item.code === 'LIMITATION_NOTICE');
    if (limitation) {
      candidates.push(
        withRequiredPhrase(
          { code: limitation.code, text: limitation.text, source: limitation.source },
          constraints,
        ),
      );
    }
  }

  if (riskExplanations.length === 0) {
    const profileBased = ruleset.explanations.find((item) => item.code === 'PROFILE_BASED');
    if (profileBased) {
      candidates.push({
        code: profileBased.code,
        text: profileBased.text,
        source: profileBased.source,
      });
    }
  }

  if (candidates.length === 0) {
    const fallback = ruleset.explanations.find(
      (item) => item.code === 'TARGET_ADJUSTED_FOR_SAFETY',
    );
    if (fallback) {
      candidates.push({
        code: fallback.code,
        text: fallback.text,
        source: fallback.source,
      });
    }
  }

  return dedupeExplanations(candidates).slice(0, ruleset.globalLimits.maxExplanations);
}

function withRequiredPhrase(
  explanation: PlanExplanation,
  constraints: PlanConstraints,
): PlanExplanation {
  let text = explanation.text;
  if (constraints.riskCodes.length > 0 && !text.includes('建议咨询医生')) {
    text = `${text}建议咨询医生。`;
  }
  if (constraints.restrictionLevel !== 'none' && !text.includes('咨询')) {
    text = `${text}如有不适建议咨询医生。`;
  }
  return { ...explanation, text };
}

function dedupeExplanations(items: PlanExplanation[]): PlanExplanation[] {
  const seen = new Set<string>();
  const result: PlanExplanation[] = [];
  for (const item of items) {
    if (seen.has(item.code)) continue;
    seen.add(item.code);
    result.push(item);
  }
  return result;
}

function truncate(value: string, max: number): string {
  return value.length <= max ? value : `${value.slice(0, max - 1)}…`;
}

function clamp(value: number, min: number, max: number): number {
  return Math.max(min, Math.min(max, value));
}
