import { Logger } from '@nestjs/common';
import type { ConfigService } from '@nestjs/config';
import { createServer } from 'node:http';
import type { ServerResponse } from 'node:http';
import type { AddressInfo } from 'node:net';
import type { AppConfig } from '../../../config/configuration';
import type { GeneratePlanDto } from '../dto/generate-plan.dto';
import { evaluateConstraints } from '../domain/constraint.engine';
import { generateBaselinePlan } from '../domain/baseline.generator';
import type { GeneratedPlan, PlanExercise } from '../domain/plan.types';
import type { GeneratedPlanResult } from '../plan.service';
import { PlanService } from '../plan.service';
import { RulesetService } from '../rules/ruleset.service';
import { InMemoryPlanRepository } from '../../../../test/support/in-memory-plan.repository';
import { InMemoryProfileRepository } from '../../../../test/support/in-memory-profile.repository';
import { buildProfile } from '../../../../test/support/profile-fixture';
import type { Profile } from '../../profile/domain/profile.types';
import { createEmptyHealth } from '../../profile/domain/profile.types';
import { RiskReevaluationService } from '../../profile/risk-reevaluation.service';
import { LlmPlanClient } from './llm-plan.client';
import { OpenAiCompatibleLlmPlanGenerator } from './openai-compatible-llm.generator';

const ruleset = new RulesetService().load();
const API_KEY = 'sk-test-only-secret-key-never-log';
const S3_NOTE = '腰椎间盘突出，曾住院治疗';
const S3_MEDICATION = '布洛芬缓释胶囊';

interface MockServer {
  url: string;
  requests: Array<{ body: string }>;
  close: () => Promise<void>;
}

interface RunOptions {
  handler: (body: string, response: ServerResponse) => void;
  profile?: Profile;
  llm?: Partial<AppConfig>;
}

interface RunResult {
  result: GeneratedPlanResult;
  server: MockServer;
  profile: Profile;
}

function buildSensitiveProfile(): Profile {
  return buildProfile({
    health: {
      ...createEmptyHealth(),
      conditions: [{ code: 'M54.5', status: 'active', sinceYear: 2020, note: S3_NOTE }],
      medications: [{ name: S3_MEDICATION, note: '每日两次' }],
    },
  });
}

function toLlmContent(plan: GeneratedPlan): string {
  return JSON.stringify({
    weeks: plan.weeks.map((week) => ({
      weekIndex: week.weekIndex,
      phase: week.phase,
      targetRpe: week.targetRpe,
      volumeFactor: week.volumeFactor,
      sessions: week.sessions.map((session) => ({
        dayOfWeek: session.dayOfWeek,
        sessionType: session.sessionType,
        title: session.title,
        durationMinutes: session.durationMinutes,
        blocks: session.blocks.map((block) => ({
          type: block.type,
          durationMinutes: block.durationMinutes,
          ...(block.items ? { items: block.items.map((item) => ({ ...item })) } : {}),
          ...(block.exercises ? { exercises: block.exercises.map(toLlmExercise) } : {}),
        })),
      })),
    })),
    explanations: plan.explanations.map((item) => ({ code: item.code, text: item.text })),
  });
}

function toLlmExercise(exercise: PlanExercise): Record<string, unknown> {
  return {
    exerciseId: exercise.exerciseId,
    sets: exercise.sets,
    ...(exercise.reps ? { reps: { ...exercise.reps } } : {}),
    ...(exercise.durationSec !== undefined ? { durationSec: exercise.durationSec } : {}),
    intensity: { ...exercise.intensity },
    restSec: exercise.restSec,
    ...(exercise.notes ? { notes: exercise.notes } : {}),
  };
}

function buildValidContent(profile: Profile): string {
  const input = {
    planId: '11111111-1111-4111-8111-111111111111',
    traceId: 'trace-mock',
    generatedAt: '2026-12-20T08:00:00.000Z',
    inputDigest: 'd'.repeat(64),
  };
  return toLlmContent(
    generateBaselinePlan(profile, evaluateConstraints(profile, ruleset), ruleset, input),
  );
}

async function startMockServer(
  handler: (body: string, response: ServerResponse) => void,
): Promise<MockServer> {
  const requests: Array<{ body: string }> = [];
  const server = createServer((request, response) => {
    let body = '';
    request.on('data', (chunk: Buffer) => {
      body += chunk.toString('utf8');
    });
    request.on('end', () => {
      requests.push({ body });
      handler(body, response);
    });
  });

  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const address = server.address() as AddressInfo;
  return {
    url: `http://127.0.0.1:${address.port}/v1`,
    requests,
    close: () =>
      new Promise<void>((resolve, reject) =>
        server.close((error) => (error ? reject(error) : resolve())),
      ),
  };
}

function sendCompletion(response: ServerResponse, content: string): void {
  response.writeHead(200, { 'Content-Type': 'application/json' });
  response.end(JSON.stringify({ choices: [{ message: { content } }] }));
}

function configFor(
  baseUrl: string,
  overrides: Partial<AppConfig> = {},
): ConfigService<AppConfig, true> {
  const values: Partial<AppConfig> = {
    llmEnabled: true,
    llmBaseUrl: baseUrl,
    llmApiKey: API_KEY,
    llmModel: 'mock-model',
    llmTimeoutMs: 500,
    llmMaxTokens: 2048,
    ...overrides,
  };
  return {
    get: (key: keyof AppConfig) => values[key],
  } as unknown as ConfigService<AppConfig, true>;
}

async function runGeneration(options: RunOptions): Promise<RunResult> {
  const server = await startMockServer(options.handler);
  const profile = options.profile ?? buildSensitiveProfile();
  const profiles = new InMemoryProfileRepository();
  profiles.profiles.set(profile.id, profile);
  const plans = new InMemoryPlanRepository();
  const rulesets = new RulesetService();
  rulesets.load();
  const config = configFor(server.url, options.llm);
  const client = new LlmPlanClient(new OpenAiCompatibleLlmPlanGenerator(config), config);
  const service = new PlanService(
    profiles,
    plans,
    rulesets,
    client,
    new RiskReevaluationService(profiles),
  );
  const result = await service.generate(
    profile.userId,
    { profileVersion: profile.version } as GeneratePlanDto,
    null,
    'trace-llm-test',
  );
  return { result, server, profile };
}

function captureLogs(): { logs: string[]; restore: () => void } {
  const logs: string[] = [];
  const methods = ['log', 'warn', 'error', 'debug', 'verbose'] as const;
  const spies = methods.map((method) =>
    jest.spyOn(Logger.prototype, method).mockImplementation(((...args: unknown[]) => {
      logs.push(args.map((item) => String(item)).join(' '));
    }) as never),
  );
  return { logs, restore: () => spies.forEach((spy) => spy.mockRestore()) };
}

describe('OpenAI 兼容 LLM 适配层（mock HTTP server）', () => {
  it('正常生成：走 /chat/completions、返回 llm 计划，出站与日志不泄露 S3/Key/提示词原文', async () => {
    const profile = buildSensitiveProfile();
    const content = buildValidContent(profile);
    const captured = captureLogs();
    const { result, server } = await runGeneration({
      profile,
      handler: (_body, response) => sendCompletion(response, content),
    });

    try {
      expect(server.requests).toHaveLength(1);
      expect(result.plan.generator).toBe('llm');
      expect(result.plan.generationMeta.generationSource).toBe('llm');
      expect(result.plan.generationMeta.fallbackReason).toBeUndefined();
      expect(result.plan.weeks).toHaveLength(8);
      expect(result.plan.executable).toBe(true);

      const requestBody = server.requests[0]!.body;
      expect(requestBody).not.toContain(S3_NOTE);
      expect(requestBody).not.toContain(S3_MEDICATION);
      expect(requestBody).not.toContain(profile.id);
      expect(requestBody).not.toContain(profile.userId);
      expect(requestBody).not.toContain('1994');
      expect(requestBody).not.toContain('female');
      expect(requestBody).not.toContain('conditions');
      expect(requestBody).not.toContain('medications');

      const body = JSON.parse(requestBody) as {
        model: string;
        messages: Array<{ role: string; content: string }>;
        response_format: { type: string };
      };
      expect(body.model).toBe('mock-model');
      expect(body.response_format).toEqual({ type: 'json_object' });
      const userPayload = JSON.parse(body.messages[1]!.content) as Record<string, unknown>;
      expect(Object.keys(userPayload).sort()).toEqual(
        [
          'allowedExerciseIds',
          'experienceLevel',
          'goal',
          'planWeeks',
          'restrictionLevel',
          'safetyLimits',
          'sessionMinutes',
          'sessionsPerWeek',
        ].sort(),
      );

      const logText = captured.logs.join('\n');
      expect(logText).toContain('LLM 生成完成');
      expect(logText).not.toContain(API_KEY);
      expect(logText).not.toContain(S3_NOTE);
      expect(logText).not.toContain(S3_MEDICATION);
      expect(logText).not.toContain(body.messages[1]!.content);
    } finally {
      captured.restore();
      await server.close();
    }
  });

  it('非 JSON 输出：降级规则基线并记录 llm_invalid_json', async () => {
    const { result, server } = await runGeneration({
      handler: (_body, response) => sendCompletion(response, '这不是 JSON'),
    });
    try {
      expect(result.plan.generator).toBe('rule_baseline');
      expect(result.plan.generationMeta.generationSource).toBe('rule_baseline');
      expect(result.plan.generationMeta.fallbackReason).toBe('llm_invalid_json');
    } finally {
      await server.close();
    }
  });

  it('Schema 不合法：降级规则基线并记录 llm_schema_invalid', async () => {
    const { result, server } = await runGeneration({
      handler: (_body, response) =>
        sendCompletion(response, JSON.stringify({ weeks: [], explanations: [] })),
    });
    try {
      expect(result.plan.generator).toBe('rule_baseline');
      expect(result.plan.generationMeta.fallbackReason).toBe('llm_schema_invalid');
    } finally {
      await server.close();
    }
  });

  it('规则复核不通过：降级规则基线并记录 llm_plan_rejected', async () => {
    const profile = buildSensitiveProfile();
    const content = JSON.parse(buildValidContent(profile)) as {
      weeks: Array<{
        sessions: Array<{
          blocks: Array<{ exercises?: Array<{ intensity: { max: number } }> }>;
        }>;
      }>;
    };
    for (const week of content.weeks) {
      for (const session of week.sessions) {
        for (const block of session.blocks) {
          for (const exercise of block.exercises ?? []) {
            exercise.intensity.max = 10;
          }
        }
      }
    }

    const { result, server } = await runGeneration({
      profile,
      handler: (_body, response) => sendCompletion(response, JSON.stringify(content)),
    });
    try {
      expect(result.plan.generator).toBe('rule_baseline');
      expect(result.plan.generationMeta.fallbackReason).toBe('llm_plan_rejected');
    } finally {
      await server.close();
    }
  });

  it('超时：在预算内降级规则基线并记录 llm_timeout', async () => {
    const startedAt = Date.now();
    const { result, server } = await runGeneration({
      llm: { llmTimeoutMs: 100 },
      handler: (_body, response) => {
        const timer = setTimeout(() => {
          if (!response.writableEnded && !response.destroyed) {
            sendCompletion(response, '{}');
          }
        }, 500);
        timer.unref();
      },
    });
    try {
      expect(Date.now() - startedAt).toBeLessThan(1_000);
      expect(result.plan.generator).toBe('rule_baseline');
      expect(result.plan.generationMeta.fallbackReason).toBe('llm_timeout');
    } finally {
      await server.close();
    }
  });

  it('429：降级规则基线并记录 llm_http_429', async () => {
    const { result, server } = await runGeneration({
      handler: (_body, response) => {
        response.writeHead(429, { 'Content-Type': 'application/json' });
        response.end('{}');
      },
    });
    try {
      expect(result.plan.generator).toBe('rule_baseline');
      expect(result.plan.generationMeta.fallbackReason).toBe('llm_http_429');
    } finally {
      await server.close();
    }
  });

  it('500：降级规则基线并记录 llm_http_5xx', async () => {
    const { result, server } = await runGeneration({
      handler: (_body, response) => {
        response.writeHead(500, { 'Content-Type': 'application/json' });
        response.end('{}');
      },
    });
    try {
      expect(result.plan.generator).toBe('rule_baseline');
      expect(result.plan.generationMeta.fallbackReason).toBe('llm_http_5xx');
    } finally {
      await server.close();
    }
  });

  it('禁用态：不发起任何 HTTP 请求，直接走规则基线', async () => {
    const { result, server } = await runGeneration({
      llm: { llmEnabled: false },
      handler: (_body, response) => sendCompletion(response, '{}'),
    });
    try {
      expect(server.requests).toHaveLength(0);
      expect(result.plan.generator).toBe('rule_baseline');
      expect(result.plan.generationMeta.generationSource).toBe('rule_baseline');
      expect(result.plan.generationMeta.fallbackReason).toBe('llm_disabled');
    } finally {
      await server.close();
    }
  });
});
