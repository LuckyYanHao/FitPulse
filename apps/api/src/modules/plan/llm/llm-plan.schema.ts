import type { ErrorObject, ValidateFunction } from 'ajv';
import Ajv2020 from 'ajv/dist/2020';
import { LlmAdapterError } from './llm-plan.port';

/**
 * LLM 响应 JSON Schema（严格模式）。
 *
 * 设计取舍：
 * - 只允许服务端需要的字段，`additionalProperties=false` 拒绝多余字段（G-08）；
 * - LLM 不得输出 name/safetyTags/alternatives/contraindicationFlags，
 *   这些安全属性一律由服务端动作库回填，避免「自证无禁忌」（B-01）；
 * - `intensity.type` 只允许 rpe/hr_zone，%1RM 在 MVP 全场景禁用。
 */
export const LLM_PLAN_RESPONSE_SCHEMA = {
  type: 'object',
  additionalProperties: false,
  required: ['weeks', 'explanations'],
  properties: {
    weeks: {
      type: 'array',
      minItems: 1,
      maxItems: 12,
      items: { $ref: '#/$defs/week' },
    },
    explanations: {
      type: 'array',
      minItems: 1,
      maxItems: 3,
      items: { $ref: '#/$defs/explanation' },
    },
  },
  $defs: {
    week: {
      type: 'object',
      additionalProperties: false,
      required: ['weekIndex', 'phase', 'targetRpe', 'volumeFactor', 'sessions'],
      properties: {
        weekIndex: { type: 'integer', minimum: 1, maximum: 12 },
        phase: { type: 'string', enum: ['adaptation', 'accumulation', 'deload'] },
        targetRpe: { type: 'number', minimum: 1, maximum: 10 },
        volumeFactor: { type: 'number', minimum: 0.1, maximum: 2 },
        sessions: {
          type: 'array',
          minItems: 1,
          maxItems: 7,
          items: { $ref: '#/$defs/session' },
        },
      },
    },
    session: {
      type: 'object',
      additionalProperties: false,
      required: ['dayOfWeek', 'sessionType', 'title', 'durationMinutes', 'blocks'],
      properties: {
        dayOfWeek: { type: 'integer', minimum: 1, maximum: 7 },
        sessionType: { type: 'string', enum: ['training', 'active_recovery'] },
        title: { type: 'string', minLength: 1, maxLength: 40 },
        durationMinutes: { type: 'integer', minimum: 5, maximum: 180 },
        blocks: {
          type: 'array',
          minItems: 3,
          maxItems: 3,
          items: { $ref: '#/$defs/block' },
        },
      },
    },
    block: {
      type: 'object',
      additionalProperties: false,
      required: ['type', 'durationMinutes'],
      properties: {
        type: { type: 'string', enum: ['warmup', 'main', 'cooldown'] },
        durationMinutes: { type: 'integer', minimum: 0, maximum: 180 },
        items: {
          type: 'array',
          maxItems: 8,
          items: { $ref: '#/$defs/warmupItem' },
        },
        exercises: {
          type: 'array',
          maxItems: 10,
          items: { $ref: '#/$defs/exercise' },
        },
      },
    },
    warmupItem: {
      type: 'object',
      additionalProperties: false,
      required: ['name', 'durationSec'],
      properties: {
        name: { type: 'string', minLength: 1, maxLength: 40 },
        durationSec: { type: 'integer', minimum: 10, maximum: 900 },
      },
    },
    exercise: {
      type: 'object',
      additionalProperties: false,
      required: ['exerciseId', 'sets', 'intensity', 'restSec'],
      oneOf: [{ required: ['reps'] }, { required: ['durationSec'] }],
      properties: {
        exerciseId: { type: 'string', minLength: 1, maxLength: 64 },
        sets: { type: 'integer', minimum: 1, maximum: 10 },
        reps: {
          type: 'object',
          additionalProperties: false,
          required: ['min', 'max'],
          properties: {
            min: { type: 'integer', minimum: 1, maximum: 50 },
            max: { type: 'integer', minimum: 1, maximum: 50 },
          },
        },
        durationSec: { type: 'integer', minimum: 15, maximum: 900 },
        intensity: { $ref: '#/$defs/intensity' },
        restSec: { type: 'integer', minimum: 30, maximum: 180 },
        notes: { type: 'string', maxLength: 100 },
      },
    },
    intensity: {
      type: 'object',
      additionalProperties: false,
      required: ['type', 'min', 'max'],
      properties: {
        type: { type: 'string', enum: ['rpe', 'hr_zone'] },
        min: { type: 'number', minimum: 0, maximum: 100 },
        max: { type: 'number', minimum: 0, maximum: 100 },
      },
    },
    explanation: {
      type: 'object',
      additionalProperties: false,
      required: ['code', 'text'],
      properties: {
        code: {
          type: 'string',
          enum: [
            'RISK_CARDIO_LIMIT',
            'RISK_PREGNANCY_LIMIT',
            'RISK_UNDERAGE_LIMIT',
            'RISK_INJURY_ADAPT',
            'RISK_POST_SURGERY_LIMIT',
            'RISK_SPECIAL_CATEGORY_LIMIT',
            'RISK_EATING_BEHAVIOR_SUPPORT',
            'RISK_METABOLIC_LIMIT',
            'RISK_RESPIRATORY_LIMIT',
            'RISK_BMI_LOW_IMPACT',
            'RISK_FREQUENCY_REDUCED',
            'RISK_UNKNOWN_CONSERVATIVE',
            'TARGET_ADJUSTED_FOR_SAFETY',
            'PROFILE_BASED',
            'LIMITATION_NOTICE',
            'STANDARD_SAFETY_TEMPLATE',
            'VITALS_MONITOR_BP',
            'VITALS_MONITOR_GLUCOSE',
            'VITALS_HR_REFERENCE_ONLY',
            'AGE_UNKNOWN_CONSERVATIVE',
            'MEDICATION_HR_NOTE',
          ],
        },
        text: { type: 'string', minLength: 1, maxLength: 500 },
      },
    },
  },
} as const;

export interface LlmPlanResponse {
  weeks: LlmPlanWeek[];
  explanations: Array<{ code: string; text: string }>;
}

export interface LlmPlanWeek {
  weekIndex: number;
  phase: 'adaptation' | 'accumulation' | 'deload';
  targetRpe: number;
  volumeFactor: number;
  sessions: LlmPlanSession[];
}

export interface LlmPlanSession {
  dayOfWeek: number;
  sessionType: 'training' | 'active_recovery';
  title: string;
  durationMinutes: number;
  blocks: LlmPlanBlock[];
}

export interface LlmPlanBlock {
  type: 'warmup' | 'main' | 'cooldown';
  durationMinutes: number;
  items?: Array<{ name: string; durationSec: number }>;
  exercises?: LlmPlanExercise[];
}

export interface LlmPlanExercise {
  exerciseId: string;
  sets: number;
  reps?: { min: number; max: number };
  durationSec?: number;
  intensity: { type: 'rpe' | 'hr_zone'; min: number; max: number };
  restSec: number;
  notes?: string;
}

const validator = createValidator();

export function parseLlmPlanResponse(value: unknown): LlmPlanResponse {
  if (!validator(value)) {
    throw new LlmAdapterError(
      'llm_schema_invalid',
      `LLM 响应不符合计划 JSON Schema（${formatErrors(validator.errors)}）`,
    );
  }
  return value as LlmPlanResponse;
}

function createValidator(): ValidateFunction {
  const ajv = new Ajv2020({ allErrors: true, strict: false });
  return ajv.compile(LLM_PLAN_RESPONSE_SCHEMA as object);
}

function formatErrors(errors: ErrorObject[] | null | undefined): string {
  return (errors ?? [])
    .slice(0, 5)
    .map((error) => `${error.instancePath || '/'} ${error.message ?? 'invalid'}`)
    .join('; ');
}
