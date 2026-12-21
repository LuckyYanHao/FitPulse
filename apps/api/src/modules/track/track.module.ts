import { Module } from '@nestjs/common';
import { PlanModule } from '../plan/plan.module';
import { ProfileModule } from '../profile/profile.module';
import { PgTrainingSessionRepository } from './persistence/pg-training-session.repository';
import { TrainingSessionRepository } from './training-session.repository';
import { TrainingSessionController } from './training-session.controller';
import { TrainingSessionService } from './training-session.service';
import { TrainingStatsController } from './training-stats.controller';

/** 训练执行与记录模块（R-TRACK-001） */
@Module({
  imports: [PlanModule, ProfileModule],
  controllers: [TrainingSessionController, TrainingStatsController],
  providers: [
    TrainingSessionService,
    { provide: TrainingSessionRepository, useClass: PgTrainingSessionRepository },
  ],
  exports: [TrainingSessionService],
})
export class TrackModule {}
