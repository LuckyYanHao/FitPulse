import { IsBoolean, IsIn, IsInt, IsOptional, IsUUID, Matches, Max, Min } from 'class-validator';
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

  /**
   * N-03：最近一次 L3 事件处于 24–72h 窗口时必填且必须为 `true`；
   * 缺失/false → 400 SAFETY_ACK_REQUIRED；0–24h 传任何值均 409 SESSION_SAFETY_COOLDOWN。
   */
  @IsOptional()
  @IsBoolean({ message: 'safetyStopAcknowledged 必须是布尔值' })
  safetyStopAcknowledged?: boolean;

  /** N-03：可选绑定最近 L3 事件 ID；与当前事件不一致 → 409 SAFETY_EVENT_CHANGED */
  @IsOptional()
  @IsUUID('4', { message: 'acknowledgedSafetyEventId 必须是合法 UUID' })
  acknowledgedSafetyEventId?: string;
}
