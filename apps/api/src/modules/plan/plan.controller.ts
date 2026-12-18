import { Body, Controller, Get, Headers, Param, Post, Req, Res, UseGuards } from '@nestjs/common';
import type { Response } from 'express';
import type { RequestWithId } from '../../common/http/request-context';
import { CurrentUserId, IdentityGuard } from '../../common/identity/identity.guard';
import { GeneratePlanDto } from './dto/generate-plan.dto';
import type { GeneratedPlan } from './domain/plan.types';
import { PlanService } from './plan.service';

/**
 * 训练计划 HTTP 入口（R-PLAN-001）。
 * - 生成：POST /api/v1/plans，幂等键走 `Idempotency-Key` 头；
 * - 当前计划：GET /api/v1/plans/current；
 * - 计划详情：GET /api/v1/plans/{id}（owner 校验，未命中统一 404）。
 * 响应禁止缓存，避免跨端/代理缓存健康相关计划。
 */
@Controller('plans')
@UseGuards(IdentityGuard)
export class PlanController {
  constructor(private readonly plans: PlanService) {}

  @Post()
  async create(
    @CurrentUserId() userId: string,
    @Body() dto: GeneratePlanDto,
    @Headers('idempotency-key') idempotencyKey: string | undefined,
    @Req() request: RequestWithId,
    @Res({ passthrough: true }) res: Response,
  ): Promise<GeneratedPlan> {
    const result = await this.plans.generate(
      userId,
      dto,
      idempotencyKey?.trim() || null,
      request.requestId ?? null,
    );
    res.status(result.reused ? 200 : 201);
    res.setHeader('Location', `/api/v1/plans/${result.plan.id}`);
    res.setHeader('Cache-Control', 'no-store');
    return result.plan;
  }

  @Get('current')
  async getCurrent(
    @CurrentUserId() userId: string,
    @Res({ passthrough: true }) res: Response,
  ): Promise<GeneratedPlan> {
    const plan = await this.plans.getCurrent(userId);
    res.setHeader('Cache-Control', 'no-store');
    return plan;
  }

  @Get(':planId')
  async getById(
    @CurrentUserId() userId: string,
    @Param('planId') planId: string,
    @Res({ passthrough: true }) res: Response,
  ): Promise<GeneratedPlan> {
    const plan = await this.plans.getById(userId, planId);
    res.setHeader('Cache-Control', 'no-store');
    return plan;
  }
}
