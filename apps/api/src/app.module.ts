import { Module } from '@nestjs/common';
import { ConfigModule } from '@nestjs/config';
import configuration from './config/configuration';
import { DatabaseModule } from './database/database.module';
import { AuthModule } from './modules/auth/auth.module';
import { HealthModule } from './modules/health/health.module';
import { PlanModule } from './modules/plan/plan.module';
import { ProfileModule } from './modules/profile/profile.module';
import { TrackModule } from './modules/track/track.module';

@Module({
  imports: [
    ConfigModule.forRoot({
      isGlobal: true,
      cache: true,
      load: [configuration],
      // 就近优先：apps/api/.env.local > apps/api/.env > 仓库根 .env
      envFilePath: ['.env.local', '.env', '../../.env'],
    }),
    DatabaseModule,
    AuthModule,
    HealthModule,
    ProfileModule,
    PlanModule,
    TrackModule,
  ],
})
export class AppModule {}
