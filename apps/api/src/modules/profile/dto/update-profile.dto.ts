import { Type } from 'class-transformer';
import { IsEnum, IsIn, IsInt, IsOptional, Min, ValidateNested } from 'class-validator';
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
 * 局部更新请求体（乐观锁）。
 *
 * 合并语义（与 OpenAPI 一致）：
 * - 顶层 S1 字段出现即覆盖，`null` 视为非法（不允许清空 goal / experienceLevel）；
 * - 区块对象按键合并，键值为 `null` 时清空该键；
 * - 数组整体替换，`null` 或 `[]` 表达清空；
 * - `body` / `demographics` / `health` / `specialCategories` 传 `null` 表示整块清空；
 * - `schedule` / `consent` 不可清空（传 `null` 由服务层拒绝）。
 */
export class UpdateProfileDto {
  @IsInt({ message: 'version 必须为整数' })
  @Min(1, { message: 'version 必须大于等于 1' })
  version!: number;

  @IsOptional()
  @IsEnum(GOALS, {
    message: 'goal 必须是 fat_loss/muscle_gain/endurance/general_fitness/rehabilitation 之一',
  })
  goal?: Goal | null;

  @IsOptional()
  @IsEnum(EXPERIENCE_LEVELS, {
    message: 'experienceLevel 必须是 none/beginner/intermediate/advanced 之一',
  })
  experienceLevel?: ExperienceLevel | null;

  /** PRD F-GOAL-03 目标周期；允许补填，但**不允许清空为 null**（v1.2 / TBD-14） */
  @IsOptional()
  @IsIn([...GOAL_CYCLE_WEEKS], { message: 'goalCycleWeeks 必须是 4/8/12 之一' })
  goalCycleWeeks?: GoalCycleWeeks | null;

  @IsOptional()
  @ValidateNested()
  @Type(() => ScheduleDto)
  schedule?: ScheduleDto | null;

  @IsOptional()
  @ValidateNested()
  @Type(() => BodyMetricsDto)
  body?: BodyMetricsDto | null;

  @IsOptional()
  @ValidateNested()
  @Type(() => DemographicsDto)
  demographics?: DemographicsDto | null;

  @IsOptional()
  @ValidateNested()
  @Type(() => HealthDto)
  health?: HealthDto | null;

  @IsOptional()
  @ValidateNested()
  @Type(() => SpecialCategoriesDto)
  specialCategories?: SpecialCategoriesDto | null;

  @IsOptional()
  @ValidateNested()
  @Type(() => ConsentDto)
  consent?: ConsentDto | null;
}
