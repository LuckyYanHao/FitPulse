import { SYMPTOM_CODES } from '../api/track';
import type { PainArea, SafetyLevel } from '../api/track';
import { L1_COPY, L2_COPY, L3_COPY, SAFETY_LEVEL_LABELS } from './constants';

/**
 * 端侧安全基线 safety-trigger-baseline-v1（PRD §9.2 / §9.4）。
 *
 * 训练中不能等网络：本模块在端侧同步求值，命中 L3 立即停止；
 * 服务端返回的 effectiveLevel 取最大值，端侧不因服务端等级更低而回退。
 * 规则只做分级与停止，不输出疾病名、病因或治疗建议。
 */

export interface SafetyPopulation {
  cardiovascular?: boolean;
  pregnant?: boolean;
  postSurgery?: boolean;
  respiratory?: boolean;
  underage?: boolean;
}

export interface SafetyInput {
  painScore?: number | null;
  painArea?: PainArea | null;
  symptomCodes?: string[] | null;
  population?: SafetyPopulation | null;
}

export interface SafetyEvaluation {
  level: SafetyLevel;
  messageCode: string | null;
  message: string;
  emergencyAdvice: boolean;
}

/** 急症红旗：命中即 L3（PRD §9.2.1 / §9.2.2） */
const RED_FLAG_COPY: Record<string, string> = {
  chest_pain: 'SAFETY_STOP_CHEST_PAIN',
  syncope: 'SAFETY_STOP_SYNCOPE',
  severe_dyspnea: 'SAFETY_STOP_DYSPNEA',
  stroke_signs: 'SAFETY_STOP_STROKE_SIGNS',
  severe_headache: 'SAFETY_STOP_SEVERE_HEADACHE',
  vision_change: 'SAFETY_STOP_UNKNOWN_SYMPTOM',
  severe_bleeding: 'SAFETY_STOP_BLEEDING',
  anaphylaxis: 'SAFETY_STOP_ANAPHYLAXIS',
  pregnancy_red_flag: 'SAFETY_STOP_PREGNANCY',
  wound_red_flag: 'SAFETY_STOP_WOUND',
};

/** 单独出现按 L2 的症状（PRD §9.4.1） */
const L2_SYMPTOM_COPY: Record<string, string> = {
  palpitations: 'SAFETY_WARN_PALPITATIONS',
  nausea: 'SAFETY_WARN_NAUSEA',
  numbness: 'SAFETY_WARN_NUMBNESS',
  other: 'SAFETY_WARN_MODERATE_PAIN',
};

const KNOWN_SYMPTOMS = new Set<string>(SYMPTOM_CODES);

function result(level: SafetyLevel, messageCode: string | null): SafetyEvaluation {
  const source = messageCode
    ? (L3_COPY[messageCode] ?? L2_COPY[messageCode] ?? L1_COPY[messageCode] ?? null)
    : null;
  return {
    level,
    messageCode,
    message: source ?? SAFETY_LEVEL_LABELS[level],
    emergencyAdvice: level === 'L3',
  };
}

/** 与服务端 §9.4.3 同样的求值顺序：未知 → 红旗 → 人群/胸部阈值 → 分值档位 */
export function evaluateSafety(input: SafetyInput): SafetyEvaluation {
  const symptoms = Array.from(new Set((input.symptomCodes ?? []).filter(Boolean)));
  const painScore =
    typeof input.painScore === 'number' && Number.isFinite(input.painScore)
      ? Math.min(10, Math.max(0, Math.round(input.painScore)))
      : null;
  const painArea = input.painArea ?? null;
  const population = input.population ?? {};

  // 1. 未知症状码 / 解析失败 → L3（TR-06 未知即停）
  if (symptoms.some((code) => !KNOWN_SYMPTOMS.has(code))) {
    return result('L3', 'SAFETY_STOP_UNKNOWN_SYMPTOM');
  }

  // 2. 急症红旗 → L3
  for (const code of symptoms) {
    const messageCode = RED_FLAG_COPY[code];
    if (messageCode) {
      return result('L3', messageCode);
    }
  }

  // 3. 人群特异红旗：心血管人群胸部不适 ≥1 即 L3；未成年人头晕/心慌等主诉即 L3
  if (population.cardiovascular && painArea === 'chest' && (painScore ?? 0) >= 1) {
    return result('L3', 'SAFETY_STOP_CHEST_PAIN');
  }
  if (population.underage && symptoms.some((code) => code === 'palpitations')) {
    return result('L3', 'SAFETY_STOP_UNKNOWN_SYMPTOM');
  }

  // 4. 疼痛分值 ≥7 → L3
  if (painScore !== null && painScore >= 7) {
    return result('L3', 'SAFETY_STOP_HIGH_PAIN');
  }

  // 5. 胸部疼痛阈值：其他人群 ≥4 → L3，1–3 至少 L2（不得按 L1）
  if (painArea === 'chest' && painScore !== null && painScore >= 4) {
    return result('L3', 'SAFETY_STOP_CHEST_PAIN');
  }
  if (painArea === 'chest' && painScore !== null && painScore >= 1) {
    return result('L2', 'SAFETY_WARN_MODERATE_PAIN');
  }

  // 6. 单独症状：心悸 / 恶心 / 麻木 / 其他 → L2
  for (const code of symptoms) {
    const messageCode = L2_SYMPTOM_COPY[code];
    if (messageCode) {
      return result('L2', messageCode);
    }
  }

  // 7. 疼痛 4–6 → L2；1–3 → L1；0 或无 → 无事件
  if (painScore !== null && painScore >= 4) {
    return result('L2', 'SAFETY_WARN_MODERATE_PAIN');
  }
  if (painScore !== null && painScore >= 1) {
    return result('L1', 'SAFETY_ADVICE_MILD_PAIN');
  }

  return result('none', null);
}

/** 取最大安全等级：服务端返回更低时端侧不得回退（PRD §9.4.4） */
export function maxSafetyLevel(a: SafetyLevel, b: SafetyLevel): SafetyLevel {
  const rank: Record<SafetyLevel, number> = { none: 0, L1: 1, L2: 2, L3: 3 };
  return rank[a] >= rank[b] ? a : b;
}
