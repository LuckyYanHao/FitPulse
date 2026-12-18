import { IsInt, Min } from 'class-validator';

/**
 * 计划生成请求。
 * 仅接受画像版本；健康/风险字段一律由服务端读取，客户端传入会被白名单拒绝（FC-25）。
 */
export class GeneratePlanDto {
  @IsInt({ message: 'profileVersion 必须为整数' })
  @Min(1, { message: 'profileVersion 必须 ≥ 1' })
  profileVersion!: number;
}
