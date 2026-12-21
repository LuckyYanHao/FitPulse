import { Type } from 'class-transformer';
import { IsInt, IsOptional, Max, Min } from 'class-validator';

/** 周统计（GET /training-stats/weekly?weeks=8），默认最近 8 个自然周 */
export class WeeklyStatsQueryDto {
  @IsOptional()
  @Type(() => Number)
  @IsInt({ message: 'weeks 必须为整数' })
  @Min(1, { message: 'weeks 必须在 1 到 12 之间' })
  @Max(12, { message: 'weeks 必须在 1 到 12 之间' })
  weeks?: number;
}
