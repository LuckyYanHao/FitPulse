import { Buffer } from 'node:buffer';

/**
 * 应用配置：集中读取环境变量并在启动期完成校验（fail fast）。
 * 约定：必需项缺失直接抛错，避免服务带病启动；日志与错误信息中不得出现连接串明文与密钥。
 */
export type AuthMode = 'header' | 'jwt';

export interface AppConfig {
  nodeEnv: string;
  port: number;
  appVersion: string;
  webOrigin: string;
  databaseUrl: string;
  redisUrl: string;
  dependencyTimeoutMs: number;
  authMode: AuthMode;
  profileEncryptionKey: string;
  profileEncryptionKeyPrevious: string | null;
  profileEncryptionKeyVersion: number;
}

const DEFAULTS = {
  port: 3000,
  appVersion: '0.1.0',
  webOrigin: 'http://localhost:5173',
  dependencyTimeoutMs: 1500,
  profileEncryptionKeyVersion: 1,
} as const;

export default (): AppConfig => {
  const nodeEnv = process.env.NODE_ENV?.trim() || 'development';

  return {
    nodeEnv,
    port: readInt('API_PORT', DEFAULTS.port, { min: 1, max: 65535 }),
    appVersion: process.env.APP_VERSION?.trim() || DEFAULTS.appVersion,
    webOrigin: process.env.WEB_ORIGIN?.trim() || DEFAULTS.webOrigin,
    databaseUrl: readRequired('DATABASE_URL'),
    redisUrl: readRequired('REDIS_URL'),
    dependencyTimeoutMs: readInt('DEPENDENCY_TIMEOUT_MS', DEFAULTS.dependencyTimeoutMs, {
      min: 100,
      max: 30_000,
    }),
    // 生产环境默认 jwt（尚未实现，即默认拒绝请求），避免把开发态身份头带上生产
    authMode: readAuthMode(nodeEnv),
    profileEncryptionKey: readEncryptionKey('PROFILE_ENCRYPTION_KEY'),
    profileEncryptionKeyPrevious: readOptionalEncryptionKey('PROFILE_ENCRYPTION_KEY_PREVIOUS'),
    profileEncryptionKeyVersion: readInt(
      'PROFILE_ENCRYPTION_KEY_VERSION',
      DEFAULTS.profileEncryptionKeyVersion,
      { min: 1, max: 999 },
    ),
  };
};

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

function readAuthMode(nodeEnv: string): AuthMode {
  const raw = process.env.AUTH_MODE?.trim().toLowerCase();
  const fallback: AuthMode = nodeEnv === 'production' ? 'jwt' : 'header';
  if (!raw) {
    return fallback;
  }
  if (raw !== 'header' && raw !== 'jwt') {
    throw new Error('[config] AUTH_MODE 仅支持 header 或 jwt');
  }
  return raw;
}

/** S3/S4 字段加密密钥：base64 编码的 32 字节，缺失或长度非法一律拒绝启动 */
function readEncryptionKey(key: string): string {
  const raw = readRequired(key);
  return assertKeyLength(key, raw);
}

function readOptionalEncryptionKey(key: string): string | null {
  const raw = process.env[key]?.trim();
  if (!raw) {
    return null;
  }
  return assertKeyLength(key, raw);
}

function assertKeyLength(key: string, raw: string): string {
  const decoded = Buffer.from(raw, 'base64');
  if (decoded.length !== 32) {
    // 注意：错误信息只报长度，不回显密钥内容
    throw new Error(
      `[config] ${key} 必须是 base64 编码的 32 字节密钥（当前解码长度 ${decoded.length}）`,
    );
  }
  return raw;
}
