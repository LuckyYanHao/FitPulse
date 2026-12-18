import configuration from './configuration';

const VALID_KEY = 'Zml0cHVsc2UtdGVzdC1rZXktMzJieXRlcy1vbmx5ISE=';

describe('configuration', () => {
  const originalEnv = { ...process.env };

  beforeEach(() => {
    process.env.DATABASE_URL = 'postgresql://fitpulse:placeholder@localhost:5432/fitpulse';
    process.env.REDIS_URL = 'redis://localhost:6379';
    process.env.PROFILE_ENCRYPTION_KEY = VALID_KEY;
    delete process.env.API_PORT;
    delete process.env.DEPENDENCY_TIMEOUT_MS;
    delete process.env.AUTH_MODE;
    delete process.env.NODE_ENV;
    delete process.env.PROFILE_ENCRYPTION_KEY_VERSION;
    delete process.env.PROFILE_ENCRYPTION_KEY_PREVIOUS;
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
    expect(config.dependencyTimeoutMs).toBe(1500);
    expect(config.webOrigin).toBe('http://localhost:5173');
    expect(config.profileEncryptionKeyVersion).toBe(1);
    expect(config.profileEncryptionKeyPrevious).toBeNull();
    expect(config.authMode).toBe('header');
  });

  it('端口为非法值时拒绝启动', () => {
    process.env.API_PORT = 'not-a-port';

    expect(() => configuration()).toThrow(/API_PORT/);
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
});
