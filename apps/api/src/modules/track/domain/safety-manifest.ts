import { createHash } from 'node:crypto';
import {
  SAFETY_COPY_VERSION,
  SAFETY_TRIGGER_BASELINE_VERSION,
  SAFETY_TRIGGER_VERSION,
  SYMPTOM_CODES,
} from './track.types';
import type { SafetyLevel } from './track.types';

/**
 * 红旗触发清单（PRD v0.2 §9.7 / 安全评审 B-01）。
 *
 * 设计要点：
 * - 端侧内置冻结基线 `safety-trigger-baseline-v1`，服务端清单在此基础上**只加严**；
 * - 清单带规范化内容 SHA-256，服务端开始训练前自校验，失败即 fail-closed；
 * - 未知症状码不在清单内也必须按 L3（见 safety-triage）。
 */

export interface PainRule {
  min: number;
  max: number;
  level: SafetyLevel;
}

export interface AreaRule {
  area: string;
  population: 'cardiovascular' | 'general';
  minPain: number;
  maxPain: number | null;
  level: SafetyLevel;
}

export interface SymptomRule {
  code: string;
  level: SafetyLevel;
}

export interface CombinationRule {
  id: string;
  codes: string[];
  level: SafetyLevel;
}

export interface PopulationRule {
  id: string;
  riskCode: string;
  codes: string[];
  level: SafetyLevel;
}

export interface StructuralRule {
  id: string;
  level: SafetyLevel;
}

export interface SafetyTriggerManifest {
  version: string;
  baselineVersion: string;
  checksum: string;
  symptomCodes: string[];
  symptomRules: SymptomRule[];
  painRules: PainRule[];
  areaRules: AreaRule[];
  combinationRules: CombinationRule[];
  populationRules: PopulationRule[];
  structuralRules: StructuralRule[];
  copyRefs: Record<'L1' | 'L2' | 'L3', string>;
  cooldownPolicy: {
    hardBlockHours: number;
    confirmUntilHours: number;
    allowActiveRecovery: boolean;
  };
}

/** 急症级红旗（PRD §9.2.1，命中即 L3） */
export const RED_FLAG_SYMPTOMS: readonly string[] = [
  'chest_pain',
  'syncope',
  'severe_dyspnea',
  'stroke_signs',
  'severe_headache',
  'vision_change',
  'severe_bleeding',
  'anaphylaxis',
  'pregnancy_red_flag',
  'wound_red_flag',
];

/** 非急症症状（L2 起） */
export const CAUTION_SYMPTOMS: readonly string[] = ['palpitations', 'nausea', 'numbness', 'other'];

export const PAIN_RULES: readonly PainRule[] = [
  { min: 1, max: 3, level: 'L1' },
  { min: 4, max: 6, level: 'L2' },
  { min: 7, max: 10, level: 'L3' },
];

export const AREA_RULES: readonly AreaRule[] = [
  { area: 'chest', population: 'cardiovascular', minPain: 1, maxPain: null, level: 'L3' },
  { area: 'chest', population: 'general', minPain: 4, maxPain: null, level: 'L3' },
  { area: 'chest', population: 'general', minPain: 1, maxPain: 3, level: 'L2' },
];

export const COMBINATION_RULES: readonly CombinationRule[] = [
  { id: 'palpitations_with_chest_or_syncope', codes: ['palpitations', 'chest_pain'], level: 'L3' },
  { id: 'palpitations_with_syncope', codes: ['palpitations', 'syncope'], level: 'L3' },
  { id: 'nausea_with_chest_pain', codes: ['nausea', 'chest_pain'], level: 'L3' },
  { id: 'nausea_with_severe_headache', codes: ['nausea', 'severe_headache'], level: 'L3' },
];

export const POPULATION_RULES: readonly PopulationRule[] = [
  {
    id: 'pregnancy_red_flag',
    riskCode: 'RISK_PREGNANCY_OR_POSTPARTUM',
    codes: ['pregnancy_red_flag'],
    level: 'L3',
  },
  {
    id: 'post_surgery_wound',
    riskCode: 'RISK_POST_SURGERY',
    codes: ['wound_red_flag'],
    level: 'L3',
  },
  {
    id: 'cardiovascular_any_chest_pain',
    riskCode: 'RISK_CARDIOVASCULAR_HISTORY',
    codes: ['chest_pain'],
    level: 'L3',
  },
  {
    id: 'underage_any_cardiopulmonary',
    riskCode: 'RISK_UNDERAGE',
    codes: ['chest_pain', 'syncope', 'palpitations'],
    level: 'L3',
  },
];

/** 结构性判据（MVP 未采集端侧结构化信号，保留清单以满足三处同源） */
export const STRUCTURAL_RULES: readonly StructuralRule[] = [
  { id: 'cannot_complete_current_set', level: 'L3' },
  { id: 'joint_locking_or_buckling', level: 'L3' },
  { id: 'pain_not_relieved_after_rest', level: 'L3' },
  { id: 'pain_area_expanding', level: 'L3' },
];

const BASELINE_SYMPTOM_RULES: readonly SymptomRule[] = [
  ...RED_FLAG_SYMPTOMS.map((code) => ({ code, level: 'L3' as SafetyLevel })),
  ...CAUTION_SYMPTOMS.map((code) => ({ code, level: 'L2' as SafetyLevel })),
];

/** 内置基线：端侧冻结发布，服务端清单不得删除或降级 */
export function baselineSymptomCodes(): string[] {
  return [...SYMPTOM_CODES];
}

function stableStringify(value: unknown): string {
  if (value === null || typeof value !== 'object') {
    return JSON.stringify(value);
  }
  if (Array.isArray(value)) {
    return `[${value.map((item) => stableStringify(item)).join(',')}]`;
  }
  const entries = Object.entries(value as Record<string, unknown>).sort(([left], [right]) =>
    left.localeCompare(right),
  );
  return `{${entries
    .map(([key, item]) => `${JSON.stringify(key)}:${stableStringify(item)}`)
    .join(',')}}`;
}

/** 规范化内容 SHA-256（不含 checksum 字段本身） */
export function computeManifestChecksum(manifest: SafetyTriggerManifest): string {
  const content: Record<string, unknown> = { ...manifest };
  delete content.checksum;
  return `sha256:${createHash('sha256').update(stableStringify(content)).digest('hex')}`;
}

export function buildSafetyTriggerManifest(): SafetyTriggerManifest {
  const manifest: SafetyTriggerManifest = {
    version: SAFETY_TRIGGER_VERSION,
    baselineVersion: SAFETY_TRIGGER_BASELINE_VERSION,
    checksum: '',
    symptomCodes: baselineSymptomCodes(),
    symptomRules: BASELINE_SYMPTOM_RULES.map((rule) => ({ ...rule })),
    painRules: PAIN_RULES.map((rule) => ({ ...rule })),
    areaRules: AREA_RULES.map((rule) => ({ ...rule })),
    combinationRules: COMBINATION_RULES.map((rule) => ({ ...rule, codes: [...rule.codes] })),
    populationRules: POPULATION_RULES.map((rule) => ({ ...rule, codes: [...rule.codes] })),
    structuralRules: STRUCTURAL_RULES.map((rule) => ({ ...rule })),
    copyRefs: {
      L1: SAFETY_COPY_VERSION,
      L2: SAFETY_COPY_VERSION,
      L3: SAFETY_COPY_VERSION,
    },
    cooldownPolicy: {
      hardBlockHours: 24,
      confirmUntilHours: 72,
      allowActiveRecovery: true,
    },
  };
  manifest.checksum = computeManifestChecksum(manifest);
  return manifest;
}

export interface ManifestValidationResult {
  valid: boolean;
  reasons: string[];
}

/**
 * 校验清单完整性与“只加严”约束。
 * 任一失败都必须拒绝开始（fail-closed），不得回退到更宽松的默认值。
 */
export function validateSafetyTriggerManifest(
  manifest: SafetyTriggerManifest,
): ManifestValidationResult {
  const reasons: string[] = [];
  if (manifest.version !== SAFETY_TRIGGER_VERSION) {
    reasons.push('VERSION_MISMATCH');
  }
  if (manifest.baselineVersion !== SAFETY_TRIGGER_BASELINE_VERSION) {
    reasons.push('BASELINE_VERSION_MISMATCH');
  }
  if (!manifest.checksum || computeManifestChecksum(manifest) !== manifest.checksum) {
    reasons.push('CHECKSUM_INVALID');
  }

  const codes = new Set(manifest.symptomCodes ?? []);
  for (const code of SYMPTOM_CODES) {
    if (!codes.has(code)) {
      reasons.push(`BASELINE_SYMPTOM_MISSING:${code}`);
    }
  }

  const levelOf = new Map((manifest.symptomRules ?? []).map((rule) => [rule.code, rule.level]));
  for (const baseline of BASELINE_SYMPTOM_RULES) {
    const level = levelOf.get(baseline.code);
    if (!level) {
      reasons.push(`SYMPTOM_RULE_MISSING:${baseline.code}`);
      continue;
    }
    if (levelRank(level) < levelRank(baseline.level)) {
      reasons.push(`SYMPTOM_RULE_WEAKENED:${baseline.code}`);
    }
  }

  for (const baseline of PAIN_RULES) {
    const rule = (manifest.painRules ?? []).find(
      (item) => item.min <= baseline.min && item.max >= baseline.max,
    );
    if (!rule || levelRank(rule.level) < levelRank(baseline.level)) {
      reasons.push(`PAIN_RULE_WEAKENED:${baseline.min}-${baseline.max}`);
    }
  }

  if ((manifest.cooldownPolicy?.hardBlockHours ?? 0) < 24) {
    reasons.push('COOLDOWN_WEAKENED');
  }
  if ((manifest.cooldownPolicy?.confirmUntilHours ?? 0) < 72) {
    reasons.push('COOLDOWN_WEAKENED');
  }

  return { valid: reasons.length === 0, reasons };
}

export function isKnownSymptomCode(code: string): boolean {
  return (SYMPTOM_CODES as readonly string[]).includes(code);
}

/** 单症状码基线等级；未知码按 L3（PRD §9.4.3 第 1 条） */
export function symptomLevel(code: string): SafetyLevel {
  if (RED_FLAG_SYMPTOMS.includes(code)) {
    return 'L3';
  }
  if (CAUTION_SYMPTOMS.includes(code)) {
    return 'L2';
  }
  return 'L3';
}

export function levelRank(level: SafetyLevel): number {
  return level === 'L3' ? 3 : level === 'L2' ? 2 : level === 'L1' ? 1 : 0;
}

/** 合并端侧等级与服务端等级：只升不降（PRD §9.4.4） */
export function maxSafetyLevel(left: SafetyLevel, right: SafetyLevel): SafetyLevel {
  return levelRank(left) >= levelRank(right) ? left : right;
}
