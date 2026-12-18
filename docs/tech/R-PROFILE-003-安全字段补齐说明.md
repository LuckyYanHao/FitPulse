# R-PROFILE-003：安全字段补齐说明（F-HEALTH-08 / 术后周数 / 目标周期收敛）

| 项       | 内容                                                                                         |
| -------- | -------------------------------------------------------------------------------------------- |
| 状态     | 已实现（待安全工程师评审阈值）                                                               |
| 日期     | 2026-12-18                                                                                   |
| 关联 PRD | `R-PROFILE-001-健康画像建档PRD.md` v0.2：F-HEALTH-04、F-HEALTH-08、F-GOAL-03、TBD-11、TBD-14 |
| 关联分支 | `feature/R-PROFILE-003-safety-fields`（基线 `main@d864368`）                                 |
| 前置     | R-PROFILE-001（基线契约）、R-PROFILE-002（心血管症状/目标周期）                              |

## 1. 补齐内容

| 需求                     | 本次实现                                                                                              | 分级 |
| ------------------------ | ----------------------------------------------------------------------------------------------------- | ---- |
| F-HEALTH-08 医生限制运动 | `health.doctorRestriction = { restricted: boolean, note?: string }`；`restricted=true` 时 `note` 必填 | S3   |
| F-HEALTH-04 术后周数     | `health.surgeryRecencyWeeks`（整数 0–520 周）                                                         | S3   |
| F-GOAL-03 目标周期收敛   | `POST /profiles` 必填；`PATCH` 允许补填、禁止 `null` 清空                                             | S2   |

风险触发（写入即重算，不做手工关闭）：

| 字段/取值                           | 风险码                             | severity | requiresMedicalClearance | sourceFields                                            |
| ----------------------------------- | ---------------------------------- | -------- | ------------------------ | ------------------------------------------------------- |
| `doctorRestriction.restricted=true` | `RISK_MEDICAL_RESTRICTION`（新增） | high     | true                     | `health.doctorRestriction.restricted`                   |
| `surgeryRecencyWeeks < 6`           | `RISK_POST_SURGERY`                | **high** | true                     | `health.surgeryRecencyWeeks`（合并史时再加 conditions） |
| `surgeryRecencyWeeks >= 6`          | `RISK_POST_SURGERY`                | caution  | true                     | 同上                                                    |
| 仅 `conditions` 含术后代码          | `RISK_POST_SURGERY`                | caution  | true                     | `health.conditions`                                     |

- **阈值标注**：术后高危窗口 6 周取自 PRD 现有表述（TBD-11 / RK-08），安全工程师尚未最终定稿，
  代码中以常量 `POST_OP_HIGH_RISK_WEEKS = 6` 标注，调整仅需改一处并补规则用例。
- **医生限制无旧码可复用**：PRD 8.4.2 的 `RED-DOCTOR` 为历史别名且未实现；按 D-04「风险码以契约为准、
  新需求不得新增旧式码」，新增 `RISK_MEDICAL_RESTRICTION`。
- 两者均为 S3：随 `sensitive_payload` 整体加密，默认掩码为 `{present}`，
  `includeSensitive=true` 且已存敏感同意时返回明文；S3 掩码与 `specialCategories` 互不影响。

## 2. 目标周期收敛

| 场景                         | v1.1 行为      | v1.2 行为                                            |
| ---------------------------- | -------------- | ---------------------------------------------------- |
| `POST` 缺少 `goalCycleWeeks` | 选填，允许缺省 | **400 `VALIDATION_ERROR`**（field=`goalCycleWeeks`） |
| `PATCH` 未提供该字段         | 保持原值       | 保持原值                                             |
| `PATCH` 传入 `null`          | 清空为 `null`  | **400 `VALIDATION_ERROR`**                           |
| 存量画像 `null`              | 允许读取       | 允许读取；可通过 `PATCH` 补填                        |

数据库列保持可空（PRD D-02：存量 `null` 允许读取并引导补填），必填由应用层 DTO 强制。

## 3. 数据库迁移

`apps/api/db/migrations/0005_add_sensitive_schema_version_and_safety_fields.sql`：

- 新增 `profiles.sensitive_schema_version smallint NOT NULL DEFAULT 1` + CHECK(1–99)；
  写入 payload 时为 3（1=基线，2=+心血管症状，3=+医生限制/术后周数），便于排障与后续演进。
- **不新增明文列**：医生限制与术后周数属 S3，继续随 `profiles.sensitive_payload` 加密存储。
- 回滚文件 `.down.sql` 已提供；`goal_cycle_weeks` 不加 NOT NULL（存量兼容）。

## 4. 变更清单

| 层     | 文件/内容                                                                                                     |
| ------ | ------------------------------------------------------------------------------------------------------------- |
| 契约   | OpenAPI v1.2.0：`DoctorRestriction`、`surgeryRecencyWeeks`、`RISK_MEDICAL_RESTRICTION`、POST 必填、分级与假设 |
| 领域   | `profile.types.ts`（DoctorRestriction、RiskCode）、`risk-rules.ts`、`sensitivity.ts`、`profile.presenter.ts`  |
| DTO    | `DoctorRestrictionDto`、`HealthDto.surgeryRecencyWeeks`、`CreateProfileDto.goalCycleWeeks` 必填               |
| 服务   | 合并/归一化（`restricted != true` 时清空说明）、条件必填兜底、目标周期禁止清空、风险重算                      |
| 持久化 | payload 兼容解码（缺字段回退空值）、`sensitive_schema_version` 落库                                           |
| 迁移   | `0005`（+ down）                                                                                              |
| 文档   | 本文件、ADR-001 变更记录、契约、README、假设台账                                                              |

## 5. 验证

| 验证项                                | 结果                                                        |
| ------------------------------------- | ----------------------------------------------------------- |
| `pnpm verify`                         | 通过                                                        |
| `pnpm --filter @fitpulse/api test`    | 11 套件 / 90 用例（85 通过，5 个真库用例默认跳过）          |
| `pnpm --filter @fitpulse/api test:db` | 5/5 通过（PostgreSQL 17.5，含医生限制/术后高危/CHECK 约束） |
| 迁移                                  | `0005` 应用成功，`db:status` 显示 5 个已应用                |

风险码触发用例：

- `restricted=true`（带说明）→ 1 条 `RISK_MEDICAL_RESTRICTION`（high）；`restricted=false`/`null` → 无标记。
- `restricted=true` 缺 `note` → 400，field=`health.doctorRestriction.note`，不落库。
- `surgeryRecencyWeeks=3` → `RISK_POST_SURGERY` high；`=6`、`=10` → caution；`null` → 无标记。
- 术后周数 + 手术史并存 → 仅 1 条标记，`sourceFields` 含两个来源。
- 放宽限制（restricted=false）或清空术后周数 → 标记整体重算后移除，无残留。
- 目标周期：POST 缺失 → 400；PATCH 补填成功；PATCH `null` → 400。

## 6. 待确认

1. 术后 6 周阈值与 `RISK_POST_SURGERY` 的 severity 分级需安全工程师签字（RK-08 / TBD-11）。
2. `RISK_MEDICAL_RESTRICTION` 是否需要在计划侧映射为「直接拒答」而非「需医疗许可」，由 R-PLAN-001 规则引擎确认。
3. Web / 小程序表单需按 v1.2 契约把 `goalCycleWeeks` 设为必填并补充两个新字段（本次未改端侧代码）。
