import {
  ArrayMaxSize,
  IsArray,
  IsIn,
  IsInt,
  IsOptional,
  Max,
  Min,
} from 'class-validator';
import { CLIENTS, PAIN_AREAS, SYMPTOM_CODES } from '../domain/track.types';
import type { PainArea, SymptomCode, TrackClient } from '../domain/track.types';

/** 结束打卡（POST /training-sessions/{id}/finish），Idempotency-Key 必填 */
export class FinishSessionDto {
  @IsInt({ message: 'sessionRpe 必填且必须为整数' })
  @Min(1, { message: 'sessionRpe 必须在 1 到 10 之间' })
  @Max(10, { message: 'sessionRpe 必须在 1 到 10 之间' })
  sessionRpe!: number;

  @IsInt({ message: 'painScore 必填且必须为整数' })
  @Min(0, { message: 'painScore 必须在 0 到 10 之间' })
  @Max(10, { message: 'painScore 必须在 0 到 10 之间' })
  painScore!: number;

  @IsOptional()
  @IsIn(PAIN_AREAS, { message: 'painArea 不在受控部位枚举内' })
  painArea?: PainArea;

  @IsOptional()
  @IsArray({ message: 'symptomCodes 必须是数组' })
  @ArrayMaxSize(7, { message: 'symptomCodes 最多 7 项' })
  @IsIn(SYMPTOM_CODES, { each: true, message: 'symptomCodes 含非法症状码' })
  symptomCodes?: SymptomCode[];

  @IsOptional()
  @IsIn(CLIENTS, { message: 'client 必须是 web/mini/unknown 之一' })
  client?: TrackClient;

  @IsInt({ message: 'version 必填且必须为整数' })
  @Min(1, { message: 'version 必须 ≥ 1' })
  version!: number;
}
