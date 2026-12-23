/**
 * 测试环境变量：单元测试不依赖真实数据库/Redis。
 * 这里的连接串仅用于构造探针，不会真正建立连接；
 * PROFILE_ENCRYPTION_KEY 为测试专用固定密钥（32 字节 base64），不是真实密钥。
 */
process.env.NODE_ENV = 'test';
// 真库联调（RUN_DB_TESTS=1）时由 CI 注入真实 DATABASE_URL / REDIS_URL，此处不覆盖
process.env.DATABASE_URL ??= 'postgresql://fitpulse:test-only@127.0.0.1:5432/fitpulse_test';
process.env.REDIS_URL ??= 'redis://127.0.0.1:6379';
// 建连/查询超时：真库联调（RUN_DB_TESTS=1）在 2 核 CI 上偶发 200ms 建连抖动，
// 这里改为可配置的合理默认 5s；需要更快失败时由 CI/本地显式注入 DEPENDENCY_TIMEOUT_MS。
process.env.DEPENDENCY_TIMEOUT_MS ??= '5000';
process.env.PROFILE_ENCRYPTION_KEY = 'Zml0cHVsc2UtdGVzdC1rZXktMzJieXRlcy1vbmx5ISE=';
process.env.PROFILE_ENCRYPTION_KEY_VERSION = '1';
// 测试专用低权限 JWT 密钥（≥32 字符），不是真实密钥；真库联调由 CI 覆盖
process.env.AUTH_JWT_SECRET ??= 'fitpulse-test-only-jwt-secret-32chars-min';
process.env.AUTH_MODE = 'header';
// 自动化测试默认关闭外部 LLM，避免误连真实服务；适配层用例自行注入 mock HTTP server。
process.env.LLM_ENABLED = 'false';
