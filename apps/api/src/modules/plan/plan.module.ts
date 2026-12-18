import { Module } from '@nestjs/common';
import { ProfileModule } from '../profile/profile.module';
import { LlmPlanClient } from './llm/llm-plan.client';
import { LlmPlanPort } from './llm/llm-plan.port';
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
    { provide: LlmPlanPort, useClass: StubLlmPlanGenerator },
    { provide: PlanRepository, useClass: PgPlanRepository },
  ],
  exports: [PlanService, RulesetService],
})
export class PlanModule {}
