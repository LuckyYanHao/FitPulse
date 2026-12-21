import { Controller, Get, Query, Res, UseGuards } from '@nestjs/common';
import type { Response } from 'express';
import { CurrentUserId, IdentityGuard } from '../../common/identity/identity.guard';
import { WeeklyStatsQueryDto } from './dto/weekly-stats-query.dto';
import type { WeeklyStatsResult } from './training-session.service';
import { TrainingSessionService } from './training-session.service';

/** 训练统计（R-TRACK-001）：默认最近 8 个自然周，仅统计当前 active 计划 */
@Controller('training-stats')
@UseGuards(IdentityGuard)
export class TrainingStatsController {
  constructor(private readonly sessions: TrainingSessionService) {}

  @Get('weekly')
  async weekly(
    @CurrentUserId() userId: string,
    @Query() query: WeeklyStatsQueryDto,
    @Res({ passthrough: true }) res: Response,
  ): Promise<WeeklyStatsResult> {
    res.setHeader('Cache-Control', 'no-store');
    return this.sessions.weekly(userId, query.weeks ?? 8);
  }
}
