import {
  IsIn,
  IsInt,
  IsISO8601,
  IsNumber,
  IsOptional,
  IsString,
  Matches,
  Max,
  Min,
} from 'class-validator';
import { SET_STATUSES, SKIP_REASONS } from '../domain/track.types';
import type { SetStatus, SkipReason } from '../domain/track.types';

const CODE_PATTERN = /^[a-z][a-z0-9_]{1,63}$/;

/**
 * 组记录（POST /training-sessions/{id}/sets）。
 * `exerciseIndex` 为计划主训练区块内 0 基下标，`setIndex` 为 1 基组序号；
 * `(sessionId, exerciseId, setIndex)` 唯一，重复提交覆盖。
 */
export class RecordSetDto {
  @IsInt({ message: 'exerciseIndex 必须为整数' })
  @Min(0, { message: 'exerciseIndex 必须 ≥ 0' })
  exerciseIndex!: number;

  @IsInt({ message: 'setIndex 必须为整数' })
  @Min(1, { message: 'setIndex 必须 ≥ 1' })
  setIndex!: number;

  @IsIn(SET_STATUSES, { message: 'status 必须是 completed/skipped 之一' })
  status!: SetStatus;

  @IsOptional()
  @IsInt({ message: 'actualReps 必须为整数' })
  @Min(0, { message: 'actualReps 必须在 0 到 1000 之间' })
  @Max(1000, { message: 'actualReps 必须在 0 到 1000 之间' })
  actualReps?: number;

  @IsOptional()
  @IsNumber({ maxDecimalPlaces: 2 }, { message: 'actualLoadKg 最多保留 2 位小数' })
  @Min(0, { message: 'actualLoadKg 必须在 0 到 500 之间' })
  @Max(500, { message: 'actualLoadKg 必须在 0 到 500 之间' })
  actualLoadKg?: number;

  @IsOptional()
  @IsInt({ message: 'actualDurationSec 必须为整数' })
  @Min(0, { message: 'actualDurationSec 必须在 0 到 7200 之间' })
  @Max(7200, { message: 'actualDurationSec 必须在 0 到 7200 之间' })
  actualDurationSec?: number;

  @IsOptional()
  @IsInt({ message: 'rpe 必须为整数' })
  @Min(1, { message: 'rpe 必须在 1 到 10 之间' })
  @Max(10, { message: 'rpe 必须在 1 到 10 之间' })
  rpe?: number;

  /** 实际执行动作（替换时填写）；仅允许计划 alternatives 或服务端白名单 */
  @IsOptional()
  @IsString({ message: 'performedExerciseId 必须是字符串' })
  @Matches(CODE_PATTERN, { message: 'performedExerciseId 必须是受控动作代码' })
  performedExerciseId?: string;

  @IsOptional()
  @IsIn(SKIP_REASONS, {
    message: 'skipReason 必须是 too_hard/equipment_unavailable/pain/no_time/other 之一',
  })
  skipReason?: SkipReason;

  @IsOptional()
  @IsISO8601({ strict: true }, { message: 'recordedAt 必须是 ISO 8601 时间' })
  recordedAt?: string;

  /** 端侧补传序号（CK-14） */
  @IsOptional()
  @Matches(CODE_PATTERN, { message: 'clientSeq 必须是受控序号' })
  clientSeq?: string;

  /**
   * 以下字段仅用于识别端侧越权上传（CK-08 / RP-10）：
   * 强度、组数、安全等级必须由服务端按计划/画像计算，出现即整条拒绝。
   */
  @IsOptional()
  intensity?: unknown;

  @IsOptional()
  sets?: unknown;

  @IsOptional()
  safetyLevel?: unknown;
}
