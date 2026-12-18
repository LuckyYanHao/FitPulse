/**
 * 测试环境变量：单元测试不依赖真实数据库/Redis。
 * 这里的连接串仅用于构造探针，不会真正建立连接。
 */
process.env.NODE_ENV = 'test';
process.env.DATABASE_URL = 'postgresql://fitpulse:test-only@127.0.0.1:5432/fitpulse_test';
process.env.REDIS_URL = 'redis://127.0.0.1:6379';
process.env.DEPENDENCY_TIMEOUT_MS = '200';
