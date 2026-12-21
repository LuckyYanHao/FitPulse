import { IsIn, IsInt, IsOptional, IsUUID, Matches, Max, Min } from 'class-validator';
import { CLIENTS } from '../domain/track.types';
import type { TrackClient } from '../domain/track.types';

const LOCAL_DATE_PATTERN = /^\d{4}-\d{2}-\d{2}$/;

export class StartSessionDto {
  @IsUUID('4', { message: 'planId 必须是合法 UUID' })
  planId!: string;

  @IsInt({ message: 'weekIndex 必须为整数' })
  @Min(1, { message: 'weekIndex 必须在 1 到 12 之间' })
  @Max(12, { message: 'weekIndex 必须在 1 到 12 之间' })
  weekIndex!: number;

  @IsInt({ message: 'dayOfWeek 必须为整数' })
  @Min(1, { message: 'dayOfWeek 必须在 1 到 7 之间' })
  @Max(7, { message: 'dayOfWeek 必须在 1 到 7 之间' })
  dayOfWeek!: number;

  @IsOptional()
  @IsIn(CLIENTS, { message: 'client 必须是 web/mini/unknown 之一' })
  client?: TrackClient;

  /** 端侧本地日期（Asia/Shanghai），仅用于展示与偏差校验 */
  @IsOptional()
  @Matches(LOCAL_DATE_PATTERN, { message: 'localDate 必须形如 2026-12-21' })
  localDate?: string;
}
