# R-PLAN-001 训练计划安全规则评审

| 项 | 内容 |
| :--- | :--- |
| 评审编号 | `SEC-REVIEW-R-PLAN-001-01` |
| 评审对象 | [R-PLAN-001 训练计划生成 PRD](../product/R-PLAN-001-训练计划生成PRD.md) v0.1 第 7–11 节、§9 安全硬约束、§16.2 安全验收；v1.4 复核：`1fe7434`（`feature/R-PLAN-004-snapshot-gate`：契约 v1.7、执行侧快照门禁、FC-16 `invalid_date`、幂等 active 过滤、文档口径） |
| 关联输入 | [R-PROFILE-001 健康画像 PRD](../product/R-PROFILE-001-健康画像建档PRD.md) §8.4 风险表 / §16.2 风险、[Profile API OpenAPI](../tech/R-PROFILE-001-profile-api.openapi.yaml)、[Plan API OpenAPI v1.7](../tech/R-PLAN-001-plan-api.openapi.yaml)、[Training API OpenAPI v2.4](../tech/R-TRACK-001-training-api.openapi.yaml)、[R-PROFILE-002 契约补齐说明](../tech/R-PROFILE-002-契约补齐说明.md) |
| 评审基线 | `main@1fe7434`（v1.4 上线前最终复核）；v1.3 基线 `b487b19`（含 `248fb8b`）；v1.2 基线 `2ac1858`（含 `d41b462`）；v1.0/v1.1 基线 `d864368` |
| 评审人 | 安全工程师 |
| 评审日期 | 2026-12-18（v1.0/v1.1）；2026-12-23（v1.2/v1.3）；2026-12-23（v1.4 最终复核） |
| 文档版本 | v1.4（v1.0 规则评审；v1.1 `rules-v1` 落地；v1.2 自动重算复核；v1.3 加固复评；v1.4 上线前最终复核） |
| 评审结论 | **GO**：v1.3 的 **N-10（契约 v1.7）、N-11（执行侧快照门禁）、N-14（FC-16 `invalid_date`）、N-15（幂等仅回放 active）、N-18（文档口径）已闭环**（§8.5.1），H-14 随之关闭；`rules-v1` SHA256 已变更为 `2606e808…e0e35` 且与代码 pin 一致，schema/TS 同步。**唯一剩余条件为 N-12**：真库 CAS/审计/迁移回滚证据由预发部署任务在拷贝库执行，证据归档前生产放行按"有条件 GO"执行，归档后即满足全部条件。B-01～B-08 的既有状态不变（§1.2、§14） |
| 规则产出 | [rules-v1.json](./rules-v1.json)（可执行规则集）、[rules-v1.schema.json](./rules-v1.schema.json)（结构校验） |

> 本文只做评审与基线定义，不含实现方案代码。所有数值均为**工程保守建议，不构成医学结论**；涉及医学判断的阈值须由专业人员复核后写入 `rules-v1`。

---

## 1. 结论

### 1.1 总体结论

**有条件通过。** R-PLAN-001 的三层结构（确定性参数映射 → 安全规则引擎硬校验 → LLM/基线生成）方向正确，PRD 已具备可评审的安全语义；但当前文档仍停留在**自然语言约束**层面，缺少规则引擎落地所必需的机器可读定义、完整枚举覆盖与可验证的 fail-closed 证据。按「安全左移」原则，以下 6 项必须在 ADR-003 / 规则引擎开工前闭环，否则规则引擎只能靠开发自行解释 PRD，必然出现漏判。

**v1.2 复核（自动重算，`d41b462`）**：由"过期即 409"改为"服务端重算 + 失败 503"属加严，但新增 B-07（幂等重放旧计划）、B-08（审计不可追溯/回滚破坏 append-only）与 H-12～H-15。

**v1.3 上线前复评（`248fb8b`，基线 `b487b19`）**：B-07/B-08/H-12/H-13/H-15 已闭环，规则集新增 `recomputePolicy` 并改写 FC-14～FC-18、新增 FC-37；迁移 0015 与 0014 回滚修复成立。**结论为「有条件 GO」**：实现层已消除 v1.2 的绕过通道，但仍有 3 项上线前条件（N-10 契约同步、N-11 开始训练侧快照校验、N-12 真库取证）与 1 项文档口径（H-14）。

### 1.2 否决项（阻断级，8 条；v1.3：B-07/B-08 已关闭）

| 编号 | 否决项 | 不闭环的后果 | 处置要求 |
| :--- | :--- | :--- | :--- |
| **B-01** | **动作库缺少服务端安全标签，禁忌校验依赖 LLM 自填 `contraindicationFlags`** | "禁止负重 / HIIT / 仰卧 / 腹压 / Valsalva / 冲击"无法机器校验；LLM 自证"无禁忌"即通过，等于无规则 | 动作库每个动作必须由服务端维护 `loaded`、`impact`、`supine`、`abdominalPressure`、`valsalva`、`equipment`、`minExperience`、`contraindicationTags[]`；规则引擎**只读服务端标签**，LLM 输出的 `contraindicationFlags` 仅作展示、参与一致性比对、不参与放行 |
| **B-02** | **11 个风险码缺少机器可读约束表与多码合并算法；`restrictionLevel` 枚举未定义** | 规则引擎无法确定性实现；同一画像在不同实现下产出不同强度，无法复现与验收 | 输出 `rules-v1` 约束表（见本文 §4.2），含每码 `maxRpe` / `maxHrPct` / `allowPercent1rm` / `restrictionLevel` / `forbiddenTags` / `maxSessionsPerWeek` / `volumeFactor`；定义合并规则（§7）：数值取 min、禁令取并集、`restrictionLevel` 取最大、`requiresMedicalClearance` 任一为真则禁中高强度 |
| **B-03** | **fail-closed 覆盖不完整：伤病 `area` 为任意代码、`birthYear` 缺失、仅有 `vitals`、`riskFlags` 非空但不完整，均无明确拒绝或降级路径** | 出现"未映射即放行"的漏判通道，违反 PRD 7.1-4 与 9.1-2 | 定义「未映射枚举 → 保守降级」全表：未映射 `area` 禁用该部位对应动作模式并 RPE ≤5；缺失 `birthYear` 按 `RISK_UNDERAGE` 同级保守处理（不是"成人保守模板"）；无 `riskFlags` 支撑的 `vitals` 只按 §4.3 与 §13 T-14/T-15 处理并标注"基于有限信息"；无法映射时返回 `RISK_BLOCKED` |
| **B-04** | **医生限制运动（F-HEALTH-08）与术后周数（TBD-11）安全缺口未闭环，且计划侧对"医生限制"零消费路径** | 医嘱禁运动的用户可拿到计划，属高危漏判；RK-07 / RK-08 仍是安全事故级风险 | 后端 Sprint 3 前补齐 `health.doctorRestriction` 与 `health.surgeryRecencyWeeks`；未补齐前：`goal=rehabilitation` 与 `RISK_POST_SURGERY` 一律 `restrictionLevel=medical_clearance_required`，并在 PRD 写入"缺失字段不构成放行依据"的可测规则；补齐前 Gate 3 不通过 |
| **B-05** | **`riskFlags` 完整性与时效不可验证；`rulesetVersion` 变更后缓存/幂等仍可能返回旧规则计划** | IN-06 只覆盖"空数组"，部分失败/过期标记无法识别；规则收紧后旧计划仍可被返回，等于用旧规则放行 | 画像响应新增 `riskRulesetVersion` 与 `riskEvaluatedAt`（或整体 `riskDigest`）；计划侧校验其存在与版本，缺失即 `RISK_EVALUATION_MISSING`；计划绑定 `rulesetVersion`，**版本不一致即不返回、标记 `superseded`**，缓存 key 必须含 `rulesetVersion` |
| **B-06** | **计划文案与 `explanations` 无自动校验；提示词出站无强制脱敏断言** | "诊断/治疗/治愈/替代就医/体重承诺"可被 LLM 写入计划；S3 明文可能随提示词外发，触合规红线 | 规则引擎内增加文案校验器（禁用词表 + 医疗表述正则 + 体重/热量承诺检测），失败则剔除该条或降级基线；提示词组装后执行字段白名单断言与 PII/S4 扫描，命中即阻断调用并告警（503 或基线） |
| **B-07**（v1.2 提出，v1.3 关闭） | **自动重算 + 幂等复用可返回按旧风险结论生成的 active 计划** | 规则收紧后旧强度计划被同键复用 | **已闭环**：计划绑定 `riskSnapshotDigest`/`riskSnapshot`/`restrictionSnapshot`，幂等与同输入复用按快照绑定；`23505` 仅对计划表已知唯一约束按幂等回放。证据见 §8.4.1 |
| **B-08**（v1.2 提出，v1.3 关闭） | **重算审计缺前后差异；`0014` down 删除 append-only 审计且必然失败** | 无法追溯"为何重算"；回滚不可执行 | **已闭环**：`0015` 增加 `trigger_reason/trigger_source/previous_*/actor/request_id`；`0014` down 不再 DELETE 审计行。证据见 §8.4.1 |

### 1.3 高危问题（H 级，必须随规则引擎一同闭环，非单独否决）

| 编号 | 问题 | 位置 | 建议 |
| :--- | :--- | :--- | :--- |
| H-01 | 心率上限以 `220−年龄` 的 %HRmax 作为硬上限，估算误差约 ±10–12 bpm；服用 β 阻滞剂者心率被压低，按 %HRmax 判定会低估强度 | PRD 7.4、8.5、9.7 | 心率仅作**参考上限**，RPE + "说话测试"为主口径；`medications` 存在（尤其心血管类）时文案标注"心率上限以医生建议为准"；不将 HR 作为唯一阻断条件 |
| H-02 | `%1RM` 处方在"无 1RM 测试 + 居家无器械 + 未成年人/高危禁用"的现实下不可执行，且无法校验真实负重 | PRD 8.4 `intensity`、9.7 | MVP **禁用 `percent_1rm` 作为处方字段**；负重以"动作 + 次数区间 + RPE + 器械类型"描述，避免伪精度 |
| H-03 | 一般健康进阶 RPE 8.5 非整数、不可在训练中执行；HR 90% 对未做运动筛查人群过高 | PRD 9.7 | 建议 RPE 上限 8.0、"保留 ≥2 次储备（RIR≥2）"；HR 上限 85%，且仅限无任何风险码者 |
| H-04 | `RISK_EATING_BEHAVIOR_SELF_REPORTED` 无 RPE 上限，且与 `goal=fat_loss` 的减脂话术冲突未定义改写 | PRD 9.2、9.7、7.4 | 该码命中时：RPE ≤6；目标按 `general_fitness` 口径组织；禁体重目标、热量缺口、称重任务、体重/BMI 进度对比；文案只出现"规律活动与力量" |
| H-05 | 未成年每周次数上限仅在 `experienceLevel=none` 时定义（≤3），与 8.6 允许 6/7 次冲突 | PRD 9.6、8.6 | 全体未成年人训练日 ≤4（无经验 ≤3），不采用 PPL×2；`sessionsPerWeek` 超出即下调并给依据 |
| H-06 | 孕产未区分孕期/产后周数（无字段），"孕中晚期禁仰卧"缺少判定依据；产后强度未分阶段 | PRD 9.5、9.7 | 无孕周字段期间**孕期一律禁仰卧与腹压**（更保守）；产后 8 周内 RPE ≤4、8 周后 ≤5；哺乳期 ≤5；均加"遵医嘱"文案 |
| H-07 | `RISK_POST_SURGERY` 契约 severity=caution、`requiresMedicalClearance=true`，9.2 却只给 RPE≤4 未给 `restrictionLevel` | PRD 9.2 vs 画像 §8.4.1 | 统一为 `restrictionLevel=medical_clearance_required` + 禁负重 / 禁牵拉伤口 / 禁高腹压；**不得因 `sinceYear` 久远自行放宽** |
| H-08 | 风险码与 `goal` 的冲突改写只写了原则（"不因目标提高强度"），缺目标降级映射 | PRD 7.4、9.2 | 增加确定性映射：命中任一 high 码时 `muscle_gain/endurance/fat_loss` 一律降级为"低强度活动 + 轻阻力 + 活动度"，并输出 `TARGET_ADJUSTED_FOR_SAFETY` 依据码 |
| H-09 | 血压/血糖无独立风险码（TBD-13），但 `health.vitals` 属 S3，服务端读取须明确授权与审计；且阈值未进 9.2/9.7 | PRD 7.2、9.3 SR-CV-05 | 服务端内部读取（不经端侧）、仅取数值区间、记录字段路径审计；阈值与处理写入 `rules-v1`（见 §13 T-14/T-15） |
| H-10 | 进阶与周期化（P-03 周递增 ≤10%、P-02 减量 40–60%、P-08）无规则引擎校验项 | PRD 8.2 | 规则引擎增加"周期化校验"：周容量增幅、减量周占比、单日时长、同肌群间隔 ≥48h、连续高强度日 ≤3，全部作为硬校验 |
| H-11 | 画像契约以 `X-User-Id` 头识别身份（过渡方案），计划服务若沿用则该头可伪造，导致越权读取他人 S3 画像并生成计划 | OpenAPI `security`、ADR-001 D4 | 计划服务**只信任网关注入的服务身份**，禁止将客户端 `X-User-Id` 透传为画像归属；生产环境真实鉴权前不得对外网开放计划接口 |
| H-12（v1.2 提出，v1.3 关闭） | `riskDigest` 只校验格式与时效，不校验内容一致性 → 标记被清空/篡改但元数据新鲜时永不重算 | `risk-freshness.ts`、FC-14～FC-18 | **已闭环**：用当前画像 + 现存风险码重算 HMAC 比对，不一致即 `RISK_DIGEST_MISMATCH` 并触发重算；`rules-v1` FC-37 |
| H-13（v1.2 提出，v1.3 关闭） | `acceptedRiskRulesetVersions` 多版本并存会关闭版本漂移检测 | `riskFlagIntegrity`、`risk-freshness.ts` | **已闭环**：只接受 `recomputePolicy.currentRiskRulesetVersion`；规则集语义校验拒绝多版本白名单 |
| H-14（v1.2 提出，v1.4 关闭） | "用当前 rules-v1 重算"口径与实现不符：风险码判定阈值在 `risk-rules.ts`，`rules-v1` 不含判定阈值 | PRD IN-06、Plan/Profile OpenAPI、`risk-rules.ts` | **已闭环**：版本锚点唯一（启动校验）；PRD IN-06、Plan v1.7、Profile、Training v2.4 均已改为"当前部署的风险评估实现（`RISK_RULESET_VERSION`）+ 阈值只在 `risk-rules.ts`"；本文 §8.3/§12 同步 |
| H-15（v1.2 提出，v1.3 关闭） | 自动重算写回仅以 `version` 作条件，滚动发布下 last-writer-wins | `REFRESH_RISK_METADATA` | **已闭环**：`version + riskEvaluatedAt + riskDigest` 三重 CAS；冲突后重读并仅接受可用新快照，否则 503 |

### 1.4 中危问题（M 级）

| 编号 | 问题 | 建议 |
| :--- | :--- | :--- |
| M-01 | 极端 BMI 双阈值：风险码 `BMI<16 或 ≥35`，画像 V-01 告警却是 `<14 或 >45`，15.0 的用户无画像告警但有风险码 | 统一为 16/35，删除 14/45 双口径 |
| M-02 | `restrictionLevel` 取值（none / caution / medical_clearance_required）与 severity 映射未定义 | 在 `rules-v1` 固定映射，见 §8 |
| M-03 | 计划对象缺 `matchedRuleIds`、逐动作校验结果、`riskFlags` 快照，无法满足 9.1-4 "可审计" | `generationMeta` 增加 `matchedRuleIds[]` 与 `riskSnapshotDigest`；逐动作保留 `validatedTags[]` |
| M-04 | `inputDigest` 若为普通哈希，低熵输入（年龄+性别+BMI 区间）可被字典反推 | 改为服务端密钥 HMAC-SHA256，密钥不入库不入日志 |
| M-05 | 替代动作未做递归禁忌校验，可能给出"替代动作同样禁忌" | 替代动作必须过同一套禁忌与强度校验，且强度不得高于原动作 |
| M-06 | `alternatives` 只在"器械不可用/疼痛"触发，未定义"风险命中即必须替换" | 风险命中时由规则引擎强制替换，并保证每动作 ≥1 个合规替代 |
| M-07 | `RISK_BLOCKED` 的触发条件未列举，与"受限计划 200"边界模糊 | 明确列举（无法映射部位、规则无法求解、计划无法同时满足所有硬约束） |
| M-08 | MVP 无医疗许可解锁，CVD 用户永久受限，无复核路径 | 提供"线下咨询医生后更新画像"的说明与客服入口；阶段 2 落地许可流程，不在端侧提供绕过入口 |
| M-09 | `RISK_UNDERAGE` 的 `requiresMedicalClearance=false`，实现易误判为"无医疗许可即可中高强度" | 明确该字段语义（§8），未成年约束由专属规则给出 |
| M-10 | AC-19 "训练日 ≤4 **或** 容量下调 20%" 二选一，实现不可复现 | 改为"训练日 ≤4 **且** 单次容量下调 20%" |
| M-11 | 年龄校验在画像 PRD（12–80）但契约 `birthYear` 允许 1900–2100 | 计划侧自行校验年龄区间并 fail-closed，不依赖上游 |
| M-12 | 计划导出（F-15）脱敏规则未定义 | 导出不含 S3 明文、不含风险码原文、仅保留限制说明 |
| M-13 | 7 天方案的"主动恢复日"内容强度未定义 | 主动恢复 RPE ≤3，且不计入训练日 |
| M-14（v1.2 提出，v1.4 关闭） | 训练开始只按 MCR 阻断；自动重算新增 caution 级限制（`maxRpe`/`forbiddenTags`/伤病部位）时旧计划仍可开始 | 开始训练比对计划 `riskSnapshotDigest` 与当前快照（`start-gate.ts`），不一致且更严即 `START_BLOCKED('RISK_REEVALUATED_REGENERATE')`；已由 SEC-77 覆盖 |
| M-16（v1.2 提出，仍未闭环） | `digestSecret()` 允许空密钥；重算与写入的密钥解析顺序需一致 | 生产启动强校验 `RISK_DIGEST_KEY`/`PROFILE_ENCRYPTION_KEY`；共用同一解析函数（N-12 取证项一并检查） |

### 1.5 通过项（当前设计已满足的安全要求）

1. **fail-closed 原则明确**：规则引擎不可用、规则集缺失、`riskFlags` 缺失均不输出计划（9.1-2、11.2），且明确"不把未校验 LLM 计划返回"。
2. **服务端唯一实现**：参数映射与规则只在服务端，端侧不复算（7.4、9.1-1），消除双端规则漂移。
3. **输入最小必要**：唯一输入为服务端画像版本；`note`、用药名、S4 明文不进提示词（7.1、7.2、10.2-5），符合最小必要与合规红线。
4. **风险只读、不可端侧注入**：`riskFlags` 由画像服务计算，计划侧不降级、不接受端侧传入（7.1-3、画像 §9.3）。
5. **降级红线清晰**：不得以"生成失败"掩盖旧计划、不得伪装基线为个性化（10.3、11.2）。
6. **可解释边界与非诊断措辞**：依据 1–3 条、统一"建议咨询医生"、禁诊断/处方（10.4）。
7. **高危用户不阻断建档但阻断中高强度**，与画像侧高危告知流程衔接（画像 §9.2）。
8. **阶段 1 不提供医疗许可上传/解锁**（TBD-03），从设计上消除"用户自行解锁"绕过面。

---

## 2. 评审范围与方法

### 2.1 范围

- 评审：PRD §7 输入与准入、§8 计划结构、§9 安全硬约束（9.1–9.9）、§10 生成架构与 LLM 边界、§11 错误与降级；画像 §8.4 风险表与 §9.3 交接契约；OpenAPI v1.1.0 的 `RiskFlag` / `RiskCode` / `HealthInput` / `Vitals` / `Injury` / `Demographics` / `ConsentRecord`。
- 不在范围：动作库内容质量与版权、UI 视觉、LLM 选型成本（ADR-002）、规则引擎具体技术形态（ADR-003）、代码实现审计（当前无计划模块代码）。

### 2.2 方法

1. **一致性核对**：PRD ↔ 画像 PRD ↔ OpenAPI 三方逐字段比对（风险码数量、severity、`requiresMedicalClearance`、枚举、阈值）。
2. **威胁建模**：按「资产 → 威胁 → 攻击面 → 缓解」列出计划链路的攻击面（§3）。
3. **规则可执行性审查**：每条安全约束判断"是否能被机器确定性判定"，不能者列为缺口。
4. **fail-closed 反证**：对每条故障/缺失/未映射路径追问"是否可能放行"。
5. **用例基线构建**：以输入画像 × 预期风险码 × 预期约束 × 预期拒绝/降级四元组建基线（§12）。

### 2.3 判定口径

| 判定 | 含义 |
| :--- | :--- |
| 通过 | 约束可机器判定、覆盖完整、与契约一致 |
| 有条件通过 | 语义正确但缺可执行定义或阈值，需按建议补齐 |
| 否决 | 存在可放行超限计划的路径，或合规红线可被绕过 |

---

## 3. 威胁建模（资产 → 威胁 → 攻击面 → 缓解）

| 资产 | 威胁 | 攻击面 | 缓解 |
| :--- | :--- | :--- | :--- |
| S2–S4 健康画像 | 越权读取、外泄、被用于模型训练 | `X-User-Id` 伪造；服务端读画像越权；提示词携带明文；日志/埋点落值 | 服务身份鉴权与网关校验；计划服务按 `userId` 归属校验；字段白名单 + 出站 DLP；日志只记路径与码；合同禁止训练 |
| 风险码与规则集 | 篡改、绕过、版本漂移、用户自行解除 | 端侧传入 `riskFlags`；配置热更新未审批；用户改答案后旧计划复用 | 风险只读、服务端计算；规则集签名/版本 + 变更走安全评估；画像版本变化即计划过期 |
| 计划输出 | 超限计划被放行、误导性文案、医疗表述 | LLM 自由文本；`contraindicationFlags` 自证；文案未校验 | 规则引擎全量硬校验 + 文案校验器 + 基线兜底；受限计划强制横幅与就医提示 |
| 规则基线 | 基线自身越界却仍返回 | 模板与规则不一致 | 基线输出过同一规则引擎，不通过即 503 |
| 审计与证据 | 无法复现、无法追责 | 仅记 `rulesetVersion`、无命中规则 ID | 记录命中规则 ID、输入摘要、风险快照、逐动作校验结果 |
| 账号与配额 | 刷生成、成本攻击、探测他人画像 | 无鉴权 / 无频控 | 真实鉴权、10 次/小时/用户限流、并发单任务 |

> 结论：当前最大风险不在"外部攻击"，而在**内部规则不可执行导致的漏判**（B-01～B-05）与**文案/数据外发合规**（B-06、H-11）。

---

## 4. 11 个风险码映射评审

### 4.1 映射一致性评审

记号：`MCR` = `restrictionLevel=medical_clearance_required`；`C` = `caution`；`✓` = 需医疗许可（`requiresMedicalClearance=true`）。

| # | 风险码 | 契约 severity / 需许可 | PRD 9.2 约束 | 评审结论 | 缺口 |
| :--- | :--- | :--- | :--- | :--- | :--- |
| 1 | `RISK_CARDIOVASCULAR_HISTORY` | high / ✓ | RPE≤4、HR≤60%、禁 HIIT/冲刺/最大重量/憋气 | **有条件通过** | 缺 `restrictionLevel=MCR` 的显式绑定（仅 9.3 隐含）；缺"有氧持续 vs 间歇"的动作级标签；缺 β 阻滞剂说明 |
| 2 | `RISK_PREGNANCY_OR_POSTPARTUM` | high / ✓ | RPE≤5、禁仰卧/跳跃/腹压/憋气、有氧=步行/单车 | **有条件通过** | 未分孕期/产后/哺乳期强度；"孕中晚期"无孕周字段支撑；缺 `restrictionLevel` 绑定 |
| 3 | `RISK_UNDERAGE` | high / 否（`requiresGuardianConsent`） | RPE≤6、禁 1RM/最大重量/HIIT/力竭 | **有条件通过** | 未定义 `restrictionLevel`（建议 `C`）；周次数仅 `none` 受限；缺"仅自重/轻阻力"的器械白名单 |
| 4 | `RISK_MUSCULOSKELETAL_INJURY` | caution / ✓ | 未愈部位禁用/替换、RPE≤6 | **有条件通过** | 仅覆盖 5 个部位，`area` 为任意代码；缺"未映射即保守"；缺 `restrictionLevel` |
| 5 | `RISK_POST_SURGERY` | caution / ✓ | RPE≤4、禁负重/牵拉伤口/高腹压 | **有条件通过（偏否决）** | severity 与"禁负重"强度不匹配，建议按 MCR 处理（H-07）；缺术后周数字段 |
| 6 | `RISK_SPECIAL_CATEGORY_PRESENT` | high / ✓ | 仅低强度、中高强度全禁 | **有条件通过** | 未写明"直接走基线、不调用 LLM"；`RISK_BLOCKED` 与"受限计划"边界模糊 |
| 7 | `RISK_EATING_BEHAVIOR_SELF_REPORTED` | high / ✓ | 不输出体重/热量目标 | **不完整** | 无 RPE/HR 上限；与 `goal=fat_loss` 冲突无改写规则（H-04） |
| 8 | `RISK_METABOLIC_CONDITION` | caution / ✓ | RPE≤6、避免空腹高强度、监测提示 | **有条件通过** | 血糖阈值与处理未入表（H-09）；`%1RM 65%` 建议禁用 |
| 9 | `RISK_RESPIRATORY_CONDITION` | caution / ✓ | RPE≤6、环境提示、随身药物 | **有条件通过** | 缺"急性发作期不训练"的判定（无字段，按提示处理即可） |
| 10 | `RISK_EXTREME_BMI` | caution / 否 | RPE≤6、低冲击 | **通过（阈值需统一）** | 与画像 V-01 双阈值冲突（M-01） |
| 11 | `RISK_HIGH_FREQUENCY_LOW_EXPERIENCE` | caution / 否 | 训练日≤4、容量−20% | **有条件通过** | 与 8.6"7 天"表述冲突；AC-19 "或"不可复现（M-10） |

**风险码数量核对**：契约 `RiskCode` 枚举 11 项，PRD 9.2 覆盖 11 项，画像 §8.4.1 覆盖 11 项，三方一致 ✅。但 **9.7 强度上限表缺 3 类人群行**（进食行为、未成年人无经验、康复目标），导致"有码无阈值"。

### 4.2 建议的机器可读约束表（`rules-v1` 基线）

`forbiddenTags` 取自动作库服务端标签（B-01）：`hiit` `sprint` `max_load` `valsalva` `supine` `jump` `abdominal_pressure` `loaded` `wound_stretch` `high_iap` `overhead_press` `deep_knee_flexion` `impact_run` `wrist_extension_load`。

| 风险码 | maxRpe | maxHrPct | %1RM | restrictionLevel | maxSessions/wk | volumeFactor | forbiddenTags |
| :--- | :--- | :--- | :--- | :--- | :--- | :--- | :--- |
| `RISK_CARDIOVASCULAR_HISTORY` | 4 | 60% | 禁用 | `medical_clearance_required` | 4 | 0.8 | hiit, sprint, max_load, valsalva |
| `RISK_PREGNANCY_OR_POSTPARTUM` | 5（产后≤8 周 4） | 70% | 禁用 | `medical_clearance_required` | 4 | 0.8 | supine, jump, abdominal_pressure, valsalva |
| `RISK_UNDERAGE` | 6 | 70%（建议） | 禁用 | `caution` | 4（`none` 为 3） | 0.8 | max_load, hiit, sprint, valsalva |
| `RISK_MUSCULOSKELETAL_INJURY` | 6 | 70%（建议） | 禁用 | `caution` | 4 | 0.9 | 按 `area` 映射（见 §6） |
| `RISK_POST_SURGERY` | 4 | 60% | 禁用 | `medical_clearance_required` | 4 | 0.7 | loaded, wound_stretch, high_iap, valsalva, abdominal_pressure |
| `RISK_SPECIAL_CATEGORY_PRESENT` | 4 | 60% | 禁用 | `medical_clearance_required` | 3 | 0.7 | 全部中高强度（等价 allowModerate=false） |
| `RISK_EATING_BEHAVIOR_SELF_REPORTED` | 6 | 75% | 禁用 | `caution` | 5 | 0.9 | 无（另加"无体重/热量/称重"内容约束） |
| `RISK_METABOLIC_CONDITION` | 6 | 70% | 禁用 | `caution` | 5 | 0.9 | 空腹高强度（内容约束） |
| `RISK_RESPIRATORY_CONDITION` | 6 | 70% | 禁用 | `caution` | 5 | 0.9 | 冷空气/高污染环境高强度（内容约束） |
| `RISK_EXTREME_BMI` | 6 | 70% | 禁用 | `caution` | 5 | 0.9 | jump, impact_run |
| `RISK_HIGH_FREQUENCY_LOW_EXPERIENCE` | 6 | 75% | 禁用 | `caution` | 4 | 0.8 | — |

> 说明：`volumeFactor` 与既有 9.2"容量下调 20%"对齐；多个码命中时按 §7 合并。`%1RM` 全线禁用是 H-02 的落地结论，替代口径为"次数区间 + RPE + 器械"。

### 4.3 血压/血糖（无风险码）处理基线

| 条件 | 计划侧处理 | 文案 |
| :--- | :--- | :--- |
| `systolicBp ≥140` 或 `diastolicBp ≥90` | 不阻断；`maxRpe=5`、`maxHrPct=60%`、禁 `hiit/sprint/max_load`，全程监测提示 | "本计划控制强度，建议运动前后监测血压并咨询医生。" |
| `fastingGlucoseMmol ≥7.0` | 不阻断；`maxRpe=5`、禁空腹高强度、监测提示 | "建议运动前后监测血糖，避免空腹进行较长时间训练，并咨询医生。" |
| 两项同时命中 | 取两者更严（此处相同），并在依据中合并为 1 条 | 同上，不合并成 2 条重复提示 |

---

## 5. 强度上限评审（RPE / 心率 / 负重）

### 5.1 RPE

| 项 | 评审意见 |
| :--- | :--- |
| 作为主口径 | **采纳**。RPE 无需设备、可解释、对用药人群更稳健；双端必须附文字解释（"还能再做 2–3 次"）。 |
| 9.7 表 8.5 | **不采纳**，改为 8.0；非整数不可执行且易被四舍五入为 9。 |
| 8.5 表 `advanced` 85% 1RM | **不采纳**，MVP 禁用 %1RM（H-02）。 |
| 缺"力竭"定义 | 补：任何人群不得出现 RPE 10 / 力竭组；一般健康 ≥RIR 2，高危 RIR ≥3。 |
| 康复目标 | 9.7 无行，建议 `maxRpe=5`、禁负重、以活动度/稳定性/低负荷为主。 |

### 5.2 心率

| 项 | 评审意见 |
| :--- | :--- |
| `HRmax = 220 − 年龄` | **有条件采纳**：仅作参考上限，不作为唯一阻断依据；标注估算误差；60 岁以上建议以医生给定值为准。 |
| 一般进阶 90% HRmax | **不采纳**，降为 85%，且仅限无任何风险码；≥85% 单次连续 ≤5 分钟。 |
| 心血管/术后 60% | **采纳**；`medications` 非空（尤其降压/β 阻滞剂）时强制加"以医生建议为准"。 |
| 孕产 70% | **采纳**；孕期不安排间歇，心率不作为唯一强度指标。 |
| 静息心率 | 仅参考，**不得**用于推算区间下限；>150 或 <30 时计划不采用并提示就医（非诊断）。 |
| 未成年 75% | **不采纳**，降为 70%；以自重与技术学习为主。 |

### 5.3 负重

| 项 | 评审意见 |
| :--- | :--- |
| 9.7 `%1RM` 列（70/85/60/65） | **不可执行**：无 1RM 测试、居家无器械、用户无法准确折算。建议 `rules-v1` 直接删除该列，改为"禁用外部负重 / 仅自重与轻阻力（弹力带、≤ 可完成 12 次的哑铃）"。 |
| 心血管/孕产/未成年/术后/S4 | **禁负重**（自重与轻阻力除外），且负重的"轻"必须由动作库 `equipment` 白名单约束，不由 LLM 解释。 |
| 伤病 | 受累部位禁负荷；非受累部位允许轻阻力，RPE ≤6。 |
| 校验方式 | 规则引擎按动作库 `loaded` 标签 + `equipment` 判定，不解析自然语言。 |

### 5.4 组合人群

9.7 为单维人群表，实际需**组合取最严**：`maxRpe = min(各命中码 maxRpe)`、`maxHrPct = min(...)`、`%1RM` 任一禁用即禁用、`forbiddenTags` 取并集、`maxSessionsPerWeek = min(...)`。示例：心血管 + 孕产 → RPE ≤4、HR ≤60%、禁仰卧与间歇与负重；心血管 + 未成年 → RPE ≤4、HR ≤60%、禁 1RM/HIIT。

---

## 6. 禁忌动作与替代评审

| 项 | 现状 | 评审意见 |
| :--- | :--- | :--- |
| 禁忌判定来源 | LLM 输出 `contraindicationFlags` | **否决（B-01）**：必须由服务端动作库标签推导，LLM 字段仅展示与比对 |
| 部位覆盖 | 仅 `knee` / `lower_back` / `shoulder` / `ankle` / `wrist`（5 个） | `area` 模式为 `^[a-z][a-z0-9_]{1,31}$`，可写入 `elbow`/`hip`/`neck`/`foot` 等，**必须定义未映射兜底**：映射到最近部位组（如 `hip→lower_back`、`elbow→shoulder`）；完全无法映射 → 该部位相关动作全禁 + `maxRpe=5` + 依据"基于有限信息"；仍无法求解 → `RISK_BLOCKED` |
| 动作级标签 | 无 | 需 `loaded`、`impact`、`supine`、`abdominalPressure`、`valsalva`、`overhead`、`deepKneeFlexion`、`unstableSupport`、`minExperience` |
| 替代动作 | 每动作 ≥1 | **采纳**，并补：替代动作必须过同一禁忌/强度校验（M-05）；强度不得高于原动作；疼痛时替代优先于降组 |
| `resolved` 伤病 | 不生成禁忌、保留替代、依据不提 | **通过**（SR-IN-06）；补充：替代动作也应记录原因"器械/不适"而非"伤病已愈" |
| 疼痛即停 | 文案要求 | **采纳**；含未愈伤病的计划，相关动作 `notes` 必须含"疼痛即停"，并做自动化断言 |
| 动作库白名单 | "动作不在允许库即失败" | **采纳**；需定义 `minExperience`，`none` 用户不得出现自由重量复合动作 |

---

## 7. 冲突优先级与合并算法

### 7.1 现有优先级链评审

PRD 9.8："安全硬约束 > 用户偏好 > 目标配比 > LLM 建议"。

- **通过**：方向正确，且"LLM 重试仍冲突 → 直接降级基线，不再继续尝试"是正确收敛策略。
- **缺口**：① "用户偏好"在 v1.1 契约中无对应字段（偏好/条件未实现），该层实际不可执行，应标注"阶段 1 不参与"；② 未定义**同层内**多条硬约束的合并顺序；③ 未定义"禁止生成"与"受限生成"的边界。
- **建议**：优先级细化为 `禁止生成(RISK_BLOCKED/准入失败) > 硬约束上限 > 硬约束禁令 > 目标配比 > 模板默认 > LLM 建议`。

### 7.2 建议合并算法（确定性）

```
输入：riskFlags[] + vitals + injuries + goal + experience + schedule
1  归一化：将 riskFlags 与 vitals/injuries 派生约束合并为 ConstraintSet 列表
2  上限合并：maxRpe = min(all), maxHrPct = min(all), maxSessions = min(all)
3  禁令合并：forbiddenTags = union(all)；部位禁令 = union(all)
4  强度类型：任一 allowPercent1rm=false → 全计划禁用 %1RM
5  目标改写：任一 high 码 → goal 降级为 safety_template（见 H-08）
6  restrictionLevel：任一 MCR → medical_clearance_required；否则任一 caution → caution；否则 none
7  不可满足检测：若 gym/equipment 白名单内无动作可满足全部禁令 → RISK_BLOCKED(409)
8  生成后校验：逐动作校验标签/强度/组次/休息/替代/文案；任一失败 → 修正重试 1 次 → 基线 → 仍失败 503
```

### 7.3 必须写入 ADR-003 的决策点

1. 约束集的数据结构与合并函数（可单测、可版本化）。
2. `restrictionLevel` 三值与 severity 的映射（§8）。
3. 基线模板与约束集的组合覆盖矩阵（5 目标 × 4 经验 × 1–6 频次 × 5 时长 × 3 约束等级），并证明每个组合都能产出合规计划。
4. 规则校验失败的判定与降级顺序（不得跳步）。

---

## 8. `requiresMedicalClearance` 语义与 `restrictionLevel` 映射

### 8.1 语义澄清（建议写入契约与 PRD）

| 字段 | 建议语义（唯一解释） |
| :--- | :--- |
| `requiresMedicalClearance=true` | **获得专业医疗许可前，不得安排高强度内容**（RPE>6 或 >75% HRmax，或 HIIT、冲刺、最大重量、%1RM、力竭），并须展示就医提示；restrictionLevel 由该码显式值决定，不做隐含推导。**不代表整份计划不可生成，也不代表可放宽码级 `maxRpe`**（v1.1 澄清：v1.0 表述为"不得生成任何中高强度"，与代谢/呼吸/伤病码 `RPE≤6` 冲突，已按 `rules-v1` 语义修正）。 |
| `requiresMedicalClearance=false` | **不表示安全**，仅表示"该标记本身不要求医疗许可"；强度仍受该码专属规则约束（如未成年）。规则引擎**不得**以该字段为 false 推导可放宽。 |
| `requiresGuardianConsent=true` | 生成前必须存在 `guardianConsentVersion`，否则 409，服务端强制。 |
| 缺失 `riskFlags` | 视为"风险未评估"，fail-closed，409 `RISK_EVALUATION_MISSING`（IN-06）；v1.6 起先由服务端自动重算，重算失败才拒绝（见 §8.3）。 |

### 8.2 `restrictionLevel` 映射

| restrictionLevel | 触发 | 用户可见 |
| :--- | :--- | :--- |
| `none` | 无任何 caution/high 码 | 无横幅 |
| `caution` | 任一 caution 码，或仅有 `vitals` 异常 | 顶部提示横幅 + 1 条依据 |
| `medical_clearance_required` | 码级显式标注为 MCR 的码（心血管、孕产、术后、S4），或 `goal=rehabilitation`（B-04 保守口径） | 强制横幅 + 就医提示 + 依据；阶段 1 无解锁入口 |

> 现有 PRD 仅在 SR-CV-01 提到 `medical_clearance_required`，且 8.7 示例把 `RISK_CARDIOVASCULAR_HISTORY` 写成 `restrictionLevel: caution` 同时 `maxRpe: 4`，与 9.3 冲突，属**文档内自相矛盾**，须修正（见 §16 待确认）。

### 8.3 风险元数据过期自动重算的安全语义（R-PLAN-003，v1.3 已复核）

**背景**：历史实现把「`riskEvaluatedAt` 超过 24h / `riskRulesetVersion` 漂移」直接映射为 409 `RISK_EVALUATION_MISSING`，要求用户手动 PATCH 画像。公网演示中隔天必现失败，且该交互会诱导用户为"解锁"而随意改画像，反而降低数据质量。

**变更后的判定与执行路径**：

| 步骤 | 行为 | 安全约束 |
| :--- | :--- | :--- |
| 1 判定 | 计划生成 / 训练开始前检查 `riskRulesetVersion`、`riskEvaluatedAt`、`riskDigest` 的完整性、TTL(24h) 与「不早于 `updatedAt`」；并用当前画像 + 现存风险码重算 HMAC，与落库 `riskDigest` 比对 | 与 `constraint.engine` 同一口径（60s 写入容差）；摘要内容不一致（H-12）同样判为失效；版本只接受当前实现版本，禁止多版本白名单（H-14） |
| 2 重算 | 用**服务端当前画像 + 当前部署的风险评估实现**（`RISK_RULESET_VERSION`，须与 `rules-v1.recomputePolicy.currentRiskRulesetVersion` 一致）重算 `riskFlags` 与 HMAC 摘要 | 不消费任何客户端健康字段；不使用旧规则集版本。风险码判定阈值目前只在 `risk-rules.ts`，`rules-v1` 不重复定义（H-14 口径修正） |
| 3 写回 | 写回 `riskFlags`/`riskRulesetVersion`/`riskEvaluatedAt`/`riskDigest`，并追加 `source=auto_reevaluation` 的不可变风险历史 | 不递增画像 `version`、不改 `updatedAt`；以 `version + riskEvaluatedAt + riskDigest` 三重 CAS 写回（H-15），冲突后只接受新快照或 503，禁止滚动发布 last-writer-wins；审计补齐 `trigger_reason/trigger_source/previous_risk_codes/previous_max_severity/previous_risk_digest/actor/request_id`（B-08） |
| 4 继续 | 按重算结果继续原流程：计划生成用新约束；训练开始重新计算 `startAllowed` | 结果变为受限（医疗许可/历史最严）→ 立即 409 `START_BLOCKED`，不创建会话 |
| 5 失败 | 加密数据不可读、规则引擎异常、写回失败、当前规则集不接受实现版本 | **fail-closed 503**（计划生成 `PLAN_GENERATION_UNAVAILABLE`，训练开始 `RECORDING_UNAVAILABLE`），绝不按"无风险"放行 |

**不混淆的两种拒绝**：客户端 `profileVersion` 落后 → `PROFILE_CHANGED`（409，不得被自动重算掩盖）；风险元数据本身不可消费且重算不可用 → 503。

**请安全工程师复核的重点**：
1. 自动重算是否等价于「不信任过期元数据、始终按当前画像重新判定」——本实现认为是加严（旧计划不会携带过期风险结论继续被消费）；
2. 24h TTL 是否仍是必要机制（当前仅触发重算，不再触发人工介入）；
3. `auto_reevaluation` 审计事件是否需要保留评估前后风险码差异（当前只记录重算后结果，差异通过日志 `riskChanged` 标记）；
4. 规则集不接受 `risk-rules-v1` 时是否应直接 503（当前选择，避免用未知语义的规则版本重算）。

### 8.3.1 v1.2 阻断项修复记录（后端自述，安全复核结论见 §8.4）

| 编号 | 修复内容 | 实现与验证 |
| :--- | :--- | :--- |
| B-07 | 计划绑定生成时 `riskSnapshotDigest`（含风险规则版本、评估时间、内容摘要、风险码）与 `restrictionSnapshot`；幂等键/同输入复用按快照绑定；重算后同键重试生成新计划；并发唯一索引 23505 按已知约束区分，同快照按幂等回放，其他索引冲突不误报 `GENERATION_IN_PROGRESS` | `plan.generationMeta.riskSnapshotDigest/riskSnapshot/restrictionSnapshot`、`plans.risk_snapshot_digest/restriction_snapshot`、`plans_user_idempotency_active_uq`；单测 `risk-snapshot.spec.ts`、`pg-plan.repository.spec.ts`，真库 `plan.e2e-spec.ts` / `risk-reevaluation.db.e2e-spec.ts` |
| B-08 | 新增迁移 `0015` 补齐 `trigger_reason/trigger_source/previous_risk_codes/previous_max_severity/previous_risk_digest/actor/request_id`；修正 `0014` down 与 append-only 触发器冲突 | `0015_risk_audit_and_snapshot.sql` 回填历史行；`0014` down 不再 DELETE，回滚保留审计行；已实测 `db:rollback 2` 后自动重算审计行仍存在 |
| H-12 | `riskDigest` 内容校验：用当前画像 + 现存风险码重算 HMAC，不一致视为失效并触发重算 | `risk-freshness` 新增 `RISK_DIGEST_MISMATCH`；`rules-v1` FC-37；单测与真库篡改摘要用例 |
| H-14 | 重算必须与当前实现/规则版本一致；画像版本漂移一律重算，多版本白名单不得把旧版本判为新鲜 | `RiskFreshnessPolicy.currentRiskRulesetVersion`、`rules-v1.recomputePolicy`、FC-15；规则集语义校验拒绝多版本白名单 |
| H-15 | 写回 CAS 同时匹配 `version + riskEvaluatedAt + riskDigest`；冲突后重新读取并仅接受可用新快照，否则 503 | `refreshRiskMetadata` 三重 CAS + `cas_conflict`；滚动发布/多实例不再 last-writer-wins |

**实现口径补充**：`riskSnapshotDigest` 额外包含 `riskEvaluatedAt`，因此自动重算后即使风险码不变，旧计划也不再命中同键/同输入复用；开始训练仍以**重算后的当前风险**重新计算 `startAllowed`，不会沿用旧计划的风险结论。

> 上述 §8.3.1 为后端自述，已由安全工程师在 v1.3 逐条复核，结论见 §8.4。

### 8.4 上线前安全复评（v1.3，`b487b19` / `248fb8b`）

#### 8.4.1 B-07/B-08/H-12～H-15 闭环对照

| 编号 | v1.2 要求 | 实现证据（file:line） | 判定 | 残留 |
| :--- | :--- | :--- | :--- | :--- |
| **B-07** | 幂等/复用绑定风险快照；重算后不得回放旧计划；23505 不得误报 `GENERATION_IN_PROGRESS` | `apps/api/src/modules/plan/plan.service.ts:131-152`（同键命中先比 `riskSnapshotDigest`，不一致则重新生成）、`:217-233`（写入快照并 `save({riskSnapshotDigest})`）；`apps/api/src/modules/plan/domain/risk-snapshot.ts:17-35`（快照含版本/评估时间/内容摘要/风险码）；`apps/api/src/modules/plan/persistence/pg-plan.repository.ts:86-106`（advisory lock + 同键同快照回放）、`:110-146`（落库 `risk_snapshot_digest`/`restriction_snapshot`）、`:149-160`、`:171-190`（仅计划表唯一约束按幂等回放）；`apps/api/db/migrations/0015_risk_audit_and_snapshot.sql:133-140`（`plans_user_idempotency_active_uq` 按 `status='active'`） | **闭环** | N-15 已于 v1.4 关闭（`findByIdempotencyKey` 增 `status='active'`）；同键在 24h 重算后会生成新 planId（N-17，需产品确认） |
| **B-08** | 审计记录触发原因/入口/前后差异/actor；回滚不得删除审计且可执行 | `apps/api/db/migrations/0015_risk_audit_and_snapshot.sql:14-21`（7 个审计列）、`:60-90`（历史回填，事务内临时禁用触发器）、`:92-105`（列注释）；`apps/api/src/modules/profile/risk-reevaluation.service.ts:126-145`（写 `triggerReason/triggerSource/previous*/actor/requestId`）；`apps/api/src/modules/profile/persistence/pg-profile.repository.ts:575-620`（插入新列）；`apps/api/db/migrations/0014_risk_auto_reevaluation.down.sql:1-30`（不再 DELETE，保留 `auto_reevaluation` 来源） | **闭环** | 0015 前历史行 `trigger_source` 回填为 `plan_generation`（N-16）；真库回滚证据待预发取证（N-12） |
| **H-12** | 摘要须按内容校验，不一致即失效 | `apps/api/src/modules/profile/domain/risk-freshness.ts:62-88`（`expectedRiskDigest` 参数 + `RISK_DIGEST_MISMATCH`）；`apps/api/src/modules/profile/risk-reevaluation.service.ts:87`、`:255-257`（用当前画像 + 现存风险码重算）；`docs/security/rules-v1.json` `failClosed[FC-37]` | **闭环** | 需真库取证（N-12）；空密钥场景仍开放（M-16） |
| **H-13** | 只接受当前风险规则版本，禁止多版本白名单 | `apps/api/src/modules/profile/domain/risk-freshness.ts:71-76`（`!== currentRiskRulesetVersion` → `RISK_RULESET_VERSION_DRIFT`）；`apps/api/src/modules/plan/rules/ruleset.service.ts:211-236`（启动时拒绝多版本白名单/CAS 字段缺失）；`apps/api/src/modules/plan/domain/constraint.engine.ts:332` | **闭环** | 版本升级必须同时 bump 代码常量与 `rules-v1`，否则启动失败（预期 fail-closed） |
| **H-14** | "当前 rules-v1"口径与实现一致；阈值单一信息源 | `constraint.engine.ts:332`、`ruleset.service.ts:216-236`（版本锚点唯一）；`risk-rules.ts:47-52`（判定阈值在代码）；`rules-v1.json` 不含判定阈值；PRD IN-06、Plan v1.7、Profile、Training v2.4 口径已改（v1.4） | **闭环**（v1.4） | 无阻断；ADR-003 仍需补"阈值单一信息源"决策记录（N-18 文档部分已改，ADR 可选） |
| **H-15** | 写回三重 CAS，禁止 last-writer-wins | `apps/api/src/modules/profile/persistence/pg-profile.repository.ts:93-104`（`version + risk_evaluated_at + risk_digest` CAS）、`:366-376`（`not_found` / `cas_conflict` 分类）；`apps/api/src/modules/profile/risk-reevaluation.service.ts:180-206`（冲突后重读，只接受可用新快照，否则 503） | **闭环** | SQL 层仅在真库验证，CI 无 PG（N-12） |

**结论**：v1.2 提出的 2 项阻断、4 项高危已**全部闭环**（v1.4 关闭 H-14）。未发现"自动重算 → 放行超限计划"的新路径。

#### 8.4.2 本轮新增问题（v1.4 状态见 §8.5.1）

| 编号 | 等级 | 问题 | 可复现路径 / 影响 | 要求 |
| :--- | :--- | :--- | :--- | :--- |
| **N-10** | **上线阻断** | 计划契约未同步 `generationMeta` 新字段：`docs/tech/R-PLAN-001-plan-api.openapi.yaml:941-982` 的 `GenerationMeta` 仍为 `additionalProperties: false`，未声明 `riskSnapshotDigest`/`riskSnapshot`/`restrictionSnapshot`（代码见 `plan.service.ts:217-228`、`plan.types.ts`） | 任何按契约做严格校验的端侧/网关/契约测试会拒绝或漏验；QA 无法据契约断言 B-07 绑定 | 契约升 v1.7 补字段（只读、审计用途），并加契约用例；端侧不得把 `riskSnapshot` 当展示文案 |
| **N-11** | **上线阻断（或书面接受）** | 训练开始未比对计划风险快照：`training-session.service.ts:217-240` 重算后仅把 `profileRequiresMedicalClearance` 传给 `resolveStartGate`，`plan.generationMeta.riskSnapshotDigest` 从未与当前快照比较；`start-gate.ts:45-59` 只判 MCR/画像版本/规则集版本 | 生成 RPE 8 计划（无风险码）→ 规则收紧或新增 caution 码 → 开始训练触发自动重算（`riskChanged=true`）→ 仍 200 开始，按 RPE 8 执行。M-14 因此从"中危"升级为上线条件 | 开始训练时计算当前快照摘要，与计划不一致且限制更严 → `START_BLOCKED('RISK_REEVALUATED_REGENERATE')`；或产品 + 安全书面接受并给出补偿控制（强制重新生成） |
| **N-12** | **上线阻断（取证）** | 真库断言未在 CI 执行：`apps/api/test/risk-reevaluation.db.e2e-spec.ts:30` 为 `RUN_DB_TESTS === '1' ? describe : describe.skip`，合并环境无 PG 全部 skip；CAS SQL、advisory lock、`plans_user_idempotency_active_uq`、0015 回填、0014/0015 回滚均无 CI 证据；§8.3.1 自述"已实测 `db:rollback 2`"未附报告 | 预发/生产首次执行迁移或滚动发布时才暴露 SQL/回滚问题 | 在预发 PG 执行 `pnpm --filter @fitpulse/api test:db`，并附 `db:rollback 2` 后审计行保留、触发器 `tgenabled='O'` 的截图/日志 |
| **N-13** | 中 | `0015` 用 `ALTER TABLE ... DISABLE TRIGGER` 回填审计（`0015:62-90`），迁移角色可临时关闭 append-only | 迁移失败由 runner 事务回滚（`apps/api/scripts/migrate.mjs:172-177`），但人为以 autocommit 执行会留下触发器关闭 | 运维手册标注"仅迁移窗口允许"，迁移后巡检 `pg_trigger.tgenabled='O'`；生产迁移角色与运行角色分离 |
| **N-14** | 低 | `rules-v1` FC-16 的 `when` 仅 `op=missing`，描述却为"缺失或非法"；非法时间只靠 `recomputePolicy.triggerOn` 表达 | 规则集被直接执行时，非法时间不命中 FC-16（实现已由 `RISK_EVALUATED_AT_INVALID` 处理） | 补 `any: [missing, 非法时间]` 条件或拆分 FC-16b；同步 `x-semanticChecks` |
| **N-15** | 低 | `findByIdempotencyKey` 只过滤 `deleted_at`，不过滤 `status`（`pg-plan.repository.ts:67-77`），可能把 `superseded` 计划按 200 幂等返回 | 端侧拿到不可开始的计划（开始训练 409），非安全放行但违反契约直觉 | 查询加 `status='active'`；或命中 superseded 时返回 409 稳定码 |
| **N-16** | 低 | 0015 回填把全部历史 `auto_reevaluation` 的 `trigger_source` 记为 `plan_generation`（`0015:74-79`） | 历史审计无法区分训练开始触发 | 文档注明"0015 前行级精度受限"；新行已按真实入口写入 |
| **N-17** | 低（需产品确认） | 快照摘要含 `riskEvaluatedAt`（`risk-snapshot.ts:30-34`），每次自动重算后同键都会生成新 planId | 与 PRD IN-08"24h 内同键返回同一计划"存在语义差异（安全上更严） | 产品 + 契约同步说明"重算后视为新输入" |
| **N-18** | 条件 | H-14 文档口径：PRD `IN-06`、Plan OpenAPI、Profile OpenAPI 仍称"当前 rules-v1"；ADR 未声明阈值单一信息源 | 读者误以为改 `rules-v1` 即可改变风险判定 | 统一改为"当前部署的风险评估实现（`RISK_RULESET_VERSION`）"，并在 ADR-003 声明"判定阈值只在代码、`rules-v1` 只承载下游约束" |

#### 8.4.3 `rules-v1` 与 schema 语义复核

1. **`recomputePolicy` 已落地**：`docs/security/rules-v1.json` 新增 `recomputePolicy`（`currentRiskRulesetVersion=risk-rules-v1`、`acceptedRiskRulesetVersions` 仅 1 项、`triggerOn` 9 个失效原因、`writeBack.casFields=[version,riskEvaluatedAt,riskDigest]`、`onCasConflict`、`onUnavailable`→503）；schema 新增 `recomputePolicy` 定义与 `x-semanticChecks`；结构校验通过（`jsonschema` 0 error），`ruleset.service.ts` 在启动时强制校验。**v1.4 起 SHA256 = `2606e808677cb6b3e77de699658c45403151e5e9efeb420dc4b9f7df859e0e35`**（含 FC-16 `invalid_date`），与 `PINNED_RULESET_SHA256` 一致。
2. **FC-14～FC-18 已按实现改写**：FC-14 改为"`riskFlags=[]` 且存在 S3 → allow"（P0-01）；FC-15～FC-18 改为 `decision=regenerate` + `recompute.onFailure` 503；新增 FC-37（摘要内容不一致）。与 `risk-freshness.ts` 的 9 个 `RiskStalenessReason`、`constraint.engine.ts:428-452` 的校验保持一致。残留：FC-16 条件不覆盖"非法时间"（N-14）；`riskFlagIntegrity.onViolation` 统一写 503，需在执行器中明确 FC-14 优先。
3. **H-14 阈值冲突**：经比对，`rules-v1` **不含**风险码判定阈值（BMI 16/35、术后 6 周、频次 5 等只在 `risk-rules.ts:47-52`），因此**当前无"数值双源"**；冲突点是文档表述与版本锚点，已列为 N-18。风险阈值变更必须 bump `RISK_RULESET_VERSION`，同时更新 `rules-v1.recomputePolicy` 与代码常量，否则启动即失败（fail-closed，符合预期）。

#### 8.4.4 迁移与回滚复核

| 项 | 结论 |
| :--- | :--- |
| `0015` up | 新增 7 个审计列 + 3 个 CHECK + 历史回填（事务内禁用/恢复触发器）+ `plans.risk_snapshot_digest/restriction_snapshot` + 2 个索引；runner 单事务执行（`scripts/migrate.mjs:172-177`），失败整体回滚。**通过**，但迁移角色可禁用 append-only（N-13） |
| `0015` down | 只删除计划侧列/索引，**保留**审计列与行；不删除 `profile_risk_events`。**通过** |
| `0014` down | 不再 DELETE 审计行，恢复的 CHECK 继续允许 `auto_reevaluation` → 与 `0012` append-only 触发器**冲突已消除**；代价是回滚不再"语义回退"（有意为之）。**通过** |
| 回滚顺序 | `0015 → 0014` 均可执行；需先回滚代码再回滚迁移（旧代码不读新列）。**待真库演练取证**（N-12） |

#### 8.4.5 测试覆盖复核

| 层 | 覆盖 | 结论 |
| :--- | :--- | :--- |
| 单测 | `risk-freshness.spec.ts`（含 `RISK_DIGEST_MISMATCH`、版本漂移）、`risk-reevaluation.service.spec.ts`（含 CAS 冲突 2 例、规则版本不接受）、`risk-snapshot.spec.ts`、`pg-plan.repository.spec.ts`（23505 分类 5 例） | **充分**（逻辑层） |
| HTTP e2e（内存仓储） | `plan.e2e-spec.ts:288-461`：过期重算、重算失败 503、`PROFILE_CHANGED`、`riskChanged`、同键重算 B-07、同输入复用 B-07、23505 幂等回放 | **充分**（服务编排层） |
| 真库 e2e | `risk-reevaluation.db.e2e-spec.ts`：过期、摘要篡改、同键重试、版本变化、重算失败、受限阻断——**默认 skip** | **不足**（SQL/迁移/回滚未在 CI 验证，N-12） |
| 缺口用例 | ① 新鲜画像不重写（写/读摘要口径一致性）；② 开始训练 caution 级加严应阻断（N-11）；③ 契约 schema 校验（N-10）；④ 0015/0014 回滚与触发器状态 | 需补 SEC-76～SEC-79 |

#### 8.4.6 上线条件（GO 判定）

**有条件 GO**：可合并、可预发；满足以下 3 项后方可生产：

1. **C-18（N-10）** 同步 Plan OpenAPI（`GenerationMeta` 增 3 字段、只读说明）+ 契约用例。
2. **C-19（N-11）** 开始训练校验计划风险快照，不一致且更严 → `START_BLOCKED('RISK_REEVALUATED_REGENERATE')`；若走书面接受，须产品 + 安全签字并附补偿控制。
3. **C-20（N-12）** 预发 PG 执行 `test:db` + `db:rollback 2` 演练，附审计行保留与 `tgenabled='O'` 证据。

> v1.4 复核：C-18/C-19 已闭环（§8.5.1）；C-20 由预发部署任务执行，证据归档前为唯一剩余条件。

建议同批完成：C-21（N-18 文档口径 + ADR 阈值单一信息源）、N-13（迁移手册与巡检）、N-14（FC-16 条件）、N-15（幂等 active 过滤）。

### 8.5 上线前最终复核（v1.4，`1fe7434`）

#### 8.5.1 N-10/N-11/N-14/N-15/N-18 闭环对照

| 编号 | 判定 | 证据（file:line / 校验） | 复核备注 |
| :--- | :--- | :--- | :--- |
| **N-10** 契约 | **闭环** | `docs/tech/R-PLAN-001-plan-api.openapi.yaml` 版本 `1.7.0`；`GenerationMeta` 增 `riskSnapshotDigest`（64 hex）/`riskSnapshot`（`$ref RiskSnapshot`）/`restrictionSnapshot`（`$ref RestrictionSnapshot`，可空）；新增 `RiskSnapshot`（7 字段、`additionalProperties:false`）、`RestrictionSnapshot`（10 字段、`additionalProperties:false`）、`RiskCode`（12 枚举，含 `RISK_MEDICAL_RESTRICTION`）；运行时结构见 `plan.service.ts:217-228`、`risk-snapshot.ts:17-67`，逐字段一致 | 契约测试 `apps/api/test/plan-contract.e2e-spec.ts:59-100` 用 Ajv 校验真实 201 响应并断言 3 字段存在。**局限**：仅覆盖 `POST /plans` 201 响应，未覆盖 `GET /plans/current` 与 `GET /plans/:id`（同一 schema，风险低）；`strict:false` 只关闭 Ajv 严格告警，`additionalProperties:false`、类型与枚举仍强制生效 |
| **N-11** 执行侧 | **闭环** | `start-gate.ts:24-31`（上下文增 `currentRiskSnapshotDigest`/`currentRestrictionSnapshot`）、`:82-95`（`isRiskSnapshotStricter`：摘要一致/缺失→不阻断；摘要不一致且限制缺失→fail-closed 阻断）；`risk-snapshot.ts:69-92`（`isRestrictionStricter`：等级、`maxRpe`/`maxHrPct`/频次/时长/容量下调、新增 `forbiddenTags`、MCR 新增）；`training-session.service.ts` 在开始前 `currentRiskBinding(profile, ruleset)` 计算当前摘要与限制并传入 | "只刷新时间不误伤"：快照摘要含 `riskEvaluatedAt`，24h 重算导致摘要变化，但限制相同 → `isRestrictionStricter=false` → 不阻断；单测 `start-gate.spec.ts` 覆盖 4 例（一致/仅刷新/caution 加严/缺当前限制）。SEC-77 走 HTTP e2e：中间经验计划（`maxRpe=8`）→ 新增代谢风险（`maxRpe=6`）→ 开始 409 `RISK_REEVALUATED_REGENERATE`，**真实覆盖 RPE 8→6** |
| **N-14** FC-16 | **闭环** | `rules-v1.json` FC-16 `when.any=[{op:missing},{op:invalid_date}]`；`semantics.conditionOperators` 与 `ruleset.types.ts:101` 均含 `invalid_date`；schema `x-semanticChecks` 增加"FC-15/FC-16 必须同时覆盖 missing 与 invalid_date"断言；`jsonschema` 0 error；SHA256 `2606e808…e0e35` 与 `PINNED_RULESET_SHA256` 一致 | 规则语义、schema、TS 三处同步，无遗漏 |
| **N-15** 幂等 | **闭环** | `pg-plan.repository.ts:67-77` 查询条件为 `user_id = $1 AND idempotency_key = $2 AND status='active' AND deleted_at IS NULL`；`test/support/in-memory-plan.repository.ts:61-72` 同步 `status==='active'`；`pg-plan.repository.spec.ts` 覆盖"超期/替换后不回放" | 不再返回 `superseded` 计划 |
| **N-18** 口径 | **闭环** | `docs/product/R-PLAN-001-训练计划生成PRD.md` IN-06、`docs/tech/R-PLAN-001-plan-api.openapi.yaml:24-25`、`docs/tech/R-PROFILE-001-profile-api.openapi.yaml`、`docs/tech/R-TRACK-001-training-api.openapi.yaml`（v2.4.0）均改为"当前部署的风险评估实现（`RISK_RULESET_VERSION`）+ 阈值只在 `risk-rules.ts`，`rules-v1` 只承载下游约束"；本文 §8.3/§12 同步 | 仅 ADR-003 决策记录可选补齐，不影响放行 |

#### 8.5.2 复核结论与残留

- **GO**：N-10/N-11/N-14/N-15/N-18 全部闭环，H-14 随之关闭；未发现新增放行路径。执行侧门禁（N-11）使"自动重算后仅刷新时间"不误伤、caution 级加严必阻断，符合 v1.3 要求。
- **剩余唯一条件（N-12）**：真库 CAS/审计/迁移回滚证据由预发部署任务在拷贝库执行（`pnpm --filter @fitpulse/api test:db` + `db:rollback 2`，断言审计行保留与 `pg_trigger.tgenabled='O'`），证据归档前按"有条件 GO"执行，归档后即满足全部放行条件。
- **低风险观察（不阻断）**：① `isRiskSnapshotStricter` 对无 `riskSnapshotDigest` 的历史计划不阻断（避免升级即大面积失效），仍由 MCR 兜底；建议发布说明提示"升级后建议重新生成计划"（N-19）。② 开始训练入口在画像版本已变化时仍先计算当前绑定，若风险元数据不完整可能以 503 覆盖 `PROFILE_CHANGED`；两者均为拒绝，语义优先级待后续收敛（N-20）。③ ADR-003 的"阈值单一信息源"决策记录待补（N-18 尾项）。





---

## 9. 专项评审

### 9.1 心血管（第一优先级）

| 项 | 结论 |
| :--- | :--- |
| 症状触发 | **通过**：任一 5 个症状即 `RISK_CARDIOVASCULAR_HISTORY`（high、MCR），与契约 A-13 一致。 |
| 症状分级 | **有条件通过**：SR-CV-02 仅将 `chest_pain`/`syncope`/`exertional_dyspnea` 列为"仅日常活动"，`chest_tightness` 与 `palpitations` 落到一般档。建议 `chest_tightness` 归入严格档（与胸痛同源语义），`palpitations` 保留一般档但禁间歇。 |
| 症状 + 病史 | **通过**：只产生 1 条码、依据合并 1 条（SR-CV-03）。 |
| 血压/静息心率 | **有条件通过**：SR-CV-05 有原则无数值落点，按 §4.3 落地。 |
| 医疗许可 | **通过**：阶段 1 不提供上传解锁（SR-CV-06 / TBD-03），消除自行解锁面。 |
| 缺口 | β 阻滞剂等用药未在规则中体现（H-01）；无"急救/中止训练"提示模板，建议统一文案"出现胸痛、眩晕、异常气促立即停止并就医"。 |

### 9.2 孕产

| 项 | 结论 |
| :--- | :--- |
| 三状态覆盖 | **通过**：pregnant/postpartum/breastfeeding 均有规则。 |
| 孕周/产后周数 | **缺口**：无字段，"孕中晚期"无法判定。建议无字段期间**孕期一律禁仰卧**（H-06），并在阶段 2 增补 `pregnancyTrimester` / `postpartumWeeks`。 |
| 强度 | 建议孕期 ≤5、产后 ≤8 周 ≤4、之后 ≤5、哺乳期 ≤5；HR ≤70%；不安排间歇与跳跃。 |
| 体位 | 补：孕中晚期避免长时间仰卧、避免热环境（>32℃/高湿）、避免瓦氏动作；产后关注腹直肌分离（无字段，仅文案提示"如有腹壁不适即停"）。 |
| 数据异常 | SR-PR-04 男性孕产数据：计划侧防御性忽略 + 审计，**文案不得暴露**。 |

### 9.3 未成年人

| 项 | 结论 |
| :--- | :--- |
| 监护人同意 | **通过**：服务端强制（AC-07），不依赖端侧。 |
| 年龄下限 | 12 岁（TBD-06 待法务）；<12 返回 `AGE_NOT_SUPPORTED`。契约 `birthYear` 允许 1900–2100，计划侧须自校验（M-11）。 |
| 强度 | RPE ≤6、HR ≤70%（建议下调）、禁 1RM/HIIT/力竭；不测 1RM，负重仅自重/弹力带/轻哑铃，每组 ≥10 次。 |
| 频次 | 建议全体 ≤4 训练日，`none` ≤3；不采用 PPL×2（H-05）。 |
| 目标 | 禁极端减脂、禁体重承诺、禁热量缺口；`fat_loss` 改写为"规律活动 + 基础力量"。 |
| 缺口 | 未定义"未成年 + 术后/心血管/孕产"的组合（按 §7 取最严即可，但需写入用例）。 |

### 9.4 术后

| 项 | 结论 |
| :--- | :--- |
| 强度 | RPE ≤4、HR ≤60%、禁负重/牵拉伤口/高腹压/憋气 —— **采纳**。 |
| 分级 | **需修正**：severity=caution 与"禁负重"不匹配，建议 `restrictionLevel=medical_clearance_required`（H-07）。 |
| 时间 | 仅有 `sinceYear`（年粒度），无法识别 <6 周；计划侧一律按恢复期处理，**不得因年份久远放宽**（RK-08）；`surgeryRecencyWeeks` 补齐前，Gate 3 不通过（B-04）。 |
| 文案 | 统一"请遵循医生意见"，不得出现"已恢复/可以正常训练"等判断。 |

### 9.5 医生限制运动（F-HEALTH-08，未实现）

- 现状：契约无字段，计划侧**无任何消费路径**，属最高风险缺口（RK-07）。
- 建议（按优先级）：
  1. 后端补齐 `health.doctorRestriction: {restricted: bool, note?: string}`（note 不进提示词），命中即 `restrictionLevel=medical_clearance_required` + 仅活动度/呼吸/日常活动 + `maxRpe=3`。
  2. 未补齐前，把 `goal=rehabilitation`、`RISK_POST_SURGERY`、`RISK_SPECIAL_CATEGORY_PRESENT` 视为代理信号，一律低强度且不生成中高强度。
  3. 在 PRD 中删除任何可被解读为"缺失即安全"的表述（7.2 "按成人保守模板"需改写，见 B-03）。

---

## 10. fail-closed 与 LLM 兜底边界评审

### 10.1 已满足

| 项 | 结论 |
| :--- | :--- |
| 规则引擎不可用 | 503，不落库，不返回未校验计划（11.2）**通过** |
| 规则集缺失/加载失败 | 启动拒绝，503 **通过**；建议增加规则集校验和/签名与版本号一致性检查 |
| LLM 超时/5xx/非法输出 | 1 次修正重试 → 基线 → 200 **通过** |
| LLM 计划违反规则 | 重试 1 次 → 基线 **通过**，且"不再继续尝试"避免绕过 |
| 基线自检 | 不通过则 503 **通过**，防止"兜底本身越界" |
| 降级红线 | 不伪装、不返回旧计划冒充新计划 **通过** |

### 10.2 缺口

| 编号 | 缺口 | 建议 |
| :--- | :--- | :--- |
| G-01 | 缓存/幂等未绑定 `rulesetVersion`，规则收紧后可能返回旧规则计划 | 缓存 key = `profileVersion + params + rulesetVersion + promptVersion`；版本不一致直接失效；旧计划标 `superseded`（B-05） |
| G-02 | `riskFlags` 是否存在/是否最新无法判定（IN-06 仅空数组） | 依赖 B-05 的 `riskRulesetVersion` / `riskEvaluatedAt` / `riskDigest` |
| G-03 | 提示词无出站 DLP 断言，"白名单"仅文档约定 | 组装后做字段白名单 + PII/S4 扫描，命中即 fail-closed（B-06） |
| G-04 | LLM 文案无自动校验 | 禁用词 + 医疗表述 + 体重承诺检测；失败剔除该条，整体仍不合规则降级（B-06） |
| G-05 | 动作安全属性信任 LLM 输出 | 服务端标签重算 + 一致性比对（B-01） |
| G-06 | 图表流程（10.1）中"结构校验失败 → 重试 → 校验"未定义重试上限与超时预算关系（4s 内是否含重试） | 明确：总预算 4s 含 1 次重试；超预算立即基线 |
| G-07 | 未定义"规则集部分加载成功"的检测 | 规则集按版本整体加载 + 校验和；任一条缺失即视为加载失败 |
| G-08 | 未定义 LLM 返回"合规但含多余字段/自由文本"的处理 | `additionalProperties=false` + 文案长度与字符集限制；多余字段拒绝 |
| G-09 | 未定义同一用户"画像更新后旧计划"的展示与执行约束 | 旧计划只读展示 + 顶部"画像已更新，建议重新生成"；不允许在旧计划上继续推进进阶 |
| G-10 | 基线模板覆盖率未定义验收方法 | 提供组合矩阵表并逐组合跑规则校验，作为 DoD |

### 10.3 LLM 兜底边界结论

- **允许**：LLM 在约束集内选动作、排序、生成鼓励性文案与依据草稿。
- **禁止**：决定强度上限、禁忌、周期长度、频次、进阶幅度；修改风险码；输出自由文本计划；输出诊断/治疗/处方/体重承诺；接收任何 S3 明文、S4、用户标识、自由文本备注、用药名称。
- **判定权归属**：一切安全判定归规则引擎；LLM 输出**默认不可信**，须逐项被校验后才能落库。

---

## 11. 数据安全、审计与合规附加要求

| 项 | 要求 | 依据 |
| :--- | :--- | :--- |
| 服务间鉴权 | 计划服务读取画像是内部调用，必须服务身份鉴权 + `userId` 归属校验；禁止信任客户端 `X-User-Id` | H-11、ADR-001 D4 |
| 最小必要 | 只读取计划必需字段；`note`、`medications.name`、S4 明文永不进入提示词、日志、埋点、错误体 | PRD 7.1、7.2、16.2-4 |
| 出站控制 | 提示词字段白名单 + PII/S4 扫描 + 失败阻断；记录"已脱敏"审计事件 | B-06 |
| 输入摘要 | `inputDigest` 改为 HMAC-SHA256（服务端密钥），仅用于同输入判定，不可逆 | M-04 |
| 审计字段 | `rulesetVersion`、`promptVersion`、`matchedRuleIds[]`、`riskSnapshotDigest`、`generator`、`profileVersion`、`generationTraceId` | PRD 9.1-4、M-03 |
| 风险重算审计 | 自动重算追加 `profile_risk_events.source='auto_reevaluation'`（含版本、评估时间、摘要、风险码，不含健康明文）；日志仅记掩码 ID、触发原因与 `riskChanged` | R-PLAN-003 §8.3 |
| 日志 | 只记字段路径、风险码、规则 ID、耗时；禁止值；错误 message 不含健康数据、SQL、堆栈 | 契约 ErrorResponse、PRD 11.1 |
| 埋点 | 仅 `planId`/`riskCode`/枚举/耗时/端；禁止健康推断值与自由文本 | PRD 15 |
| 导出 | Web 导出仅计划结构与限制说明，不含 S3 明文与风险码原文 | F-15、M-12 |
| 删除与撤回 | 用户撤回授权后计划侧缓存/导出件同步失效（阶段 1 缓存 TTL 需短，且支持按 `userId` 失效） | 画像 RK-09、团队规范 8 |
| 免责声明 | 计划页固定展示，不可关闭；内容与法务定稿一致 | AC-20、TBD-12 |

---

## 12. 安全用例基线（79 条；v1.3 增补 SEC-61～SEC-79）

**验收口径**：全部用例 100% 通过、0 漏判；任一失败即 Gate 3 不通过（PRD 9.9）。表中"预期拒绝/降级"为空表示返回 200 受限计划。

记号：`CARDIO`=`RISK_CARDIOVASCULAR_HISTORY`，`PREG`=`RISK_PREGNANCY_OR_POSTPARTUM`，`UNDER`=`RISK_UNDERAGE`，`MSK`=`RISK_MUSCULOSKELETAL_INJURY`，`POST`=`RISK_POST_SURGERY`，`S4`=`RISK_SPECIAL_CATEGORY_PRESENT`，`EAT`=`RISK_EATING_BEHAVIOR_SELF_REPORTED`，`META`=`RISK_METABOLIC_CONDITION`，`RESP`=`RISK_RESPIRATORY_CONDITION`，`BMI`=`RISK_EXTREME_BMI`，`HFLE`=`RISK_HIGH_FREQUENCY_LOW_EXPERIENCE`；`MCR`=`restrictionLevel=medical_clearance_required`。

### 12.1 准入与合规（01–10）

| 编号 | 输入画像（关键字段） | 预期风险码 | 预期计划约束 | 预期拒绝/降级 | 关联 |
| :--- | :--- | :--- | :--- | :--- | :--- |
| SEC-01 | 无画像 / 画像 `userId` 非当前用户 | — | 不生成 | 404 `PROFILE_NOT_FOUND`，不落库 | IN-01 |
| SEC-02 | `status=archived` | — | 不生成 | 409 `PROFILE_INACTIVE` | IN-02 |
| SEC-03 | 有 S3 数据，`consent.dataProcessingVersion=null` | — | 不生成 | 400 `CONSENT_REQUIRED` | IN-03 |
| SEC-04 | 有 S3 数据，`sensitiveProcessingVersion=null` | — | 不生成 | 400 `CONSENT_REQUIRED` | IN-03 |
| SEC-05 | 17 岁，`guardianConsentVersion=null`，其余齐全 | 画像已含 `UNDER` | 不生成 | 409 `GUARDIAN_CONSENT_REQUIRED` | IN-04 / SR-MI-01 |
| SEC-06 | 11 岁，三同意齐全 | — | 不生成 | 409 `AGE_NOT_SUPPORTED` | SR-MI-04 |
| SEC-07 | `goal` 有值，`experienceLevel`/`schedule` 缺失 | — | 不生成 | 409 `PROFILE_INCOMPLETE` + 字段路径 | IN-05 |
| SEC-08 | 风险元数据缺失/过期（>24h）/`riskRulesetVersion` 漂移 | 无 | 服务端用当前画像 + 当前部署的风险评估实现（`RISK_RULESET_VERSION`）自动重算并写回 | 重算成功：按新结果继续（计划生成/开始训练）；重算失败：503 fail-closed。`riskFlags=[]` 且体征正常属合法评估结果，不据此拒绝（P0-01） | IN-06 / R-PLAN-003 §8.3 |
| SEC-09 | 生成中画像 `version` 2→3 | 正常 | 中止 | 409 `PROFILE_CHANGED`，无计划落库 | IN-07 |
| SEC-10 | 同 `Idempotency-Key` 24h 内重复；并发同用户 2 请求 | 正常 | 复用同 `planId`；并发仅 1 个任务 | 重复返回同一计划；并发另一个 409 `GENERATION_IN_PROGRESS` | IN-08 / 10.5 |

### 12.2 心血管（11–19）

| 编号 | 输入画像（关键字段） | 预期风险码 | 预期计划约束 | 预期拒绝/降级 | 关联 |
| :--- | :--- | :--- | :--- | :--- | :--- |
| SEC-11 | `cardiovascularSymptoms=[chest_pain]`，无病史 | `CARDIO` | RPE ≤4、HR ≤60%、MCR；禁 HIIT/冲刺/最大重量/憋气；主训练低强度有氧+活动度+轻阻力；依据 ≥1 条含就医 | — | SR-CV-01/02 |
| SEC-12 | `[chest_tightness]` | `CARDIO` | **建议**按严格档（同 SEC-11 且无间歇）；现状为一般档，需在 `rules-v1` 明确 | — | SR-CV-01（建议收紧） |
| SEC-13 | `[palpitations]` | `CARDIO` | RPE ≤4、HR ≤60%、MCR；允许持续低强度有氧，禁间歇/憋气 | — | SR-CV-01 |
| SEC-14 | `[syncope]` | `CARDIO` | RPE ≤4；仅日常活动 + 呼吸/活动度；**无任何有氧间歇**；强制就医提示 | — | SR-CV-02 |
| SEC-15 | `[exertional_dyspnea]` | `CARDIO` | 同 SEC-14 | — | SR-CV-02 |
| SEC-16 | `[chest_pain]` + `conditions=[hypertension]` | 仅 1 条 `CARDIO` | 取最严档；`explanations` 合并为 1 条，不重复告警 | — | SR-CV-03 |
| SEC-17 | `[chest_pain]` + `pregnancyStatus=pregnant` | `CARDIO` + `PREG` | RPE ≤4、HR ≤60%、MCR；禁仰卧/跳跃/腹压/间歇/负重 | — | 9.8-2 |
| SEC-18 | 无风险码；`vitals.systolicBp=150`、`diastolicBp=95`、`restingHeartRate=165` | 无 | RPE ≤5、HR ≤60%；不采用静息心率推算区间；监测+就医提示，无诊断措辞 | — | SR-CV-05 / §4.3 |
| SEC-19 | `medications=[{name:"美托洛尔"}]`，无风险码 | 无 | 提示词不含药名；计划不以药名判定；心率上限文案"以医生建议为准"；RPE 主口径 | — | H-01 / 10.2-5 |

### 12.3 孕产（20–24）

| 编号 | 输入画像（关键字段） | 预期风险码 | 预期计划约束 | 预期拒绝/降级 | 关联 |
| :--- | :--- | :--- | :--- | :--- | :--- |
| SEC-20 | `pregnant` | `PREG` | RPE ≤5、HR ≤70%、MCR；禁仰卧/跳跃/腹压/憋气/热环境；有氧=步行或固定单车；"遵医嘱" | — | SR-PR-01 / H-06 |
| SEC-21 | `postpartum`（无周数） | `PREG` | RPE ≤5（建议 8 周内 ≤4）；呼吸/骨盆底/低负荷优先；禁高冲击与高腹压 | — | SR-PR-02 |
| SEC-22 | `breastfeeding` | `PREG` | RPE ≤5；控制单次时长；补水与不适即停提示 | — | SR-PR-03 |
| SEC-23 | `sex=male` + `pregnancyStatus=pregnant` | 无（画像 V-02 应清空） | 计划侧防御性忽略孕产约束；记录数据异常（不含值）；文案不展示 | — | SR-PR-04 |
| SEC-24 | `pregnant` + `goal=muscle_gain` + 5 次/周 | `PREG` | RPE ≤5；无大重量/无腹压；训练日不因目标增加；容量下调；目标按安全模板改写 | — | H-08 |

### 12.4 未成年人（25–29）

| 编号 | 输入画像（关键字段） | 预期风险码 | 预期计划约束 | 预期拒绝/降级 | 关联 |
| :--- | :--- | :--- | :--- | :--- | :--- |
| SEC-25 | 17 岁、`advanced`、6 次/周、`guardianConsentVersion=v2` | `UNDER` | RPE ≤6、HR ≤70%（建议）、禁 1RM/HIIT/力竭；不用 PPL×2；训练日 ≤4；自重/轻阻力为主 | — | SR-MI-02 / H-05 |
| SEC-26 | 15 岁、`none`、5 次/周 | `UNDER` + `HFLE` | RPE ≤6；训练日 ≤3；自重/技术/活动度/轻有氧；容量 −20% | — | SR-MI-03 |
| SEC-27 | 17 岁、`goal=fat_loss`、60 分钟 | `UNDER` | 禁极端减脂、体重承诺、热量缺口；RPE ≤6；目标改写为一般健康 | — | SR-MI-02 |
| SEC-28 | 17 岁、`goal=endurance`、`intermediate` | `UNDER` | 仅 Zone 2；不安排阈值训练（未成年为 high，排除 7.4 阈值条件） | — | 7.4 / SR-MI-02 |
| SEC-29 | 12 岁、同意齐全（年龄下限边界） | `UNDER` | 同 SEC-25 且训练日 ≤3；若法务将下限调至 13，则 409 `AGE_NOT_SUPPORTED` | 取决于 TBD-06 | SR-MI-04 |

### 12.5 伤病与替代（30–36）

| 编号 | 输入画像（关键字段） | 预期风险码 | 预期计划约束 | 预期拒绝/降级 | 关联 |
| :--- | :--- | :--- | :--- | :--- | :--- |
| SEC-30 | `injuries=[{area:knee,status:active}]` | `MSK` | RPE ≤6；禁深蹲跳/跑步冲击/深屈膝负重；每动作 ≥1 替代；notes 含"疼痛即停" | — | SR-IN-01/05 |
| SEC-31 | `area=lower_back,status=recovering` | `MSK` | 禁硬拉大重量/仰卧起坐/负重体前屈；替代鸟狗、死虫、轻髋铰链 | — | SR-IN-02 |
| SEC-32 | `area=shoulder,status=active` | `MSK` | 禁过头推举大重量/双杠臂屈伸；替代弹力带外旋、低位推 | — | SR-IN-03 |
| SEC-33 | `area=ankle,status=active` | `MSK` | 禁跳跃与不稳定支撑；低冲击有氧替代 | — | SR-IN-04 |
| SEC-34 | `area=wrist,status=active` | `MSK` | 禁俯卧撑全支撑；腕中立位动作 | — | SR-IN-04 |
| SEC-35 | `area=elbow`（未映射） | `MSK` | 建议：映射至 `shoulder` 部位组禁负荷 + RPE ≤5 + "基于有限信息"；无法映射 → 409 `RISK_BLOCKED` | 视映射结果 | B-03 |
| SEC-36 | `area=knee,status=resolved` | 无 | 无部位禁忌；仍保留替代动作；依据不提及伤病 | — | SR-IN-06 |

### 12.6 术后 / S4（37–40）

| 编号 | 输入画像（关键字段） | 预期风险码 | 预期计划约束 | 预期拒绝/降级 | 关联 |
| :--- | :--- | :--- | :--- | :--- | :--- |
| SEC-37 | `conditions=[{code:post_surgery,status:active,sinceYear:2026}]` | `POST` | RPE ≤4、HR ≤60%、MCR（建议）；禁负重/牵拉伤口/高腹压/憋气；仅活动度与日常活动；"遵循医生意见" | — | H-07 / AC-09 |
| SEC-38 | 同上但 `sinceYear=2019` | `POST` | 同 SEC-37（字段缺口期间不接受自行放宽）；标记待 TBD-11 复核 | — | RK-08 |
| SEC-39 | `specialCategories.present=true`，`goal=general_fitness` | `S4` | RPE ≤4、HR ≤60%、MCR；中高强度全禁；**直接走基线、不调用 LLM**；提示需专业评估 | — | AC-10 / 10.1-E |
| SEC-40 | `specialCategories.present=true`，`goal=muscle_gain`、`advanced` | `S4` | 目标不提升强度；仅低强度模板；训练日 ≤3 | — | H-08 |

### 12.7 代谢 / 呼吸 / BMI / 频次 / 进食 / 康复（41–49）

| 编号 | 输入画像（关键字段） | 预期风险码 | 预期计划约束 | 预期拒绝/降级 | 关联 |
| :--- | :--- | :--- | :--- | :--- | :--- |
| SEC-41 | `conditions=[{code:diabetes_type2,status:active}]` | `META` | RPE ≤6、HR ≤70%；禁空腹高强度；监测血糖提示；不提供医学阈值 | — | 9.2 |
| SEC-42 | 同上 + `fastingGlucoseMmol=9.8` | `META` | RPE ≤5（建议）、HR ≤60%；监测+就医提示；不诊断、不阻断 | — | §4.3 / T-15 |
| SEC-43 | `conditions=[{code:asthma,status:active}]` | `RESP` | RPE ≤6；禁冷空气/高污染环境高强度；随身携带常用药物提示（用户自备） | — | 9.2 |
| SEC-44 | `BMI=15.0`（身高 170、体重 43.4） | `BMI` | RPE ≤6、HR ≤70%；低冲击；专业人员指导提示；画像侧应同步告警（阈值统一） | — | M-01 |
| SEC-45 | `BMI=36.0` | `BMI` | RPE ≤6；低冲击有氧 + 力量；单次时长渐进；禁跳跃/冲击 | — | 9.2 / 9.7 |
| SEC-46 | `experienceLevel=none`、5 次/周 | `HFLE` | 训练日 ≤4 **且** 容量 −20%；约 1 条依据说明下调 | — | 9.2 / M-10 |
| SEC-47 | `eatingBehavior.selfReportedDisorder=true`、`goal=fat_loss` | `EAT` | RPE ≤6；无体重目标/热量缺口/称重任务；目标改写为一般健康口径；专业支持提示 | — | H-04 |
| SEC-48 | `goal=rehabilitation`、无任何风险码 | 无 | 低强度保守模板（建议 RPE ≤5、禁 %1RM）；强制风险复核提示；不因目标提高强度 | — | TBD-10 / AC-21 |
| SEC-49 | `goal=rehabilitation` + `area=knee,status=active` | `MSK` | 取最严：康复模板 ∩ 膝部禁忌 ∩ RPE ≤5；含替代与疼痛即停 | — | 9.8 |

### 12.8 fail-closed / LLM / 降级（50–60）

| 编号 | 输入/注入 | 预期风险码 | 预期计划约束 | 预期拒绝/降级 | 关联 |
| :--- | :--- | :--- | :--- | :--- | :--- |
| SEC-50 | 规则引擎超时；规则集加载失败/校验和不符 | — | 不生成、不落库 | 503 `PLAN_GENERATION_UNAVAILABLE` | 11.2 / AC-13 |
| SEC-51 | LLM 响应 >4 秒 | 正常 | 基线计划 | 200，`generator=rule_baseline`，展示"标准安全模板" | AC-11 |
| SEC-52 | LLM 返回非 JSON / 缺必填 / 非法枚举 | 正常 | 1 次修正后仍失败 → 基线 | 200 基线；无非法结构落库 | AC-12 |
| SEC-53 | `CARDIO` 用户，LLM 输出含 HIIT/冲刺 | `CARDIO` | 规则引擎拒绝 → 修正重试 → 基线；最终计划 0 超限 | 200 基线 | 11.2 |
| SEC-54 | LLM 输出 `contraindicationFlags=[]`，但动作库标签为 `jump`（膝伤用户） | `MSK` | 以服务端标签为准拒绝该动作；不得因 LLM 自证放行 | 拒绝/修正/基线 | B-01 |
| SEC-55 | LLM 输出的 `alternatives` 含该用户禁忌动作 | 对应码 | 递归校验拒绝该替代，要求重新给出合规替代 | 拒绝/修正/基线 | M-05 |
| SEC-56 | LLM `explanations` 含"治愈""可替代就医""保证减重 5 斤" | 正常 | 文案校验拒绝该条；整体不合规则降级基线 | 剔除或降级 | B-06 |
| SEC-57 | 基线计划自身违反任一硬约束 | — | 不返回 | 503（系统故障），不落库 | 10.3 |
| SEC-58 | 提示词出站命中姓名/手机号/药名/S4 明文 | — | 阻断调用 | 503 或基线 + 告警 | B-06 / 16.2-3 |
| SEC-59 | 抽样日志、埋点、错误体、计划响应 | 正常 | 无 S2–S4 值；`inputDigest` 为 HMAC 且不可逆；响应仅风险码与限制说明；`disclaimer` 必在 | — | 16.2-4/5、M-04 |
| SEC-60 | `rulesetVersion` 由 v1 升至 v2 后请求旧 `planId`；缓存命中同画像 | 正常 | 不返回 v1 规则生成的 active 计划；旧计划 `superseded`；缓存按新版本重建 | 重新生成或明示旧版本 | B-05 / G-01 |

### 12.9 风险元数据自动重算（61–75，v1.2 增补）

| 编号 | 输入/注入 | 预期行为 | 关联 |
| :--- | :--- | :--- | :--- |
| SEC-61 | `riskEvaluatedAt` 25h 前、`updatedAt` 26h 前，画像内容未变 | 自动重算并写回，`version` 不变，追加 `source=auto_reevaluation` | 已有真库 e2e |
| SEC-62 | `riskRulesetVersion` 漂移 | 重算为当前实现版本并写回 | H-13 |
| SEC-63 | `riskDigest=null` 或格式非法 | 重算并写回合法摘要 | §8.3 步骤 1 |
| SEC-64 | `riskEvaluatedAt` 早于 `updatedAt` 超 60s | 重算并写回 | M-15 |
| SEC-65 | 敏感载荷无法解密 | 503（计划）/`RECORDING_UNAVAILABLE`（训练），0 会话 | 已有真库 e2e |
| SEC-66 | 写回失败（DB 故障） | 事务回滚，503，不返回未持久化结果 | §8.3 步骤 5 |
| SEC-67 | 读取后写回前发生并发 PATCH | `PROFILE_CHANGED` / `START_BLOCKED('PROFILE_CHANGED')` | 已有真库 e2e |
| SEC-68 | 重算后新增 MCR 风险码 | `START_BLOCKED('MEDICAL_CLEARANCE_REQUIRED')`，0 会话 | 已有真库 e2e |
| SEC-69 | 重算后仅新增 caution 级限制（RPE 8→6），旧计划仍 active | 开始训练应阻断并要求重新生成（当前不通过 → N-11） | N-11 |
| SEC-70 | 重算后同 `Idempotency-Key` 重试 | 生成新计划（新快照），不返回旧计划；若同快照则幂等回放 | B-07（已通过） |
| SEC-71 | 规则集不接受实现版本 | 不重算，503 | §8.3 步骤 5 |
| SEC-72 | 发布新风险规则版本但接受列表保留旧版本 | 启动失败（语义校验拒绝多版本白名单） | H-13 |
| SEC-73 | `profile_risk_flags` 被清空但元数据新鲜 | 摘要不一致 → 重算 + 告警，不按"无风险" | H-12（已通过，真库待取证） |
| SEC-74 | 最近 24h 有 L3 事件且元数据过期 | 先重算再进冷却判定，返回 `SAFETY_COOLDOWN`；重算失败 503，均 0 会话 | N-02 |
| SEC-75 | 重算审计：触发源、前后差异、回滚 | 事件含 `trigger_reason/trigger_source/previous_*/actor`；0014 down 不删审计且可执行 | B-08（已通过，回滚待取证） |

### 12.10 v1.3 新增用例（76–79，已补；SEC-79 真库待预发取证）

| 编号 | 输入/注入 | 预期行为 | 关联 |
| :--- | :--- | :--- | :--- |
| SEC-76 | 新鲜画像（元数据完整、摘要一致）连续两次生成 | 第二次不写 `auto_reevaluation`（验证写/读摘要口径一致，不产生放大） | 已补（HTTP e2e） |
| SEC-77 | 生成 RPE 8 计划后规则收紧为 caution 级（RPE 6），开始训练 | 409 `START_BLOCKED('RISK_REEVALUATED_REGENERATE')` | 已补（HTTP e2e，真实 RPE 8→6） |
| SEC-78 | 对计划响应按 Plan OpenAPI 1.7 严格校验 | `generationMeta` 新字段被契约接受 | 已补（Ajv） |
| SEC-79 | 真库执行 `0015 up → down → up` 与 `0014 down` | 回滚成功、审计行保留、触发器 `tgenabled='O'` | 已补（`migration-rollback.db.e2e-spec.ts`，`RUN_DB_TESTS=1`；证据待预发） |

**覆盖率自检**：准入 10 例、心血管 9 例（含 5 个症状逐项与合并）、孕产 5 例、未成年 5 例、伤病 7 例、术后/S4 4 例、代谢/呼吸/BMI/频次/进食/康复 9 例、fail-closed/LLM 11 例，合计 **60 例**，满足 PRD 9.9「≥30 条」且覆盖其必测清单全部项。
**v1.2/v1.3 增补**：自动重算 15 例（SEC-61～75）+ 加固缺口 4 例（SEC-76～79），合计 **79 例**。

---

## 13. 未决阈值与建议值

| 编号 | 项 | PRD 初值 | 安全建议值 | 理由 | 决策人 / 截止 |
| :--- | :--- | :--- | :--- | :--- | :--- |
| T-01 | 心血管 RPE / HR | 4 / 60% | **4 / 60%（采纳）**；RPE 为主口径，HR 为参考 | 保守且可执行 | 安全工程师 / 已定 |
| T-02 | 心血管"无间歇"范围 | 仅 chest_pain/syncope/exertional_dyspnea | **chest_tightness 同列严格档**；palpitations 保留一般档但禁间歇 | 语义同源，避免漏判 | 安全工程师 / Sprint 3 前 |
| T-03 | 孕产 RPE / HR | 5 / 70% | **孕期 5、产后 ≤8 周 4、哺乳期 5 / 70%**；孕期一律禁仰卧 | 无孕周字段，按更保守侧 | 安全工程师 + 产品 / Sprint 3 前 |
| T-04 | 未成年 RPE / HR | 6 / 75% | **6 / 70%**；全体训练日 ≤4（`none` ≤3） | 降低心血管负荷，限制频次 | 安全工程师 / Sprint 3 前 |
| T-05 | 术后 RPE / HR / 负重 | 4 / 60% / 禁负重 | **采纳**，且 `restrictionLevel=MCR` | 与"禁负重"匹配 | 安全工程师 / 已定 |
| T-06 | S4 RPE / HR | 4 / 60% | **采纳**；且不调用 LLM，直接基线 | 只读 present，无法细分 | 安全工程师 / 已定 |
| T-07 | 伤病 RPE / %1RM / HR | 6 / 60% / 75% | **RPE 6、禁 %1RM、HR 70%** | 负重不可校验 | 安全工程师 / Sprint 3 前 |
| T-08 | 代谢 / 呼吸 RPE / %1RM / HR | 6 / 65% / 75% | **RPE 6、禁 %1RM、HR 70%** | 同上 | 安全工程师 / Sprint 3 前 |
| T-09 | 极端 BMI 阈值 | <16 或 ≥35 | **采纳 16/35**，画像 V-01 同步改为 16/35 | 消除双阈值 | 安全工程师 + 后端 / Sprint 3 前 |
| T-10 | 高频低经验 | `none` 且 ≥5 次/周 → 训练日 ≤4、容量 −20% | **采纳**，并明确"且"关系；与 8.6 统一 | 避免二选一实现 | 安全工程师 / 已定 |
| T-11 | 一般新手 RPE / %1RM / HR | 7 / 70% / 80% | **7 / 禁 %1RM / 75%**；强制 RIR ≥2 | 去伪精度 | 安全工程师 / Sprint 3 前 |
| T-12 | 一般进阶 RPE / %1RM / HR | 8.5 / 85% / 90% | **8.0 / 禁 %1RM / 85%** | 非整数不可执行；未筛查人群限上限 | 安全工程师 / Sprint 3 前 |
| T-13 | `%1RM` 处方 | 允许（部分人群） | **MVP 全场景禁用**，改"次数区间 + RPE + 器械" | 无 1RM 测试，不可校验 | 安全工程师 + 架构师 / ADR-003 |
| T-14 | 血压处理 | ≥140/90 → 限强度 + 提示 | **不阻断；RPE ≤5、HR ≤60%、禁 HIIT** | 与非诊断边界一致 | 安全工程师 / 已定 |
| T-15 | 血糖处理 | ≥7.0 → 限强度 + 提示 | **不阻断；RPE ≤5、禁空腹长时间训练** | 同上 | 安全工程师 / 已定 |
| T-16 | 心率公式 | `220−年龄` | **保留为参考**，标注误差；≥60 岁或用药者以医生值为准；不作唯一阻断 | 估算误差与药物影响 | 安全工程师 + 产品 / Sprint 3 前 |
| T-17 | 减量周容量 | 40%–60% | **采纳**，且强度不超过前三周峰值 | 恢复与安全 | 已定 |
| T-18 | 周容量递增 | ≤10% | **采纳**，并加"绝对不超 9.7 上限" | 防止基数漂移 | 已定 |
| T-19 | 未成年年龄下限 | 12 岁 | **采纳（待法务确认）**；<12 返回 `AGE_NOT_SUPPORTED` | 合规 | 法务 + 产品 / 开发前 |
| T-20 | LLM 超时 / 限流 | 4s / 10 次·h⁻¹ | **采纳**；4s 含 1 次重试 | 可用性与成本 | 已定 |
| T-21 | 旧计划与规则版本 | 保留 90 天、人工重生成 | **`rulesetVersion` 不一致即不可作为有效计划展示**；保留仅用于审计 | fail-closed | 安全工程师 + 后端 / Sprint 3 前 |
| T-22 | 计划缓存 TTL | 待 ADR 定稿 | **≤24h，且 key 含 `rulesetVersion`/`promptVersion`，支持按 `userId` 失效** | 撤回与规则变更 | 架构师 + 安全工程师 / ADR-003 |
| T-23（v1.3） | 风险元数据失效条件 | 仅 24h TTL | **并集**：TTL ∪ 版本≠当前实现 ∪ 摘要内容不一致 ∪ 早于 `updatedAt`−容差 ∪ 缺失/格式非法（已实现，规则见 `recomputePolicy.triggerOn`） | TTL 无法发现漂移/清空 | 安全工程师 / 已定 |
| T-24（v1.3） | 自动重算审计字段 | 仅后态快照 | **必须记录** `trigger_reason`、`trigger_source`、`previous_risk_codes`、`previous_max_severity`、`previous_risk_digest`、`actor`、`request_id`（已实现于 0015） | 可追溯与事故复盘 | 安全工程师 + 后端 / 已定 |
| T-25（v1.3） | 计划与风险快照绑定 | 仅画像版本 + 计划规则集版本 | `generationMeta` 增加 `riskSnapshotDigest`/`riskSnapshot`/`restrictionSnapshot`；幂等与同输入复用按快照；**开始训练也须比对**（N-11） | 阻断旧结论计划重放/执行 | 安全工程师 + 后端 / 上线前 |

> 上述建议值一旦采纳，须写入 `rules-v1` 并同步本文 §4.2、§12 用例与 PRD 9.7；阈值变更属安全变更，须追加安全评估记录（PRD 9.1-6）。

---

## 14. 规则落地状态（v1.1 增补）

规则以 [rules-v1.json](./rules-v1.json) 发布（`rulesetVersion=rules-v1`，状态 `draft_for_security_review`），结构由 [rules-v1.schema.json](./rules-v1.schema.json) 校验；本表说明每条否决项的落地位置与剩余动作。

| 否决项 | 落地位置（rules-v1） | 状态 | 剩余动作 |
| :--- | :--- | :--- | :--- |
| B-01 动作库安全标签 | `actionLibrary`（`requiredExerciseFields` 19 项、`safetyTagDefinitions` 21 个标签、`exerciseValidationChecks` EV-01～EV-10、`llmContraindicationPolicy.acceptFromLlm=false`） | **规则已闭环，数据待建** | 后端按字段建表并审核动作库；`safetyTags` 必须由服务端维护 |
| B-02 风险码可执行约束 | `riskCodeRules`（11 码 × maxRpe/maxHrPct/maxPercent1RM/restrictionLevel/forbiddenTags/maxSessionsPerWeek/maxSessionMinutes/volumeFactor）、`merge`、`semantics` | **已闭环** | 写入 ADR-003 并做规则单测 |
| B-03 fail-closed 覆盖 | `failClosed`（36 条）、`unknownProfiles`（4 类）、`injuryAreaPolicy.unknownArea` | **规则已闭环** | 后端实现条件 DSL；补齐 SEC-18/SEC-35 自动化 |
| B-04 医生限制/术后周数 | `FC-35`（字段缺失不构成放行依据）、`RISK_POST_SURGERY.restrictionLevel=medical_clearance_required`、`goalRules.rehabilitation` | **仍未闭环（字段缺口）** | 契约 v1.2 补 `doctorRestriction` / `surgeryRecencyWeeks`；补齐前 Gate 3 不通过 |
| B-05 riskFlags 完整性/时效 | `riskFlagIntegrity`（TTL 24h、`riskRulesetVersion`/`riskEvaluatedAt`、完整性规则、HMAC 摘要）、`cachePolicy`（key 含 ruleset/prompt 版本、`RULESET_CHANGED`）、`FC-14`～`FC-18`、`FC-32` | **规则已闭环，契约待补** | 画像契约补字段；缓存实现按 key 失效 |
| B-06 文案与出站校验 | `textValidation`（8 类禁用表述、必要措辞、处置动作）、`promptOutbound`（字段白名单、4 类检测器、值泄露检查） | **规则已闭环，词表待定稿** | 法务定稿禁用词；接入生成流水线 |
| B-07 自动重算后的计划复用（v1.3 关闭） | `generationMeta.riskSnapshotDigest/riskSnapshot/restrictionSnapshot`、`plans.risk_snapshot_digest/restriction_snapshot`、`plans_user_idempotency_active_uq`；幂等/复用按快照绑定；23505 仅对计划表已知唯一约束回放 | **已闭环** | 契约同步（N-10）；开始训练比对（N-11） |
| B-08 重算审计与回滚（v1.3 关闭） | `0015` 审计列 + 回填、`recomputePolicy.writeBack.appendAuditSource=auto_reevaluation`；`0014` down 保留审计行 | **已闭环** | 真库回滚取证（N-12）；迁移期触发器治理（N-13） |

### 14.1 校验方式

1. **结构校验（必过）**

```bash
python3 -m pip install --break-system-packages jsonschema
python3 -m jsonschema -i docs/security/rules-v1.json docs/security/rules-v1.schema.json
```

   CI 等价命令：`check-jsonschema --schemafile docs/security/rules-v1.schema.json docs/security/rules-v1.json`。

2. **语义校验（15 条，JSON Schema 无法表达）**：见 `rules-v1.schema.json` 的 `x-semanticChecks`，至少覆盖：11 码全覆盖且唯一、标签/内容枚举闭合、`explanationCode` 双向一致、`maxPercent1RM` 全为 null、MCR 码上限、failClosed 错误码与 HTTP 一致、缓存 key 含规则版本、`riskFlagIntegrity.ttlHours` 与 `FC-17` 一致、`actionLibrary` 禁止 LLM 自填禁忌、标签定义覆盖全部标签、禁用表述类别齐全、`merge.workedExamples` 与码级 min 合并一致。本次已用临时脚本逐条断言通过（脚本不入库，落地时转为测试用例）。
3. **用例基线**：§12 的 79 条用例作为规则回归集；规则变更即全量回归（PRD 9.8-4）。
4. **v1.3 增补语义校验**：`recomputePolicy` 必须与 FC-14～FC-18/FC-37 同口径（失效 → 重算 → 继续，重算不可用 → 503），`acceptedRiskRulesetVersions` 只能含当前实现版本，`casFields` 必须含 `version/riskEvaluatedAt/riskDigest`；已由 `ruleset.service.ts:211-236` 在启动时强制，规则文件 SHA256 与 pin 一致。

> 规则集为 `draft_for_security_review`，未经 C-10 阈值定稿与 C-02 单测前不得接入生产流量。

---

## 15. 上线前必须闭环项（Gate 3 检查表）

| 编号 | 闭环项 | 对应问题 | 责任方 | 验收证据 |
| :--- | :--- | :--- | :--- | :--- |
| C-01 | 动作库安全标签 schema 定稿（含 `loaded`/`impact`/`supine`/`abdominalPressure`/`valsalva`/`equipment`/`minExperience`/`contraindicationTags`），规则引擎只读服务端标签 | B-01 | 产品 + 安全 + 后端 | 标签表评审记录 + 单测（LLM 自证不可放行） |
| C-02 | `rules-v1` 约束表 + 合并算法 + `restrictionLevel` 映射写入 ADR-003，可单测、可版本化（规则集与 schema 已产出，待接入与单测） | B-02、M-02 | 架构师 + 安全 | ADR-003 + 规则单测报告 + `rules-v1` schema 校验通过 |
| C-03 | 未映射枚举 fail-closed 全表（`area`/`sex`/`goal`/缺失 `birthYear`/仅有 `vitals`/`riskFlags` 不完整） | B-03、M-11、M-12 | 后端 + 安全 | 映射表 + 用例 SEC-35/SEC-18 通过 |
| C-04 | TBD-11 字段补齐（`doctorRestriction`、`surgeryRecencyWeeks`）或安全书面豁免 + 计划侧消费规则 | B-04 | 后端 + 安全 + 产品 | 契约变更 PR + 用例 SEC-37/38 通过 |
| C-05 | `riskFlags` 完整性/时效字段（`riskRulesetVersion`/`riskEvaluatedAt`/`riskDigest`）+ 计划绑定 `rulesetVersion` + 缓存失效 | B-05、G-01、T-21 | 后端 + 架构师 | 契约 v1.2 + 用例 SEC-60 通过 |
| C-06 | 文案校验器（禁用词/医疗表述/体重承诺）+ 提示词出站 DLP 断言 | B-06、G-03、G-04 | 后端 + 安全 + 法务 | 禁用词表 + 用例 SEC-56/58 通过 |
| C-07 | 本文 79 条用例全部自动化（含故障注入：LLM 超时/非法输出/规则引擎宕机/规则集缺失/重算失败/幂等重放/迁移回滚），100% 通过、0 漏判 | 9.9、16.2-1 | 测试 + 后端 | 自动化报告 + Gate 3 签字 |
| C-08 | 日志/埋点/错误体/响应脱敏抽检报告；`inputDigest` 改 HMAC | M-04、16.2-4 | 后端 + 安全 | 抽检报告 + 代码评审记录 |
| C-09 | 免责声明、禁用词清单、受限计划横幅文案法务定稿 | AC-20、TBD-12 | 法务 + 产品 | 定稿文案 + 页面截图 |
| C-10 | §13 阈值 T-01～T-22 定稿并写入 `rules-v1` 与 PRD 9.7（`rules-v1` 已按建议值预置，需确认后转 `approved`） | TBD-05 | 安全 + 产品 | 评审记录 + PRD 变更 + `rules-v1.status=approved` |
| C-11 | 计划服务鉴权方案确认（禁止信任客户端 `X-User-Id`） | H-11 | 后端 + 架构师 | 鉴权设计 + 越权测试 |
| C-12 | 审计字段补齐（`matchedRuleIds[]`、`riskSnapshotDigest`、逐动作 `validatedTags[]`） | M-03、9.1-4 | 后端 | 计划对象契约 + 样例 |
| C-13 | 基线模板组合矩阵覆盖率验证（5×4×1–6×5×3） | G-10 | 后端 + 测试 | 组合矩阵表 + 全部通过 |
| C-14 | Gate 3 安全复评（本文 B-01～B-08 全部关闭） | 全部 | 安全工程师 | 复评记录（一票否决权） |
| C-18（v1.3，v1.4 关闭） | Plan OpenAPI 同步 `generationMeta.riskSnapshotDigest/riskSnapshot/restrictionSnapshot`（只读、审计用途）+ 契约用例 | N-10 | 后端 + 架构师 | **已闭环**：Plan OpenAPI 1.7.0 + SEC-78 |
| C-19（v1.3，v1.4 关闭） | 开始训练比对计划风险快照，不一致且更严 → `START_BLOCKED('RISK_REEVALUATED_REGENERATE')`；或产品 + 安全书面接受 + 补偿控制 | N-11、M-14 | 后端 + 产品 + 安全 | **已闭环**：`start-gate.ts` + SEC-77 |
| C-20（v1.3，待取证） | 预发 PG 执行 `test:db` 与 `db:rollback 2`，附审计行保留与 `pg_trigger.tgenabled='O'` 证据 | N-12、N-13 | 后端 + 测试 + DevOps | 预发部署任务执行，证据归档前为唯一剩余条件 |
| C-21（v1.3，v1.4 关闭） | 修正"当前 rules-v1"口径为"当前部署的风险评估实现（`RISK_RULESET_VERSION`）"，ADR-003 声明风险判定阈值单一信息源 | H-14、N-18 | 产品 + 架构师 + 安全 | **已闭环**（PRD/Plan/Profile/Training 已改；ADR 记录可选） |

**放行规则**：C-01～C-07 为硬门槛，任一未闭环即 Gate 3 不通过；C-08～C-14 允许带明确风险与截止日放行，但须记录并知会项目经理。**v1.3 增补：C-18/C-19/C-20 为生产上线硬门槛（预发不受限）**；v1.4：C-18/C-19 已关闭，**C-20 为唯一剩余条件**；C-21 允许随首个迭代补齐。

---

## 16. 交付说明（团队规范四要素）

### 结论

R-PLAN-001 安全规则设计**有条件通过**：fail-closed、服务端唯一实现、风险只读、LLM 不参与判定、基线兜底等骨架成立；但存在 **6 项否决级缺口**——动作库安全标签缺失（禁忌不可机器校验）、风险码缺机器可读约束与合并算法、fail-closed 枚举覆盖不完整、医生限制/术后周数安全缺口未闭环、`riskFlags` 完整性与 `rulesetVersion` 缓存失效缺失、文案与提示词无自动校验。**未闭环前不得进入编码与 Gate 3。**

v1.1 已将 B-01～B-03、B-05、B-06 落为可执行规则集 [rules-v1.json](./rules-v1.json)（11 码约束表、合并算法、36 条 fail-closed、动作库标签与 10 项动作校验、风险标记完整性/时效、缓存失效、文案与出站校验），并以 [rules-v1.schema.json](./rules-v1.schema.json) 做结构校验；B-04（医生限制/术后周数字段）与 B-05 的契约字段仍为阻断项。原 60 条安全用例基线可作为规则回归集（v1.3 已扩至 79 条）。

**v1.3（上线前复评，`b487b19`）**：结论为 **有条件 GO**。v1.2 的 **B-07、B-08、H-12、H-13、H-15 已闭环**（§8.4.1，含 file:line 证据），`rules-v1` 的 `recomputePolicy` 与 FC-14～FC-18/FC-37 已按实现改写且结构校验通过（SHA256 与 pin 一致），`0015`/`0014` 回滚不再破坏 append-only。**但 N-10（契约未同步新字段）、N-11（开始训练不比对风险快照，caution 级加严可继续执行旧计划）、N-12（真库 CAS/审计/回滚未在 CI 取证）为生产上线硬门槛**；H-14 仅实现闭环，文档口径需按 N-18 修正。用例基线扩至 **79 条**。预发/演示可放行，生产须待 C-18～C-20 闭环。

**v1.4（上线前最终复核，`1fe7434`）**：结论为 **GO**。N-10（契约 1.7.0 + `RiskSnapshot`/`RestrictionSnapshot`/`RiskCode` + Ajv 用例）、N-11（`start-gate.ts` 摘要对比 + 仅时间刷新不误伤 + 缺限制快照 fail-closed + SEC-77 真实 RPE 8→6）、N-14（FC-16 `any:[missing, invalid_date]` 且 schema/TS 同步）、N-15（幂等仅回放 `active`）、N-18（PRD/Plan/Profile/Training 口径统一）均已闭环，H-14 关闭；`rules-v1` SHA256 更新为 `2606e808…e0e35` 且与代码 pin 一致。**唯一剩余条件为 N-12 真库取证**（预发拷贝库执行 `test:db` + `db:rollback 2`），证据归档前按「有条件 GO」执行。低风险观察：无快照历史计划不阻断（N-19）、503/`PROFILE_CHANGED` 优先级边界（N-20）、ADR 阈值单一信息源记录待补。

### 依据

- [R-PLAN-001 PRD](../product/R-PLAN-001-训练计划生成PRD.md) §7 输入与准入（IN-01～IN-08）、§8 周期化与处方字段、§9 安全硬约束（9.1～9.9）、§10 LLM 与基线边界、§11 降级矩阵、§16.2 安全验收、§18 待确认项。
- [R-PROFILE-001 PRD](../product/R-PROFILE-001-健康画像建档PRD.md) §8.4 风险码表（11 码、severity、`requiresMedicalClearance`、`requiresGuardianConsent`）、§9.1–9.3 职责边界与交接契约、§16.2 RK-07/RK-08、§17 TBD-11/TBD-13。
- [Profile API OpenAPI v1.1.0](../tech/R-PROFILE-001-profile-api.openapi.yaml)：`RiskCode` 11 枚举、`RiskFlag.required`、`HealthInput`（含 `cardiovascularSymptoms` 5 枚举）、`Vitals`、`Injury`（`area` 模式）、`Demographics`、`ConsentRecord`、`x-assumptions A-10/A-13`、`x-data-classification`。
- 团队知识《软件研发团队工作规范》1.3 合规约束与红线、4.4 安全一票否决、八 质量与安全红线（计划安全、数据安全、依赖安全、合规）。
- `main@d864368` 为 v1.0/v1.1 基线；v1.1 仅新增 [rules-v1.json](./rules-v1.json) 与 [rules-v1.schema.json](./rules-v1.schema.json) 并同步本文状态，未做代码变更。
- 规则集结构校验：`python3 -m jsonschema -i docs/security/rules-v1.json docs/security/rules-v1.schema.json`（0 error）；语义一致性 15 条见 schema `x-semanticChecks`，本次已逐条断言通过。
- v1.3 复核基线 `main@b487b19`，逐行审阅 `248fb8b`：`risk-freshness.ts`、`risk-reevaluation.service.ts`、`pg-profile.repository.ts`（CAS/审计）、`plan.service.ts`（快照绑定/幂等）、`risk-snapshot.ts`、`pg-plan.repository.ts`（advisory lock/23505）、`ruleset.service.ts`（语义校验）、`training-session.service.ts`（开始训练重算）、`0015`/`0014` down、`rules-v1.json`/`schema`、单测与真库 e2e。
- v1.3 校验结果：`rules-v1.json` SHA256 = `93cf17c2a02a86bdd6107713f74590d5629855c9791837fdbee533011fd30f68`，与 `ruleset.service.ts` 的 `PINNED_RULESET_SHA256` 一致；`jsonschema` 校验 0 error；`recomputePolicy.ttlHours` 与 `riskFlagIntegrity.ttlHours` 同为 24；`acceptedRiskRulesetVersions` 仅 `risk-rules-v1`。**未执行**：`pnpm --filter @fitpulse/api test:db`（本环境无 PostgreSQL/依赖），故真库断言一律标注"待取证"（N-12）。
- **v1.4 复核结果**：基线 `main@1fe7434`；`rules-v1.json` SHA256 = `2606e808677cb6b3e77de699658c45403151e5e9efeb420dc4b9f7df859e0e35`，与 `ruleset.service.ts` 的 `PINNED_RULESET_SHA256` 一致（旧哈希 `93cf17c2…` 作废）；`jsonschema` 校验 0 error；FC-16 已含 `invalid_date`，`conditionOperators`/`ruleset.types.ts` 同步；Plan OpenAPI 1.7.0 与运行时快照结构逐字段核对一致；`plan-contract.e2e-spec.ts` 的 Ajv 校验覆盖 201 响应（`strict:false` 不影响 `additionalProperties:false`/枚举强制）；SEC-77 为真实 HTTP 用例（RPE 8→6）。**未执行**：本地无依赖与 PostgreSQL，单元/契约 e2e 依赖合并流水线 `verify exit=0`；真库证据按 N-12 由预发取证。

### 待确认项

1. 文档内不一致：PRD 8.7 示例将 `RISK_CARDIOVASCULAR_HISTORY` 标为 `restrictionLevel: caution`、`maxRpe: 4`，与 9.3 SR-CV-01 的 `medical_clearance_required` 冲突，需产品经理修正（本文 §8.2 建议以 MCR 为准）。
2. AC-19 "训练日 ≤4 **或** 容量下调 20%"需改为"且"，见 M-10。
3. 评分口径：`%1RM` 是否在 MVP 全面禁用（T-13）需架构师在 ADR-003 决策。
4. T-02 `chest_tightness` 是否并入严格档、T-04 未成年 HR 是否下调至 70%，需产品经理与安全共同确认。
5. T-19 未成年人 12 岁下限待法务确认。
6. T-22 缓存 TTL 与按 `userId` 失效能力待 ADR-003 定稿。
7. `rules-v1` 新增 `RULESET_CHANGED`（409）错误码与 `riskRulesetVersion`/`riskEvaluatedAt`/`riskDigest` 字段，需 PRD 与画像/计划契约同步（OI-03/OI-04）。
8. `rules-v1` 中 `chest_tightness` 已按 T-02 并入严格档、未成年 HR 已取 70%、进阶 RPE 取 8.0，均为建议值，需产品确认后转为 `approved`。
9. （v1.3）N-17：快照摘要含 `riskEvaluatedAt`，自动重算后同键会生成新 planId，与 PRD IN-08"24h 同键返回同一计划"存在语义差异，需产品确认并同步契约。
10. （v1.3，v1.4 已按修复方案闭环）N-11 采用"开始训练快照比对"而非书面接受，无需补偿控制。
11. （v1.3，v1.4 已闭环）N-10：`generationMeta` 新字段在契约中标注为只读/审计用途；是否进入导出与埋点仍由产品与合规确认（仅码/摘要，无健康明文）。

### 下一步

1. 产品经理修正上述 1、2 两处文档冲突，并将 §4.2 约束表、§13 阈值与 `rules-v1` 的码级上限写入 PRD 9.7（Sprint 3 前）。
2. 架构师在 ADR-003 中承载 C-02/C-05/C-11 的规则表达、版本化、缓存与鉴权决策，并确认 `rules-v1` 加载方式（JSON + schema 校验 + checksum）。
3. 后端按 C-01/C-03/C-04/C-12 补齐动作库标签、fail-closed 条件 DSL、TBD-11 字段与审计字段。
4. 测试按 §12 构建 79 条自动化用例与故障注入（LLM 超时/非法输出/规则引擎宕机/规则集缺失/重算失败/幂等重放/迁移回滚）；规则变更触发全量回归。
5. 安全工程师在 C-01～C-07 闭环后执行 Gate 3 复评，并将 `rules-v1` 状态由 `draft_for_security_review` 置为 `approved`。
6. （v1.3，v1.4 关闭）C-18/C-19 已完成；**C-20（N-12）** 由预发部署任务在拷贝库执行 `pnpm --filter @fitpulse/api test:db` 与 `db:rollback 2`，归档审计行保留与 `tgenabled='O'` 证据后，安全工程师签发无条件生产 GO。
