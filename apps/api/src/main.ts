import 'reflect-metadata';
import { isIP } from 'node:net';
import { Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { NestFactory } from '@nestjs/core';
import { AppModule } from './app.module';
import { configureApp } from './app.setup';
import type { AppConfig } from './config/configuration';

async function bootstrap(): Promise<void> {
  const app = await NestFactory.create(AppModule);
  configureApp(app);
  app.enableShutdownHooks();

  const config = app.get(ConfigService<AppConfig, true>);
  const port = config.get('port', { infer: true });
  // 监听地址由 API_HOST 控制：容器默认 0.0.0.0；生产直连主机应设为 127.0.0.1，
  // 由反向代理对外提供服务，避免 API 直接暴露公网。禁止在代码中硬编码。
  const host = config.get('apiHost', { infer: true });
  await app.listen(port, host);

  Logger.log(
    `API 已启动: http://${formatUrlHost(host)}:${port}/api/v1/health（监听 ${host}:${port}，由 API_HOST 控制）`,
    'Bootstrap',
  );
}

/** IPv6 地址在 URL 中需要方括号；0.0.0.0/:: 监听所有网卡，日志用 localhost 便于本地访问 */
function formatUrlHost(host: string): string {
  if (host === '0.0.0.0' || host === '::') {
    return 'localhost';
  }
  return isIP(host) === 6 ? `[${host}]` : host;
}

bootstrap().catch((error: unknown) => {
  const detail = error instanceof Error ? error.stack : String(error);
  Logger.error('API 启动失败', detail, 'Bootstrap');
  process.exitCode = 1;
});
