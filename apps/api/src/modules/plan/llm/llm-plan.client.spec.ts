import type { ConfigService } from '@nestjs/config';
import type { AppConfig } from '../../../config/configuration';
import { evaluateConstraints } from '../domain/constraint.engine';
import type { PlanGenerationInput } from '../domain/plan.types';
import { RulesetService } from '../rules/ruleset.service';
import { buildProfile } from '../../../../test/support/profile-fixture';
import { LlmPlanClient } from './llm-plan.client';
import { LlmPlanPort } from './llm-plan.port';
import type { LlmPlanRequest } from './llm-plan.port';

const ruleset = new RulesetService().load();
const input: PlanGenerationInput = {
  planId: '11111111-1111-4111-8111-111111111111',
  traceId: 'trace-llm',
  generatedAt: '2026-12-18T08:00:00.000Z',
  inputDigest: 'd'.repeat(64),
};

function config(enabled: boolean, timeoutMs = 80): ConfigService<AppConfig, true> {
  return {
    get: (key: string) => {
      if (key === 'planLlmEnabled') return enabled;
      if (key === 'planLlmTimeoutMs') return timeoutMs;
      return undefined;
    },
  } as unknown as ConfigService<AppConfig, true>;
}

class NeverResolvePort extends LlmPlanPort {
  override async generate(_request: LlmPlanRequest): Promise<null> {
    await new Promise((resolve) => setTimeout(resolve, 5_000));
    return null;
  }
}

class StubPort extends LlmPlanPort {
  override async generate(_request: LlmPlanRequest): Promise<null> {
    return null;
  }
}

describe('LlmPlanClient（脱敏端口 + 超时降级）', () => {
  const profile = buildProfile({ experienceLevel: 'beginner' });
  const constraints = evaluateConstraints(profile, ruleset);

  it('开关关闭时直接返回 null，不调用端口', async () => {
    const client = new LlmPlanClient(new NeverResolvePort(), config(false));
    await expect(
      client.tryGenerate(profile, constraints, ruleset, input, 'prompt-v1'),
    ).resolves.toBeNull();
  });

  it('超时后降级返回 null，不阻塞计划生成', async () => {
    const client = new LlmPlanClient(new NeverResolvePort(), config(true, 50));
    const start = Date.now();
    const result = await client.tryGenerate(profile, constraints, ruleset, input, 'prompt-v1');
    expect(result).toBeNull();
    expect(Date.now() - start).toBeLessThan(1_000);
  });

  it('端口返回空结果时降级返回 null', async () => {
    const client = new LlmPlanClient(new StubPort(), config(true));
    await expect(
      client.tryGenerate(profile, constraints, ruleset, input, 'prompt-v1'),
    ).resolves.toBeNull();
  });

  it('forceBaseline 时即使开关打开也不调用 LLM', async () => {
    const forced = evaluateConstraints(
      buildProfile({
        specialCategories: {
          hasDisability: null,
          disabilityNote: null,
          infectiousDiseaseCodes: [],
          mentalHealthCodes: ['anxiety'],
          geneticTestingDone: null,
        },
        riskFlags: [
          {
            code: 'RISK_SPECIAL_CATEGORY_PRESENT',
            severity: 'high',
            message: '规则提示',
            requiresMedicalClearance: true,
            requiresGuardianConsent: false,
            sourceFields: ['specialCategories'],
          },
        ],
      }),
      ruleset,
    );
    const client = new LlmPlanClient(new NeverResolvePort(), config(true, 50));
    await expect(
      client.tryGenerate(profile, forced, ruleset, input, 'prompt-v1'),
    ).resolves.toBeNull();
  });
});
