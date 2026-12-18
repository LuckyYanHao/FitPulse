import { Type } from 'class-transformer';
import { IsDefined, IsEnum, IsIn, IsOptional, ValidateNested } from 'class-validator';
import { EXPERIENCE_LEVELS, GOAL_CYCLE_WEEKS, GOALS } from '../domain/profile.types';
import type { ExperienceLevel, Goal, GoalCycleWeeks } from '../domain/profile.types';
import {
  BodyMetricsDto,
  ConsentDto,
  DemographicsDto,
  HealthDto,
  ScheduleDto,
  SpecialCategoriesDto,
} from './common.dto';

/**
 * 创建画像请求体。
 * 必填：goal / experienceLevel / schedule / consent；
 * 其余区块选填，未填写的字段在响应中以 null 或空结构返回。
 */
export class CreateProfileDto {
  @IsEnum(GOALS, {
    message: 'goal 必须是 fat_loss/muscle_gain/endurance/general_fitness/rehabilitation 之一',
  })
  goal!: Goal;

  @IsEnum(EXPERIENCE_LEVELS, {
    message: 'experienceLevel 必须是 none/beginner/intermediate/advanced 之一',
  })
  experienceLevel!: ExperienceLevel;

  /**
   * PRD F-GOAL-03 目标周期（S2）。
   * PRD 标为必填；为保持既有客户端向后兼容，契约暂按选填受理，未提供则为 null，
   * 由前端/PRD 后续版本收紧（见 docs/tech/R-PROFILE-002-契约补齐说明.md）。
   */
  @IsOptional()
  @IsIn([...GOAL_CYCLE_WEEKS], { message: 'goalCycleWeeks 必须是 4/8/12 之一' })
  goalCycleWeeks?: GoalCycleWeeks | null;

  @IsDefined({ message: 'schedule 必填' })
  @ValidateNested()
  @Type(() => ScheduleDto)
  schedule!: ScheduleDto;

  @IsOptional()
  @ValidateNested()
  @Type(() => BodyMetricsDto)
  body?: BodyMetricsDto;

  @IsOptional()
  @ValidateNested()
  @Type(() => DemographicsDto)
  demographics?: DemographicsDto;

  @IsOptional()
  @ValidateNested()
  @Type(() => HealthDto)
  health?: HealthDto;

  @IsOptional()
  @ValidateNested()
  @Type(() => SpecialCategoriesDto)
  specialCategories?: SpecialCategoriesDto;

  @IsDefined({ message: 'consent 必填' })
  @ValidateNested()
  @Type(() => ConsentDto)
  consent!: ConsentDto;
}
