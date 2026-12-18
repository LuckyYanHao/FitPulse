import type { Profile } from '../../profile/domain/profile.types';
import type { Ruleset, SafetyTag } from '../rules/ruleset.types';
import { findExercise } from './action-library';
import type { GeneratedPlan, PlanConstraints, PlanWeek } from './plan.types';

export interface PlanViolation {
  ruleId: string;
  path: string;
  message: string;
}

export interface PlanValidationResult {
  valid: boolean;
  violations: PlanViolation[];
}

const EXPERIENCE_RANK: Record<string, number> = {
  none: 0,
  beginner: 1,
  intermediate: 2,
  advanced: 3,
};

/**
 * 计划结构与安全规则全量校验（rules-v1 cycleValidation + actionLibrary EV-01~EV-10）。
 * 任何违规都不得落库；LLM 计划先重试/降级基线，基线再失败按 FC-31 返回 503。
 */
export function validatePlan(
  plan: GeneratedPlan,
  profile: Profile,
  constraints: PlanConstraints,
  ruleset: Ruleset,
): PlanValidationResult {
  const violations: PlanViolation[] = [];
  const global = ruleset.globalLimits;

  if (plan.generationMeta.rulesetVersion !== ruleset.rulesetVersion) {
    violations.push({
      ruleId: 'CV-13',
      path: 'generationMeta.rulesetVersion',
      message: '计划规则版本与当前规则集不一致',
    });
  }
  if (plan.rulesetVersion !== ruleset.rulesetVersion) {
    violations.push({
      ruleId: 'CV-13',
      path: 'rulesetVersion',
      message: '顶层 rulesetVersion 与当前规则集不一致',
    });
  }
  if (plan.weeks.length !== constraints.planWeeks) {
    violations.push({
      ruleId: 'CV-01',
      path: 'weeks',
      message: `计划周数应为 ${constraints.planWeeks}`,
    });
  }
  if (!global.planWeeks.allowed.includes(plan.goalCycleWeeks)) {
    violations.push({
      ruleId: 'CV-01',
      path: 'goalCycleWeeks',
      message: '目标周期不在 4/8/12 内',
    });
  }

  const forbidden = new Set<SafetyTag>(constraints.forbiddenTags);
  const injuryPatterns = new Set(
    constraints.injuryAreas.flatMap((injury) => injury.forbiddenPatterns),
  );
  const injuryAreas = new Set(constraints.injuryAreas.map((injury) => injury.area));

  let previousWeekVolume: number | null = null;
  let previousPeakIntensity = 0;
  const weeklyVolumes: number[] = [];

  for (const week of plan.weeks) {
    validateWeekStructure(week, constraints, ruleset, violations);

    const volume = weekVolume(week);
    weeklyVolumes.push(volume);
    const cycleWeek = ((week.weekIndex - 1) % 4) + 1;

    if (week.targetRpe > constraints.maxRpe) {
      violations.push({
        ruleId: 'CV-13',
        path: `weeks[${week.weekIndex}].targetRpe`,
        message: `周目标 RPE 超过上限 ${constraints.maxRpe}`,
      });
    }

    if (previousWeekVolume !== null && previousWeekVolume > 0 && cycleWeek === 3) {
      const ratio = volume / previousWeekVolume;
      if (ratio > 1 + global.weeklyVolumeIncreaseMax) {
        violations.push({
          ruleId: 'CV-03',
          path: `weeks[${week.weekIndex}]`,
          message: `周容量递增 ${((ratio - 1) * 100).toFixed(0)}% 超过 10%`,
        });
      }
    }

    if (cycleWeek === 4) {
      const previous = weeklyVolumes.slice(-4, -1);
      const average = previous.reduce((sum, item) => sum + item, 0) / Math.max(1, previous.length);
      if (average > 0) {
        const ratio = volume / average;
        if (ratio < global.deload.volumeFactorMin || ratio > global.deload.volumeFactorMax) {
          violations.push({
            ruleId: 'CV-02',
            path: `weeks[${week.weekIndex}]`,
            message: `减量周容量比例 ${ratio.toFixed(2)} 不在 0.4–0.6`,
          });
        }
      }
      if (week.targetRpe > previousPeakIntensity) {
        violations.push({
          ruleId: 'CV-02',
          path: `weeks[${week.weekIndex}].targetRpe`,
          message: '减量周强度超过前 3 周峰值',
        });
      }
    } else {
      previousPeakIntensity = Math.max(previousPeakIntensity, week.targetRpe);
    }

    previousWeekVolume = volume;
    validateWeekSessions(
      week,
      constraints,
      ruleset,
      forbidden,
      injuryPatterns,
      injuryAreas,
      violations,
    );
  }

  validateWeeklyHighIntensity(plan, violations);
  validateSameMuscleRecovery(plan, violations);
  validateExerciseDetails(
    plan,
    profile,
    constraints,
    ruleset,
    forbidden,
    injuryPatterns,
    injuryAreas,
    violations,
  );

  if (weeklyVolumes.length >= 2) {
    const adaptation = weeklyVolumes[0] ?? 0;
    const target = weeklyVolumes[1] ?? 0;
    if (target > 0) {
      const ratio = adaptation / target;
      if (ratio < global.adaptationWeekVolume.min || ratio > global.adaptationWeekVolume.max) {
        violations.push({
          ruleId: 'CV-04',
          path: 'weeks[1]',
          message: `适应周容量比例 ${ratio.toFixed(2)} 不在 0.7–0.8`,
        });
      }
    }
  }

  return { valid: violations.length === 0, violations };
}

function validateWeekStructure(
  week: PlanWeek,
  constraints: PlanConstraints,
  ruleset: Ruleset,
  violations: PlanViolation[],
): void {
  const cycleWeek = ((week.weekIndex - 1) % 4) + 1;
  const expectedPhase =
    cycleWeek === 4 ? 'deload' : cycleWeek === 1 ? 'adaptation' : 'accumulation';
  if (week.phase !== expectedPhase) {
    violations.push({
      ruleId: 'CV-02',
      path: `weeks[${week.weekIndex}].phase`,
      message: `阶段应为 ${expectedPhase}`,
    });
  }

  const trainingSessions = week.sessions.filter((session) => session.sessionType === 'training');
  if (trainingSessions.length > constraints.targetTrainingDays) {
    violations.push({
      ruleId: 'CV-11',
      path: `weeks[${week.weekIndex}].sessions`,
      message: '训练日数量超过合并约束',
    });
  }
  if (trainingSessions.length > ruleset.globalLimits.maxTrainingDaysPerWeek) {
    violations.push({
      ruleId: 'CV-11',
      path: `weeks[${week.weekIndex}].sessions`,
      message: '训练日数量超过每周上限',
    });
  }
  const recoverySessions = week.sessions.filter(
    (session) => session.sessionType === 'active_recovery',
  );
  if (week.sessions.length === 7 && recoverySessions.length < 7 - trainingSessions.length) {
    violations.push({
      ruleId: 'CV-11',
      path: `weeks[${week.weekIndex}].sessions`,
      message: '7 天制下主动恢复日不足',
    });
  }
}

function validateWeekSessions(
  week: PlanWeek,
  constraints: PlanConstraints,
  ruleset: Ruleset,
  forbidden: Set<SafetyTag>,
  injuryPatterns: Set<string>,
  injuryAreas: Set<string>,
  violations: PlanViolation[],
): void {
  for (const session of week.sessions) {
    const path = `weeks[${week.weekIndex}].sessions[${session.dayOfWeek}]`;
    if (session.dayOfWeek < 1 || session.dayOfWeek > 7) {
      violations.push({ ruleId: 'CV-05', path: `${path}.dayOfWeek`, message: '星期必须在 1–7' });
    }
    if (
      session.durationMinutes !== constraints.targetSessionMinutes &&
      session.sessionType === 'training'
    ) {
      violations.push({
        ruleId: 'CV-05',
        path: `${path}.durationMinutes`,
        message: '训练日时长与约束不一致',
      });
    }
    if (session.title.length > ruleset.textValidation.limits.maxTitleChars) {
      violations.push({ ruleId: 'CV-05', path: `${path}.title`, message: '标题超长' });
    }

    const blocks = session.blocks;
    const totalMinutes = blocks.reduce((sum, block) => sum + block.durationMinutes, 0);
    if (totalMinutes > session.durationMinutes) {
      violations.push({
        ruleId: 'CV-05',
        path: `${path}.blocks`,
        message: '热身+主训练+冷身超过单次时长',
      });
    }

    const warmup = blocks.find((block) => block.type === 'warmup');
    const cooldown = blocks.find((block) => block.type === 'cooldown');
    const main = blocks.find((block) => block.type === 'main');
    const relaxed = session.durationMinutes < 20;
    const warmupMin = relaxed ? Math.max(2, Math.round(session.durationMinutes * 0.15)) : 5;
    const cooldownMin = relaxed ? Math.max(2, Math.round(session.durationMinutes * 0.15)) : 5;
    if (!warmup || warmup.durationMinutes < warmupMin || warmup.durationMinutes > 10) {
      violations.push({
        ruleId: 'CV-08',
        path: `${path}.warmup`,
        message: '热身时长不符合要求',
      });
    }
    if (!cooldown || cooldown.durationMinutes < cooldownMin) {
      violations.push({
        ruleId: 'CV-08',
        path: `${path}.cooldown`,
        message: '冷身时长不足',
      });
    }

    if (session.sessionType === 'training') {
      const count = main?.exercises?.length ?? 0;
      const range = exerciseCountFor(session.durationMinutes);
      if (count < range[0] || count > range[1]) {
        violations.push({
          ruleId: 'CV-09',
          path: `${path}.main`,
          message: `动作数量 ${count} 不在 ${range[0]}–${range[1]}`,
        });
      }
    }

    for (const exercise of main?.exercises ?? []) {
      if (injuryPatterns.has(exercise.pattern)) {
        violations.push({
          ruleId: 'EV-09',
          path: `${path}.${exercise.exerciseId}`,
          message: '出现伤病部位禁用动作模式',
        });
      }
      const library = findExercise(exercise.exerciseId);
      if (library && injuryAreas.has(library.bodyRegion)) {
        violations.push({
          ruleId: 'EV-09',
          path: `${path}.${exercise.exerciseId}`,
          message: '动作涉及未愈伤病部位',
        });
      }
      if (exercise.contraindicationFlags.length > 0) {
        const tags = new Set(exercise.contraindicationFlags);
        if ([...tags].some((tag) => forbidden.has(tag as SafetyTag))) {
          violations.push({
            ruleId: 'EV-04',
            path: `${path}.${exercise.exerciseId}`,
            message: '动作安全标签与禁用标签冲突',
          });
        }
      }
    }
  }
}

function validateExerciseDetails(
  plan: GeneratedPlan,
  profile: Profile,
  constraints: PlanConstraints,
  ruleset: Ruleset,
  forbidden: Set<SafetyTag>,
  injuryPatterns: Set<string>,
  injuryAreas: Set<string>,
  violations: PlanViolation[],
): void {
  const bounds = ruleset.globalLimits.prescriptionBounds;
  const experienceRank = EXPERIENCE_RANK[profile.experienceLevel] ?? 0;
  const equipment = new Set(constraints.equipment);

  for (const week of plan.weeks) {
    for (const session of week.sessions) {
      for (const block of session.blocks) {
        for (const exercise of block.exercises ?? []) {
          const path = `weeks[${week.weekIndex}].${session.dayOfWeek}.${exercise.exerciseId}`;
          const library = findExercise(exercise.exerciseId);
          if (!library || !library.active) {
            violations.push({ ruleId: 'EV-01', path, message: '动作不在启用白名单' });
            continue;
          }
          if ((EXPERIENCE_RANK[library.minExperience] ?? 0) > experienceRank) {
            violations.push({ ruleId: 'EV-02', path, message: '动作经验要求高于用户' });
          }
          if (!equipment.has(library.equipment)) {
            violations.push({ ruleId: 'EV-03', path, message: '动作器械不可用' });
          }
          if (library.safetyTags.some((tag) => forbidden.has(tag))) {
            violations.push({ ruleId: 'EV-04', path, message: '动作安全标签被禁用' });
          }
          if (injuryPatterns.has(library.pattern) || injuryAreas.has(library.bodyRegion)) {
            violations.push({ ruleId: 'EV-09', path, message: '动作涉及伤病禁用范围' });
          }
          if (!setsEqual(exercise.contraindicationFlags, library.safetyTags)) {
            violations.push({
              ruleId: 'EV-08',
              path,
              message: 'contraindicationFlags 必须由服务端按 safetyTags 覆盖',
            });
          }
          if (exercise.sets < bounds.sets.min || exercise.sets > bounds.sets.max) {
            violations.push({ ruleId: 'EV-06', path, message: '组数超出范围' });
          }
          if (exercise.restSec < bounds.restSec.min || exercise.restSec > bounds.restSec.max) {
            violations.push({ ruleId: 'EV-06', path, message: '休息时间超出范围' });
          }
          if (exercise.reps) {
            if (
              exercise.reps.min < bounds.reps.min ||
              exercise.reps.max > bounds.reps.max ||
              exercise.reps.min > exercise.reps.max
            ) {
              violations.push({ ruleId: 'EV-06', path, message: '次数区间超出范围' });
            }
          } else if (exercise.durationSec === undefined) {
            violations.push({ ruleId: 'EV-06', path, message: '缺少次数或时长' });
          } else if (
            exercise.durationSec < bounds.durationSec.min ||
            exercise.durationSec > bounds.durationSec.max
          ) {
            violations.push({ ruleId: 'EV-06', path, message: '时长超出范围' });
          }

          if (exercise.intensity.type === 'percent_1rm') {
            violations.push({ ruleId: 'EV-05', path, message: '%1RM 在 MVP 全场景禁用' });
          }
          if (exercise.intensity.type === 'rpe' && exercise.intensity.max > constraints.maxRpe) {
            violations.push({ ruleId: 'EV-05', path, message: 'RPE 超过合并上限' });
          }
          if (
            exercise.intensity.type === 'hr_zone' &&
            exercise.intensity.max > constraints.maxHrPct
          ) {
            violations.push({ ruleId: 'EV-05', path, message: '心率区间超过合并上限' });
          }
          if (exercise.intensity.min > exercise.intensity.max) {
            violations.push({ ruleId: 'EV-05', path, message: '强度区间非法' });
          }

          if (exercise.alternatives.length < 1) {
            violations.push({ ruleId: 'EV-07', path, message: '缺少替代动作' });
          }
          for (const alternative of exercise.alternatives) {
            const candidate = findExercise(alternative.exerciseId);
            if (!candidate || !candidate.active) {
              violations.push({ ruleId: 'EV-07', path, message: '替代动作不在白名单' });
              continue;
            }
            if ((EXPERIENCE_RANK[candidate.minExperience] ?? 0) > experienceRank) {
              violations.push({ ruleId: 'EV-07', path, message: '替代动作经验要求过高' });
            }
            if (!equipment.has(candidate.equipment)) {
              violations.push({ ruleId: 'EV-07', path, message: '替代动作器械不可用' });
            }
            if (candidate.safetyTags.some((tag) => forbidden.has(tag))) {
              violations.push({ ruleId: 'EV-07', path, message: '替代动作安全标签被禁用' });
            }
            if (injuryPatterns.has(candidate.pattern) || injuryAreas.has(candidate.bodyRegion)) {
              violations.push({ ruleId: 'EV-07', path, message: '替代动作涉及伤病范围' });
            }
          }
          if (
            constraints.injuryAreas.length > 0 &&
            (exercise.notes === undefined || !exercise.notes.includes('疼痛'))
          ) {
            violations.push({ ruleId: 'EV-10', path, message: '伤病计划动作需包含疼痛即停提示' });
          }
        }
      }
    }
  }
}

function validateWeeklyHighIntensity(plan: GeneratedPlan, violations: PlanViolation[]): void {
  for (const week of plan.weeks) {
    let highDays = 0;
    let consecutive = 0;
    let maxConsecutive = 0;
    const days = [...week.sessions].sort((left, right) => left.dayOfWeek - right.dayOfWeek);
    for (const session of days) {
      const high = isHighIntensity(session);
      if (high) {
        highDays += 1;
        consecutive += 1;
        maxConsecutive = Math.max(maxConsecutive, consecutive);
      } else {
        consecutive = 0;
      }
    }
    if (highDays > 3) {
      violations.push({
        ruleId: 'CV-12',
        path: `weeks[${week.weekIndex}]`,
        message: '每周高强度训练超过 3 次',
      });
    }
    if (maxConsecutive > 3) {
      violations.push({
        ruleId: 'CV-07',
        path: `weeks[${week.weekIndex}]`,
        message: '连续高强度日超过 3 天',
      });
    }
  }
}

function validateSameMuscleRecovery(plan: GeneratedPlan, violations: PlanViolation[]): void {
  for (const week of plan.weeks) {
    const muscleDays = new Map<string, number[]>();
    for (const session of week.sessions) {
      if (session.sessionType !== 'training') continue;
      for (const block of session.blocks) {
        for (const exercise of block.exercises ?? []) {
          // CV-06 只约束力量主项肌群；有氧/活动度/核心稳定动作不按力量训练计间隔
          if (
            exercise.pattern === 'mobility' ||
            exercise.pattern === 'aerobic' ||
            exercise.pattern === 'core'
          ) {
            continue;
          }
          for (const muscle of exercise.primaryMuscles) {
            const days = muscleDays.get(muscle) ?? [];
            days.push(session.dayOfWeek);
            muscleDays.set(muscle, days);
          }
        }
      }
    }
    for (const [muscle, days] of muscleDays) {
      const sorted = [...new Set(days)].sort((left, right) => left - right);
      for (let index = 1; index < sorted.length; index += 1) {
        if ((sorted[index] ?? 0) - (sorted[index - 1] ?? 0) < 2) {
          violations.push({
            ruleId: 'CV-06',
            path: `weeks[${week.weekIndex}].${muscle}`,
            message: '同一肌群训练间隔不足 48 小时',
          });
          break;
        }
      }
    }
  }
}

function weekVolume(week: PlanWeek): number {
  let total = 0;
  for (const session of week.sessions) {
    if (session.sessionType !== 'training') continue;
    for (const block of session.blocks) {
      for (const exercise of block.exercises ?? []) {
        const unit = exercise.reps ? exercise.reps.max : (exercise.durationSec ?? 0) / 60;
        total += exercise.sets * unit;
      }
    }
  }
  return total;
}

function isHighIntensity(session: PlanWeek['sessions'][number]): boolean {
  for (const block of session.blocks) {
    for (const exercise of block.exercises ?? []) {
      if (exercise.intensity.type === 'rpe' && exercise.intensity.max > 6) return true;
      if (exercise.intensity.type === 'hr_zone' && exercise.intensity.max > 75) return true;
    }
  }
  return false;
}

function exerciseCountFor(minutes: number): [number, number] {
  const buckets = [10, 15, 30, 45, 60, 90, 120, 150, 180];
  const bucket = buckets.filter((value) => value <= minutes).pop() ?? 10;
  const counts: Record<number, [number, number]> = {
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
  return counts[bucket] ?? counts[30]!;
}

function setsEqual(left: string[], right: string[]): boolean {
  if (left.length !== right.length) return false;
  const leftSet = new Set(left);
  return right.every((item) => leftSet.has(item));
}
