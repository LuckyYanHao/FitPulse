"# FitPulse"

> 本节以下内容由 `engineering-foundation` 包按 README 第 9 节文件级合并迁入（T-000-01），原有内容保留在上方。

基于个性化健康画像与多端适配的智能训练计划生成系统 · **阶段 1 工程底座（单仓库）**

> 当前状态：工程骨架 + 健康检查链路 + **健康画像（R-PROFILE-001）服务端垂直切片**；计划生成、训练记录为后续迭代。
> 合规底线：健康数据属敏感个人信息。本仓库不含任何真实用户数据与真实密钥；S3/S4 字段加密存储，日志与错误响应已脱敏。

## 1. 仓库结构

```text
.
├── apps
│   ├── api                      # NestJS + PostgreSQL + Redis（后端 API）
│   │   ├── src
│   │   │   ├── config           # 环境变量集中读取与启动期校验（fail fast）
│   │   │   ├── common           # 统一错误体、请求 ID、身份守卫、日志脱敏
│   │   │   ├── database         # PG 连接池 / Redis 客户端（惰性连接 + 优雅关闭）
│   │   │   ├── modules/health   # 存活/就绪探针
│   │   │   ├── modules/profile  # 健康画像：DTO 校验、S1–S4 分级、加密仓储、风险标记
│   │   │   ├── app.module.ts
│   │   │   ├── app.setup.ts     # main 与 e2e 共用的全局装配
│   │   │   └── main.ts
│   │   ├── db                   # SQL 迁移（migrations）与开发种子（seeds）
│   │   ├── scripts              # 迁移 / 种子 CLI（无额外依赖）
│   │   └── test                 # e2e（supertest）与真库 e2e
│   ├── web                      # React 18 + TypeScript + Vite
│   │   └── src
│   │       ├── api/health.ts    # 健康接口客户端（超时/降级处理）
│   │       ├── lib/format.ts
│   │       └── App.tsx
│   └── mini                     # 微信小程序原生骨架（页面 + 请求封装）
├── infra
│   └── docker-compose.yml       # 本地 PostgreSQL / Redis（可选 app profile）
├── docs                         # 文档占位（product/design/tech/test/security）
├── scripts
│   └── check-mini.mjs           # 小程序骨架静态校验
├── .github/workflows/ci.yml     # CI：质量门禁 + 依赖就绪联调
├── .env.example                 # 环境变量示例（仅占位值）
├── pnpm-workspace.yaml
└── tsconfig.base.json
```

## 2. 技术栈与端口

| 组件   | 技术                                         | 端口                 |
| ------ | -------------------------------------------- | -------------------- |
| API    | NestJS 11 + TypeScript 5.9（Express）        | 3000                 |
| Web    | React 18 + TypeScript + Vite 6               | 5173（preview 4173） |
| 小程序 | 微信原生（WXML/WXSS/JS）                     | —                    |
| 数据库 | PostgreSQL 16（真库验证用 17.5，兼容）       | 5432                 |
| 缓存   | Redis 7                                      | 6379                 |
| 迁移   | 仓库内置 SQL runner（`apps/api/scripts`）    | —                    |
| 校验   | class-validator + 全局 ValidationPipe        | —                    |
| 加密   | Node `crypto` AES-256-GCM（字段级 envelope） | —                    |

## 3. 环境要求

- Node.js >= 20.19（推荐 22，见 `.nvmrc`）
- pnpm 10.12.4（`corepack enable` 后由 `packageManager` 字段自动接管）
- Docker + Docker Compose（可选，仅用于起 PostgreSQL / Redis）
- 微信开发者工具（仅调试 `apps/mini` 时需要）

## 4. 本地启动

```bash
# 1) 准备环境变量（示例值仅用于本地，不是真实密钥）
cp .env.example .env

# 2) 安装依赖
pnpm install

# 3) 启动数据服务（PostgreSQL + Redis）
docker compose -f infra/docker-compose.yml up -d postgres redis

# 4) 应用数据库迁移（健康画像表 / 风险标记 / 访问审计）
pnpm --filter @fitpulse/api db:migrate
# 可选：写入仅含 S1/S2 的虚构样例画像（禁止用于生产）
pnpm --filter @fitpulse/api db:seed

# 5) 启动 API（watch 模式）
pnpm dev:api
# → http://localhost:3000/api/v1/health

# 6) 另开终端启动 Web
pnpm dev:web
# → http://localhost:5173 （/api 由 Vite 代理到 127.0.0.1:3000）
```

小程序：

1. 微信开发者工具导入 `apps/mini`（AppID 可用测试号）。
2. 「详情 → 本地设置」勾选**不校验合法域名**（仅本地联调）。
3. 服务地址位于 `apps/mini/app.js` 的 `globalData.apiBaseUrl`，真机联调需在 MP 后台配置 request 合法域名。

如需连应用一起容器化（需 Docker，且仓库内已有 `pnpm-lock.yaml`）：

```bash
docker compose -f infra/docker-compose.yml --profile app up
```

## 5. 验证命令与本次实测结果

| 命令                                     | 作用                                                | 本次结果（2026-12-18）                                                         |
| ---------------------------------------- | --------------------------------------------------- | ------------------------------------------------------------------------------ |
| `pnpm install`                           | 安装工作区依赖                                      | ✅ 通过，706 个包（pnpm 10.12.4 / Node 22.23.4）                               |
| `pnpm lint`                              | API + Web ESLint（flat config）                     | ✅ 通过，0 error 0 warning                                                     |
| `pnpm test`                              | API Jest（单测 + e2e）+ Web Vitest                  | ✅ API 11 套件 / 90 用例（85 通过、5 个真库用例默认跳过）；Web 2 文件 / 6 用例 |
| `pnpm --filter @fitpulse/api test:db`    | 真库 e2e（需 PostgreSQL + 迁移）                    | ✅ 4 用例通过（PostgreSQL 17.5，`RUN_DB_TESTS=1`）                             |
| `pnpm build`                             | API `nest build` + Web `tsc --noEmit && vite build` | ✅ 通过，Web 产物 148.90 kB（gzip 48.62 kB）                                   |
| `pnpm check:mini`                        | 小程序 JSON/JS/页面完整性静态校验                   | ✅ 通过：2 页面 / 5 JSON / 4 JS                                                |
| `pnpm verify`                            | 上述 lint + test + build + check:mini 串行门禁      | ✅ 通过                                                                        |
| `pnpm format:check`                      | Prettier 格式检查                                   | ✅ 通过                                                                        |
| `pnpm --filter @fitpulse/api db:migrate` | 应用 SQL 迁移                                       | ✅ 16 个迁移全部应用（`0001`–`0016`）                                          |
| `pnpm --filter @fitpulse/api db:seed`    | 写入开发种子（仅 S1/S2，可重复执行）                | ✅ 通过，重复执行不产生重复数据                                                |

运行时 HTTP 实测（API 以 `node apps/api/dist/main.js` 启动，连接真实 PostgreSQL 17.5）：

```bash
curl -i http://127.0.0.1:3100/api/v1/health
# HTTP/1.1 200 OK
# X-Request-Id: b8f47b04-...
# Cache-Control: no-store

curl -i -X POST http://127.0.0.1:3100/api/v1/profiles \
  -H 'X-User-Id: 55555555-5555-4555-8555-555555555555' \
  -H 'Content-Type: application/json' \
  -d '{"goal":"fat_loss","experienceLevel":"none","schedule":{"sessionsPerWeek":5,"sessionMinutes":40},
       "body":{"heightCm":172,"weightKg":68},
       "health":{"conditions":[{"code":"hypertension","status":"active","sinceYear":2020}]},
       "consent":{"dataProcessingVersion":"v1","sensitiveProcessingVersion":"v1"}}'
# HTTP/1.1 201 Created
# Location: /api/v1/profiles/4636b1c5-...
# health.conditions = {"present":true,"count":1}   ← S3 默认掩码
# riskFlags = [RISK_CARDIOVASCULAR_HISTORY(high), RISK_HIGH_FREQUENCY_LOW_EXPERIENCE(caution)]

curl "http://127.0.0.1:3100/api/v1/profiles/me?includeSensitive=true" -H 'X-User-Id: ...'
# 200，返回 S3 明文，并在 profile_access_log 写入 profile.read_sensitive

curl -X PATCH .../api/v1/profiles/{id} -d '{"version":1,"goal":"endurance"}'
# 409 {"error":{"code":"VERSION_CONFLICT","details":[{"field":"version","currentVersion":2}],...}}

curl -i http://127.0.0.1:3100/api/v1/profiles/me
# 401 {"error":{"code":"UNAUTHENTICATED",...}}

curl -i http://127.0.0.1:3100/api/v1/profiles/{id} -H 'X-User-Id: 其他用户'
# 404 {"error":{"code":"PROFILE_NOT_FOUND",...}}  ← 越权不泄露存在性
```

数据库侧实测：`sensitive_payload` 落库形如 `v1.1.c9j3vsussNRwIng4...`（AES-256-GCM envelope，不含明文）；
`profile_risk_flags` 与 `profile_access_log` 随请求同步写入；`PATCH` 后 `version` 递增、审计 `changed_fields` 只记录区块名。

> 说明：本次验证环境的 **PostgreSQL 为临时内嵌实例**（无 Docker），Redis 未启动，因此就绪探针返回 503 属于预期结果；
> 依赖全部可用时返回 200 的分支由 `apps/api/test/health.e2e-spec.ts` 用桩覆盖验证。

Web 实测：`GET http://localhost:5173/` 返回 200，`GET http://localhost:5173/api/v1/health` 经代理返回 200。

## 6. API 契约

统一前缀 `/api/v1`（ADR-001 D3），不再提供 `/api/*` 旧路径。健康画像完整契约见
[docs/tech/R-PROFILE-001-profile-api.openapi.yaml](docs/tech/R-PROFILE-001-profile-api.openapi.yaml)（OpenAPI 3.1）；
训练计划完整契约见
[docs/tech/R-PLAN-001-plan-api.openapi.yaml](docs/tech/R-PLAN-001-plan-api.openapi.yaml)（OpenAPI 3.1）。

### 6.1 健康检查

| 路径                       | 用途                                 | 成功            | 失败                  |
| -------------------------- | ------------------------------------ | --------------- | --------------------- |
| `GET /api/v1/health`       | 存活探针（liveness），进程可用即 200 | 200 `status=ok` | —                     |
| `GET /api/v1/health/live`  | 存活探针别名（供容器 liveness）      | 200 `status=ok` | —                     |
| `GET /api/v1/health/ready` | 就绪探针（readiness），校验 PG/Redis | 200 `status=ok` | 503 `status=degraded` |

响应字段：

| 字段                               | 类型               | 说明                                                   |
| ---------------------------------- | ------------------ | ------------------------------------------------------ |
| `status`                           | `ok` \| `degraded` | 就绪探针整体结论                                       |
| `service`                          | string             | 固定 `fitpulse-api`                                    |
| `version`                          | string             | 来自 `APP_VERSION`                                     |
| `environment`                      | string             | 来自 `NODE_ENV`                                        |
| `timestamp`                        | string             | ISO 8601（UTC）                                        |
| `uptimeSeconds`                    | number             | 进程运行时长                                           |
| `checks.postgres` / `checks.redis` | object             | `status`(`up`/`down`)、`latencyMs`、`detail`（已脱敏） |

### 6.2 健康画像（R-PROFILE-001）

身份：开发/测试可用请求头 `X-User-Id`（`AUTH_MODE=header`）；生产必须 `Authorization: Bearer <accessToken>`（`AUTH_MODE=jwt`，见 6.4）。追踪：`X-Request-Id` 可选，响应恒回显。

| 路径                                 | 用途                      | 成功             | 主要失败                                   |
| ------------------------------------ | ------------------------- | ---------------- | ------------------------------------------ |
| `POST /api/v1/profiles`              | 创建当前用户画像          | 201 + `Location` | 400 校验/同意、401、409 已存在             |
| `GET /api/v1/profiles/me`            | 读取本人画像              | 200              | 401、403 无敏感同意却请求明文、404 未建档  |
| `GET /api/v1/profiles/{profileId}`   | 按 ID 读取（owner 校验）  | 200              | 400 非法 UUID、401、403、404（含越权）     |
| `PATCH /api/v1/profiles/{profileId}` | 局部更新（乐观锁 + 合并） | 200              | 400、401、403、404、409 `VERSION_CONFLICT` |

画像响应自 v1.3 起包含 `riskRulesetVersion` / `riskEvaluatedAt` / `riskDigest`，供计划服务判断风险标记是否可消费。v1.6（R-PLAN-003）起，元数据缺失、超过 24h 或规则版本漂移时由服务端用当前画像自动重算并写回（不递增画像 `version`），不再要求用户手动 PATCH；重算失败仍 fail-closed 503。

### 6.3 训练计划（R-PLAN-001）

生成前服务端读取画像并执行 rules-v1 安全规则引擎；客户端不得提交健康字段。计划响应顶层含 `rulesetVersion`，并附 `disclaimer` 与 1–3 条可解释说明。

**生成来源与降级**：默认 `LLM_ENABLED=false`，只走确定性规则基线；开启 OpenAI 兼容 LLM 后，`generationMeta.generationSource` 记录 `llm` 或 `rule_baseline`，降级时 `generationMeta.fallbackReason` 记录稳定原因码（`llm_timeout` / `llm_http_429` / `llm_http_5xx` / `llm_invalid_json` / `llm_schema_invalid` / `llm_plan_rejected` 等）。任何 LLM 失败都不会降低安全约束，也不会返回未通过 `plan.validator`、`text.validator` 与规则引擎的计划。切换与回滚方式见 [ADR-005](./docs/tech/ADR-005-OpenAI兼容LLM适配层.md)。

| 路径                        | 用途                           | 成功                            | 主要失败                                                                     |
| --------------------------- | ------------------------------ | ------------------------------- | ---------------------------------------------------------------------------- |
| `POST /api/v1/plans`        | 生成（或复用）当前用户训练计划 | 201 新建 / 200 幂等或同输入复用 | 400 校验、404 未建档、409 画像变更/医疗阻断/并发、503 规则集或风险重算不可用 |
| `GET /api/v1/plans/current` | 读取当前 active 计划           | 200                             | 404 暂无计划、503 规则集不可用                                               |
| `GET /api/v1/plans/{id}`    | 按 ID 读取（owner 校验）       | 200                             | 400 非法 UUID、404（含越权）、503 规则集不可用                               |

要点：

- **分级**：S1 枚举/时间戳明文；S2 体格与人口学明文但仅 owner 可读；S3 健康史等加密且默认掩码；S4 特殊类别只写不读。
- **PRD 回补字段（R-PROFILE-002/003）**：
  - `goalCycleWeeks`（S2，4/8/12）：v1.2 起 POST 必填，PATCH 允许补填、禁止清空；
  - `health.cardiovascularSymptoms`（S3，5 个症状枚举）：命中任一项 → `RISK_CARDIOVASCULAR_HISTORY`（high）；
  - `health.doctorRestriction`（S3，restricted + note）：`restricted=true` → `RISK_MEDICAL_RESTRICTION`（high）；
  - `health.surgeryRecencyWeeks`（S3，0–520 周）：`<6` 周 → `RISK_POST_SURGERY` 升为 high，其余 caution。
    以上均写入即触发风险标记，不是仅存字段。
- **同意**：写入 S3/S4 需 `consent.sensitiveProcessingVersion`；未成年需 `consent.guardianConsentVersion`。
- **风险标记**：服务端确定性规则输出 `riskFlags`（`RISK_*`），只做标记与提示，响应固定附 `disclaimer`，不做医疗诊断。
- **错误体**：`{"error":{"code","message","details"?,"requestId"}}`，`code` 为稳定契约。
- **缓存**：所有画像响应 `Cache-Control: no-store`。

### 6.4 账号与会话（R-USER-001）

生产默认 `AUTH_MODE=jwt`：业务接口只接受 `Authorization: Bearer <accessToken>`，`X-User-Id` 不再被采信；`AUTH_MODE=header` 仅限 development/test，其它环境启动即失败。

| 路径                         | 用途                                                   | 成功         | 主要失败                                                       |
| ---------------------------- | ------------------------------------------------------ | ------------ | -------------------------------------------------------------- |
| `POST /api/v1/auth/register` | 邮箱 + 密码注册（10–128 位、含字母与数字、拒绝弱口令） | 201 令牌对   | 400 校验、409 `EMAIL_ALREADY_REGISTERED`                       |
| `POST /api/v1/auth/login`    | 登录                                                   | 200 令牌对   | 400、401 `INVALID_CREDENTIALS`（统一文案）、429 `RATE_LIMITED` |
| `POST /api/v1/auth/refresh`  | 旋转 refresh token                                     | 200 新令牌对 | 400、401（过期/已吊销/重放）                                   |
| `POST /api/v1/auth/logout`   | 登出（仅凭 refresh token，幂等）                       | 204          | 400                                                            |
| `GET /api/v1/auth/me`        | 当前账号                                               | 200          | 401                                                            |
| `DELETE /api/v1/auth/me`     | 注销账号（级联擦除数据 + 吊销令牌 + 幂等回执）         | 200 注销回执 | 401、429 `RATE_LIMITED`                                        |

- 注销（R-USER-002 / BUG-004）：单事务吊销全部 refresh token、级联删除画像/计划/训练数据并物理删除账号；首次返回 `erased=true` 与删除范围/计数，重复调用返回同一 `receiptId` 且 `alreadyErased=true`。
- 注销后旧 access token 立即失效（服务端校验账号仍存在且 `active`）；审计 `account_erasure_log` 为 append-only，只含范围/计数/追踪 ID，不含邮箱、密码哈希与健康明文。
- 注销按「账号 10 分钟 5 次 + IP 10 分钟 20 次」限流（复用登录限流实现，键空间以 `erase:` 前缀隔离），超限 429，配额内重试仍返回同一回执。
- 两类限流的 IP 键取 `req.ip`：缺省 `TRUST_PROXY=loopback` 只信任本机 nginx 单跳回源，`X-Forwarded-For` 取 nginx 追加的真实客户端 IP；未配置可信代理时所有请求会共用反代地址，IP 配额退化为全局共享。
- 画像擦除按 `user_id` 删除**全部**画像（含历史软删行）；`profiles.user_id` 自 0017 起有 `users(id) ON DELETE CASCADE` 外键，账号删除后无法再写入画像。

- access token：JWT/HS256，15 分钟；refresh token：不透明随机串，7 天，服务端只存 SHA-256 摘要。
- refresh 旋转后旧 token 立即失效；旧 token 被重放会吊销该用户全部有效 refresh token。
- 密码用 argon2id 慢哈希（`m=19MiB,t=2,p=1`）；登录失败按「IP + 邮箱」15 分钟 5 次限流。
- 所有 auth 响应 `Cache-Control: no-store`。

历史 demo 数据绑定（只创建/复用对应 `users` 行，不修改 `profiles`/`plans` 的 `user_id`）：

```bash
pnpm --filter @fitpulse/api db:bind-demo-users -- --password '<强密码>' --dry-run
pnpm --filter @fitpulse/api db:bind-demo-users -- --password '<强密码>'
# 自定义映射：--user A=<uuid>:<email>（可重复）；映射冲突会整体回滚，避免挂错账号
```

## 7. 环境变量

| 变量                                                  | 必需   | 默认值                           | 说明                                                           |
| ----------------------------------------------------- | ------ | -------------------------------- | -------------------------------------------------------------- |
| `NODE_ENV`                                            | 否     | `development`                    | 运行环境标识                                                   |
| `API_PORT`                                            | 否     | `3000`                           | API 监听端口                                                   |
| `API_HOST`                                            | 否     | `0.0.0.0`                        | API 监听地址；生产建议 `127.0.0.1`，非法 IP/主机名启动失败     |
| `TRUST_PROXY`                                         | 否     | `loopback`                       | Express `trust proxy`：`loopback`=仅信任本机反代，正整数=跳数，`false`=不信任 XFF |
| `APP_VERSION`                                         | 否     | `0.1.0`                          | 探针输出的版本号                                               |
| `WEB_ORIGIN`                                          | 否     | `http://localhost:5173`          | CORS 白名单，逗号分隔                                          |
| `DEPENDENCY_TIMEOUT_MS`                               | 否     | `1500`                           | 探针超时（100–30000）                                          |
| `DATABASE_URL`                                        | **是** | —                                | 缺失直接启动失败                                               |
| `REDIS_URL`                                           | **是** | —                                | 缺失直接启动失败                                               |
| `AUTH_MODE`                                           | 否     | 开发/测试 `header`；生产 `jwt`   | `jwt`=Bearer access token；`header` 仅 development/test        |
| `AUTH_JWT_SECRET`                                     | **是** | —                                | HS256 签名密钥，≥32 字符；缺失/过短启动失败                    |
| `AUTH_ACCESS_TOKEN_TTL_SEC`                           | 否     | `900`                            | access token 有效期（60–86400 秒）                             |
| `AUTH_REFRESH_TOKEN_TTL_SEC`                          | 否     | `604800`                         | refresh token 有效期（3600–2592000 秒）                        |
| `PROFILE_ENCRYPTION_KEY`                              | **是** | —                                | base64 的 32 字节密钥；缺失/长度非法启动失败（S3/S4 加密）     |
| `PROFILE_ENCRYPTION_KEY_VERSION`                      | 否     | `1`                              | 当前密钥版本，随密文落库                                       |
| `PROFILE_ENCRYPTION_KEY_PREVIOUS`                     | 否     | —                                | 上一版密钥，仅用于轮换期解密（版本为 `VERSION-1`）             |
| `LLM_ENABLED`                                         | 否     | `false`                          | 是否启用 OpenAI 兼容 LLM 适配层；默认关闭，仅走规则基线        |
| `LLM_BASE_URL`                                        | 启用时 | —                                | 端点基址（如 `https://api.openai.com/v1`）；启用时缺失启动失败 |
| `LLM_API_KEY`                                         | 启用时 | —                                | API Key；启用时缺失启动失败，日志与错误信息永不回显            |
| `LLM_MODEL`                                           | 否     | `gpt-4o-mini`                    | 模型名；按服务商实际模型覆盖                                   |
| `LLM_TIMEOUT_MS`                                      | 否     | `4000`                           | 单次调用预算（100–4000ms），超时自动降级规则基线               |
| `LLM_MAX_TOKENS`                                      | 否     | `2048`                           | 单次响应最大 token 数（128–8192）                              |
| `POSTGRES_USER` / `POSTGRES_PASSWORD` / `POSTGRES_DB` | 否     | `fitpulse` / 占位值 / `fitpulse` | 仅供 compose 使用                                              |

配置加载优先级：`apps/api/.env.local` > `apps/api/.env` > 仓库根 `.env` > 进程环境变量（已存在的进程变量优先）。

## 8. 工程约定与设计取舍

- **单仓库 + pnpm workspace**：当前仅 2 个 Node 包，未引入 Turborepo/Nx，避免过度设计；包数量增长后再评估任务编排。
- **持久层不引入 ORM（ADR-001 D1）**：画像调用面小、健康数据需可审计的参数化 SQL 与 owner 条件，故沿用 `pg` + 显式仓储；后续复杂查询可在仓储内替换为 Kysely。
- **迁移用仓库内置 runner（ADR-001 D2）**：`apps/api/db/migrations/NNNN_*.sql`，带 checksum 校验、advisory lock 与回滚文件；命令 `db:migrate` / `db:rollback` / `db:status` / `db:seed`。
- **测试工具按生态分流**：API 用 Jest + ts-jest（Nest 官方模板一致），Web 用 Vitest（与 Vite 同源、零配置）。
- **共享 `configureApp`**：`main.ts` 与 e2e 复用全局前缀、CORS、ValidationPipe、异常过滤器与请求 ID 中间件，防止测试与运行环境漂移。
- **监听地址可配置**：`API_HOST` 默认 `0.0.0.0`，生产建议 `127.0.0.1`；非法 IP/主机名启动即失败，启动日志以 `server.address()` 打印实际监听地址（端口为 0 或被容器改写时同样准确）。
- **可信代理由配置控制**：`TRUST_PROXY` 默认 `loopback`，在 `configureApp` 中设置 Express `trust proxy`，使限流键取到真实客户端 IP；只接受 `loopback`/跳数/`false`，`true` 等宽松写法直接拒绝启动，避免伪造 `X-Forwarded-For` 绕过配额。
- **ESLint 关闭 `consistent-type-imports`（仅 API）**：NestJS 依赖 `emitDecoratorMetadata`，构造函数注入的类必须以值导入，否则 DI 元数据退化为 `Object`。
- **CI 两个 job**：`quality`（lint/test/build/小程序校验）+ `integration`（起 PG/Redis → 迁移 → 真库 e2e → 启动 API 校验探针），保证 SQL 与探针契约不只在桩环境成立。
- **格式化**：Prettier 统一风格，`pnpm format:check` 可作为 CI 追加门禁（当前未加入 workflow，避免与既有团队规范冲突）。

## 9. 迁入 FitPulse 仓库

> 前置阻塞：当前团队仓库 **FitPulse 无读取权限**，无法确认其现有目录、CI 平台与命名规范。以下步骤在拿到权限后执行，先读目标仓库的 `AGENTS.md` 与根目录结构，再决定合并方式，避免覆盖既有内容。

推荐流程（保留骨架提交历史）：

```bash
# 在骨架仓库工作区
git init -b main
git add .
git commit -m "chore(scaffold): 初始化 FitPulse 单仓库工程底座"

# 克隆目标仓库（需要读权限），把骨架作为额外远端合并
git clone <FitPulse 仓库地址> fitpulse && cd fitpulse
git switch -c feature/T-000-01-monorepo-foundation origin/main
git remote add skeleton /workspace
git fetch skeleton
git merge --allow-unrelated-histories --no-commit skeleton/main

# 按下面的冲突清单处理，然后验证并提交
pnpm install --frozen-lockfile
pnpm verify
git add . && git commit
git push -u origin feature/T-000-01-monorepo-foundation
```

如目标仓库已有同构目录（如已有 `apps/web`），改用文件级合并：

```bash
# 仅复制新增文件，排除本地产物与私密配置
rsync -a --exclude node_modules --exclude dist --exclude coverage \
  --exclude .env --exclude .git --exclude .pnpm-store --exclude '*.tsbuildinfo' \
  /workspace/ <FitPulse 路径>/
```

迁移冲突清单：

| 事项                  | 处理方式                                                                                        |
| --------------------- | ----------------------------------------------------------------------------------------------- |
| 根 `package.json`     | 合并 `scripts` 与 `devDependencies`，不要整文件覆盖                                             |
| `pnpm-workspace.yaml` | 保留目标仓库已有 packages，追加 `apps/api`、`apps/web`                                          |
| `.gitignore`          | 取并集，确保 `.env`、`node_modules`、`dist`、`*.tsbuildinfo` 被忽略                             |
| CI 文件               | 若 FitPulse 使用 GitLab/Jenkins，需把 `.github/workflows/ci.yml` 等价改写，不要并行保留两套门禁 |
| 包名 scope            | 当前为 `@fitpulse/*`，如团队使用其它 scope 需同步改 `package.json` 与根脚本过滤条件             |
| `docs/`               | 目标仓库已有文档时保留其索引，仅追加本骨架新增内容，避免覆盖                                    |
| `pnpm-lock.yaml`      | 必须一并迁移并提交，CI 使用 `--frozen-lockfile`                                                 |
| 小程序 AppID          | `apps/mini/project.config.json` 当前为 `touristappid`，迁入后替换为团队测试号/正式 AppID        |

迁移后验证：`pnpm verify` 通过 + `docker compose -f infra/docker-compose.yml up -d` 后 live/ready 均 200。

## 10. 安全、日志与可观测性

- **数据分级（S1–S4）**：分级决定存储与返回策略（ADR-001 §7）；S3 健康史/用药/伤病/体征/孕产/进食行为整体加密，S4 特殊类别只写不读。
- **字段级加密**：AES-256-GCM，随机 IV，AAD 绑定 `profileId:sensitive_payload` 防跨记录搬运；密钥缺失或长度非法**启动即失败**；支持上一版密钥解密实现轮换。
- **owner 校验下沉**：所有画像读写 SQL 都带 `user_id` 条件，越权与不存在统一返回 404，避免枚举。
- **账号与会话**：密码只存 argon2id 慢哈希；refresh token 只存 SHA-256 摘要且旋转即失效，检测到重放会吊销该用户全部令牌；登录失败统一文案 + 基础限流；`AUTH_MODE=header` 在非 development/test 环境直接拒绝启动。
- **访问审计**：`profile_access_log` 只记录动作、区块名与 `request_id`，不记录字段值；S3 明文读取必留痕。
- **日志脱敏**：`sanitizeForLog` / `redactForLog` / `maskId` 覆盖连接串凭据、长数字与健康字段；日志只输出掩码后的 ID，绝不输出画像内容。
- **错误响应**：统一错误体只含 `code`/`message`/`details`/`requestId`，不含堆栈、SQL、健康数据。
- **缓存**：健康画像响应统一 `Cache-Control: no-store`。
- **密钥管理**：`.env` 被忽略，仅示例文件入库；真实环境由部署平台（建议 KMS/Vault）注入，禁止写入代码、镜像或 CI 日志。
- **CORS**：按 `WEB_ORIGIN` 白名单放行，生产环境必须显式配置，禁止 `*`。
- **计划安全**：任何 AI 生成的训练计划必须先经安全规则引擎校验，并附「非医疗诊断建议」提示；当前仅输出风险标记，计划链路未实现。

## 11. 待确认项

1. **【阻塞迁移】** FitPulse 仓库平台（GitHub/GitLab）、现有目录结构与 CI 规范：需开通读权限后确认。
2. ~~ORM 与迁移工具选型~~ → 已决策：`pg` + 显式仓储 + 内置 SQL runner（ADR-001 D1/D2），**待架构师追认**。
3. ~~API 版本化策略~~ → 已统一 `/api/v1`（健康检查一并迁移，前端/CI 已同步，无旧路径兼容层）。
4. 鉴权方案：已落地邮箱 + 密码的真实账号体系（JWT 15 分钟 + refresh 7 天旋转，`AUTH_MODE=jwt` 生产默认）；微信登录与多设备会话管理未实现，S1–S4 分级与风险规则阈值待安全工程师评审。
5. 小程序技术路线：当前为原生骨架，团队规范同时提到 Taro/uni-app，若统一跨端框架需重搭 `apps/mini`。
6. Docker 与 Compose 在本次验证环境不可用；本地真库验证使用临时内嵌 PostgreSQL 17.5，`infra/docker-compose.yml` 的 `app` profile 仍未实测。
7. Node 基线（>=20.19）与团队 CI 镜像、生产运行时版本是否一致。
8. ~~Swagger/OpenAPI~~ → 已产出静态 OpenAPI 3.1 契约（`docs/tech/R-PROFILE-001-profile-api.openapi.yaml`）；运行时 Swagger UI 与契约自动化测试未接入。
9. **【阻塞】** `docs/product/R-PROFILE-001-健康画像建档PRD.md` 不存在，字段/分级/阈值按团队规范假设推进（见 `docs/tech/R-PROFILE-001-实现假设与阻塞.md`），待产品经理确认后可能调整。
10. 真库 e2e（`test:db`）与 CI 集成 job 的首次线上运行结果待观察（本次仅本地内嵌 PG 验证）。
