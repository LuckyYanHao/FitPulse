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
   * PRD F-GOAL-03 目标周期（S2）。v1.2 起按产品口径（D-02 / TBD-14）收敛为**必填**；
   * 存量画像可能为 null，仅通过 PATCH 补填。
   */
  @IsDefined({ message: 'goalCycleWeeks 必填' })
  @IsIn([...GOAL_CYCLE_WEEKS], { message: 'goalCycleWeeks 必须是 4/8/12 之一' })
  goalCycleWeeks!: GoalCycleWeeks;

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
