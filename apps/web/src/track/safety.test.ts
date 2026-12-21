import { describe, expect, it } from 'vitest';
import { evaluateSafety, maxSafetyLevel } from './safety';

describe('evaluateSafety 端侧基线', () => {
  it('胸痛症状码无论分值均为 L3，并返回就医文案', () => {
    const result = evaluateSafety({ painScore: 2, painArea: 'chest', symptomCodes: ['chest_pain'] });
    expect(result.level).toBe('L3');
    expect(result.messageCode).toBe('SAFETY_STOP_CHEST_PAIN');
    expect(result.message).toContain('120');
    expect(result.emergencyAdvice).toBe(true);
  });

  it('疼痛 ≥7 为 L3', () => {
    expect(evaluateSafety({ painScore: 7, painArea: 'knee' })).toMatchObject({
      level: 'L3',
      messageCode: 'SAFETY_STOP_HIGH_PAIN',
    });
  });

  it('胸痛 1–3（非心血管）至少为 L2，不得降为 L1', () => {
    expect(evaluateSafety({ painScore: 2, painArea: 'chest' })).toMatchObject({
      level: 'L2',
      messageCode: 'SAFETY_WARN_MODERATE_PAIN',
    });
  });

  it('心血管人群胸部不适 ≥1 即 L3', () => {
    expect(
      evaluateSafety({
        painScore: 1,
        painArea: 'chest',
        population: { cardiovascular: true },
      }),
    ).toMatchObject({ level: 'L3', messageCode: 'SAFETY_STOP_CHEST_PAIN' });
  });

  it('疼痛 4–6 为 L2，1–3 为 L1', () => {
    expect(evaluateSafety({ painScore: 5, painArea: 'lower_back' }).level).toBe('L2');
    expect(evaluateSafety({ painScore: 2, painArea: 'knee' })).toMatchObject({
      level: 'L1',
      messageCode: 'SAFETY_ADVICE_MILD_PAIN',
    });
  });

  it('单独心悸/恶心/麻木为 L2', () => {
    expect(evaluateSafety({ painScore: 0, symptomCodes: ['palpitations'] }).level).toBe('L2');
    expect(evaluateSafety({ painScore: 0, symptomCodes: ['nausea'] }).level).toBe('L2');
    expect(evaluateSafety({ painScore: 0, symptomCodes: ['numbness'] }).level).toBe('L2');
  });

  it('未知症状码按 L3 fail-safe', () => {
    expect(evaluateSafety({ painScore: 0, symptomCodes: ['unknown_thing'] })).toMatchObject({
      level: 'L3',
      messageCode: 'SAFETY_STOP_UNKNOWN_SYMPTOM',
    });
  });

  it('0 分且无症状不产生事件', () => {
    expect(evaluateSafety({ painScore: 0 })).toMatchObject({ level: 'none', messageCode: null });
  });
});

describe('maxSafetyLevel', () => {
  it('等级只升不降', () => {
    expect(maxSafetyLevel('L2', 'L3')).toBe('L3');
    expect(maxSafetyLevel('L3', 'L1')).toBe('L3');
    expect(maxSafetyLevel('L1', 'none')).toBe('L1');
  });
});
