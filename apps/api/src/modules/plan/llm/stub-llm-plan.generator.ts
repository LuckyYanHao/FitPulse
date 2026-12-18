import { Injectable, Logger } from '@nestjs/common';
import { LlmPlanPort } from './llm-plan.port';
import type { LlmPlanRequest } from './llm-plan.port';
import type { GeneratedPlan } from '../domain/plan.types';

/**
 * MVP 占位实现：不调用外部 LLM，始终返回 null，由调用方降级规则基线。
 * 接入真实模型时替换本 provider 即可，PlanService 的校验/降级逻辑不变。
 */
@Injectable()
export class StubLlmPlanGenerator extends LlmPlanPort {
  private readonly logger = new Logger(StubLlmPlanGenerator.name);

  override async generate(request: LlmPlanRequest): Promise<GeneratedPlan | null> {
    this.logger.log(
      `LLM 端口未接入，按规则基线生成 traceId=${request.traceId} ruleset=${request.rulesetVersion}`,
    );
    return null;
  }
}
