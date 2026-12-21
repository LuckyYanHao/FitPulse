# ADR-001：健康画像持久化、迁移工具与 API 版本化

| 项       | 内容                                                                           |
| -------- | ------------------------------------------------------------------------------ |
| 状态     | 已采纳（Accepted）                                                             |
| 日期     | 2026-12-18                                                                     |
| 决策人   | 后端（代技术负责人决策，待架构师追认）                                         |
| 关联需求 | R-PROFILE-001（健康画像建档）                                                  |
| 关联任务 | T-001-01 ~ T-001-06（分支 `feature/R-PROFILE-001-profile-api`）                |
| 取代     | 无（补齐 README 第 11 节待确认项 2、3、4 与 `docs/README.md` 待补 ADR 的空白） |

> 说明：本文同时补上仓库中缺失的 `docs/tech/ADR-001`（原目录仅有 `.gitkeep`）。
> 所有未决技术选择由后端按「最小充分变更 + 合规优先」原则自行决策，决策依据与代价见下文，供架构师追认或推翻。

## 1. 背景

- 现有 `apps/api` 只有健康检查链路，数据访问直接用 `pg` 连接池（`PG_POOL`），没有 ORM、没有迁移、没有 DTO 校验、没有统一错误体、没有版本化前缀。
- R-PROFILE-001 需要落地健康画像的创建 / 读取 / 更新，涉及**敏感个人信息**（健康史、用药、伤病等），必须满足字段级加密、日志脱敏、owner 校验、可审计。
- `docs/product/R-PROFILE-001-健康画像建档PRD.md` 与 `docs/tech/ADR-001` 在实施时**均不存在**（目录仅有 `.gitkeep`），已按团队规范给出合理假设并记录在 [R-PROFILE-001-实现假设与阻塞.md](./R-PROFILE-001-实现假设与阻塞.md)。

## 2. 决策一览

| 编号 | 决策项         | 结论                                                                  |
| ---- | -------------- | --------------------------------------------------------------------- |
| D1   | ORM / 数据访问 | 不引入 ORM，使用 `pg` 参数化 SQL + 显式仓储层（Repository）           |
| D2   | 迁移工具       | 仓库内置轻量迁移 runner（`apps/api/scripts/migrate.mjs`）+ 编号 SQL   |
| D3   | API 版本化     | 全局前缀统一为 `/api/v1`，健康检查一并迁移，不做旧路径兼容层          |
| D4   | 身份与 owner   | `IdentityGuard` + `X-User-Id`（UUID）开发态身份；生产默认 fail-closed |
| D5   | 敏感字段加密   | AES-256-GCM 字段级加密（envelope 字符串），AAD 绑定 profileId + 字段  |
| D6   | 数据分级 S1–S4 | 见第 7 节分级表，分级决定存储方式、返回策略、日志策略                 |
| D7   | 风险标记       | 纯函数规则引擎，只做「标记 + 提示」，不做任何医疗诊断                 |
| D8   | 校验与错误契约 | `class-validator` + 全局 `ValidationPipe`，统一错误响应体与错误码     |

## 3. D1：为何不用 Prisma / TypeORM

**结论**：沿用现有 `pg` 连接池，手写参数化 SQL；用 TypeScript 接口 + 显式映射函数保证类型安全。

**理由**

1. 调用面极小：本切片只有「按 user 唯一键查询 / 按 id + owner 查询 / 插入 / 乐观锁更新 / 审计追加」5 类语句，ORM 的价值（关系图、复杂 join、自动迁移）用不上。
2. 合规可控：健康数据需要字段级加密、读取审计、`WHERE user_id` 强制租户隔离。手写 SQL 能让安全评审逐条看到参数化与 owner 条件，避免 ORM 隐式生成的查询绕过 owner 约束。
3. 交付风险低：Prisma 需要下载查询引擎二进制并在 CI 生成 client，TypeORM 需要实体与迁移双份维护；当前 CI（GitHub Actions + `--frozen-lockfile`）对手写 SQL 零额外成本，`pg` 已在依赖中。
4. 演进留口：若后续出现复杂分析查询，可在仓储层内部替换为 Kysely 等类型化查询构建器，领域层与 HTTP 契约不受影响。

**代价与缓解**

- 无自动 DDL 与实体同步：由迁移文件 + `db:status` 兜底（D2）。
- 行到领域对象的映射易错：`profile.mapper` 集中处理，并有仓储单元测试断言列名与参数顺序。
- 需要人工维护 SQL 索引：在迁移文件中显式声明，并在本文第 8 节列索引用途。

## 4. D2：迁移工具为仓库内置 runner

**结论**：`apps/api/db/migrations/NNNN_name.sql`（正向）+ `NNNN_name.down.sql`（回滚），由 `apps/api/scripts/migrate.mjs` 执行。

**机制**

- 元数据表 `schema_migrations(version, checksum, applied_at)`；已应用迁移的 checksum 变化直接报错，防止「改历史迁移」导致环境漂移。
- 执行前取 `pg_advisory_lock`，避免多实例并发迁移；单文件在事务内执行，失败整体回滚。
- 命令：`pnpm --filter @fitpulse/api db:migrate | db:rollback | db:status | db:seed`。
- 种子数据仅 `db/seeds/*.sql`，且 `NODE_ENV=production` 时拒绝执行。

**理由**：不新增依赖、SQL 可被 DBA/安全评审直接阅读、CI 中无额外引擎安装成本。
**代价**：无自动 diff/生成能力，复杂改表需手写；当迁移数量超过约 50 个或出现多环境分支时，再评估 `node-pg-migrate`（已记入遗留项）。

## 5. D3：API 统一 `/api/v1`

**结论**：`app.setGlobalPrefix('api/v1')`。健康检查迁移为 `/api/v1/health`、`/api/v1/health/live`、`/api/v1/health/ready`。
**连带变更**：`apps/web` 的 `api/health.ts` 与展示清单、`apps/mini/utils/request.js`、CI 的 curl 步骤、README 同步更新；**不保留** `/api/health` 别名（骨架阶段无外部消费者，兼容层会制造两套契约）。
**理由**：业务接口必须版本化，避免后续 `/api/v2` 时健康检查与业务接口前缀不一致；MVP 阶段改造成本最低。

## 6. D4 / D5：身份与加密

**D4 身份**：真实账号体系已由 R-USER-001 落地（`feature/R-USER-001-auth`），本节保留原始决策与迁移关系：

- `IdentityGuard` 统一产出 `{ userId }`：`AUTH_MODE=jwt`（生产默认）从 `Authorization: Bearer <access token>` 解析；`AUTH_MODE=header` 仅 development/test 可用，从 `X-User-Id` 读取 UUID。
- `AUTH_MODE=header` 在非 development/test 环境**拒绝启动**（不再只是拒绝请求），杜绝把开发态身份头带上生产；`AUTH_JWT_SECRET` 缺失或少于 32 字符同样拒绝启动。
- access token 为 HS256 JWT（15 分钟），refresh token 为不透明随机串（7 天、服务端只存 SHA-256 摘要），刷新即旋转、旧令牌重放会吊销该用户全部令牌。
- owner 校验在数据访问层完成：所有查询/更新都以 `id + user_id + deleted_at IS NULL` 为条件，越权与不存在统一返回 `404 PROFILE_NOT_FOUND`，避免枚举他人画像。
- 替换真实鉴权时只改 guard（产出 `{ userId }`），服务与仓储不动。

**D5 加密**：

- 算法 AES-256-GCM，随机 96-bit IV，认证标签 128-bit；envelope 形如 `v1.<keyVersion>.<iv>.<tag>.<ciphertext>`（base64url）。
- AAD 固定为 `<profileId>:<fieldName>`，防止把 A 用户的密文搬到 B 用户或另一字段复用。
- 密钥来自环境变量 `PROFILE_ENCRYPTION_KEY`（base64，32 字节），**缺失或长度非法启动即失败**；`PROFILE_ENCRYPTION_KEY_PREVIOUS` 仅用于解密旧数据，实现平滑轮换；`PROFILE_ENCRYPTION_KEY_VERSION` 标记当前密钥版本，随密文落库。
- 明文只存在于进程内存，绝不写入日志、异常信息、审计表与 HTTP 响应（S4 除外，见第 7 节）。

## 7. D6：数据分级 S1–S4 与处理策略

| 级别 | 定义              | 本切片字段（示例）                                                                          | 存储                 | 默认响应                                                                             | 日志                   |
| ---- | ----------------- | ------------------------------------------------------------------------------------------- | -------------------- | ------------------------------------------------------------------------------------ | ---------------------- |
| S1   | 内部/低敏，可枚举 | `goal`、`experienceLevel`、`sessionsPerWeek`、`sessionMinutes`、`status`、时间戳、`version` | 明文列               | 明文                                                                                 | 可记录（不含自由文本） |
| S2   | 一般个人信息      | `birthYear`、`sex`、`heightCm`、`weightKg`、`bodyFatPct`、`waistCm`、`restingHeartRate`     | 明文列               | 明文（仅 owner 可读）                                                                | 只记字段名，不记值     |
| S3   | 敏感健康信息      | `conditions`、`medications`、`injuries`、`vitals`、`reproductive`、`eatingBehavior`         | 加密（整体 payload） | 默认掩码为 `{present,count}`；`includeSensitive=true` 且已签署敏感数据同意后返回明文 | 绝不记录               |
| S4   | 特殊类别/高危     | `specialCategories`（残疾、传染病、精神心理、基因检测）                                     | 加密（同一 payload） | **永不返回明文**，仅 `{present:true}`                                                | 绝不记录               |

- S3/S4 共用 `profiles.sensitive_payload`（密文），避免为高危字段单独建列而扩大泄露面；`sensitive_key_version` 记录密钥版本。
- `includeSensitive=true` 时写 `profile_access_log`（`profile.read_sensitive`），审计只记字段名与请求 ID。
- 依据：《个人信息保护法》敏感个人信息需单独同意 → 请求体 `consent.sensitiveProcessingVersion` 必填（存在 S3/S4 数据时）；未成年人 → `RISK_UNDERAGE` 标记需监护人同意。

## 8. D7 / D8：风险标记与契约

**D7**：`risk-rules.ts` 为纯函数（无 IO、无随机），输入画像摘要，输出 `RiskFlag[]`：

- 只输出 `code` / `severity` / `message` / `requiresMedicalClearance` / `requiresGuardianConsent` / `sourceFields`。
- `message` 统一使用「已记录…标记 / 建议由专业人员评估」措辞，**不出现任何疾病判断结论**，响应固定附 `disclaimer`。
- 规则可枚举、可单测；阈值均为保守配置，后续由安全工程师评审调参。

**D8**：统一错误体

```json
{
  "error": {
    "code": "VALIDATION_ERROR",
    "message": "请求参数校验失败",
    "details": [{ "field": "heightCm", "message": "heightCm 必须在 120-230 之间" }],
    "requestId": "5f0c1d3e-..."
  }
}
```

错误码：`VALIDATION_ERROR`(400)、`UNAUTHENTICATED`(401)、`CONSENT_REQUIRED`(400)、`SENSITIVE_CONSENT_REQUIRED`(403)、`PROFILE_NOT_FOUND`(404)、`PROFILE_ALREADY_EXISTS`(409)、`VERSION_CONFLICT`(409)、`INTERNAL_ERROR`(500)。每个请求带 `X-Request-Id`，与日志、审计表可关联。

### 数据库索引

| 表                   | 索引                                         | 用途                          |
| -------------------- | -------------------------------------------- | ----------------------------- |
| `profiles`           | `UNIQUE(user_id)`                            | 一人一份画像；创建冲突检测    |
| `profiles`           | `(updated_at DESC) WHERE deleted_at IS NULL` | 运营/同步增量拉取（软删过滤） |
| `profile_risk_flags` | `PRIMARY KEY(profile_id, code)`              | 幂等 upsert，避免重复标记     |
| `profile_access_log` | `(profile_id, created_at DESC)`              | 按画像审计追溯                |
| `profile_access_log` | `(actor_user_id, created_at DESC)`           | 按用户查访问行为（合规自查）  |

## 9. 后果

**正面**：依赖零增加（仅新增校验库）、迁移与 SQL 可审计、加密与审计在数据层强制、契约先行便于前端并行。
**负面 / 风险**：

1. 手写 SQL 与映射的维护成本；后续复杂查询需评估 Kysely。
2. `X-User-Id` 仅为开发/测试态身份：R-USER-001 后该模式在 production/staging 会**拒绝启动**，仍有开发者本地误用的风险，需靠配置评审兜底。
3. S3/S4 合并加密 payload 使「只更新一个健康字段」需要读改写（已用乐观锁 + 事务覆盖）。
4. 加密后无法对 S3/S4 做数据库模糊检索；若后续需要检索，应引入基于 HMAC 的盲索引（记录为遗留项）。

## 10. 待确认项（交架构师 / 安全工程师）

1. 是否追认「不引入 ORM」与「自研迁移 runner」，或要求切换 `node-pg-migrate`。
2. 密钥托管方案（KMS / Vault / 云密钥管理）与轮换周期；当前仅环境变量注入。
3. R-USER-001 已落地 JWT 鉴权；生产 `AUTH_JWT_SECRET` 的托管/轮换方式与旧 demo 数据的账号绑定窗口待确认。
4. S3/S4 分级是否与安全工程师的分级规范一致（本 ADR 第 7 节为后端初版，待评审定稿）。

## 11. 变更记录

### 2026-12-18 · R-PROFILE-002 契约缺口补齐（兼容性变更）

- **新增 S3 字段** `health.cardiovascularSymptoms`（PRD F-HEALTH-03），随 S3 整体加密存于
  `profiles.sensitive_payload`，**不新增明文列**（避免症状泄露）；旧 payload 缺该键时回退为空数组。
- **新增 S2 字段** `profiles.goal_cycle_weeks`（PRD F-GOAL-03，4/8/12，可为 NULL），迁移 `0004` 增加列与 CHECK 约束。
- **安全语义**：任一症状命中即产出 `RISK_CARDIOVASCULAR_HISTORY`（high，`requiresMedicalClearance=true`），
  与心血管病史合并为同一风险码、不重复标记，供计划模块阻断高强度训练。
- **兼容策略**：两个字段均为选填，已有字段不改名、不改语义；`goalCycleWeeks` 是否按 PRD 收敛为必填待产品确认。
- 细节见 [R-PROFILE-002-契约补齐说明.md](./R-PROFILE-002-契约补齐说明.md)。

### 2026-12-18 · R-PROFILE-003 安全字段补齐（兼容性变更）

- 新增 S3 字段 `health.doctorRestriction`（PRD F-HEALTH-08）与 `health.surgeryRecencyWeeks`（TBD-11），
  继续随 S3 整体加密、不新增明文列；新增风险码 `RISK_MEDICAL_RESTRICTION`（high），
  术后 <6 周将 `RISK_POST_SURGERY` 升为 high（阈值 6 周沿用 PRD 现值并标注待安全评审）。
- `goalCycleWeeks` 按 D-02/TBD-14 收敛：`POST` 必填、`PATCH` 允许补填但禁止清空；数据库列仍可空以兼容存量。
- 迁移 `0005` 新增 `profiles.sensitive_schema_version`（payload 结构版本，写入为 3）。
- 细节见 [R-PROFILE-003-安全字段补齐说明.md](./R-PROFILE-003-安全字段补齐说明.md)。
