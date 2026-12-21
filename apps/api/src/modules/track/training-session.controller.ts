import { Body, Controller, Get, Headers, Param, Post, Query, Res, UseGuards } from '@nestjs/common';
import type { Response } from 'express';
import { CurrentUserId, IdentityGuard } from '../../common/identity/identity.guard';
import { FeedbackDto } from './dto/feedback.dto';
import { FinishSessionDto } from './dto/finish-session.dto';
import { HistoryQueryDto } from './dto/history-query.dto';
import { RecordSetDto } from './dto/record-set.dto';
import { StartSessionDto } from './dto/start-session.dto';
import type { FinishResult, TrainingSessionView } from './domain/track.types';
import type {
  FeedbackResult,
  RecordSetResult,
  SessionHistoryPage,
  StartSessionResult,
} from './training-session.service';
import { TrainingSessionService } from './training-session.service';

/**
 * 训练执行与记录 HTTP 入口（R-TRACK-001）。
 * - 开始：POST /training-sessions（Idempotency-Key 可选，重复键返回同一会话）；
 * - 组记录：POST /training-sessions/{id}/sets（exerciseId+setIndex 幂等）；
 * - 不适上报：POST /training-sessions/{id}/feedback（红旗/疼痛≥7 终止）；
 * - 结束打卡：POST /training-sessions/{id}/finish（Idempotency-Key 必填）；
 * - 查询：GET /training-sessions/current、GET /training-sessions/history、GET /training-sessions/{id}。
 * 训练记录含健康数据，响应统一禁缓存。
 */
@Controller('training-sessions')
@UseGuards(IdentityGuard)
export class TrainingSessionController {
  constructor(private readonly sessions: TrainingSessionService) {}

  @Post()
  async start(
    @CurrentUserId() userId: string,
    @Body() dto: StartSessionDto,
    @Headers('idempotency-key') idempotencyKey: string | undefined,
    @Res({ passthrough: true }) res: Response,
  ): Promise<TrainingSessionView> {
    const result: StartSessionResult = await this.sessions.start(
      userId,
      dto,
      idempotencyKey?.trim() || undefined,
    );
    res.status(result.reused ? 200 : 201);
    res.setHeader('Location', `/api/v1/training-sessions/${result.session.id}`);
    res.setHeader('Cache-Control', 'no-store');
    return result.session;
  }

  @Get('current')
  async getCurrent(
    @CurrentUserId() userId: string,
    @Res({ passthrough: true }) res: Response,
  ): Promise<TrainingSessionView> {
    res.setHeader('Cache-Control', 'no-store');
    return this.sessions.getCurrent(userId);
  }

  @Get('history')
  async history(
    @CurrentUserId() userId: string,
    @Query() query: HistoryQueryDto,
    @Res({ passthrough: true }) res: Response,
  ): Promise<SessionHistoryPage> {
    res.setHeader('Cache-Control', 'no-store');
    return this.sessions.history(userId, query);
  }

  @Get(':id')
  async getById(
    @CurrentUserId() userId: string,
    @Param('id') id: string,
    @Res({ passthrough: true }) res: Response,
  ): Promise<TrainingSessionView> {
    res.setHeader('Cache-Control', 'no-store');
    return this.sessions.getById(userId, id);
  }

  @Post(':id/sets')
  async recordSet(
    @CurrentUserId() userId: string,
    @Param('id') id: string,
    @Body() dto: RecordSetDto,
    @Res({ passthrough: true }) res: Response,
  ): Promise<RecordSetResult> {
    res.setHeader('Cache-Control', 'no-store');
    return this.sessions.recordSet(userId, id, dto);
  }

  @Post(':id/feedback')
  async feedback(
    @CurrentUserId() userId: string,
    @Param('id') id: string,
    @Body() dto: FeedbackDto,
    @Res({ passthrough: true }) res: Response,
  ): Promise<FeedbackResult> {
    res.setHeader('Cache-Control', 'no-store');
    return this.sessions.feedback(userId, id, dto);
  }

  @Post(':id/finish')
  async finish(
    @CurrentUserId() userId: string,
    @Param('id') id: string,
    @Body() dto: FinishSessionDto,
    @Headers('idempotency-key') idempotencyKey: string | undefined,
    @Res({ passthrough: true }) res: Response,
  ): Promise<FinishResult> {
    res.setHeader('Cache-Control', 'no-store');
    return this.sessions.finish(userId, id, dto, idempotencyKey?.trim() || undefined);
  }
}
