import configuration from './configuration';

const VALID_KEY = 'Zml0cHVsc2UtdGVzdC1rZXktMzJieXRlcy1vbmx5ISE=';

describe('configuration', () => {
  const originalEnv = { ...process.env };

  beforeEach(() => {
    process.env.DATABASE_URL = 'postgresql://fitpulse:placeholder@localhost:5432/fitpulse';
    process.env.REDIS_URL = 'redis://localhost:6379';
    process.env.PROFILE_ENCRYPTION_KEY = VALID_KEY;
    process.env.AUTH_JWT_SECRET = 'unit-test-only-jwt-secret-32chars-min';
    delete process.env.API_PORT;
    delete process.env.API_HOST;
    delete process.env.TRUST_PROXY;
    delete process.env.DEPENDENCY_TIMEOUT_MS;
    delete process.env.AUTH_MODE;
    delete process.env.AUTH_ACCESS_TOKEN_TTL_SEC;
    delete process.env.AUTH_REFRESH_TOKEN_TTL_SEC;
    delete process.env.NODE_ENV;
    delete process.env.PROFILE_ENCRYPTION_KEY_VERSION;
    delete process.env.PROFILE_ENCRYPTION_KEY_PREVIOUS;
    delete process.env.LLM_ENABLED;
    delete process.env.LLM_BASE_URL;
    delete process.env.LLM_API_KEY;
    delete process.env.LLM_MODEL;
    delete process.env.LLM_TIMEOUT_MS;
    delete process.env.LLM_MAX_TOKENS;
  });

  afterEach(() => {
    process.env = { ...originalEnv };
  });

  it('缺少必需环境变量时快速失败并指明变量名', () => {
    delete process.env.DATABASE_URL;

    expect(() => configuration()).toThrow(/DATABASE_URL/);
  });

  it('必需变量齐备时使用安全默认值', () => {
    const config = configuration();

    expect(config.port).toBe(3000);
    expect(config.host).toBe('0.0.0.0');
    expect(config.trustProxy).toBe('loopback');
    expect(config.dependencyTimeoutMs).toBe(1500);
    expect(config.webOrigin).toBe('http://localhost:5173');
    expect(config.profileEncryptionKeyVersion).toBe(1);
    expect(config.profileEncryptionKeyPrevious).toBeNull();
    expect(config.authMode).toBe('header');
    expect(config.authAccessTokenTtlSec).toBe(900);
    expect(config.authRefreshTokenTtlSec).toBe(604_800);
    expect(config.llmEnabled).toBe(false);
    expect(config.llmBaseUrl).toBeNull();
    expect(config.llmApiKey).toBeNull();
    expect(config.llmModel).toBe('gpt-4o-mini');
    expect(config.llmTimeoutMs).toBe(4000);
    expect(config.llmMaxTokens).toBe(2048);
  });

  it('LLM 禁用时缺少 base_url/api_key 不报错，继续走规则基线', () => {
    expect(configuration().llmEnabled).toBe(false);
  });

  it('LLM 禁用时遗留的非法配置不阻止启动，回退默认预算', () => {
    process.env.LLM_BASE_URL = 'file:///legacy-placeholder';
    process.env.LLM_TIMEOUT_MS = 'not-a-number';
    process.env.LLM_MAX_TOKENS = '999999';

    const config = configuration();

    expect(config.llmEnabled).toBe(false);
    expect(config.llmTimeoutMs).toBe(4000);
    expect(config.llmMaxTokens).toBe(2048);
  });

  it('LLM 启用但缺少 LLM_BASE_URL 时 fail-closed 拒绝启动', () => {
    process.env.LLM_ENABLED = 'true';
    process.env.LLM_API_KEY = 'sk-test-placeholder';

    expect(() => configuration()).toThrow(/LLM_BASE_URL/);
  });

  it('LLM 启用但缺少 LLM_API_KEY 时 fail-closed 拒绝启动', () => {
    process.env.LLM_ENABLED = 'true';
    process.env.LLM_BASE_URL = 'https://llm.example.com/v1';

    expect(() => configuration()).toThrow(/LLM_API_KEY/);
  });

  it('LLM_BASE_URL 协议非法时拒绝启动且不回显 URL', () => {
    process.env.LLM_ENABLED = 'true';
    process.env.LLM_BASE_URL = 'file:///etc/passwd';
    process.env.LLM_API_KEY = 'sk-test-placeholder';

    expect(() => configuration()).toThrow(/LLM_BASE_URL/);
    expect(() => configuration()).not.toThrow(/etc\/passwd/);
  });

  it('LLM 启用且配置齐备时使用显式值', () => {
    process.env.LLM_ENABLED = 'true';
    process.env.LLM_BASE_URL = 'https://llm.example.com/v1/';
    process.env.LLM_API_KEY = 'sk-test-placeholder';
    process.env.LLM_MODEL = 'custom-model';
    process.env.LLM_TIMEOUT_MS = '2500';
    process.env.LLM_MAX_TOKENS = '1024';

    const config = configuration();

    expect(config.llmEnabled).toBe(true);
    expect(config.llmBaseUrl).toBe('https://llm.example.com/v1');
    expect(config.llmApiKey).toBe('sk-test-placeholder');
    expect(config.llmModel).toBe('custom-model');
    expect(config.llmTimeoutMs).toBe(2500);
    expect(config.llmMaxTokens).toBe(1024);
  });

  it('LLM_TIMEOUT_MS 超出 4s 预算时拒绝启动', () => {
    process.env.LLM_ENABLED = 'true';
    process.env.LLM_BASE_URL = 'https://llm.example.com/v1';
    process.env.LLM_API_KEY = 'sk-test-placeholder';
    process.env.LLM_TIMEOUT_MS = '5000';

    expect(() => configuration()).toThrow(/LLM_TIMEOUT_MS/);
  });

  it('端口为非法值时拒绝启动', () => {
    process.env.API_PORT = 'not-a-port';

    expect(() => configuration()).toThrow(/API_PORT/);
  });

  it('API_HOST 未配置时默认监听 0.0.0.0', () => {
    expect(configuration().host).toBe('0.0.0.0');
  });

  it('API_HOST 支持显式 IPv4/IPv6 与主机名', () => {
    process.env.API_HOST = '127.0.0.1';
    expect(configuration().host).toBe('127.0.0.1');

    process.env.API_HOST = '::1';
    expect(configuration().host).toBe('::1');

    process.env.API_HOST = 'localhost';
    expect(configuration().host).toBe('localhost');
  });

  it('API_HOST 为非法值时拒绝启动（含协议、端口或空格）', () => {
    for (const invalid of [
      '0.0.0.0:3000',
      'http://0.0.0.0',
      'bad host',
      '999.1.1.1',
      '-bad.example',
    ]) {
      process.env.API_HOST = invalid;

      expect(() => configuration()).toThrow(/API_HOST/);
    }
  });

  it('TRUST_PROXY 未配置时默认只信任回环（本机 nginx 单跳回源）', () => {
    expect(configuration().trustProxy).toBe('loopback');
  });

  it('TRUST_PROXY 支持 false 与显式跳数', () => {
    process.env.TRUST_PROXY = 'false';
    expect(configuration().trustProxy).toBe(false);

    process.env.TRUST_PROXY = '1';
    expect(configuration().trustProxy).toBe(1);

    process.env.TRUST_PROXY = 'loopback';
    expect(configuration().trustProxy).toBe('loopback');
  });

  it('TRUST_PROXY 为 true 或非法值时拒绝启动（避免信任任意外部 XFF）', () => {
    for (const invalid of ['true', '0', '11', '1.5', '127.0.0.1/8,10.0.0.0/8', 'proxy']) {
      process.env.TRUST_PROXY = invalid;

      expect(() => configuration()).toThrow(/TRUST_PROXY/);
    }
  });

  it('缺少加密密钥时拒绝启动，且错误信息不回显密钥', () => {
    delete process.env.PROFILE_ENCRYPTION_KEY;

    expect(() => configuration()).toThrow(/PROFILE_ENCRYPTION_KEY/);
  });

  it('加密密钥长度非法时拒绝启动并提示长度', () => {
    process.env.PROFILE_ENCRYPTION_KEY = Buffer.from('too-short').toString('base64');

    expect(() => configuration()).toThrow(/32 字节/);
  });

  it('生产环境默认采用 jwt 鉴权（即 fail-closed）', () => {
    process.env.NODE_ENV = 'production';

    expect(configuration().authMode).toBe('jwt');
  });

  it('AUTH_MODE 取值非法时拒绝启动', () => {
    process.env.AUTH_MODE = 'basic';

    expect(() => configuration()).toThrow(/AUTH_MODE/);
  });

  it('缺少 JWT 密钥时拒绝启动', () => {
    delete process.env.AUTH_JWT_SECRET;

    expect(() => configuration()).toThrow(/AUTH_JWT_SECRET/);
  });

  it('JWT 密钥过短时拒绝启动且不回显密钥', () => {
    process.env.AUTH_JWT_SECRET = 'short-secret';

    expect(() => configuration()).toThrow(/32/);
    expect(() => configuration()).not.toThrow(/short-secret/);
  });

  it('生产环境使用 header 模式直接拒绝启动', () => {
    process.env.NODE_ENV = 'production';
    process.env.AUTH_MODE = 'header';

    expect(() => configuration()).toThrow(/header/);
  });

  it('预发等非开发环境同样禁止 header 模式', () => {
    process.env.NODE_ENV = 'staging';
    process.env.AUTH_MODE = 'header';

    expect(() => configuration()).toThrow(/AUTH_MODE=header/);
  });

  it('测试环境允许 header 模式（既有 e2e 兼容）', () => {
    process.env.NODE_ENV = 'test';
    process.env.AUTH_MODE = 'header';

    expect(configuration().authMode).toBe('header');
  });
});
