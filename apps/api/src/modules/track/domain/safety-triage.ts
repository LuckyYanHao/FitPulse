import type { PainArea, SafetyAction, SafetyLevel, SymptomCode } from './track.types';

/** 红旗症状（PRD 9.3 / SEC-11，初值待安全评审 TBD-01） */
export const RED_FLAG_SYMPTOMS: readonly SymptomCode[] = [
  'chest_pain',
  'syncope',
  'severe_dyspnea',
];

/** L2 症状（非红旗，但建议停止当前动作） */
export const CAUTION_SYMPTOMS: readonly SymptomCode[] = ['palpitations', 'nausea', 'numbness'];

export interface SafetyInput {
  painScore?: number | null;
  painArea?: PainArea | null;
  symptomCodes?: SymptomCode[] | null;
}

export interface SafetyTriageResult {
  level: SafetyLevel;
  action: SafetyAction;
  messageCode: string | null;
  message: string | null;
  emergencyAdvice: boolean;
}

const LEVEL_ORDER: Record<SafetyLevel, number> = { none: 0, L1: 1, L2: 2, L3: 3 };

/**
 * 疼痛/症状分级（PRD 9.3 产品初值，待安全工程师评审）：
 * - L3：红旗症状（胸痛/晕厥/明显呼吸困难）、疼痛 ≥7、或胸部疼痛 ≥4；
 * - L2：疼痛 4–6（非胸部）或心悸/恶心/麻木；
 * - L1：疼痛 1–3；
 * - none：疼痛 0 且无症状。
 * 多条件命中取最高级；只描述上报事实与处置建议，不给诊断。
 */
export function triageSafety(input: SafetyInput): SafetyTriageResult {
  const symptoms = input.symptomCodes ?? [];
  const pain = input.painScore ?? null;
  const area = input.painArea ?? null;
  const hasRedFlag = symptoms.some((code) => RED_FLAG_SYMPTOMS.includes(code));
  const chestHighPain = area === 'chest' && pain !== null && pain >= 4;
  const highPain = pain !== null && pain >= 7;

  if (hasRedFlag || chestHighPain || highPain) {
    const redSymptom = symptoms.find((code) => RED_FLAG_SYMPTOMS.includes(code));
    if (redSymptom === 'chest_pain' || chestHighPain) {
      return {
        level: 'L3',
        action: 'aborted_session',
        messageCode: 'SAFETY_STOP_CHEST_PAIN',
        message:
          '你上报了胸痛/胸闷。请立即停止训练并休息；如症状持续或加重，请尽快就医，必要时拨打 120。',
        emergencyAdvice: true,
      };
    }
    if (redSymptom === 'syncope') {
      return {
        level: 'L3',
        action: 'aborted_session',
        messageCode: 'SAFETY_STOP_SYNCOPE',
        message:
          '你上报了头晕眼黑/晕厥。请立即停止训练并坐下或躺下休息；如症状持续或加重，请尽快就医，必要时拨打 120。',
        emergencyAdvice: true,
      };
    }
    if (redSymptom === 'severe_dyspnea') {
      return {
        level: 'L3',
        action: 'aborted_session',
        messageCode: 'SAFETY_STOP_DYSPNEA',
        message:
          '你上报了明显呼吸困难。请立即停止训练并休息；如症状持续或加重，请尽快就医，必要时拨打 120。',
        emergencyAdvice: true,
      };
    }
    return {
      level: 'L3',
      action: 'aborted_session',
      messageCode: 'SAFETY_STOP_HIGH_PAIN',
      message: '你上报的疼痛程度较高。请立即停止训练并休息；如持续或加重，请尽快就医。',
      emergencyAdvice: false,
    };
  }

  const hasCautionSymptom = symptoms.some((code) => CAUTION_SYMPTOMS.includes(code));
  const moderatePain = pain !== null && pain >= 4 && pain <= 6;

  if (hasCautionSymptom || moderatePain) {
    return {
      level: 'L2',
      action: 'stopped_exercise',
      messageCode: moderatePain ? 'SAFETY_CAUTION_PAIN' : 'SAFETY_CAUTION_SYMPTOM',
      message: moderatePain
        ? '你上报了中等程度疼痛。建议停止当前动作并休息；如继续训练，请先确认状态并降低负荷。'
        : '你上报了不适症状。建议停止当前动作并休息；如症状持续或加重，请咨询医生。',
      emergencyAdvice: false,
    };
  }

  if (pain !== null && pain >= 1 && pain <= 3) {
    return {
      level: 'L1',
      action: 'continued',
      messageCode: 'SAFETY_ADJUST_PAIN',
      message: '你上报了轻微疼痛。建议降低负荷或缩小动作幅度，并延长组间休息。',
      emergencyAdvice: false,
    };
  }

  return {
    level: 'none',
    action: 'continued',
    messageCode: null,
    message: null,
    emergencyAdvice: false,
  };
}

export function higherLevel(left: SafetyLevel, right: SafetyLevel): SafetyLevel {
  return LEVEL_ORDER[left] >= LEVEL_ORDER[right] ? left : right;
}
