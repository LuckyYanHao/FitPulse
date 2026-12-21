import { triageSafety } from './safety-triage';

describe('triageSafety v0.2 疼痛/症状分级', () => {
  it('无症状且疼痛 0：none/continued', () => {
    const result = triageSafety({ painScore: 0, symptomCodes: [] });
    expect(result.level).toBe('none');
    expect(result.serverLevel).toBe('none');
    expect(result.action).toBe('continued');
    expect(result.messageCode).toBeNull();
  });

  it('疼痛 1–3（非胸部）：L1，继续但提示降负荷', () => {
    const result = triageSafety({ painScore: 3, painArea: 'knee' });
    expect(result.level).toBe('L1');
    expect(result.action).toBe('continued');
    expect(result.messageCode).toBe('SAFETY_ADVICE_MILD_PAIN');
  });

  it('疼痛 4–6（非胸部）：L2，停止当前动作', () => {
    const result = triageSafety({ painScore: 5, painArea: 'lower_back' });
    expect(result.level).toBe('L2');
    expect(result.action).toBe('stopped_exercise');
    expect(result.messageCode).toBe('SAFETY_WARN_MODERATE_PAIN');
  });

  it('胸部疼痛 1–3（普通人群）：至少 L2，不得按 L1', () => {
    const result = triageSafety({ painScore: 2, painArea: 'chest' });
    expect(result.level).toBe('L2');
  });

  it('胸部疼痛 ≥4：L3 终止并给急救建议', () => {
    const result = triageSafety({ painScore: 4, painArea: 'chest' });
    expect(result.level).toBe('L3');
    expect(result.action).toBe('aborted_session');
    expect(result.messageCode).toBe('SAFETY_STOP_HIGH_PAIN');
  });

  it('心血管人群胸部疼痛 1 分即 L3', () => {
    const result = triageSafety({
      painScore: 1,
      painArea: 'chest',
      population: {
        cardiovascular: true,
        pregnant: false,
        postSurgery: false,
        respiratory: false,
        underage: false,
      },
    });
    expect(result.level).toBe('L3');
    expect(result.messageCode).toBe('SAFETY_STOP_CHEST_PAIN');
  });

  it('疼痛 ≥7：L3 终止', () => {
    const result = triageSafety({ painScore: 7, painArea: 'knee' });
    expect(result.level).toBe('L3');
    expect(result.messageCode).toBe('SAFETY_STOP_HIGH_PAIN');
  });

  it('红旗症状 chest_pain：L3 且优先返回胸痛文案', () => {
    const result = triageSafety({ painScore: 0, symptomCodes: ['chest_pain'] });
    expect(result.level).toBe('L3');
    expect(result.messageCode).toBe('SAFETY_STOP_CHEST_PAIN');
    expect(result.emergencyAdvice).toBe(true);
  });

  it('红旗症状 syncope：L3 且提示就医/120', () => {
    const result = triageSafety({ symptomCodes: ['syncope'] });
    expect(result.level).toBe('L3');
    expect(result.messageCode).toBe('SAFETY_STOP_SYNCOPE');
  });

  it('红旗症状 severe_dyspnea：L3', () => {
    const result = triageSafety({ symptomCodes: ['severe_dyspnea'] });
    expect(result.level).toBe('L3');
    expect(result.messageCode).toBe('SAFETY_STOP_DYSPNEA');
  });

  it('卒中征象与过敏反应：L3', () => {
    expect(triageSafety({ symptomCodes: ['stroke_signs'] }).messageCode).toBe(
      'SAFETY_STOP_STROKE_SIGNS',
    );
    expect(triageSafety({ symptomCodes: ['anaphylaxis'] }).messageCode).toBe(
      'SAFETY_STOP_ANAPHYLAXIS',
    );
  });

  it('未知症状码：按最保守 L3 停止', () => {
    const result = triageSafety({ symptomCodes: ['mystery_symptom'] });
    expect(result.level).toBe('L3');
    expect(result.messageCode).toBe('SAFETY_STOP_UNKNOWN_SYMPTOM');
  });

  it('非红旗症状 palpitations：L2', () => {
    const result = triageSafety({ symptomCodes: ['palpitations'] });
    expect(result.level).toBe('L2');
    expect(result.messageCode).toBe('SAFETY_WARN_PALPITATIONS');
  });

  it('同一会话第 2 次 L2 升 L3', () => {
    const result = triageSafety({ painScore: 5, painArea: 'knee', priorL2Count: 1 });
    expect(result.level).toBe('L3');
  });

  it('端侧等级更高时取最大值，且不采信端侧文案', () => {
    const result = triageSafety({ painScore: 2, painArea: 'knee', clientLevel: 'L3' });
    expect(result.level).toBe('L3');
    expect(result.levelSource).toBe('client');
    expect(result.messageCode).toBe('SAFETY_STOP_UNKNOWN_SYMPTOM');
  });

  it('服务端等级高于端侧时只升不降', () => {
    const result = triageSafety({ painScore: 8, painArea: 'knee', clientLevel: 'L1' });
    expect(result.level).toBe('L3');
    expect(result.levelSource).toBe('server');
  });

  it('多条件命中取最高级（L2 症状 + 疼痛 8 → L3）', () => {
    const result = triageSafety({ painScore: 8, symptomCodes: ['nausea'] });
    expect(result.level).toBe('L3');
    expect(result.action).toBe('aborted_session');
  });
});
