import type { INestApplication } from '@nestjs/common';
import { ValidationPipe } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import type { AppConfig } from './config/configuration';
import { ApiExceptionFilter } from './common/errors/api-exception.filter';
import { requestIdMiddleware } from './common/middleware/request-id.middleware';
import { validationExceptionFactory } from './common/validation/validation-exception.factory';

/**
 * 应用级装配：main.ts 与 e2e 测试共用，避免测试环境与运行环境的路由/跨域配置漂移。
 * - 统一版本前缀 `/api/v1`（ADR-001 D3）；
 * - 请求 ID 贯穿日志、审计与错误体；
 * - DTO 校验与统一错误体（ADR-001 D8）。
 */
export function configureApp(app: INestApplication): void {
  const config = app.get(ConfigService<AppConfig, true>);
  const allowedOrigins = config
    .get('webOrigin', { infer: true })
    .split(',')
    .map((origin) => origin.trim())
    .filter(Boolean);

  app.setGlobalPrefix('api/v1');
  app.enableCors({ origin: allowedOrigins, credentials: true });

  app.use(requestIdMiddleware);
  app.useGlobalPipes(
    new ValidationPipe({
      whitelist: true,
      forbidNonWhitelisted: true,
      transform: true,
      transformOptions: { enableImplicitConversion: false },
      exceptionFactory: validationExceptionFactory,
    }),
  );
  app.useGlobalFilters(new ApiExceptionFilter());
}
