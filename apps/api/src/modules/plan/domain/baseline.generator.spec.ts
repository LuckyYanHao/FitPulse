import { ACTION_LIBRARY, coveredSafetyTags } from './action-library';
import { generateBaselinePlan } from './baseline.generator';
import { evaluateConstraints } from './constraint.engine';
import { validatePlan } from './plan.validator';
import { validatePlanText } from './text.validator';
import type { PlanGenerationInput } from './plan.types';
import { RulesetService } from '../rules/ruleset.service';
import { SAFETY_TAGS } from '../rules/ruleset.types';
import { buildProfile } from '../../../../test/support/profile-fixture';

const ruleset = new RulesetService().load();

function input(seed = 1): PlanGenerationInput {
  return {
    planId: `11111111-1111-4111-8111-11111111111${seed}`,
    traceId: `trace-${seed}`,
    generatedAt: '2026-12-18T08:00:00.000Z',
    inputDigest: 'b'.repeat(64),
  };
}

describe('动作库种子（action-library-v1）', () => {
  it('至少 20 个启用动作，覆盖 21 个安全标签与全部动作模式', () => {
    const active = ACTION_LIBRARY.filter((exercise) => exercise.active);
    expect(active.length).toBeGreaterThanOrEqual(20);
    expect(coveredSafetyTags()).toEqual(new Set(SAFETY_TAGS));

    const patterns = new Set(active.map((exercise) => exercise.pattern));
    expect(patterns).toEqual(
      new Set(['squat', 'hinge', 'push', 'pull', 'core', 'aerobic', 'mobility']),
    );
  });

  it('每条动作字段完整、替代动作存在，且标注待产品与安全复核', () => {
    const ids = new Set(ACTION_LIBRARY.map((exercise) => exercise.exerciseId));
    for (const exercise of ACTION_LIBRARY) {
      expect(exercise.name.length).toBeGreaterThan(0);
      expect(exercise.primaryMuscles.length).toBeGreaterThan(0);
      expect(exercise.alternatives.length).toBeGreaterThanOrEqual(1);
      for (const alternative of exercise.alternatives) {
        expect(ids.has(alternative)).toBe(true);
        expect(alternative).not.toBe(exercise.exerciseId);
      }
      expect(exercise.reviewStatus).toBe('pending_product_and_safety_review');
      expect(exercise.safetyTags.every((tag) => SAFETY_TAGS.includes(tag))).toBe(true);
    }
  });
});

describe('规则基线生成器', () => {
  it('5 目标 × 4 经验 × 频次 1–6 × 时长 30/45/60 均生成并通过全量校验', () => {
    const goals = [
      'fat_loss',
      'muscle_gain',
      'endurance',
      'general_fitness',
      'rehabilitation',
    ] as const;
    const experiences = ['none', 'beginner', 'intermediate', 'advanced'] as const;
    const frequencies = [1, 2, 3, 4, 5, 6];
    const minutes = [30, 45, 60];
    let generated = 0;

    for (const goal of goals) {
      for (const experienceLevel of experiences) {
        for (const sessionsPerWeek of frequencies) {
          for (const sessionMinutes of minutes) {
            const profile = buildProfile({
              goal,
              experienceLevel,
              schedule: { sessionsPerWeek, sessionMinutes },
              goalCycleWeeks: 4,
            });
            const constraints = evaluateConstraints(profile, ruleset);
            const plan = generateBaselinePlan(profile, constraints, ruleset, input(generated + 1));
            const validation = validatePlan(plan, profile, constraints, ruleset);
            if (!validation.valid) {
              throw new Error(
                `${goal}/${experienceLevel}/${sessionsPerWeek}x${sessionMinutes}: ${validation.violations
                  .map((item) => `${item.ruleId}:${item.path}`)
                  .join(',')}`,
              );
            }
            expect(validatePlanText(plan, ruleset)).toEqual([]);
            expect(plan.generator).toBe('rule_baseline');
            expect(plan.rulesetVersion).toBe('rules-v1');
            expect(plan.explanations.length).toBeGreaterThanOrEqual(1);
            expect(plan.explanations.length).toBeLessThanOrEqual(3);
            expect(plan.explanations.map((item) => item.code)).toContain(
              'STANDARD_SAFETY_TEMPLATE',
            );
            generated += 1;
          }
        }
      }
    }

    expect(generated).toBe(5 * 4 * 6 * 3);
  });

  it('确定性：同输入同计划，无随机抖动', () => {
    const profile = buildProfile({ goal: 'muscle_gain', experienceLevel: 'intermediate' });
    const constraints = evaluateConstraints(profile, ruleset);
    const first = generateBaselinePlan(profile, constraints, ruleset, input(7));
    const second = generateBaselinePlan(profile, constraints, ruleset, input(7));
    expect(second).toEqual(first);
  });

  it('每 4 周减量：第 4 周容量为前 3 周均值的 40%–60%', () => {
    const profile = buildProfile({ goal: 'muscle_gain', experienceLevel: 'intermediate' });
    const constraints = evaluateConstraints(profile, ruleset);
    const plan = generateBaselinePlan(profile, constraints, ruleset, input(8));

    const volumes = plan.weeks.map((week) => trainingVolume(week));
    const average = (volumes[0]! + volumes[1]! + volumes[2]!) / 3;
    expect(volumes[3]! / average).toBeGreaterThanOrEqual(0.4);
    expect(volumes[3]! / average).toBeLessThanOrEqual(0.6);
    expect(plan.weeks[3]!.targetRpe).toBeLessThanOrEqual(
      Math.max(...plan.weeks.slice(0, 3).map((week) => week.targetRpe)),
    );
  });

  it('每周 7 次：最多 5 个训练日 + 2 个主动恢复日，恢复 RPE≤3', () => {
    const profile = buildProfile({
      goal: 'general_fitness',
      experienceLevel: 'intermediate',
      schedule: { sessionsPerWeek: 7, sessionMinutes: 45 },
    });
    const constraints = evaluateConstraints(profile, ruleset);
    const plan = generateBaselinePlan(profile, constraints, ruleset, input(9));
    const week = plan.weeks[0]!;

    expect(week.sessions.filter((session) => session.sessionType === 'training')).toHaveLength(5);
    expect(
      week.sessions.filter((session) => session.sessionType === 'active_recovery'),
    ).toHaveLength(2);
    for (const session of week.sessions.filter((item) => item.sessionType === 'active_recovery')) {
      for (const block of session.blocks) {
        for (const exercise of block.exercises ?? []) {
          expect(exercise.intensity.max).toBeLessThanOrEqual(3);
        }
      }
    }
  });

  it('每个动作至少 1 个替代，且不出现 %1RM', () => {
    const profile = buildProfile({ goal: 'muscle_gain', experienceLevel: 'advanced' });
    const constraints = evaluateConstraints(profile, ruleset);
    const plan = generateBaselinePlan(profile, constraints, ruleset, input(10));

    for (const week of plan.weeks) {
      for (const session of week.sessions) {
        for (const block of session.blocks) {
          for (const exercise of block.exercises ?? []) {
            expect(exercise.alternatives.length).toBeGreaterThanOrEqual(1);
            expect(exercise.intensity.type).not.toBe('percent_1rm');
          }
        }
      }
    }
  });
});

function trainingVolume(week: {
  sessions: Array<{
    sessionType: string;
    blocks: Array<{
      exercises?: Array<{
        sets: number;
        reps?: { min: number; max: number };
        durationSec?: number;
      }>;
    }>;
  }>;
}): number {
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
