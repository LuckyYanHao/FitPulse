import {
  CAUTION_SYMPTOMS,
  RED_FLAG_SYMPTOMS,
  isKnownSymptomCode,
  levelRank,
  maxSafetyLevel,
  symptomLevel,
} from './safety-manifest';
import type { PainArea, SafetyAction, SafetyLevel, SafetyLevelSource } from './track.types';

export interface SafetyPopulation {
  cardiovascular: boolean;
  pregnant: boolean;
  postSurgery: boolean;
  respiratory: boolean;
  underage: boolean;
}

export interface SafetyInput {
  painScore?: number | null;
  painArea?: PainArea | null;
  /** 允许未知症状码：未知一律 L3 */
  symptomCodes?: string[] | null;
  /** 端侧求值等级，仅用于取最大值，不作为放行依据 */
  clientLevel?: SafetyLevel | null;
  /** 画像风险标记推导的人群规则 */
  population?: SafetyPopulation | null;
  /** 同一会话之前的 L2 次数：第 2 次 L2 升 L3 */
  priorL2Count?: number;
  /** 结构性判据（无法完成当前组/关节卡住等） */
  structuralFlags?: string[] | null;
}

export interface SafetyTriageResult {
  level: SafetyLevel;
  clientLevel: SafetyLevel | null;
  serverLevel: SafetyLevel;
  levelSource: SafetyLevelSource | null;
  action: SafetyAction;
  messageCode: string | null;
  message: string | null;
  emergencyAdvice: boolean;
}

const L3_MESSAGES: Record<string, { code: string; message: string; emergency: boolean }> = {
  chest_pain: {
    code: 'SAFETY_STOP_CHEST_PAIN',
    message:
      '已为你停止本次训练。你上报了胸痛或胸闷。请立即停止活动并坐下休息；如症状持续、加重或伴出汗、恶心，请立即拨打 120 或前往急诊。请勿自行驾车前往，尽量让他人陪同。本提示不构成医疗诊断。',
    emergency: true,
  },
  syncope: {
    code: 'SAFETY_STOP_SYNCOPE',
    message:
      '已为你停止本次训练。你上报了头晕眼黑或晕厥。请立即坐下或平躺，避免跌倒；如再次发生、持续不缓解或伴胸痛、心悸，请立即拨打 120 或前往急诊。请勿独自离开，尽量让他人陪同。本提示不构成医疗诊断。',
    emergency: true,
  },
  severe_dyspnea: {
    code: 'SAFETY_STOP_DYSPNEA',
    message:
      '已为你停止本次训练。你上报了明显呼吸困难。请立即停止活动并保持坐位休息；如休息后仍说话费力、口唇发紫或症状加重，请立即拨打 120 或前往急诊。本提示不构成医疗诊断。',
    emergency: true,
  },
  stroke_signs: {
    code: 'SAFETY_STOP_STROKE_SIGNS',
    message:
      '已为你停止本次训练。你上报了口角歪斜、说话不清或一侧肢体无力。请立即拨打 120，并记录症状开始时间；不要自行驾车，等待急救人员到场。本提示不构成医疗诊断。',
    emergency: true,
  },
  vision_change: {
    code: 'SAFETY_STOP_STROKE_SIGNS',
    message:
      '已为你停止本次训练。你上报了视物模糊、视野缺损或眼前发黑持续不缓解。请立即停止活动并休息；如伴说话不清、肢体无力或头痛，请立即拨打 120 或前往急诊。本提示不构成医疗诊断。',
    emergency: true,
  },
  severe_headache: {
    code: 'SAFETY_STOP_SEVERE_HEADACHE',
    message:
      '已为你停止本次训练。你上报了突发剧烈头痛。请立即停止活动并休息；如伴呕吐、视物异常、说话不清或肢体无力，请立即拨打 120 或前往急诊。本提示不构成医疗诊断。',
    emergency: true,
  },
  severe_bleeding: {
    code: 'SAFETY_STOP_BLEEDING',
    message:
      '已为你停止本次训练。你上报了明显出血。请立即加压止血并保持安静；如出血不止、量大或伴头晕，请立即拨打 120 或前往急诊。本提示不构成医疗诊断。',
    emergency: true,
  },
  anaphylaxis: {
    code: 'SAFETY_STOP_ANAPHYLAXIS',
    message:
      '已为你停止本次训练。你上报了皮疹、面唇肿胀或呼吸困难。请立即拨打 120；如你已被医生配备应急药物，请按医嘱使用。本提示不构成医疗诊断。',
    emergency: true,
  },
  pregnancy_red_flag: {
    code: 'SAFETY_STOP_PREGNANCY',
    message:
      '已为你停止本次训练。你上报了腹痛、出血、宫缩或胎动异常。请立即停止活动并休息；请尽快联系你的产科医生或前往急诊，不要等待症状自行缓解。本提示不构成医疗诊断。',
    emergency: true,
  },
  wound_red_flag: {
    code: 'SAFETY_STOP_WOUND',
    message:
      '已为你停止本次训练。你上报了伤口疼痛加重、裂开或渗液。请停止活动并保护伤口；请尽快联系你的手术医生或前往就诊。本提示不构成医疗诊断。',
    emergency: true,
  },
};

const HIGH_PAIN_MESSAGE = {
  code: 'SAFETY_STOP_HIGH_PAIN',
  message:
    '已为你停止本次训练。你上报的疼痛程度较高。请停止活动并休息，避免继续使用该部位；如疼痛持续、加重或伴肿胀、不能承重，请尽快就医。本提示不构成医疗诊断。',
  emergency: false,
};

const UNKNOWN_SYMPTOM_MESSAGE = {
  code: 'SAFETY_STOP_UNKNOWN_SYMPTOM',
  message:
    '已为你停止本次训练。系统无法确认你上报的症状类型，已按最保守方式停止。请休息观察；如出现胸痛、呼吸困难、晕厥或症状持续，请立即就医。本提示不构成医疗诊断。',
  emergency: false,
};

/**
 * 疼痛/症状分级（PRD v0.2 §9.4，求值顺序与会话覆盖优先级一致）：
 * 1) 未知/解析失败 → L3；2) 人群特异红旗 → L3；3) 急症症状码 → L3；
 * 4) 结构性判据 → L3；5) 组合规则 → L3；6) 胸部疼痛阈值；
 * 7) 分值档位；8) 缺省 → L2。
 * 服务端权威判定后，再与客户端等级取最大值（只升不降）。
 */
export function triageSafety(input: SafetyInput): SafetyTriageResult {
  const symptoms = Array.isArray(input.symptomCodes) ? input.symptomCodes : [];
  const pain = input.painScore ?? null;
  const area = input.painArea ?? null;
  const population = input.population ?? null;
  const priorL2Count = input.priorL2Count ?? 0;
  const structural = (input.structuralFlags ?? []).filter(Boolean);

  let serverLevel: SafetyLevel = 'none';
  let messageCode: string | null = null;
  let message: string | null = null;
  let emergencyAdvice = false;
  let action: SafetyAction = 'continued';

  const applyL3 = (entry: { code: string; message: string; emergency: boolean }): void => {
    serverLevel = 'L3';
    action = 'aborted_session';
    messageCode = entry.code;
    message = entry.message;
    emergencyAdvice = entry.emergency;
  };

  /** 读取当前等级，避免闭包赋值被 TS 控制流窄化 */
  const currentLevel = (): SafetyLevel => serverLevel;

  // 1) 未知症状码 / 解析失败：fail-safe
  if (symptoms.some((code) => !isKnownSymptomCode(code))) {
    applyL3(UNKNOWN_SYMPTOM_MESSAGE);
  }

  const hasChest = symptoms.includes('chest_pain') || area === 'chest';
  const chestPainScore = area === 'chest' ? pain : null;

  // 2) 人群特异红旗
  if (currentLevel() !== 'L3' && population) {
    if (population.pregnant && symptoms.includes('pregnancy_red_flag')) {
      applyL3(
        L3_MESSAGES.pregnancy_red_flag as { code: string; message: string; emergency: boolean },
      );
    } else if (population.postSurgery && symptoms.includes('wound_red_flag')) {
      applyL3(L3_MESSAGES.wound_red_flag as { code: string; message: string; emergency: boolean });
    } else if (
      population.cardiovascular &&
      (hasChest || (chestPainScore !== null && chestPainScore >= 1))
    ) {
      applyL3(L3_MESSAGES.chest_pain as { code: string; message: string; emergency: boolean });
    } else if (
      population.underage &&
      symptoms.some((code) => ['chest_pain', 'syncope', 'palpitations'].includes(code))
    ) {
      applyL3(L3_MESSAGES.chest_pain as { code: string; message: string; emergency: boolean });
    }
  }

  // 3) 急症症状码（红旗优先于分值）
  if (currentLevel() !== 'L3') {
    const red = symptoms.find((code) => RED_FLAG_SYMPTOMS.includes(code));
    if (red) {
      applyL3(
        L3_MESSAGES[red] ?? {
          code: 'SAFETY_STOP_UNKNOWN_SYMPTOM',
          message: UNKNOWN_SYMPTOM_MESSAGE.message,
          emergency: false,
        },
      );
    }
  }

  // 4) 结构性判据
  if (currentLevel() !== 'L3' && structural.length > 0) {
    applyL3(HIGH_PAIN_MESSAGE);
  }

  // 5) 组合规则
  if (currentLevel() !== 'L3') {
    if (symptoms.includes('palpitations') && (hasChest || symptoms.includes('syncope'))) {
      applyL3(L3_MESSAGES.chest_pain as { code: string; message: string; emergency: boolean });
    } else if (
      symptoms.includes('nausea') &&
      (symptoms.includes('chest_pain') || symptoms.includes('severe_headache'))
    ) {
      applyL3(HIGH_PAIN_MESSAGE);
    }
  }

  // 6) 胸部疼痛阈值：心血管 ≥1 已由人群规则覆盖；其他人群 ≥4 → L3，1–3 → L2
  if (currentLevel() === 'none' && chestPainScore !== null) {
    if (chestPainScore >= 4) {
      applyL3(HIGH_PAIN_MESSAGE);
    } else if (chestPainScore >= 1) {
      serverLevel = 'L2';
      action = 'stopped_exercise';
      messageCode = 'SAFETY_WARN_MODERATE_PAIN';
      message =
        '你上报了胸部轻度疼痛。建议停止当前动作并休息观察；如疼痛加重、伴胸闷或呼吸困难，请立即结束训练并就医。';
    }
  }

  // 7) 分值档位（胸部已按更严格规则处理）
  if (currentLevel() === 'none' && pain !== null) {
    if (!Number.isInteger(pain) || pain < 0 || pain > 10) {
      // 缺省/非法按 L2 起（PRD FB-11），不得默认 0
      serverLevel = 'L2';
      action = 'stopped_exercise';
      messageCode = 'SAFETY_WARN_MODERATE_PAIN';
      message = '你上报的疼痛分值无法识别，已按较保守方式处理。建议停止当前动作并休息观察。';
    } else if (pain >= 7) {
      applyL3(HIGH_PAIN_MESSAGE);
    } else if (pain >= 4) {
      serverLevel = 'L2';
      action = 'stopped_exercise';
      messageCode = 'SAFETY_WARN_MODERATE_PAIN';
      message =
        '你上报了中度疼痛。建议停止当前动作并休息；如休息后仍疼痛，建议结束本次训练。继续训练可能加重不适。';
    } else if (pain >= 1) {
      serverLevel = 'L1';
      action = 'continued';
      messageCode = 'SAFETY_ADVICE_MILD_PAIN';
      message = '你上报了轻度疼痛。建议降低负荷、缩小动作幅度并延长休息；如疼痛加重请立即停止。';
    }
  }

  // 症状单独出现（无疼痛）时的 L2 处置
  if (currentLevel() === 'none') {
    const caution = symptoms.find((code) => CAUTION_SYMPTOMS.includes(code));
    if (caution) {
      serverLevel = symptomLevel(caution);
      action = 'stopped_exercise';
      if (caution === 'palpitations') {
        messageCode = 'SAFETY_WARN_PALPITATIONS';
        message =
          '你上报了心悸。建议停止当前动作并休息，观察是否缓解；如伴胸闷、头晕或持续不缓解，请结束训练并就医。';
      } else if (caution === 'nausea') {
        messageCode = 'SAFETY_WARN_NAUSEA';
        message =
          '你上报了恶心。建议暂停并补充水分、休息；如伴胸痛、剧烈头痛或反复呕吐，请立即结束训练并就医。';
      } else if (caution === 'numbness') {
        messageCode = 'SAFETY_WARN_NUMBNESS';
        message =
          '你上报了局部麻木。建议停止当前动作并调整姿势；如麻木范围扩大或持续不缓解，请结束训练并就医。';
      } else {
        messageCode = 'SAFETY_WARN_MODERATE_PAIN';
        message = '你上报了不适症状。建议停止当前动作并休息观察；如症状持续或加重，请咨询医生。';
      }
    }
  }

  // 同一会话第 2 次 L2 → L3（PRD §9.4.2）
  if (currentLevel() === 'L2' && priorL2Count >= 1) {
    applyL3(HIGH_PAIN_MESSAGE);
  }

  // 8) 无任何上报：不产生事件
  const clientLevel = normalizeClientLevel(input.clientLevel);
  const level = maxSafetyLevel(serverLevel, clientLevel);
  if (level === 'L3' && currentLevel() !== 'L3') {
    // 端侧等级更高时按最保守文案兜底，不采信端侧文案
    messageCode = UNKNOWN_SYMPTOM_MESSAGE.code;
    message = UNKNOWN_SYMPTOM_MESSAGE.message;
    emergencyAdvice = false;
    action = 'aborted_session';
  }
  if (level === 'L3') {
    action = 'aborted_session';
  } else if (level === 'L2') {
    action = 'stopped_exercise';
  }

  const levelSource = resolveLevelSource(clientLevel, serverLevel, level);

  return {
    level,
    clientLevel,
    serverLevel,
    levelSource,
    action,
    messageCode,
    message,
    emergencyAdvice,
  };
}

export function higherLevel(left: SafetyLevel, right: SafetyLevel): SafetyLevel {
  return maxSafetyLevel(left, right);
}

function normalizeClientLevel(value: SafetyLevel | null | undefined): SafetyLevel {
  if (value === 'L1' || value === 'L2' || value === 'L3') {
    return value;
  }
  return 'none';
}

function resolveLevelSource(
  clientLevel: SafetyLevel,
  serverLevel: SafetyLevel,
  effective: SafetyLevel,
): SafetyLevelSource | null {
  if (effective === 'none') {
    return null;
  }
  const clientMatch = clientLevel === effective;
  const serverMatch = serverLevel === effective;
  if (clientMatch && serverMatch) {
    return 'max';
  }
  if (clientMatch) {
    return 'client';
  }
  return 'server';
}

/** 会话记录中的最高等级（只升不降） */
export function escalateLevel(current: SafetyLevel | null, next: SafetyLevel): SafetyLevel | null {
  if (next === 'none') {
    return current;
  }
  if (current === null) {
    return next;
  }
  return levelRank(next) > levelRank(current) ? next : current;
}
