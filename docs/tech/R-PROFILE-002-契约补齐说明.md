# R-PROFILE-002：健康画像契约缺口补齐说明

| 项       | 内容                                                                    |
| -------- | ----------------------------------------------------------------------- |
| 状态     | 已实现（待产品/安全评审）                                               |
| 日期     | 2026-12-18                                                              |
| 关联 PRD | `docs/product/R-PROFILE-001-健康画像建档PRD.md`：F-HEALTH-03、F-GOAL-03 |
| 关联分支 | `feature/R-PROFILE-002-contract-gap`（基线 `main@6b200a3`）             |
| 触发原因 | 小程序端联调发现契约缺少心血管症状与目标周期字段                        |

## 1. 缺口与处置

| PRD 条目    | PRD 要求                                                                                          | 契约原状 | 本次处置                                                                                                                                            |
| ----------- | ------------------------------------------------------------------------------------------------- | -------- | --------------------------------------------------------------------------------------------------------------------------------------------------- |
| F-HEALTH-03 | 心血管症状多选（胸痛/胸闷/心悸/晕厥/运动中呼吸困难），S3，命中任一项 → RED-CARDIO，阻断高强度计划 | 无字段   | 新增 `health.cardiovascularSymptoms`；命中任一项即产生 `RISK_CARDIOVASCULAR_HISTORY`（high，`requiresMedicalClearance=true`），供计划模块阻断高强度 |
| F-GOAL-03   | 目标周期 4/8/12 周，必填，S2                                                                      | 无字段   | 新增 `goalCycleWeeks`（4/8/12）；创建/更新/回显全链路打通                                                                                           |

**安全优先**：F-HEALTH-03 不是「只存字段」——症状写入后风险规则立即重算，风险标记落 `profile_risk_flags`，
`requiresMedicalClearance=true` 供计划生成链路拦截；响应固定附非医疗诊断提示。

## 2. 字段定义

| 字段                            | 位置     | 分级 | 类型/取值                                                                                             | 必填性                                     |
| ------------------------------- | -------- | ---- | ----------------------------------------------------------------------------------------------------- | ------------------------------------------ |
| `health.cardiovascularSymptoms` | 健康区块 | S3   | `chest_pain` / `chest_tightness` / `palpitations` / `syncope` / `exertional_dyspnea`，最多 5 项、去重 | 选填；`[]` 或 `null` 表示「以上皆无」/清空 |
| `goalCycleWeeks`                | 顶层     | S2   | `4` / `8` / `12`                                                                                      | 选填；未提供为 `null`，更新时 `null` 清空  |

- 存储：症状随 S3 整体加密进 `profiles.sensitive_payload`（**不新增明文列**，避免症状泄露）；目标周期新增明文列 `profiles.goal_cycle_weeks`（S2）。
- 返回：症状默认掩码 `{present,count}`，`includeSensitive=true` 且已存敏感数据同意时返回明文；目标周期明文回显。

## 3. 向后兼容

1. 已有字段一律不改名、不改语义；两个新字段均为选填，旧客户端不传也能正常创建/更新。
2. 旧版加密 payload 缺少 `cardiovascularSymptoms` 时，解码回退为空数组（`profile.mapper.spec.ts` 覆盖）。
3. 存量画像 `goal_cycle_weeks` 为 `NULL`，响应为 `null`；前端可提示补填。
4. PRD 将 `goalCycleWeeks` 标为必填，但**强行必填会破坏既有客户端**；契约暂按选填受理，
   收敛为必填需产品经理与前端确认（见第 6 节）。

## 4. 变更清单

| 层     | 变更                                                                                                                           |
| ------ | ------------------------------------------------------------------------------------------------------------------------------ |
| 契约   | `docs/tech/R-PROFILE-001-profile-api.openapi.yaml`（v1.1.0）：新增 2 字段、1 个枚举、分级与假设标注                            |
| 领域   | `profile.types.ts`（`CARDIOVASCULAR_SYMPTOMS`、`GOAL_CYCLE_WEEKS`）、`risk-rules.ts`、`sensitivity.ts`、`profile.presenter.ts` |
| DTO    | `HealthDto.cardiovascularSymptoms`、`CreateProfileDto/UpdateProfileDto.goalCycleWeeks`                                         |
| 服务   | 创建/合并/差异审计纳入新字段；症状清空后风险标记整体重算                                                                       |
| 持久化 | `profile.mapper.ts`（兼容解码）、`pg-profile.repository.ts`（SQL 参数与列）                                                    |
| 迁移   | `0004_add_goal_cycle_and_cardio_contract.sql`（+ `.down.sql`）                                                                 |
| 测试   | 风险规则、presenter、service、HTTP e2e、真库 e2e、mapper 兼容解码                                                              |

## 5. 验证

| 验证项                                | 结果                                                                 |
| ------------------------------------- | -------------------------------------------------------------------- |
| `pnpm --filter @fitpulse/api test`    | 10 套件 / 78 通过（5 个真库用例默认跳过）                            |
| `pnpm --filter @fitpulse/api test:db` | 5/5 通过（PostgreSQL 17.5，含「仅症状也触发标记」与 CHECK 约束兜底） |
| `pnpm verify`                         | 通过                                                                 |
| 迁移                                  | `0004` 应用成功，`db:status` 显示 4 个已应用                         |

风险码触发用例：

- 5 个症状逐项命中 → 均产生 `RISK_CARDIOVASCULAR_HISTORY`（high，需医疗许可）。
- 症状 + 心血管病史同时存在 → 只产生 1 条标记，`sourceFields` 同时包含 `health.cardiovascularSymptoms` 与 `health.conditions`。
- 症状数组为空 → 不产生标记；清空症状后标记同步移除。
- 未同意敏感数据处理时提交症状 → 400 `CONSENT_REQUIRED`，且不落库。

## 6. 待确认（不阻塞本次交付）

1. `goalCycleWeeks` 是否按 PRD 收敛为必填（会破坏旧客户端，需产品与前端共同确认发布节奏）。
2. 症状词表是否与安全工程师的受控词表一致；是否需要「症状频率/持续时间」等更细字段。
3. 计划模块消费 `requiresMedicalClearance=true` 的拦截策略（当前仅输出标记，计划链路未实现）。
