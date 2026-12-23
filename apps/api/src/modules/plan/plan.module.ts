import { Logger, Module } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import type { AppConfig } from '../../config/configuration';
import { ProfileModule } from '../profile/profile.module';
import { LlmPlanClient } from './llm/llm-plan.client';
import { LlmPlanPort } from './llm/llm-plan.port';
import { OpenAiCompatibleLlmPlanGenerator } from './llm/openai-compatible-llm.generator';
import { StubLlmPlanGenerator } from './llm/stub-llm-plan.generator';
import { PgPlanRepository } from './persistence/pg-plan.repository';
import { PlanController } from './plan.controller';
import { PlanRepository } from './plan.repository';
import { PlanService } from './plan.service';
import { RulesetService } from './rules/ruleset.service';

@Module({
  imports: [ProfileModule],
  controllers: [PlanController],
  providers: [
    PlanService,
    RulesetService,
    LlmPlanClient,
    {
      provide: LlmPlanPort,
      inject: [ConfigService],
      useFactory: (config: ConfigService<AppConfig, true>): LlmPlanPort => {
        const enabled = config.get('llmEnabled', { infer: true });
        const baseUrl = config.get('llmBaseUrl', { infer: true });
        const apiKey = config.get('llmApiKey', { infer: true });
        const model = config.get('llmModel', { infer: true });
        if (enabled && baseUrl && apiKey && model) {
          Logger.log(`LLM 适配层已启用 model=${model}`, 'PlanModule');
          return new OpenAiCompatibleLlmPlanGenerator(config);
        }
        if (enabled) {
          Logger.warn(
            'LLM_ENABLED=true 但 LLM_BASE_URL / LLM_API_KEY / LLM_MODEL 不完整，已回退规则基线',
            'PlanModule',
          );
        }
        return new StubLlmPlanGenerator();
      },
    },
    { provide: PlanRepository, useClass: PgPlanRepository },
  ],
  exports: [PlanService, RulesetService],
})
export class PlanModule {}
