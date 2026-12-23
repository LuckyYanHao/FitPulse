import { Buffer } from 'node:buffer';
import { isIP } from 'node:net';

/**
 * 应用配置：集中读取环境变量并在启动期完成校验（fail fast）。
 * 约定：必需项缺失直接抛错，避免服务带病启动；日志与错误信息中不得出现连接串明文与密钥。
 */
export type AuthMode = 'header' | 'jwt';

export interface AppConfig {
  nodeEnv: string;
  port: number;
  /** 监听地址；默认 0.0.0.0，生产建议 127.0.0.1（仅由本机反向代理回源） */
  host: string;
  /**
   * Express `trust proxy` 取值：决定 `req.ip` 是否采信 X-Forwarded-For。
   * 默认 'loopback'（nginx 单跳回源 127.0.0.1），关闭后 IP 配额会退化为全局共享。
   */
  trustProxy: string | number | boolean;
  appVersion: string;
  webOrigin: string;
  databaseUrl: string;
  redisUrl: string;
  dependencyTimeoutMs: number;
  authMode: AuthMode;
  /** HS256 签名密钥；缺失或过短拒绝启动，禁止硬编码兜底 */
  authJwtSecret: string;
  /** access token 有效期（秒），默认 15 分钟 */
  authAccessTokenTtlSec: number;
  /** refresh token 有效期（秒），默认 7 天 */
  authRefreshTokenTtlSec: number;
  profileEncryptionKey: string;
  profileEncryptionKeyPrevious: string | null;
  profileEncryptionKeyVersion: number;
  /** 安全规则集文件路径；缺失时按仓库默认位置查找 */
  rulesetPath: string | null;
  /** 规则集文件期望的 SHA-256；缺失时使用代码内 pin（OI-06） */
  rulesetExpectedSha256: string | null;
  /** OpenAI 兼容 LLM 适配层开关；默认关闭，仅走规则基线 */
  llmEnabled: boolean;
  /** OpenAI 兼容端点基址（如 https://api.openai.com/v1），启用时必填 */
  llmBaseUrl: string | null;
  /** API Key；启用时必填，日志与错误信息中永不回显 */
  llmApiKey: string | null;
  /** 模型名；默认 gpt-4o-mini，按服务商实际模型覆盖 */
  llmModel: string;
  /** 单次调用预算（毫秒），默认 4000，超时即降级规则基线 */
  llmTimeoutMs: number;
  /** 单次响应最大 token 数，默认 2048 */
  llmMaxTokens: number;
  /** 计划输入摘要 HMAC 密钥；未配置时回退到画像加密密钥 */
  planDigestKey: string;
  /** 风险标记摘要 HMAC 密钥；未配置时回退到画像加密密钥 */
  riskDigestKey: string;
  /** 允许写入的同意告知版本白名单（集中配置，默认仅 v1） */
  consentAllowedVersions: string[];
}

const DEFAULTS = {
  port: 3000,
  host: '0.0.0.0',
  appVersion: '0.1.0',
  webOrigin: 'http://localhost:5173',
  dependencyTimeoutMs: 1500,
  authAccessTokenTtlSec: 900,
  authRefreshTokenTtlSec: 604_800,
  profileEncryptionKeyVersion: 1,
  llmModel: 'gpt-4o-mini',
  llmTimeoutMs: 4000,
  llmMaxTokens: 2048,
  consentAllowedVersions: ['v1'],
} as const;

export default (): AppConfig => {
  const nodeEnv = process.env.NODE_ENV?.trim() || 'development';
  const profileEncryptionKey = readEncryptionKey('PROFILE_ENCRYPTION_KEY');
  const llmEnabled = readBoolean('LLM_ENABLED', false);

  return {
    nodeEnv,
    port: readInt('API_PORT', DEFAULTS.port, { min: 1, max: 65535 }),
    host: readHost(),
    trustProxy: readTrustProxy(),
    appVersion: process.env.APP_VERSION?.trim() || DEFAULTS.appVersion,
    webOrigin: process.env.WEB_ORIGIN?.trim() || DEFAULTS.webOrigin,
    databaseUrl: readRequired('DATABASE_URL'),
    redisUrl: readRequired('REDIS_URL'),
    dependencyTimeoutMs: readInt('DEPENDENCY_TIMEOUT_MS', DEFAULTS.dependencyTimeoutMs, {
      min: 100,
      max: 30_000,
    }),
    // 生产环境默认 jwt；header 仅允许 development/test（见 readAuthMode）
    authMode: readAuthMode(nodeEnv),
    authJwtSecret: readJwtSecret(),
    authAccessTokenTtlSec: readInt('AUTH_ACCESS_TOKEN_TTL_SEC', DEFAULTS.authAccessTokenTtlSec, {
      min: 60,
      max: 86_400,
    }),
    authRefreshTokenTtlSec: readInt('AUTH_REFRESH_TOKEN_TTL_SEC', DEFAULTS.authRefreshTokenTtlSec, {
      min: 3600,
      max: 2_592_000,
    }),
    profileEncryptionKey,
    profileEncryptionKeyPrevious: readOptionalEncryptionKey('PROFILE_ENCRYPTION_KEY_PREVIOUS'),
    profileEncryptionKeyVersion: readInt(
      'PROFILE_ENCRYPTION_KEY_VERSION',
      DEFAULTS.profileEncryptionKeyVersion,
      { min: 1, max: 999 },
    ),
    rulesetPath: process.env.RULESET_PATH?.trim() || null,
    rulesetExpectedSha256: readOptionalSha256('RULESET_EXPECTED_SHA256'),
    llmEnabled,
    llmBaseUrl: readLlmBaseUrl(llmEnabled),
    llmApiKey: readLlmApiKey(llmEnabled),
    llmModel: process.env.LLM_MODEL?.trim() || DEFAULTS.llmModel,
    // 关闭态不校验 LLM 专属参数：遗留/占位配置不应阻止服务启动
    llmTimeoutMs: readLlmInt(
      'LLM_TIMEOUT_MS',
      DEFAULTS.llmTimeoutMs,
      { min: 100, max: 4000 },
      llmEnabled,
    ),
    llmMaxTokens: readLlmInt(
      'LLM_MAX_TOKENS',
      DEFAULTS.llmMaxTokens,
      { min: 128, max: 8192 },
      llmEnabled,
    ),
    // 摘要密钥用于 HMAC，不用于加解密；未配置时复用加密密钥，避免额外阻塞启动
    planDigestKey: process.env.PLAN_DIGEST_KEY?.trim() || profileEncryptionKey,
    riskDigestKey: process.env.RISK_DIGEST_KEY?.trim() || profileEncryptionKey,
    consentAllowedVersions: readConsentVersions(),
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

/** 主机名规则：标签 1–63 字符，仅字母/数字/连字符，首尾不得为连字符 */
const HOSTNAME_PATTERN =
  /^(?=.{1,253}$)[a-zA-Z0-9]([a-zA-Z0-9-]{0,61}[a-zA-Z0-9])?(\.[a-zA-Z0-9]([a-zA-Z0-9-]{0,61}[a-zA-Z0-9])?)*$/;

/**
 * 监听地址：接受 IPv4/IPv6 字面量或合法主机名（如 localhost）。
 * 带协议/端口/空格的写法（如 0.0.0.0:3000）一律拒绝启动，避免绑定到意外接口。
 */
function readHost(): string {
  const raw = process.env.API_HOST?.trim();
  if (!raw) {
    return DEFAULTS.host;
  }
  if (isIP(raw) !== 0) {
    return raw;
  }
  // 形似 IPv4 但不合法（如 999.1.1.1）时不放行，防止误当成主机名
  if (/^[0-9.]+$/.test(raw) || !HOSTNAME_PATTERN.test(raw)) {
    throw new Error(`[config] API_HOST 必须是合法的 IP 地址或主机名，当前值: ${raw}`);
  }
  return raw;
}

/**
 * trust proxy：决定 `req.ip` 能否采信 `X-Forwarded-For`。
 * 默认 'loopback' 匹配当前部署（nginx 单跳回源 127.0.0.1:3000），
 * 既能让限流键取到真实客户端 IP，又不会信任任意外部来源伪造的 XFF。
 * - false：不信任任何代理，`req.ip` 恒为直连地址（此时 IP 配额会退化为全局共享）；
 * - 正整数：代理跳数，用于反代来源不是回环的场景（如 nginx 在同宿主网桥容器内）。
 * 不支持 `true`（信任任意跳数会让客户端伪造成本降为零）。
 */
function readTrustProxy(): string | number | boolean {
  const raw = process.env.TRUST_PROXY?.trim().toLowerCase();
  if (!raw || raw === 'loopback') {
    return 'loopback';
  }
  if (raw === 'false') {
    return false;
  }
  if (/^[0-9]{1,2}$/.test(raw)) {
    const hops = Number(raw);
    if (hops >= 1 && hops <= 10) {
      return hops;
    }
  }
  throw new Error(`[config] TRUST_PROXY 仅支持 false、loopback 或 1-10 的跳数，当前值: ${raw}`);
}

/** LLM 专属数值：关闭态容忍非法值（回退默认），启用态严格校验并拒绝启动 */
function readLlmInt(
  key: string,
  fallback: number,
  range: { min: number; max: number },
  enabled: boolean,
): number {
  if (enabled) {
    return readInt(key, fallback, range);
  }
  const raw = process.env[key]?.trim();
  if (!raw) {
    return fallback;
  }
  const value = Number(raw);
  return Number.isInteger(value) && value >= range.min && value <= range.max ? value : fallback;
}

function readBoolean(key: string, fallback: boolean): boolean {
  const raw = process.env[key]?.trim().toLowerCase();
  if (!raw) {
    return fallback;
  }
  if (raw !== 'true' && raw !== 'false') {
    throw new Error(`[config] ${key} 仅支持 true 或 false`);
  }
  return raw === 'true';
}

/**
 * OpenAI 兼容端点：启用时必须配置，且只允许 http/https。
 * 错误信息不回显基址中的查询串（部分服务商把密钥放在 URL 上）。
 */
function readLlmBaseUrl(enabled: boolean): string | null {
  const raw = process.env.LLM_BASE_URL?.trim();
  if (!raw) {
    if (enabled) {
      throw new Error('[config] LLM_ENABLED=true 时必须配置 LLM_BASE_URL，已拒绝启动');
    }
    return null;
  }
  if (!enabled) {
    // 关闭态忽略遗留配置，避免占位值阻止启动
    return raw.replace(/\/+$/, '');
  }

  let parsed: URL;
  try {
    parsed = new URL(raw);
  } catch {
    throw new Error('[config] LLM_BASE_URL 必须是合法的 http(s) URL');
  }
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    throw new Error('[config] LLM_BASE_URL 仅支持 http/https 协议');
  }
  return raw.replace(/\/+$/, '');
}

/** API Key：启用时必须配置；错误信息只提示变量名，绝不回显值 */
function readLlmApiKey(enabled: boolean): string | null {
  const raw = process.env.LLM_API_KEY?.trim();
  if (!raw) {
    if (enabled) {
      throw new Error('[config] LLM_ENABLED=true 时必须配置 LLM_API_KEY，已拒绝启动');
    }
    return null;
  }
  return raw;
}

function readOptionalSha256(key: string): string | null {
  const raw = process.env[key]?.trim().toLowerCase();
  if (!raw) {
    return null;
  }
  if (!/^[0-9a-f]{64}$/.test(raw)) {
    throw new Error(`[config] ${key} 必须是 64 位十六进制 SHA-256`);
  }
  return raw;
}

/** 同意版本白名单：逗号分隔，形如 v1,v2；非法格式直接拒绝启动 */
function readConsentVersions(): string[] {
  const raw = process.env.CONSENT_ALLOWED_VERSIONS?.trim();
  if (!raw) {
    return [...DEFAULTS.consentAllowedVersions];
  }
  const versions = raw
    .split(',')
    .map((item) => item.trim())
    .filter(Boolean);
  if (versions.length === 0) {
    throw new Error('[config] CONSENT_ALLOWED_VERSIONS 不能为空');
  }
  for (const version of versions) {
    if (!/^v[0-9]{1,3}$/.test(version)) {
      throw new Error(`[config] CONSENT_ALLOWED_VERSIONS 含非法版本号: ${version}`);
    }
  }
  return [...new Set(versions)];
}

/** header 模式只允许本地开发与自动化测试；其余环境一律拒绝启动（防止身份头带生产） */
const HEADER_MODE_ALLOWED_ENVS = new Set(['development', 'test']);

function readAuthMode(nodeEnv: string): AuthMode {
  const raw = process.env.AUTH_MODE?.trim().toLowerCase();
  const normalizedEnv = nodeEnv.toLowerCase();
  const fallback: AuthMode = normalizedEnv === 'production' ? 'jwt' : 'header';
  const mode = raw || fallback;
  if (mode !== 'header' && mode !== 'jwt') {
    throw new Error('[config] AUTH_MODE 仅支持 header 或 jwt');
  }
  if (mode === 'header' && !HEADER_MODE_ALLOWED_ENVS.has(normalizedEnv)) {
    // 注意：错误信息不回显任何密钥；只说明约束
    throw new Error(
      `[config] AUTH_MODE=header 仅允许在 development/test 使用（当前 NODE_ENV=${nodeEnv}），` +
        '生产环境必须使用 AUTH_MODE=jwt',
    );
  }
  return mode;
}

/** JWT 签名密钥：生产必须由部署平台注入；缺失或过短直接拒绝启动 */
function readJwtSecret(): string {
  const raw = readRequired('AUTH_JWT_SECRET');
  if (raw.length < 32) {
    throw new Error(
      `[config] AUTH_JWT_SECRET 至少需要 32 个字符（当前长度 ${raw.length}），请使用高熵随机值`,
    );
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
