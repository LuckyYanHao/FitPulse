# ADR-005 OpenAI 兼容 LLM 适配层

| 项目     | 内容                                                               |
| :------- | :----------------------------------------------------------------- |
| 编号     | ADR-005                                                            |
| 状态     | 已采纳（阶段 1 MVP 实现）                                          |
| 日期     | 2026-12-23                                                         |
| 提案     | 后端                                                               |
| 决策人   | 技术负责人；安全工程师（数据出站与降级条款，一票否决权）           |
| 决策类型 | 技术选型、架构方案（团队规范 4.4）                                 |
| 关联     | R-PLAN-001、rules-v1 安全规则集、ADR-001 D4/D5、PRD 10.2/10.3/11.2 |

## 结论先行

| 项       | 结论                                                                                                                           |
| :------- | :----------------------------------------------------------------------------------------------------------------------------- |
| 适配方式 | 新增 `LlmPlanPort` 的 OpenAI 兼容实现，走 `POST {LLM_BASE_URL}/chat/completions`                                               |
| 默认状态 | `LLM_ENABLED=false`，不发起任何外部请求，计划来源固定 `rule_baseline`                                                          |
| 启用条件 | `LLM_ENABLED=true` 且配置 `LLM_BASE_URL`、`LLM_API_KEY`；缺失时启动期 fail-closed                                              |
| 出站数据 | 只发送脱敏约束：目标、周期、频次、时长、经验、限制等级、允许动作白名单、安全上限                                               |
| 入站校验 | JSON Schema → 服务端动作库回填 → `plan.validator` → `text.validator` → 规则引擎复核                                            |
| 失败策略 | 超时/429/5xx/非 JSON/Schema 不合法/规则不通过一律降级规则基线，记录稳定 `fallbackReason`                                       |
| 可观测   | `generationMeta.generationSource` 记录 `llm` / `rule_baseline`；日志只含 traceId、model、耗时、原因码，绝不含 Key 与提示词正文 |
| 回滚     | 将 `LLM_ENABLED` 设为 `false` 并重启即可，无需改代码、迁移数据或改前端                                                         |

## 一、背景

R-PLAN-001 已按「LLM 生成 + 规则基线兜底 + 安全规则引擎硬校验」三段式实现，但此前只有 `StubLlmPlanGenerator`：LLM 端口始终返回 `null`，所有计划都来自确定性规则基线。为了让接入方**只提供兼容 OpenAI 的 Key 就能开启**，需要把端口替换为可配置的真实 HTTP 适配器，同时保持以下红线不变：

1. 不得把 S3/S4 健康原文（姓名、症状、病史、用药、孕产、特殊类别）发往外部 LLM；
2. LLM 输出默认不可信，必须经过与基线相同的安全校验；
3. 任何 LLM 故障都不得降低安全约束，也不得返回未校验计划；
4. 默认关闭，关闭时不产生外部依赖、不改变现有规则基线行为。

## 二、决策

### 2.1 端口与实现

- 端口：`apps/api/src/modules/plan/llm/llm-plan.port.ts` 的 `LlmPlanPort`；
- 默认实现：`StubLlmPlanGenerator`（返回 `null`）；
- 启用实现：`OpenAiCompatibleLlmPlanGenerator`，仅当 `LLM_ENABLED=true` 且 `LLM_BASE_URL`、`LLM_API_KEY`、`LLM_MODEL` 均存在时由 `PlanModule` 装配；
- 出站网关仍为 `LlmPlanClient`，统一负责脱敏、超时与降级原因归类。

### 2.2 环境变量

| 变量             | 默认          | 说明                                                            |
| :--------------- | :------------ | :-------------------------------------------------------------- |
| `LLM_ENABLED`    | `false`       | 总开关；`false` 或缺省时只走规则基线                            |
| `LLM_BASE_URL`   | —             | OpenAI 兼容端点基址，如 `https://api.openai.com/v1`；启用时必填 |
| `LLM_API_KEY`    | —             | API Key；启用时必填，错误信息与日志永不回显                     |
| `LLM_MODEL`      | `gpt-4o-mini` | 模型名，按服务商实际模型覆盖                                    |
| `LLM_TIMEOUT_MS` | `4000`        | 单次调用预算，范围 100–4000ms                                   |
| `LLM_MAX_TOKENS` | `2048`        | 单次响应最大 token 数，范围 128–8192                            |

启动期校验（`apps/api/src/config/configuration.ts`）：

- `LLM_ENABLED=true` 且缺 `LLM_BASE_URL` → 抛错并拒绝启动；
- `LLM_ENABLED=true` 且缺 `LLM_API_KEY` → 抛错并拒绝启动；
- `LLM_BASE_URL` 仅允许 `http/https`，非法协议拒绝启动；
- `LLM_ENABLED=false` 时上述变量缺失不报错，行为与现状一致。

### 2.3 请求与提示词

请求体固定包含：

```json
{
  "model": "<LLM_MODEL>",
  "temperature": 0.2,
  "max_tokens": "<LLM_MAX_TOKENS>",
  "response_format": { "type": "json_object" },
  "messages": [
    { "role": "system", "content": "<静态系统提示 + JSON Schema>" },
    { "role": "user", "content": "<脱敏约束 JSON>" }
  ]
}
```

用户消息只包含：

```ts
{
  goal, planWeeks, sessionsPerWeek, sessionMinutes,
  experienceLevel, restrictionLevel,
  allowedExerciseIds,
  safetyLimits: {
    maxRpe, maxHrPct, maxSessionsPerWeek, maxSessionMinutes,
    forbiddenTags, percent1RMEnabled
  }
}
```

不发送姓名、手机号/邮箱、`profileId`/`userId`、出生年份、性别、BMI、风险码、伤病部位、体征、症状、病史、用药、孕产、特殊类别。相比 rules-v1 `promptOutbound.allowedSections`，本实现省略了年龄/性别/BMI/风险码/伤病/体征，仅保留并补充生成必需的周期、白名单与安全上限字段。`LlmPlanClient` 在出站前仍执行 rules-v1 `promptOutbound.detectors` 正则扫描，命中即阻断调用并降级。

### 2.4 响应校验与安全回填

LLM 只能输出结构化计划骨架：

- 根节点仅 `weeks` 与 `explanations`；
- 动作只提交 `exerciseId`、组次/时长、强度、休息、备注；
- **不得输出**动作名称、安全标签、禁忌标记、替代动作，这些由服务端动作库按 `exerciseId` 回填；
- 响应经严格 JSON Schema（`additionalProperties=false`）校验，多余字段、非法枚举、未知动作均视为失败；
- 回填后依次执行 `validatePlan`（rules-v1 cycleValidation / EV-01～EV-10）、`sanitizeExplanations`、`validatePlanText`；
- 任一环节不通过 → 降级规则基线，且最终计划再次经过同一套校验；基线失败才返回 503。

### 2.5 降级矩阵

| 故障                              | `fallbackReason`             | 处理                      |
| :-------------------------------- | :--------------------------- | :------------------------ |
| 总开关关闭                        | `llm_disabled`               | 不调用 HTTP，直接规则基线 |
| 启用但配置不完整（模型缺失等）    | `llm_not_configured`         | 不调用 HTTP，直接规则基线 |
| 约束要求强制基线                  | `llm_skipped_by_constraints` | 不调用 HTTP，直接规则基线 |
| 出站脱敏检测命中                  | `llm_prompt_leak_blocked`    | 阻断调用并告警，降级基线  |
| 超过 `LLM_TIMEOUT_MS`             | `llm_timeout`                | 中止请求，降级基线        |
| HTTP 429                          | `llm_http_429`               | 降级基线                  |
| HTTP 5xx                          | `llm_http_5xx`               | 降级基线                  |
| 其他非 2xx                        | `llm_http_error`             | 降级基线                  |
| 响应信封/内容非 JSON              | `llm_invalid_json`           | 降级基线                  |
| 缺少 `choices[0].message.content` | `llm_invalid_response`       | 降级基线                  |
| JSON Schema 不合法                | `llm_schema_invalid`         | 降级基线                  |
| 端口返回空                        | `llm_empty_result`           | 降级基线                  |
| 规则/文案校验不通过               | `llm_plan_rejected`          | 降级基线                  |
| 网络异常等未预期错误              | `llm_unexpected_error`       | 降级基线                  |

生成成功的计划：`generationMeta.generationSource=llm`，且不含 `fallbackReason`；降级计划：`generationSource=rule_baseline` 并带上述原因码。

### 2.6 日志与密钥

- 不记录 `LLM_API_KEY`、`Authorization` 头、提示词正文、模型响应正文；
- 只记录 `traceId`、`model`、耗时、`promptDigest`（SHA-256 前 16 位）与稳定原因码；
- 启动日志只打印模型名，不打印端点查询串或密钥；
- 错误信息只提示缺失变量名，不回显变量值。

## 三、切换与回滚

### 3.1 从规则基线切到 LLM

1. 由密钥管理平台注入 `LLM_BASE_URL`、`LLM_API_KEY`、`LLM_MODEL`；
2. 设置 `LLM_ENABLED=true`；
3. 重启 API（启动期会校验配置，缺失 `LLM_BASE_URL`/`LLM_API_KEY` 会直接失败）；
4. 调用 `POST /api/v1/plans`，检查响应 `generationMeta.generationSource` 是否为 `llm`，并观察 `fallbackReason` 分布。

### 3.2 回滚到规则基线

- 将 `LLM_ENABLED=false` 并重启即可；无需改代码、无需数据库迁移、无需前端配合；
- 已生成的 LLM 计划仍可按原 `generator` 读取；需要重新生成时再调用生成接口；
- 应急时也可保持 `LLM_ENABLED=true` 但清空/错误配置 `LLM_BASE_URL` 使启动失败，从而阻断整个实例（不推荐，优先用总开关）。

### 3.3 一旦提供 Key 需要改哪些环境变量

至少修改：

```bash
LLM_ENABLED=true
LLM_BASE_URL=https://<服务商域名>/v1
LLM_API_KEY=<由密钥管理平台注入，不写入仓库>
LLM_MODEL=<服务商模型名>
```

可选：`LLM_TIMEOUT_MS`（默认 4000）、`LLM_MAX_TOKENS`（默认 2048）。

## 四、测试

`apps/api/src/modules/plan/llm/openai-compatible-llm.generator.spec.ts` 使用本地 mock HTTP server 覆盖：

- 正常生成：返回 `generator=llm`，并断言请求只含脱敏字段，不含 S3 原文、画像 ID、出生年份、性别、病史/用药字段；
- 非 JSON：降级 `llm_invalid_json`；
- Schema 不合法：降级 `llm_schema_invalid`；
- 规则复核不通过（RPE 超上限）：降级 `llm_plan_rejected`；
- 超时：在预算内降级 `llm_timeout`；
- 429 / 500：分别降级 `llm_http_429` / `llm_http_5xx`；
- 禁用态：零 HTTP 请求，直接 `rule_baseline` + `llm_disabled`；
- 日志捕获：断言不含 API Key、S3 原文与提示词正文。

## 五、取舍与待确认项

| 项         | 取舍 / 待确认                                                                                        |
| :--------- | :--------------------------------------------------------------------------------------------------- |
| 重试       | 当前按「失败即降级」实现，不重试；PRD 10.2 的「1 次修正重试」留待后续迭代评估（会增加时延与成本）    |
| 模型默认值 | `gpt-4o-mini` 仅为通用默认，接入非 OpenAI 服务商时必须显式设置 `LLM_MODEL`                           |
| 兼容性     | 依赖服务商支持 `response_format=json_object`；不支持时通常返回非 JSON 或 Schema 失败，会自动降级基线 |
| 成本       | 未见真实调用量基线，需上线后按 `generationSource`/`fallbackReason` 指标监控 token 成本与降级率       |
| 提示词版本 | 当前沿用 `prompt-v1`；提示词结构变化需升 `promptVersion` 并同步安全评审                              |
