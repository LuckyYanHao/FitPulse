"# FitPulse"

> 本节以下内容由 `engineering-foundation` 包按 README 第 9 节文件级合并迁入（T-000-01），原有内容保留在上方。

基于个性化健康画像与多端适配的智能训练计划生成系统 · **阶段 1 工程底座（单仓库）**

> 当前状态：仅有工程骨架与健康检查链路，**尚未实现任何业务功能**（健康画像、计划生成、训练记录均为后续迭代）。
> 合规底线：健康数据属敏感个人信息。本仓库不含任何真实用户数据与真实密钥；探针与日志输出已做脱敏。

## 1. 仓库结构

```text
.
├── apps
│   ├── api                      # NestJS + PostgreSQL + Redis（后端 API）
│   │   ├── src
│   │   │   ├── config           # 环境变量集中读取与启动期校验（fail fast）
│   │   │   ├── database         # PG 连接池 / Redis 客户端（惰性连接 + 优雅关闭）
│   │   │   ├── modules/health   # 存活/就绪探针
│   │   │   ├── app.module.ts
│   │   │   ├── app.setup.ts     # main 与 e2e 共用的全局装配
│   │   │   └── main.ts
│   │   └── test                 # e2e（supertest）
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

| 组件   | 技术                                  | 端口                 |
| ------ | ------------------------------------- | -------------------- |
| API    | NestJS 11 + TypeScript 5.9（Express） | 3000                 |
| Web    | React 18 + TypeScript + Vite 6        | 5173（preview 4173） |
| 小程序 | 微信原生（WXML/WXSS/JS）              | —                    |
| 数据库 | PostgreSQL 16                         | 5432                 |
| 缓存   | Redis 7                               | 6379                 |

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

# 4) 启动 API（watch 模式）
pnpm dev:api
# → http://localhost:3000/api/health

# 5) 另开终端启动 Web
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

| 命令                | 作用                                                | 本次结果（2026-12-17）                                  |
| ------------------- | --------------------------------------------------- | ------------------------------------------------------- |
| `pnpm install`      | 安装工作区依赖                                      | ✅ 通过，706 个包，19.1s（pnpm 10.12.4 / Node 22.23.4） |
| `pnpm lint`         | API + Web ESLint（flat config）                     | ✅ 通过，0 error 0 warning                              |
| `pnpm test`         | API Jest（单测 + e2e）+ Web Vitest                  | ✅ API 3 套件 / 13 用例；Web 2 文件 / 6 用例            |
| `pnpm build`        | API `nest build` + Web `tsc --noEmit && vite build` | ✅ 通过，Web 产物 148.88 kB（gzip 48.62 kB）            |
| `pnpm check:mini`   | 小程序 JSON/JS/页面完整性静态校验                   | ✅ 通过：2 页面 / 5 JSON / 4 JS                         |
| `pnpm verify`       | 上述 lint + test + build + check:mini 串行门禁      | ✅ 通过                                                 |
| `pnpm format:check` | Prettier 格式检查                                   | ✅ 通过                                                 |

运行时 HTTP 实测（API 以 `node apps/api/dist/main.js` 启动，`NODE_ENV=development`）：

```bash
curl -i http://127.0.0.1:3000/api/health
# HTTP/1.1 200 OK
# {"service":"fitpulse-api","version":"0.1.0","environment":"development",
#  "timestamp":"...","uptimeSeconds":5,"status":"ok"}

curl -i http://127.0.0.1:3000/api/health/ready
# HTTP/1.1 503 Service Unavailable
# {"status":"degraded","checks":{
#   "postgres":{"status":"down","latencyMs":7,
#               "detail":"connect ECONNREFUSED ::1:5432; connect ECONNREFUSED 127.0.0.1:5432"},
#   "redis":{"status":"down","latencyMs":2,"detail":"..."}}}
```

> 说明：本次验证环境**没有 Docker**，未启动 PostgreSQL / Redis，因此就绪探针返回 503 属于预期结果；
> 依赖全部可用时返回 200 的分支由 `apps/api/test/health.e2e-spec.ts` 用桩覆盖验证。

Web 实测：`GET http://localhost:5173/` 返回 200，`GET http://localhost:5173/api/health` 经代理返回 200；
无头 Chrome 渲染确认「服务已降级 / 依赖探针 / 接口清单」正常显示（因本机无 PG/Redis，展示降级态）。

## 6. API 契约：健康检查

| 路径                    | 用途                                 | 成功            | 失败                  |
| ----------------------- | ------------------------------------ | --------------- | --------------------- |
| `GET /api/health`       | 存活探针（liveness），进程可用即 200 | 200 `status=ok` | —                     |
| `GET /api/health/live`  | 存活探针别名（供容器 liveness）      | 200 `status=ok` | —                     |
| `GET /api/health/ready` | 就绪探针（readiness），校验 PG/Redis | 200 `status=ok` | 503 `status=degraded` |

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

错误码约定（骨架阶段）：

- `503`：服务存活但依赖不可用（编排系统应暂停向其转发流量）。
- `404`：路径不存在（当前未启用 `/api/v1` 版本前缀，见待确认项）。

设计与安全要点：

- 探针限时（默认 1500ms，`DEPENDENCY_TIMEOUT_MS` 可调），避免拖垮负载均衡健康检查。
- `detail` 仅保留错误摘要，并正则脱敏 `postgresql://`、`redis://` 连接串；不回显账号密码。
- 响应统一 `Cache-Control: no-store`，避免探针结果被缓存。
- 数据连接惰性建立：数据库短暂不可用时进程仍可存活，由 readiness 决定是否接流量。

## 7. 环境变量

| 变量                                                  | 必需   | 默认值                           | 说明                  |
| ----------------------------------------------------- | ------ | -------------------------------- | --------------------- |
| `NODE_ENV`                                            | 否     | `development`                    | 运行环境标识          |
| `API_PORT`                                            | 否     | `3000`                           | API 监听端口          |
| `APP_VERSION`                                         | 否     | `0.1.0`                          | 探针输出的版本号      |
| `WEB_ORIGIN`                                          | 否     | `http://localhost:5173`          | CORS 白名单，逗号分隔 |
| `DEPENDENCY_TIMEOUT_MS`                               | 否     | `1500`                           | 探针超时（100–30000） |
| `DATABASE_URL`                                        | **是** | —                                | 缺失直接启动失败      |
| `REDIS_URL`                                           | **是** | —                                | 缺失直接启动失败      |
| `POSTGRES_USER` / `POSTGRES_PASSWORD` / `POSTGRES_DB` | 否     | `fitpulse` / 占位值 / `fitpulse` | 仅供 compose 使用     |

配置加载优先级：`apps/api/.env.local` > `apps/api/.env` > 仓库根 `.env` > 进程环境变量（已存在的进程变量优先）。

## 8. 工程约定与设计取舍

- **单仓库 + pnpm workspace**：当前仅 2 个 Node 包，未引入 Turborepo/Nx，避免过度设计；包数量增长后再评估任务编排。
- **测试工具按生态分流**：API 用 Jest + ts-jest（Nest 官方模板一致），Web 用 Vitest（与 Vite 同源、零配置）。
- **共享 `configureApp`**：`main.ts` 与 e2e 复用全局前缀与 CORS 配置，防止测试与运行环境漂移。
- **ESLint 关闭 `consistent-type-imports`（仅 API）**：NestJS 依赖 `emitDecoratorMetadata`，构造函数注入的类必须以值导入，否则 DI 元数据退化为 `Object`。
- **CI 两个 job**：`quality`（lint/test/build/小程序校验）+ `integration`（起 PG/Redis，启动 API 并请求 live/ready），保证探针契约不只在桩环境成立。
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

- **不落敏感数据**：健康检查不读取任何用户数据；日志只输出依赖探针失败摘要，且已脱敏。
- **密钥管理**：`.env` 被忽略，仅示例文件入库；真实环境由部署平台注入，禁止写入代码、镜像或 CI 日志。
- **CORS**：按 `WEB_ORIGIN` 白名单放行，生产环境必须显式配置，禁止 `*`。
- **后续待加固**（阶段 1 内排期）：请求 ID 与结构化日志、日志脱敏中间件、Prometheus 指标端点、全局异常过滤与统一响应体、DTO 校验（`class-validator`）、鉴权与权限最小化。
- **计划安全**：任何 AI 生成的训练计划必须先经安全规则引擎校验，并附「非医疗诊断建议」提示；当前骨架未包含该链路。

## 11. 待确认项

1. **【阻塞迁移】** FitPulse 仓库平台（GitHub/GitLab）、现有目录结构与 CI 规范：需开通读权限后确认。
2. ORM 与迁移工具选型（Prisma / TypeORM / 纯 SQL + node-pg-migrate）：影响后续表结构与迁移目录，需架构师决策（ADR）。
3. API 版本化策略：当前健康检查位于 `/api/*`，是否统一改为 `/api/v1/*`。
4. 鉴权方案（JWT / 微信登录 / 手机号验证码）与健康数据分级、加密、脱敏规范，需安全工程师评审。
5. 小程序技术路线：当前为原生骨架，团队规范同时提到 Taro/uni-app，若统一跨端框架需重搭 `apps/mini`。
6. Docker 与 Compose 在本次验证环境不可用，`infra/docker-compose.yml` 的 `app` profile 未实测，需在具备 Docker 的机器上跑通。
7. Node 基线（>=20.19）与团队 CI 镜像、生产运行时版本是否一致。
8. 是否需要在本仓库引入 Swagger/OpenAPI 文档与契约测试（与前端对齐接口）。
