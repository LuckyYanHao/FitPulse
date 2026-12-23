# R-USER-002 账号注销安全评审

| 项 | 内容 |
| :--- | :--- |
| 评审编号 | `SEC-REVIEW-R-USER-002-01` |
| 评审对象 | 账号注销实现：`feature/R-USER-002-account-deletion @1ef2e5c`（与 `main@1ef2e5c` 同一提交） |
| 评审范围 | `DELETE /api/v1/auth/me` 链路、`0016_account_erasure` 迁移、`profile_erasure_log` 复用、`IdentityGuard` 放行路径、审计与日志 |
| 关联输入 | [R-PROFILE-001 画像 PRD](../product/R-PROFILE-001-健康画像建档PRD.md) F-11、[R-TRACK-001 安全评审](./R-TRACK-001-安全评审.md) v1.1、[ADR-001 健康画像持久化与 API 版本化](../tech/ADR-001-健康画像持久化与API版本化.md)、团队规范 §8 安全红线 |
| 评审人 | 安全工程师 |
| 评审日期 | 2026-12-23 |
| 评审结论 | **NO-GO（阻断上线）**：B-01/B-02/B-03/B-04 属"删除不留残留 + 审计不可篡改"红线缺口，必须先修复并复验；修复后可转"有条件 GO" |
| 验证方式 | 静态审计（全链路逐行）+ 单测/HTTP e2e（348 passed，10 个真库套件因本环境无 PostgreSQL 跳过）+ 用 PGlite 实跑 0001～0016 迁移与关键 SQL 语义（见 §6） |

> 本文只做评审与修复建议，**不改代码、不改迁移**。所有"必须"均为上线硬门槛，与团队规范 §8 同级。

---

## 1. 结论

### 1.1 总体判断

**当前提交不可上线。** 设计方向是对的（单事务、advisory lock、双审计、幂等回执、guard 侧令牌失效），但存在 4 项落在合规红线上的缺口：

1. **B-01（高）** 画像被软删（`profiles.deleted_at` 非空）时，账号注销**跳过**画像删除，直接返回 `erased=true, profiles:0`，健康画像、训练计划、训练记录**全部残留**——已用 SQL 实测复现（§6 场景 B）。
2. **B-02（高）** `profiles.user_id` **没有到 `users` 的外键**，账号物理删除后仍可写入新画像（实测可插入），存在"注销回执已出、健康数据随后写入"的窗口。
3. **B-03（高）** `profile_erasure_log` **没有 append-only 触发器**（0016 只给新建的 `account_erasure_log` 加了），注销链路写入的这张审计表可被 `UPDATE/DELETE` 直接改删；且 `account_erasure_log` **不拦 `TRUNCATE`**——"审计不可篡改"只在部分场景成立。
4. **B-04（高）** `0016` 的 **down 脚本无条件 `DROP TABLE`**，回滚即销毁注销审计（实测 1 行 → 0 行），与团队"审计留存/不可篡改"口径和 0014/0015 down 的既有约定（显式保留审计）自相矛盾。

另有 B-05（二次认证缺失）、B-06（无产品入口，PIPL 便捷性）、B-07（留存口径未书面化）、B-08（部署顺序）为上线前需闭环项，不单独阻断代码评审但阻断发布。

### 1.2 逐项回答提问

| 提问 | 结论 |
| :--- | :--- |
| 1) 删除范围是否覆盖画像/计划/训练记录 | **正常画像路径覆盖，软删画像路径不覆盖（B-01）**。级联链路实测有效：`profiles` → `plans` / `workout_sessions` / `workout_set_logs` / `workout_safety_events` / `profile_risk_flags` / `profile_risk_events` / `profile_access_log` 全部清空 |
| 审计是否符合"不留 PII/健康明文" | **符合**。两表列级只有 `uuid`、计数、`scope text[]`、`request_id`、`source`、时间戳；e2e 断言列名与内容均无邮箱/密码哈希/症状/伤病（§5） |
| 审计 append-only | **部分符合**（B-03）：`account_erasure_log` 拒绝 UPDATE/DELETE，但**不拦 TRUNCATE**；`profile_erasure_log` **完全不设防** |
| 留存口径 | **未定义**（B-07）：无留存期限、无法律依据说明、无访问控制与归档策略；两表长期保留 `user_id` 属于假名化个人信息 |
| 2) token 吊销 / `@AllowErasedAccount` 越权面 | **无越权读写面，但有两个需书面知悉的边界**：旧 access token 只能打在 `DELETE /auth/me` 上（幂等回执），其它路由一律 401；放行路径同时跳过了 `status='disabled'` 校验（B-09）。无 jti 黑名单，旧 token 失效完全依赖 guard 的每请求 DB 校验（B-10） |
| 3) 并发与幂等 | **可靠**。`pg_advisory_xact_lock(hashtext(user_id))` + `SELECT ... FOR UPDATE` + 单事务，并发两次一个 `erased=true` 一个 `alreadyErased=true` 且同一 `receiptId`，只落一条审计（代码 + 单测/e2e 一致） |
| 4) 0016 up/down 与 0014→0015→0016 顺序 | up 幂等可重复执行；**down 破坏审计不可变（B-04）**；顺序上必须先迁移后发版，否则 `DELETE /auth/me` 500（事务回滚，不会半删） |
| 5) 审计与日志脱敏 | **符合**，仅个别一致性问题（B-11）：日志只有掩码用户 ID、回执 ID 与计数，无邮箱/令牌摘要/健康值 |

### 1.3 放行条件

- B-01～B-04 修复并附复验证据（真库 e2e + 迁移回滚演练）→ 转**有条件 GO**；
- B-05～B-08 在提测前闭环（B-05/B-08 建议随本次修复一起做）；
- B-09～B-13 可排入下个迭代，但须在发布说明中书面知悉。

---

## 2. 资产与攻击面

### 2.1 资产

| 资产 | 位置 | 敏感级 |
| :--- | :--- | :--- |
| 健康画像（含 S3/S4 密文与 S2 体格指标） | `profiles`、`profile_risk_flags`、`profile_risk_events` | 最高（敏感个人信息） |
| 训练计划 / 训练记录 / 不适事件 | `plans`、`workout_sessions`、`workout_set_logs`、`workout_safety_events` | 高（派生健康信息） |
| 账号凭据 | `users`（邮箱 + argon2id 哈希）、`refresh_tokens`（SHA-256 摘要） | 高 |
| 注销审计（留存证据） | `account_erasure_log`、`profile_erasure_log` | 高（合规举证） |
| Access token | JWT（HS256，默认 900s，无状态） | 高（持有即可注销） |

### 2.2 威胁 → 攻击面 → 缓解措施

| 威胁 | 攻击面 | 现有缓解 | 缺口 |
| :--- | :--- | :--- | :--- |
| T1 注销后数据残留（"假删除"） | 软删画像分支 `deleted_at IS NULL` 过滤 | 级联外键 | **B-01** |
| T2 注销后并发写入无主健康数据 | `profiles.user_id` 无外键；guard 检查与写入之间的 TOCTOU | 无 | **B-02** |
| T3 审计被篡改/清空以掩盖违规删除 | 应用 DB 角色 = 表 owner；`TRUNCATE`；`profile_erasure_log` 无触发器 | `account_erasure_log` 行级触发器 | **B-03**、B-12 |
| T4 回滚/运维操作抹掉注销证据 | `0016 down` 无条件 DROP | down 文件有注释提醒 | **B-04** |
| T5 令牌被盗后被冒名注销（不可逆破坏） | `DELETE /auth/me` 仅凭 Bearer，无二次认证、无限流 | 15 分钟短 TTL、`Cache-Control: no-store` | **B-05** |
| T6 旧 access token 在注销后继续读写 | JWT 无状态 | guard 每请求查 `users` 存在且 `active` | 无（设计可接受，见 B-10） |
| T7 用 `@AllowErasedAccount` 扩散到其它路由 | 装饰器可被误加到任意 handler | 仅 `auth.controller.ts:77` 一处，注释明确禁令 | B-13（缺自动化守护） |
| T8 通过重放拿回执推断他人在此平台注册过 | `alreadyErased` 回执 | 需持有该账号有效 access token | 无（可接受） |
| T9 大并发刷新与注销交错产生悬空令牌 | `refresh_tokens` 旋转 | `user_id` 外键 `ON DELETE CASCADE` + 条件更新 | 无（实测删账号后令牌行清空） |

---

## 3. 缺口清单（按风险排序）

> 等级：**高** = 合规红线/数据残留/审计失真；**中** = 可被滥用或证据不足；**低** = 一致性与可维护性。

### B-01（高）软删画像导致注销漏删健康数据

| 项 | 内容 |
| :--- | :--- |
| 类型 | 数据残留 / 删除范围缺陷（CWE-459 清理不完整） |
| 等级 | **高（P0）** |
| 位置 | [pg-auth.repository.ts](file:///workspace/FitPulse-2a7u94fk/apps/api/src/modules/auth/persistence/pg-auth.repository.ts#L229-L235)；同样问题存在于画像侧 [pg-profile.repository.ts](file:///workspace/FitPulse-2a7u94fk/apps/api/src/modules/profile/persistence/pg-profile.repository.ts#L425-L430) |
| 复现 | 1) 将某用户 `profiles.deleted_at` 置为 `now()`（schema 明确支持软删：[0001_create_profiles.sql](file:///workspace/FitPulse-2a7u94fk/apps/api/db/migrations/0001_create_profiles.sql#L6)、[#L42](file:///workspace/FitPulse-2a7u94fk/apps/api/db/migrations/0001_create_profiles.sql#L42)）；2) 调 `DELETE /auth/me`。`SELECT ... WHERE user_id=$1 AND deleted_at IS NULL` 返回 0 行 → `profileId=null` → 不执行 `DELETE FROM profiles`，级联链整体不触发；3) 响应 `erased=true, deleted.profiles=0`，而 `profiles`/`plans` 行仍在 |
| 证据 | PGlite 实跑 0001～0016 后按同一 SQL 复刻：`B 软删画像时注销查询命中 = 0`、`B 注销后健康画像残留 = 1`、`B 注销后训练计划残留 = 1`（§6） |
| 影响 | 用户拿到"已删除"回执，但敏感健康数据仍在库中且不再有任何入口可删；同时审计 `deleted_profiles=0` 与事实不符，审计证据失真 |
| 修复建议 | 注销语义应为"清理该 user 的**全部**画像"，去掉 `deleted_at IS NULL` 过滤（改为 `SELECT id FROM profiles WHERE user_id = $1 FOR UPDATE` 并对多行循环/批量删）；计数按实际删除行数写入。画像侧 `DELETE /profiles/me` 需同步修正，避免两套语义分叉。并补真库用例：软删画像 + 注销 → `profiles/plans/sessions` 均为 0 |

### B-02（高）`profiles.user_id` 无外键，注销后仍可写入无主画像

| 项 | 内容 |
| :--- | :--- |
| 类型 | 竞态 / 删除完整性（TOCTOU，CWE-367） |
| 等级 | **高（P0）** |
| 位置 | [0001_create_profiles.sql#L10](file:///workspace/FitPulse-2a7u94fk/apps/api/db/migrations/0001_create_profiles.sql#L10)（`user_id uuid NOT NULL`，无 `REFERENCES users`）；删除顺序见 [pg-auth.repository.ts#L289-L304](file:///workspace/FitPulse-2a7u94fk/apps/api/src/modules/auth/persistence/pg-auth.repository.ts#L289-L304) |
| 复现 | 请求 A（`POST /profiles`）通过 [identity.guard.ts#L61-L65](file:///workspace/FitPulse-2a7u94fk/apps/api/src/common/identity/identity.guard.ts#L61-L65) 的账号存在性检查后暂停；请求 B（`DELETE /auth/me`）提交；A 恢复并 `INSERT INTO profiles` → 成功，库里出现指向已删除账号的健康画像。PGlite 实测：`DELETE FROM users` 后 `INSERT INTO profiles (user_id=...)` **成功**（§6） |
| 影响 | 注销承诺"数据不可恢复地删除"被打破；被删账号的画像无法通过任何账号再访问，但仍占库且属于未清理的敏感个人信息 |
| 修复建议 | 新增 `0017`：`profiles.user_id REFERENCES users(id) ON DELETE CASCADE`（先清理存量孤儿行，注意 `db/seeds/0001_dev_profile.sql` 的演示 `user_id` 可能无对应 `users` 行）；或采用"两阶段注销"：先 `UPDATE users SET status='disabled'` + 吊销令牌并提交，再删数据、最后删账号行，并在删账号前对 `profiles` 做一次按 `user_id` 的兜底清理。二者取其一，但必须让"账号不存在"成为写入的硬约束而非仅靠 guard |

### B-03（高）审计不可篡改只覆盖一张表，且不拦 TRUNCATE

| 项 | 内容 |
| :--- | :--- |
| 类型 | 审计完整性（CWE-778 审计记录不充分 / 可篡改） |
| 等级 | **高（P0）** |
| 位置 | [0016_account_erasure.sql#L45-L56](file:///workspace/FitPulse-2a7u94fk/apps/api/db/migrations/0016_account_erasure.sql#L45-L56)（只有 `account_erasure_log` 有触发器，且仅 `BEFORE UPDATE OR DELETE`）；[0011_track_history_and_profile_erasure.sql#L24-L46](file:///workspace/FitPulse-2a7u94fk/apps/api/db/migrations/0011_track_history_and_profile_erasure.sql#L24-L46)（`profile_erasure_log` 无任何触发器） |
| 复现 | PGlite：`UPDATE account_erasure_log ...` → 报 `append-only: UPDATE is forbidden`（符合预期）；`DELETE` 同样被拒；但 `TRUNCATE account_erasure_log` **成功**；`UPDATE/DELETE profile_erasure_log` **均成功**（§6） |
| 影响 | 注销链路同时写两张审计表（[pg-auth.repository.ts#L268-L326](file:///workspace/FitPulse-2a7u94fk/apps/api/src/modules/auth/persistence/pg-auth.repository.ts#L268-L326)），其中一张可被任意改删；持 DB 凭据者（含应用自身角色，见 B-12）可用一条 `TRUNCATE` 清空另一张——"注销不可抵赖"的举证链不成立 |
| 修复建议 | 新增 `0017`：① 给 `profile_erasure_log` 加与 0016 相同的 append-only 函数+触发器；② 为两表补 `BEFORE TRUNCATE ... FOR EACH STATEMENT` 触发器；③ 迁移内若需回填/清理，沿用 0015 的"临时 DISABLE TRIGGER + 立即恢复"写法并留下注释；④ 补真库用例覆盖 `TRUNCATE` 与 `profile_erasure_log` 的 UPDATE/DELETE |

### B-04（高）`0016 down` 无条件销毁注销审计

| 项 | 内容 |
| :--- | :--- |
| 类型 | 审计留存 / 不可抵赖性破坏 |
| 等级 | **高（P0）** |
| 位置 | [0016_account_erasure.down.sql#L1-L8](file:///workspace/FitPulse-2a7u94fk/apps/api/db/migrations/0016_account_erasure.down.sql#L1-L8) |
| 复现 | PGlite：写入 1 条注销审计 → 执行 0016 down → `to_regclass('account_erasure_log')` 为 NULL、审计行 0 条；再执行 up 表重建但**数据不可恢复**（§6） |
| 影响 | 一次回滚即抹掉全部注销证据；与 0014/0015 down 明确"不删除审计行/保留审计列"的团队约定（[0014 down#L1-L11](file:///workspace/FitPulse-2a7u94fk/apps/api/db/migrations/0014_risk_auto_reevaluation.down.sql#L1-L11)、[0015 down#L1-L6](file:///workspace/FitPulse-2a7u94fk/apps/api/db/migrations/0015_risk_audit_and_snapshot.down.sql#L1-L6)）冲突 |
| 修复建议 | 三选一（建议 1+3）：① down 前 `DO $$ BEGIN IF EXISTS (SELECT 1 FROM account_erasure_log) THEN RAISE EXCEPTION '...需先归档'; END IF; END $$;`——有数据即拒绝回滚；② 保留表、仅 `DROP TRIGGER/FUNCTION`（审计表与业务解耦，回滚旧代码不读它，可安全保留）；③ 在运维手册写明"仅允许在归档副本留存后回滚"，并把该表纳入备份/归档清单。同时把 `migration-rollback.db.e2e-spec.ts` 的断言扩展到 0016（目前只断言 0015/0014） |

### B-05（中）注销接口缺二次认证与限流

| 项 | 内容 |
| :--- | :--- |
| 类型 | 认证强度不足 / 破坏性操作缺乏重认证（CWE-620） |
| 等级 | **中（P1）** |
| 位置 | [auth.controller.ts#L75-L85](file:///workspace/FitPulse-2a7u94fk/apps/api/src/modules/auth/auth.controller.ts#L75-L85) |
| 复现 | 用任意有效 access token（15 分钟内可被 XSS/日志/终端泄露获得）直接 `DELETE /auth/me`，无需密码或任何二次确认，账号与全部数据被物理删除且不可恢复；接口无频率限制（登录有 `LoginRateLimiter`，注销没有） |
| 影响 | 令牌泄露的后果从"读取数据"升级为"不可逆销毁账号"；对 C 端产品是可被恶意利用的破坏面 |
| 修复建议 | 请求体要求当前密码（或一次性 re-auth token）并做慢哈希校验；同一 `user_id` 加短窗口限流/幂等键；失败不计入登录限流键，避免互相影响。若产品坚持不加重认证，须在安全评估中书面接受该风险并加"注销前 24h 冷静期/邮件确认"降级方案 |

### B-06（中）无产品入口，"便捷删除"未落地

| 项 | 内容 |
| :--- | :--- |
| 类型 | 合规可用性（PIPL 第 15/47 条：便捷的撤回同意与删除） |
| 等级 | **中（P1，发布门槛）** |
| 位置 | Web 危险区仍只调画像删除：[DataDeletionCard.tsx#L76-L95](file:///workspace/FitPulse-2a7u94fk/apps/web/src/profile/DataDeletionCard.tsx#L76-L95)（`eraseMyProfile`）；小程序无对应调用；`DELETE /auth/me` 无任何端侧调用 |
| 影响 | 能力只存在于后端，用户无法自助注销；若对外宣称"支持账号注销"而无入口，存在合规瑕疵 |
| 修复建议 | 上架前补 Web/小程序入口（二次确认文案 + 注销后清本地令牌与缓存 + 明示"数据不可恢复"与留存口径），并同步 PRD/契约 |

### B-07（中）审计留存口径未书面化

| 项 | 内容 |
| :--- | :--- |
| 类型 | 合规文档缺口（留存期限/法律依据/访问控制） |
| 等级 | **中（P1）** |
| 位置 | [0016_account_erasure.sql#L58-L65](file:///workspace/FitPulse-2a7u94fk/apps/api/db/migrations/0016_account_erasure.sql#L58-L65) 仅有列注释，无留存策略；`docs/security` 下此前无 R-USER-002 文档 |
| 影响 | 长期保留 `user_id` + 删除时间属假名化个人信息，缺少"为何保留、保留多久、谁能访问、如何销毁"的书面依据，等保/PIPL 检查时无法举证 |
| 修复建议 | 在本文件 §7 基础上补一版《注销审计留存策略》入 PRD/合规包：留存期（建议 3 年，与诉讼时效对齐，待法务确认）、访问控制（仅 DB 只读账号 + 双人审批查询）、到期销毁方式、与备份保留期的关系 |

### B-08（中）迁移与发版顺序

| 项 | 内容 |
| :--- | :--- |
| 类型 | 发布工程风险 |
| 等级 | **中（P1）** |
| 位置 | [migrate.mjs#L100-L131](file:///workspace/FitPulse-2a7u94fk/apps/api/scripts/migrate.mjs#L100-L131)（按版本升序、单事务、checksum 校验、advisory lock 串行） |
| 分析 | 新代码依赖 0015 的 `plans.risk_snapshot_digest` 与 0016 的 `account_erasure_log`。若**先发版后迁移**：`DELETE /auth/me` 抛 `relation does not exist` → 事务整体回滚（**不会半删**），但接口 500 且用户无法注销；计划生成亦可能失败。若只手工补 0016 而漏 0015，计划链路读写缺列 |
| 修复建议 | 发布顺序固定为 **迁移 0014→0015→0016 全部完成 → 发版**；在 CI/发布脚本中把 `db:migrate` 作为发版前置步骤并校验 `db:status` 全为 applied；回滚顺序为**先回滚应用 → 再回滚 0016**（且受 B-04 约束）。补一条发布检查项：`to_regclass('account_erasure_log')` 非空 + `plans.risk_snapshot_digest` 存在 |

### B-09（中低）`@AllowErasedAccount` 同时跳过 `disabled` 校验

| 项 | 内容 |
| :--- | :--- |
| 类型 | 授权边界弱化（可接受但需明示） |
| 等级 | **中低（P2）** |
| 位置 | [identity.guard.ts#L60-L65](file:///workspace/FitPulse-2a7u94fk/apps/api/src/common/identity/identity.guard.ts#L60-L65) |
| 分析 | 该路由不做 `user.status === 'active'` 判断，因此"被停用（disabled）"的账号只要还持有未过期 access token，仍可完成注销。方向上可接受（删除权优先于停用），但属于**唯一**绕过状态校验的入口 |
| 修复建议 | 在装饰器注释与契约中显式写明"仅注销路由可绕过 active 校验"，并在 e2e 增加“disabled 账号 + 旧 token 只能注销、不能读写”用例；若产品要求停用账号禁止任何写操作，则改为在 handler 内区分 `disabled` 与 `deleted` |

### B-10（中低）旧 access token 的失效完全依赖每请求 DB 校验

| 项 | 内容 |
| :--- | :--- |
| 类型 | 架构权衡 / 性能与可用性耦合 |
| 等级 | **中低（P2）** |
| 位置 | [identity.guard.ts#L61-L65](file:///workspace/FitPulse-2a7u94fk/apps/api/src/common/identity/identity.guard.ts#L61-L65)、[access-token.service.ts#L47-L63](file:///workspace/FitPulse-2a7u94fk/apps/api/src/modules/auth/security/access-token.service.ts#L47-L63)（有 `jti` 但无黑名单） |
| 分析 | 注销后旧 access token 立即失效，靠的是每个鉴权请求都查一次 `users`；DB 抖动会放大为全站 401/5xx，且 P95 增加一次查询。这是**可接受的设计**（比无状态放行安全），但必须让 DevOps 知悉容量影响 |
| 修复建议 | 保留现方案；给 `users(id)`（主键）命中做短 TTL 缓存或在网关侧合并校验；后续如需彻底解耦，再引入 `jti` 级吊销表（Redis）并保持 DB 兜底 |

### B-11（低）日志掩码口径不一致

| 项 | 内容 |
| :--- | :--- |
| 类型 | 日志最小化一致性 |
| 等级 | **低（P3）** |
| 位置 | [auth.service.ts#L193-L198](file:///workspace/FitPulse-2a7u94fk/apps/api/src/modules/auth/auth.service.ts#L193-L198)（`${slice(0,8)}…`）与 [pg-auth.repository.ts#L330-L332](file:///workspace/FitPulse-2a7u94fk/apps/api/src/modules/auth/persistence/pg-auth.repository.ts#L330-L332)（`maskId` → `4***4`） |
| 分析 | 同一事件两处日志的掩码宽度不同（8 位前缀比 `maskId` 暴露更多），`receiptId` 全量输出（属追踪 ID，可接受） |
| 修复建议 | 统一使用 `maskId`；`receiptId` 保留全量但注明"追踪 ID，非 PII" |

### B-12（中低）应用数据库角色即表 owner，触发器可被自身关闭

| 项 | 内容 |
| :--- | :--- |
| 类型 | 权限过大 / 纵深防御不足 |
| 等级 | **中低（P2）** |
| 位置 | [docker-compose.yml#L60](file:///workspace/FitPulse-2a7u94fk/infra/docker-compose.yml#L60)（API 使用 `POSTGRES_USER` 同款凭据）；0015 迁移自身演示了 `ALTER TABLE ... DISABLE TRIGGER` 的可行性（[0015#L62](file:///workspace/FitPulse-2a7u94fk/apps/api/db/migrations/0015_risk_audit_and_snapshot.sql#L62)） |
| 分析 | 0016 注释声称"含运维直连场景"也不可改删（[0016#L45](file:///workspace/FitPulse-2a7u94fk/apps/api/db/migrations/0016_account_erasure.sql#L45)），但 owner 角色可 `DISABLE TRIGGER`/`TRUNCATE`，该承诺在当前权限模型下不成立 |
| 修复建议 | 生产拆分为 `fitpulse_app`（DML，无 DDL/DISABLE 权限）与迁移专用 `fitpulse_migrator`；对审计表 `REVOKE UPDATE, DELETE, TRUNCATE`；注释改为"应用角色不可改删"，不要把承诺建立在触发器上 |

### B-13（低）`scope` 少报 `profile_risk_events`，且缺自动化守护

| 项 | 内容 |
| :--- | :--- |
| 类型 | 审计准确性 / 代码守护 |
| 等级 | **低（P3）** |
| 位置 | [profile.repository.ts#L60-L68](file:///workspace/FitPulse-2a7u94fk/apps/api/src/modules/profile/profile.repository.ts#L60-L68)（`ERASURE_SCOPE` 无 `profile_risk_events`，但级联实际删除了它，e2e 也断言为 0）；[auth.repository.ts#L44-L45](file:///workspace/FitPulse-2a7u94fk/apps/api/src/modules/auth/auth.repository.ts#L44-L45) |
| 分析 | 回执与审计"删除范围"少列一项，属证据不完整；另外 `@AllowErasedAccount` 仅靠注释约束，未来误加到其它 handler 会重新打开写窗口 |
| 修复建议 | `ERASURE_SCOPE` 补 `profile_risk_events`（并在审计计数中体现）；加单测扫描 `@AllowErasedAccount` 只允许出现在 `auth.controller.ts` 的 `eraseMe` 上 |

### B-14（低）幂等回放的语义细节

| 项 | 内容 |
| :--- | :--- |
| 类型 | 契约语义 |
| 等级 | **低（P3）** |
| 位置 | [pg-auth.repository.ts#L181-L227](file:///workspace/FitPulse-2a7u94fk/apps/api/src/modules/auth/persistence/pg-auth.repository.ts#L181-L227) |
| 分析 | ① 从未存在过的 `user_id` 返回 `alreadyErased=true` 且 `receiptId=null`（无任何审计），语义上等于"凭空宣告已删除"；② 回放时 `requestedAt` 取审计 `created_at`（完成时刻），与首次回执的"发起时刻"含义不同；③ `account_erasure_log` 无 `UNIQUE(user_id)`，仅靠 advisory lock 保证单行，`ORDER BY created_at` 同毫秒时回放结果不确定 |
| 修复建议 | ① 对"无账号且无审计"返回 401/404 或 `alreadyErased=false`，避免误导；② 审计表增 `requested_at` 列并在回放时返回；③ 增 `UNIQUE (user_id)` 或 `(user_id, created_at)` 兜底 |

---

## 4. 已确认可靠的部分（无需修改）

| 项 | 证据 |
| :--- | :--- |
| 级联删除覆盖（正常画像） | PGlite 实测 `DELETE FROM profiles` 后 `plans` / `workout_sessions` / `profile_risk_events` 均为 0；外键定义 [0007#L48-L49](file:///workspace/FitPulse-2a7u94fk/apps/api/db/migrations/0007_create_plans.sql#L48-L49)、[0008#L70-L74](file:///workspace/FitPulse-2a7u94fk/apps/api/db/migrations/0008_create_workout_sessions.sql#L70-L74)、[0012#L19](file:///workspace/FitPulse-2a7u94fk/apps/api/db/migrations/0012_create_profile_risk_events.sql#L19) |
| 凭据清理 | `DELETE FROM users` 后 `refresh_tokens` 随 `ON DELETE CASCADE` 清零（[0013#L32](file:///workspace/FitPulse-2a7u94fk/apps/api/db/migrations/0013_create_users_auth.sql#L32)），实测 0 行 |
| 单事务 + 顺序 | 先画像审计/删除 → 吊销令牌 → 删账号 → 写账号审计 → `COMMIT`（[pg-auth.repository.ts#L169-L350](file:///workspace/FitPulse-2a7u94fk/apps/api/src/modules/auth/persistence/pg-auth.repository.ts#L169-L350)）；异常路径 `safeRollback` 吞掉回滚异常但不吞业务异常 |
| 并发串行化 | `pg_advisory_xact_lock(hashtext($1))` 与画像删除使用**同一 key 表达式**（[pg-auth.repository.ts#L173](file:///workspace/FitPulse-2a7u94fk/apps/api/src/modules/auth/persistence/pg-auth.repository.ts#L173) / [pg-profile.repository.ts#L423](file:///workspace/FitPulse-2a7u94fk/apps/api/src/modules/profile/persistence/pg-profile.repository.ts#L423)），画像删除与账号注销不会互相穿插；`hashtext` 碰撞只造成额外排队，不影响正确性 |
| 幂等回执 | 第二次调用经 `COMMIT` 后读已提交审计，返回同一 `receiptId` 且 `erased=false`；e2e 断言审计仍为 1 行（[account-erasure.db.e2e-spec.ts#L324-L347](file:///workspace/FitPulse-2a7u94fk/apps/api/test/account-erasure.db.e2e-spec.ts#L324-L347)） |
| 审计无 PII/健康明文 | 列级检查 + 内容断言（[e2e#L273-L306](file:///workspace/FitPulse-2a7u94fk/apps/api/test/account-erasure.db.e2e-spec.ts#L273-L306)）：无邮箱、无 `$argon2id$`、无 `meniscus_tear`/`chest_pain` |
| 日志脱敏 | 仅掩码 ID/回执/计数；异常过滤器仅在 5xx 记 `sanitizeForLog` 后的 message，不回显 SQL 参数（[api-exception.filter.ts#L38-L44](file:///workspace/FitPulse-2a7u94fk/apps/api/src/common/errors/api-exception.filter.ts#L38-L44)）；回执响应带 `Cache-Control: no-store` |
| `@AllowErasedAccount` 作用域 | 全局仅一处（[auth.controller.ts#L77](file:///workspace/FitPulse-2a7u94fk/apps/api/src/modules/auth/auth.controller.ts#L77)），其余 controller 均直接 `@UseGuards(IdentityGuard)` |
| 0016 up 幂等 | `IF NOT EXISTS` / `CREATE OR REPLACE FUNCTION` / `DROP TRIGGER IF EXISTS`，重复执行安全；PGlite 全量 0001～0016 顺序执行通过 |
| 测试覆盖 | 单测 + HTTP e2e：348 passed / 46 skipped（10 个真库套件）；含并发注销、旧令牌失效、二次幂等、审计 append-only（本环境无 PostgreSQL，真库套件需 CI 复跑） |

---

## 5. 必须修复项（上线阻断清单）

| 编号 | 必须动作 | 验收证据 |
| :--- | :--- | :--- |
| B-01 | 注销按 `user_id` 删除**全部**画像（不限 `deleted_at`），计数与事实一致 | 真库 e2e：软删画像 + 注销后 `profiles/plans/workout_sessions = 0`，回执 `profiles ≥ 1` |
| B-02 | `0017` 给 `profiles.user_id` 加 `REFERENCES users(id) ON DELETE CASCADE`（先清孤儿行），或落地两阶段注销 + 兜底清理 | 迁移后 `INSERT profiles` 指向不存在用户被拒；并发用例：guard 通过后注销提交 → 写入失败 |
| B-03 | `profile_erasure_log` 补 append-only 触发器；两表补 `BEFORE TRUNCATE` 拦截 | 真库 e2e：对两表 `UPDATE/DELETE/TRUNCATE` 全部抛异常 |
| B-04 | 0016 down 在存在审计数据时拒绝执行（或保留表）；回滚演练覆盖 0016 | `migration-rollback` 用例：有审计行时 down 失败且数据仍在 |
| B-05 | 注销要求密码/重认证 + 限流 | e2e：无密码 400；连续请求 429 |
| B-06 | Web/小程序补注销入口与确认文案 | 端侧用例 + 人工验收 |
| B-07 | 出具注销审计留存策略（期限/依据/访问/销毁） | 文档入 `docs/security` 并经法务确认 |
| B-08 | 发布顺序：先 `db:migrate`（0014→0015→0016）后发版；回滚先应用后迁移 | 发布检查清单 + CI 步骤 |

---

## 6. 本次验证记录（可复现）

1. **静态**：逐行审阅 `auth.controller.ts`、`auth.service.ts`、`auth.repository.ts`、`pg-auth.repository.ts`、`identity.guard.ts`、`0011`/`0013`/`0015`/`0016` 迁移、`account-erasure.db.e2e-spec.ts`、`auth.e2e-spec.ts`、`auth.service.spec.ts`、客户端 `DataDeletionCard.tsx`。
2. **单测/HTTP e2e**：`pnpm --filter @fitpulse/api typecheck` ✅、`lint` ✅、`test` → `36 passed / 10 skipped suites`，`348 passed / 46 skipped tests`。
3. **SQL 语义（PGlite，WASM PostgreSQL）**：按版本顺序执行 `0001～0016` 全部 up 成功；随后验证：
   - `account_erasure_log` 的 `UPDATE`/`DELETE` 被拒绝（append-only 生效）；
   - `TRUNCATE account_erasure_log` **未被拦截**（B-03）；
   - `0016 down` 后表消失、审计行 1→0；重新 up 表重建但数据丢失（B-04）；
   - `profile_erasure_log` 的 `UPDATE`/`DELETE` **均成功**（B-03）；
   - 正常画像 `DELETE FROM profiles` 级联清空 `plans`/`workout_sessions`/`profile_risk_events`（删除范围有效）；
   - 软删画像时按注销 SQL 查询命中 0 行，删账号后 `profiles`/`plans` 残留（B-01）；
   - 账号删除后仍可 `INSERT profiles`（B-02）。
4. **未执行**：真库 e2e（本环境无 PostgreSQL/Docker，apt 源不可达）。**提测前必须在 CI 跑 `pnpm --filter @fitpulse/api test:db` 并附日志**；`RUN_ROLLBACK_DRILL=1` 的回滚演练需按 B-04 扩展后执行。

---

## 7. 留存口径与合规映射（待确认项）

| 项 | 现状 | 建议 | 状态 |
| :--- | :--- | :--- | :--- |
| 审计保留内容 | `user_id`、`profile_id`、`scope`、计数、`request_id`、`source`、时间戳 | 保持"只留假名 ID + 计数"，禁止追加邮箱/令牌摘要/健康值 | 符合 |
| 留存期限 | 未定义 | 3 年（对齐诉讼时效）或按监管要求，法务确认后写入 PRD | **待确认（法务）** |
| 法律依据 | 未书面化 | 《数据安全法》审计留痕 + 《个人信息保护法》第 47 条删除义务的例外（法定留存） | **待确认** |
| 到期销毁 | 未定义 | 定时任务归档后删除；备份保留期与主库一致并纳入说明 | **待确认（DevOps）** |
| 访问控制 | 无 API 读接口，仅 DB 直连 | 只读账号 + 双人审批查询 + 查询留痕 | **待确认（DevOps）** |
| 二次认证策略 | 无 | 密码重认证（推荐）或 24h 冷静期 | **待确认（产品+法务）** |
| 停用账号能否注销 | 可以（B-09） | 明确写入契约 | **待确认（产品）** |

---

## 8. 下一步

1. **后端**：按 §5 修复 B-01～B-04，新增 `0017`（外键 + 审计触发器 + TRUNCATE 拦截）；B-05 加重认证与限流；补软删画像、TRUNCATE、disabled 账号三类真库用例。
2. **DevOps**：确认 `db:migrate` 前置、拆分应用/迁移 DB 角色、扩展回滚演练到 0016。
3. **产品/法务**：补端侧注销入口（B-06）与留存口径（B-07）。
4. **安全**：修复后复审（`SEC-REVIEW-R-USER-002-02`），重点复验 B-01/B-02/B-03/B-04 的证据链，再给最终 GO。

---

**结论 / 依据 / 待确认项 / 下一步**：结论为 **NO-GO**；依据为 B-01～B-04 四项红线缺口的代码与 SQL 实测证据（§3、§6）；待确认为 §7 的留存期、法律依据、二次认证与 DB 权限模型；下一步见 §8。
