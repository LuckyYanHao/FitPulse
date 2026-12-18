/**
 * 预览专用 API 启动器（未纳入 git，仅本地运行）。
 * 使用仓库 e2e 的 InMemoryProfileRepository，跑真实 Controller / Service / DTO 校验 / 加密 / 风险规则，
 * 不依赖 PostgreSQL 与 Redis，便于在沙箱内快速预览健康画像链路。
 */
import 'reflect-metadata';
import { Logger } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import { AppModule } from './src/app.module';
import { configureApp } from './src/app.setup';
import { ProfileRepository } from './src/modules/profile/profile.repository';
import { InMemoryProfileRepository } from './test/support/in-memory-profile.repository';

process.env.NODE_ENV = 'development';
process.env.API_PORT = process.env.API_PORT ?? '3000';
process.env.DATABASE_URL =
  process.env.DATABASE_URL ?? 'postgresql://preview:preview@127.0.0.1:55432/fitpulse_preview';
process.env.REDIS_URL = process.env.REDIS_URL ?? 'redis://127.0.0.1:56379';
process.env.PROFILE_ENCRYPTION_KEY =
  process.env.PROFILE_ENCRYPTION_KEY ?? 'Zml0cHVsc2UtdGVzdC1rZXktMzJieXRlcy1vbmx5ISE=';
process.env.PROFILE_ENCRYPTION_KEY_VERSION = process.env.PROFILE_ENCRYPTION_KEY_VERSION ?? '1';
process.env.AUTH_MODE = 'header';
process.env.DEPENDENCY_TIMEOUT_MS = process.env.DEPENDENCY_TIMEOUT_MS ?? '300';
process.env.WEB_ORIGIN =
  process.env.WEB_ORIGIN ??
  'http://localhost:5173,http://127.0.0.1:5173,http://10.78.78.238:5173';

async function bootstrap(): Promise<void> {
  const repository = new InMemoryProfileRepository();
  const moduleRef = await Test.createTestingModule({ imports: [AppModule] })
    .overrideProvider(ProfileRepository)
    .useValue(repository)
    .compile();

  const app = moduleRef.createNestApplication();
  configureApp(app);
  app.enableShutdownHooks();

  const port = Number(process.env.API_PORT);
  await app.listen(port, '0.0.0.0');
  Logger.log(
    `PREVIEW_API_READY http://0.0.0.0:${port}/api/v1/health （画像仓储：内存模式，进程重启后数据重置）`,
    'PreviewBootstrap',
  );
}

bootstrap().catch((error: unknown) => {
  Logger.error('预览 API 启动失败', error instanceof Error ? error.stack : String(error));
  process.exitCode = 1;
});
