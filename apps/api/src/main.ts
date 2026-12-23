import 'reflect-metadata';
import { Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { NestFactory } from '@nestjs/core';
import { AppModule } from './app.module';
import { configureApp } from './app.setup';
import { formatListenEndpoint, resolveListenEndpoint } from './common/http/listen-address';
import type { AppConfig } from './config/configuration';

async function bootstrap(): Promise<void> {
  const app = await NestFactory.create(AppModule);
  configureApp(app);
  app.enableShutdownHooks();

  const config = app.get(ConfigService<AppConfig, true>);
  const port = config.get('port', { infer: true });
  const host = config.get('host', { infer: true });
  await app.listen(port, host);

  // 以 server.address() 为准：端口为 0 或被容器改写时仍打印真实绑定地址
  const endpoint = resolveListenEndpoint(app.getHttpServer().address(), { host, port });
  Logger.log(
    `API 已启动: 监听 ${formatListenEndpoint(endpoint)}（健康检查 http://localhost:${endpoint.port}/api/v1/health）`,
    'Bootstrap',
  );
}

bootstrap().catch((error: unknown) => {
  const detail = error instanceof Error ? error.stack : String(error);
  Logger.error('API 启动失败', detail, 'Bootstrap');
  process.exitCode = 1;
});
