/**
 * 应用配置：集中读取环境变量并在启动期完成校验（fail fast）。
 * 约定：必需项缺失直接抛错，避免服务带病启动；日志与错误信息中不得出现连接串明文。
 */
export interface AppConfig {
  nodeEnv: string;
  port: number;
  appVersion: string;
  webOrigin: string;
  databaseUrl: string;
  redisUrl: string;
  dependencyTimeoutMs: number;
}

const DEFAULTS = {
  port: 3000,
  appVersion: '0.1.0',
  webOrigin: 'http://localhost:5173',
  dependencyTimeoutMs: 1500,
} as const;

export default (): AppConfig => ({
  nodeEnv: process.env.NODE_ENV?.trim() || 'development',
  port: readInt('API_PORT', DEFAULTS.port, { min: 1, max: 65535 }),
  appVersion: process.env.APP_VERSION?.trim() || DEFAULTS.appVersion,
  webOrigin: process.env.WEB_ORIGIN?.trim() || DEFAULTS.webOrigin,
  databaseUrl: readRequired('DATABASE_URL'),
  redisUrl: readRequired('REDIS_URL'),
  dependencyTimeoutMs: readInt('DEPENDENCY_TIMEOUT_MS', DEFAULTS.dependencyTimeoutMs, {
    min: 100,
    max: 30_000,
  }),
});

function readRequired(key: string): string {
  const value = process.env[key]?.trim();
  if (!value) {
    throw new Error(`[config] 缺少必需环境变量 ${key}，请参考仓库根目录 .env.example 配置`);
  }
  return value;
}

function readInt(key: string, fallback: number, range: { min: number; max: number }): number {
  const raw = process.env[key]?.trim();
  if (!raw) {
    return fallback;
  }
  const value = Number(raw);
  if (!Number.isInteger(value) || value < range.min || value > range.max) {
    throw new Error(`[config] ${key} 必须是 ${range.min}-${range.max} 之间的整数，当前值: ${raw}`);
  }
  return value;
}
