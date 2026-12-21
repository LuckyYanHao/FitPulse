import { REPLACEMENT_WHITELIST, isReplacementAllowed } from './replacement';

describe('替换动作白名单', () => {
  const exercise = {
    exerciseId: 'ex_goblet_squat',
    alternatives: [{ exerciseId: 'ex_chair_squat', name: '椅子深蹲' }],
  };

  it('原动作本身允许', () => {
    expect(isReplacementAllowed(exercise, 'ex_goblet_squat')).toBe(true);
  });

  it('计划内 alternatives 允许', () => {
    expect(isReplacementAllowed(exercise, 'ex_chair_squat')).toBe(true);
  });

  it('服务端白名单动作允许', () => {
    const whitelisted = REPLACEMENT_WHITELIST.find((id) => id !== 'ex_chair_squat');
    expect(whitelisted).toBeDefined();
    expect(isReplacementAllowed(exercise, whitelisted as string)).toBe(true);
  });

  it('计划外且非白名单动作拒绝', () => {
    expect(isReplacementAllowed(exercise, 'ex_barbell_snatch')).toBe(false);
  });

  it('白名单默认仅收录低风险动作（≤5 项，需安全评审同步）', () => {
    expect(REPLACEMENT_WHITELIST.length).toBeLessThanOrEqual(5);
  });
});
