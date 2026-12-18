import type { INestApplication } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import type { AppConfig } from './config/configuration';

/**
 * 应用级装配：main.ts 与 e2e 测试共用，避免测试环境与运行环境的路由/跨域配置漂移。
 */
export function configureApp(app: INestApplication): void {
  const config = app.get(ConfigService<AppConfig, true>);
  const allowedOrigins = config
    .get('webOrigin', { infer: true })
    .split(',')
    .map((origin) => origin.trim())
    .filter(Boolean);

  app.setGlobalPrefix('api');
  app.enableCors({ origin: allowedOrigins, credentials: true });
}
