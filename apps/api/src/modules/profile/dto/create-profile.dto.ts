import { Type } from 'class-transformer';
import { IsDefined, IsEnum, IsOptional, ValidateNested } from 'class-validator';
import { EXPERIENCE_LEVELS, GOALS } from '../domain/profile.types';
import type { ExperienceLevel, Goal } from '../domain/profile.types';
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
