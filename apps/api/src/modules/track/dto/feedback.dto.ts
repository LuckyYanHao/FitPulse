import {
  ArrayMaxSize,
  IsArray,
  IsBoolean,
  IsIn,
  IsInt,
  IsISO8601,
  IsOptional,
  IsUUID,
  Matches,
  Max,
  Min,
} from 'class-validator';
import { PAIN_AREAS, SAFETY_LEVELS } from '../domain/track.types';
import type { PainArea, SafetyLevel } from '../domain/track.types';

const CODE_PATTERN = /^[a-z][a-z0-9_]{1,63}$/;

/**
 * 不适上报（POST /training-sessions/{id}/feedback）。
 * - 症状码允许未知值：服务端按 L3 处理（PRD §9.4.3），因此不在 DTO 层拒绝；
 * - `clientLevel` 只参与 max 合并，不作为放行依据；
 * - `symptomDetailLost` 为离线安全停止标记，只允许携带标记字段，禁止 S3 明细。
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
  @ArrayMaxSize(14, { message: 'symptomCodes 最多 14 项' })
  @Matches(CODE_PATTERN, { each: true, message: 'symptomCodes 含非法症状码' })
  symptomCodes?: string[];

  /** 端侧求值等级；服务端只用于取最大值 */
  @IsOptional()
  @IsIn(SAFETY_LEVELS, { message: 'clientLevel 必须是 none/L1/L2/L3 之一' })
  clientLevel?: SafetyLevel;

  @IsOptional()
  @IsInt({ message: 'sessionRpe 必须为整数' })
  @Min(1, { message: 'sessionRpe 必须在 1 到 10 之间' })
  @Max(10, { message: 'sessionRpe 必须在 1 到 10 之间' })
  sessionRpe?: number;

  @IsOptional()
  @IsBoolean({ message: 'continuedAfterWarning 必须是布尔值' })
  continuedAfterWarning?: boolean;

  /** 事件去重键（PRD §16.5） */
  @IsOptional()
  @IsUUID('4', { message: 'eventId 必须是合法 UUID' })
  eventId?: string;

  /** 离线安全停止标记：症状明细已丢失（CK-12） */
  @IsOptional()
  @IsBoolean({ message: 'symptomDetailLost 必须是布尔值' })
  symptomDetailLost?: boolean;

  /** 离线标记原因分类，不含症状明细 */
  @IsOptional()
  @Matches(CODE_PATTERN, { message: 'reasonCategory 必须是受控分类码' })
  reasonCategory?: string;

  /** 端侧补传序号（CK-14） */
  @IsOptional()
  @Matches(CODE_PATTERN, { message: 'clientSeq 必须是受控序号' })
  clientSeq?: string;

  @IsOptional()
  @IsISO8601({ strict: true }, { message: 'occurredAt 必须是 ISO 8601 时间' })
  occurredAt?: string;
}
