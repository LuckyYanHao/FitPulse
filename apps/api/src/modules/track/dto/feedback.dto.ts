import {
  ArrayMaxSize,
  IsArray,
  IsBoolean,
  IsIn,
  IsInt,
  IsISO8601,
  IsOptional,
  Max,
  Min,
} from 'class-validator';
import { PAIN_AREAS, SYMPTOM_CODES } from '../domain/track.types';
import type { PainArea, SymptomCode } from '../domain/track.types';

/**
 * 不适上报（POST /training-sessions/{id}/feedback）。
 * 疼痛/症状为 S3 数据：仅落加密列，不写日志明文。
 */
export class FeedbackDto {
  @IsOptional()
  @IsIn(['pain', 'symptom'], { message: 'type 必须是 pain/symptom 之一' })
  type?: 'pain' | 'symptom';

  @IsOptional()
  @IsInt({ message: 'painScore 必须为整数' })
  @Min(0, { message: 'painScore 必须在 0 到 10 之间' })
  @Max(10, { message: 'painScore 必须在 0 到 10 之间' })
  painScore?: number;

  @IsOptional()
  @IsIn(PAIN_AREAS, { message: 'painArea 不在受控部位枚举内' })
  painArea?: PainArea;

  @IsOptional()
  @IsArray({ message: 'symptomCodes 必须是数组' })
  @ArrayMaxSize(7, { message: 'symptomCodes 最多 7 项' })
  @IsIn(SYMPTOM_CODES, { each: true, message: 'symptomCodes 含非法症状码' })
  symptomCodes?: SymptomCode[];

  @IsOptional()
  @IsInt({ message: 'sessionRpe 必须为整数' })
  @Min(1, { message: 'sessionRpe 必须在 1 到 10 之间' })
  @Max(10, { message: 'sessionRpe 必须在 1 到 10 之间' })
  sessionRpe?: number;

  @IsOptional()
  @IsBoolean({ message: 'continuedAfterWarning 必须是布尔值' })
  continuedAfterWarning?: boolean;

  @IsOptional()
  @IsISO8601({ strict: true }, { message: 'occurredAt 必须是 ISO 8601 时间' })
  occurredAt?: string;
}
