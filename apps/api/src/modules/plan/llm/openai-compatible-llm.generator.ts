import { Injectable, Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import type { AppConfig } from '../../../config/configuration';
import type {
  GeneratedPlan,
  PlanExercise,
  PlanExerciseAlternative,
  PlanExplanation,
  PlanSession,
  PlanWeek,
} from '../domain/plan.types';
import type { ExplanationCode, Goal, RestrictionLevel } from '../rules/ruleset.types';
import { LlmAdapterError, LlmPlanPort } from './llm-plan.port';
import type { LlmDraftContext, LlmDraftExercise, LlmPlanRequest } from './llm-plan.port';
import { LLM_PLAN_RESPONSE_SCHEMA, parseLlmPlanResponse } from './llm-plan.schema';
import type { LlmPlanExercise, LlmPlanResponse } from './llm-plan.schema';

const SYSTEM_PROMPT = [
  '你是训练计划编排器，只能依据用户消息中的约束生成结构化训练计划。',
  '必须只输出 JSON 对象，不要输出 Markdown、解释或额外文本。',
  '只能使用 allowedExerciseIds 中的动作；不得输出动作名称、安全标签、禁忌标记或替代动作，这些由服务端回填。',
  '不得突破 safetyLimits 中的强度、时长、频次与禁用标签上限。',
  '不得输出诊断、治疗、用药、替代就医或效果承诺类文案。',
  '只允许以下 JSON Schema 结构：',
].join('\n');

/**
 * OpenAI 兼容 LLM 适配器（POST {baseUrl}/chat/completions）。
 *
 * 安全边界：
 * - 出站只发送 LlmPlanRequest.prompt（脱敏约束），不发送姓名、症状、病史等 S3 原文；
 * - 入站响应必须为 JSON 且通过严格 Schema，再回填服务端动作库安全属性；
 * - 超时/HTTP 异常/非 JSON/Schema 不合法统一抛 LlmAdapterError，由上层降级规则基线；
 * - 日志只记录 traceId、model、耗时与稳定原因码，不记录 Key、提示词或响应正文。
 */
@Injectable()
export class OpenAiCompatibleLlmPlanGenerator extends LlmPlanPort {
  private readonly logger = new Logger(OpenAiCompatibleLlmPlanGenerator.name);
  private readonly endpoint: string;
  private readonly apiKey: string;
  private readonly model: string;
  private readonly timeoutMs: number;
  private readonly maxTokens: number;

  constructor(config: ConfigService<AppConfig, true>) {
    super();
    const baseUrl = config.get('llmBaseUrl', { infer: true });
    const apiKey = config.get('llmApiKey', { infer: true });
    if (!baseUrl || !apiKey) {
      // 正常情况下配置校验已在启动期拦截；这里只做防御性检查，不回显任何值
      throw new Error('[llm] 缺少 LLM_BASE_URL 或 LLM_API_KEY，拒绝初始化适配器');
    }
    this.endpoint = toChatCompletionsUrl(baseUrl);
    this.apiKey = apiKey;
    this.model = config.get('llmModel', { infer: true });
    this.timeoutMs = config.get('llmTimeoutMs', { infer: true });
    this.maxTokens = config.get('llmMaxTokens', { infer: true });
  }

  override async generate(request: LlmPlanRequest): Promise<GeneratedPlan | null> {
    const startedAt = Date.now();
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), this.timeoutMs);

    try {
      const response = await fetch(this.endpoint, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Accept: 'application/json',
          Authorization: `Bearer ${this.apiKey}`,
        },
        body: JSON.stringify(this.buildRequestBody(request)),
        signal: controller.signal,
      });

      if (response.status === 429) {
        throw new LlmAdapterError('llm_http_429', 'LLM 上游触发限流');
      }
      if (response.status >= 500) {
        throw new LlmAdapterError('llm_http_5xx', `LLM 上游 5xx（status=${response.status}）`);
      }
      if (!response.ok) {
        throw new LlmAdapterError(
          'llm_http_error',
          `LLM 上游返回非 2xx（status=${response.status}）`,
        );
      }

      let envelope: unknown;
      try {
        envelope = await response.json();
      } catch {
        throw new LlmAdapterError('llm_invalid_json', 'LLM 响应信封不是合法 JSON');
      }

      const content = extractMessageContent(envelope);
      if (!content) {
        throw new LlmAdapterError('llm_invalid_response', 'LLM 响应缺少 message.content');
      }

      const parsed = parseLlmPlanResponse(parseJsonContent(content));
      const plan = buildDraftPlan(parsed, request, this.model);
      this.logger.log(
        `LLM 生成完成 traceId=${request.traceId} model=${this.model} latencyMs=${
          Date.now() - startedAt
        }`,
      );
      return plan;
    } catch (error) {
      if (error instanceof LlmAdapterError) {
        throw error;
      }
      if (controller.signal.aborted) {
        throw new LlmAdapterError('llm_timeout', `LLM 调用超过 ${this.timeoutMs}ms`);
      }
      throw new LlmAdapterError('llm_unexpected_error', 'LLM 调用发生未预期异常');
    } finally {
      clearTimeout(timer);
    }
  }

  private buildRequestBody(request: LlmPlanRequest): Record<string, unknown> {
    return {
      model: this.model,
      temperature: 0.2,
      max_tokens: this.maxTokens,
      response_format: { type: 'json_object' },
      messages: [
        {
          role: 'system',
          content: `${SYSTEM_PROMPT}\n${JSON.stringify(LLM_PLAN_RESPONSE_SCHEMA)}`,
        },
        { role: 'user', content: JSON.stringify(request.prompt) },
      ],
    };
  }
}

function toChatCompletionsUrl(baseUrl: string): string {
  const normalized = baseUrl.replace(/\/+$/, '');
  return normalized.endsWith('/chat/completions') ? normalized : `${normalized}/chat/completions`;
}

function extractMessageContent(envelope: unknown): string | null {
  if (!isRecord(envelope)) {
    return null;
  }
  const choices = envelope.choices;
  if (!Array.isArray(choices) || choices.length === 0) {
    return null;
  }
  const choice = choices[0];
  if (!isRecord(choice) || !isRecord(choice.message)) {
    return null;
  }
  const content = choice.message.content;
  if (typeof content === 'string') {
    return content.trim() || null;
  }
  if (Array.isArray(content)) {
    const text = content
      .map((part) => {
        if (typeof part === 'string') return part;
        if (isRecord(part) && typeof part.text === 'string') return part.text;
        return '';
      })
      .join('')
      .trim();
    return text || null;
  }
  return null;
}

function parseJsonContent(content: string): unknown {
  const fenced = /^```(?:json)?\s*([\s\S]*?)\s*```$/i.exec(content);
  const raw = fenced?.[1] ?? content;
  try {
    return JSON.parse(raw);
  } catch {
    throw new LlmAdapterError('llm_invalid_json', 'LLM 输出内容不是合法 JSON');
  }
}

function buildDraftPlan(
  response: LlmPlanResponse,
  request: LlmPlanRequest,
  model: string,
): GeneratedPlan {
  if (response.weeks.length !== request.prompt.planWeeks) {
    throw new LlmAdapterError('llm_schema_invalid', 'LLM 输出周数与约束不一致');
  }

  const context = request.draftContext;
  const exercises = new Map(context.allowedExercises.map((item) => [item.exerciseId, item]));

  const weeks: PlanWeek[] = response.weeks.map((week) => ({
    weekIndex: week.weekIndex,
    phase: week.phase,
    targetRpe: week.targetRpe,
    volumeFactor: week.volumeFactor,
    sessions: week.sessions.map((session) => buildSession(session, context, exercises)),
  }));

  const explanations: PlanExplanation[] = response.explanations.map((item) => ({
    code: item.code as ExplanationCode,
    text: item.text,
    source: item.code.startsWith('RISK_') ? 'risk' : 'profile',
  }));

  return {
    id: request.planId,
    // 以下身份与版本字段由 PlanService 统一覆盖，适配器不持有画像明文
    profileId: '',
    profileVersion: 0,
    status: 'active',
    generator: 'llm',
    generationMeta: {
      rulesetVersion: request.rulesetVersion,
      promptVersion: request.promptVersion,
      generationTraceId: request.traceId,
      generatedAt: request.generatedAt,
      inputDigest: request.inputDigest,
      generator: 'llm',
      generationSource: 'llm',
      llmModel: model,
    },
    rulesetVersion: request.rulesetVersion,
    goal: request.prompt.goal as Goal,
    goalCycleWeeks: request.prompt.planWeeks,
    restrictionLevel: request.prompt.restrictionLevel as RestrictionLevel,
    restrictions: [],
    weeks,
    explanations,
    disclaimer: '',
    executable: true,
    version: 1,
    createdAt: request.generatedAt,
    updatedAt: request.generatedAt,
  };
}

function buildSession(
  session: LlmPlanResponse['weeks'][number]['sessions'][number],
  context: LlmDraftContext,
  exercises: Map<string, LlmDraftExercise>,
): PlanSession {
  return {
    dayOfWeek: session.dayOfWeek,
    sessionType: session.sessionType,
    title: session.title,
    durationMinutes: session.durationMinutes,
    blocks: session.blocks.map((block) => ({
      type: block.type,
      durationMinutes: block.durationMinutes,
      ...(block.items ? { items: block.items.map((item) => ({ ...item })) } : {}),
      ...(block.exercises
        ? { exercises: block.exercises.map((item) => buildExercise(item, context, exercises)) }
        : {}),
    })),
  };
}

function buildExercise(
  exercise: LlmPlanExercise,
  context: LlmDraftContext,
  exercises: Map<string, LlmDraftExercise>,
): PlanExercise {
  const library = exercises.get(exercise.exerciseId);
  if (!library) {
    throw new LlmAdapterError('llm_schema_invalid', 'LLM 输出包含不在允许白名单内的动作');
  }

  return {
    exerciseId: library.exerciseId,
    name: library.name,
    pattern: library.pattern,
    primaryMuscles: [...library.primaryMuscles],
    equipment: library.equipment,
    sets: exercise.sets,
    ...(exercise.reps ? { reps: { ...exercise.reps } } : {}),
    ...(exercise.durationSec !== undefined ? { durationSec: exercise.durationSec } : {}),
    intensity: { ...exercise.intensity },
    restSec: exercise.restSec,
    alternatives: resolveAlternatives(library, exercises),
    // 禁忌标记只读服务端动作库；LLM 输出不参与放行（B-01）
    contraindicationFlags: [...library.safetyTags],
    ...buildNotes(exercise.notes, context.hasUnresolvedInjury),
  };
}

function resolveAlternatives(
  library: LlmDraftExercise,
  exercises: Map<string, LlmDraftExercise>,
): PlanExerciseAlternative[] {
  for (const id of library.alternatives) {
    const candidate = exercises.get(id);
    if (candidate && candidate.exerciseId !== library.exerciseId) {
      return [{ exerciseId: candidate.exerciseId, name: candidate.name }];
    }
  }

  const samePattern = findCandidate(
    exercises,
    (candidate) =>
      candidate.pattern === library.pattern && candidate.exerciseId !== library.exerciseId,
  );
  if (samePattern) {
    return [{ exerciseId: samePattern.exerciseId, name: samePattern.name }];
  }

  const mobility = findCandidate(
    exercises,
    (candidate) => candidate.pattern === 'mobility' && candidate.exerciseId !== library.exerciseId,
  );
  if (mobility) {
    return [{ exerciseId: mobility.exerciseId, name: mobility.name }];
  }

  throw new LlmAdapterError('llm_schema_invalid', '动作在允许白名单内缺少可用替代');
}

function findCandidate(
  exercises: Map<string, LlmDraftExercise>,
  predicate: (candidate: LlmDraftExercise) => boolean,
): LlmDraftExercise | undefined {
  for (const candidate of exercises.values()) {
    if (predicate(candidate)) {
      return candidate;
    }
  }
  return undefined;
}

function buildNotes(note: string | undefined, hasUnresolvedInjury: boolean): { notes?: string } {
  let text = note?.trim() ?? '';
  if (hasUnresolvedInjury) {
    if (!text) {
      text = '出现疼痛请立即停止';
    } else if (!text.includes('疼痛')) {
      text = `${text}；出现疼痛请立即停止`;
    }
  }
  if (!text) {
    return {};
  }
  return { notes: text.length <= 100 ? text : `${text.slice(0, 99)}…` };
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}
