import configuration from './configuration';

describe('configuration', () => {
  const originalEnv = { ...process.env };

  afterEach(() => {
    process.env = { ...originalEnv };
  });

  it('缺少必需环境变量时快速失败并指明变量名', () => {
    delete process.env.DATABASE_URL;

    expect(() => configuration()).toThrow(/DATABASE_URL/);
  });

  it('必需变量齐备时使用安全默认值', () => {
    process.env.DATABASE_URL = 'postgresql://fitpulse:placeholder@localhost:5432/fitpulse';
    process.env.REDIS_URL = 'redis://localhost:6379';
    delete process.env.API_PORT;
    delete process.env.DEPENDENCY_TIMEOUT_MS;

    const config = configuration();

    expect(config.port).toBe(3000);
    expect(config.dependencyTimeoutMs).toBe(1500);
    expect(config.webOrigin).toBe('http://localhost:5173');
  });

  it('端口为非法值时拒绝启动', () => {
    process.env.DATABASE_URL = 'postgresql://fitpulse:placeholder@localhost:5432/fitpulse';
    process.env.REDIS_URL = 'redis://localhost:6379';
    process.env.API_PORT = 'not-a-port';

    expect(() => configuration()).toThrow(/API_PORT/);
  });
});
