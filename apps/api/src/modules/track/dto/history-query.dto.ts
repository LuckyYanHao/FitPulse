import { Type } from 'class-transformer';
import { IsIn, IsInt, IsISO8601, IsOptional, Matches, Max, MaxLength, Min } from 'class-validator';
import { HISTORY_STATUSES } from '../domain/track.types';
import type { HistoryStatus } from '../domain/track.types';

const CURSOR_PATTERN = /^[A-Za-z0-9_-]{1,512}$/;

/**
 * 训练历史查询（GET /training-sessions/history）。
 * - 游标分页（keyset），默认 20 条/页，最大 100；
 * - `from` 含、`to` 不含（左闭右开），均为 ISO 8601；
 * - `status` 仅允许已结束状态，进行中会话走 `/current`。
 */
export class HistoryQueryDto {
  @IsOptional()
  @Type(() => Number)
  @IsInt({ message: 'limit 必须为整数' })
  @Min(1, { message: 'limit 必须在 1 到 100 之间' })
  @Max(100, { message: 'limit 必须在 1 到 100 之间' })
  limit?: number;

  @IsOptional()
  @IsIn(HISTORY_STATUSES, {
    message: 'status 必须是 completed/aborted/skipped/auto_closed 之一',
  })
  status?: HistoryStatus;

  @IsOptional()
  @IsISO8601(
    { strict: true, strictSeparator: true },
    { message: 'from 必须是 ISO 8601 时间，如 2026-01-01T00:00:00.000Z' },
  )
  from?: string;

  @IsOptional()
  @IsISO8601(
    { strict: true, strictSeparator: true },
    { message: 'to 必须是 ISO 8601 时间，如 2026-02-01T00:00:00.000Z' },
  )
  to?: string;

  @IsOptional()
  @Matches(CURSOR_PATTERN, { message: 'cursor 格式非法' })
  @MaxLength(512, { message: 'cursor 过长' })
  cursor?: string;
}
