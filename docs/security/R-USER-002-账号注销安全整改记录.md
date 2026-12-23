# R-USER-002 账号注销安全整改记录（复核 NO-GO → 复审）

| 项       | 内容                                                                                                                                |
| :------- | :---------------------------------------------------------------------------------------------------------------------------------- |
| 整改编号 | `SEC-REVIEW-R-USER-002-02`（复核结论 NO-GO 后的整改）                                                                               |
| 整改对象 | `DELETE /api/v1/auth/me`（R-USER-002 / BUG-004）、`DELETE /api/v1/profiles/me`（R-PROFILE-001 F-11）                                |
| 分支     | `feature/R-USER-002-account-deletion`                                                                                               |
| 迁移     | `0016_account_erasure`（已上线语义不变，仅回滚脚本加固）、`0017_erasure_audit_hardening`（新增）                                    |
| 整改范围 | 复核 4 项 P0（B-01～B-04）+ 2 项附加（注销限流、注销审计唯一性）                                                                    |
| 整改结论 | **4 项 P0 已在代码与迁移层闭环，可提交复审**；DB 角色分离登记为**部署待办**（本次不改），密码重认证登记为**后续项**（不在本次范围） |

> 本文只记录整改项、依据与待办，不含健康数据样例。所有计数、范围均为审计口径，不含邮箱、密码哈希、令牌摘要或任何健康字段值。

---

## 1. 结论

- **B-01 软删画像残留（P0，已闭环）**：账号注销与 `DELETE /profiles/me` 均改为按 `user_id` 删除**全部**画像（去掉 `deleted_at IS NULL`），回执与审计计数按实际删除行数统计。
- **B-02 缺外键（P0，已闭环）**：`0017` 先清理孤儿 `profiles`，再为 `profiles.user_id` 补 `REFERENCES users(id) ON DELETE CASCADE`，并新增支撑级联查找的普通索引；新增真库用例证明「删账号后不能再写画像」。
- **B-03 审计不可篡改（P0，已闭环）**：`profile_erasure_log` 补齐 append-only 触发器（与 `account_erasure_log` 同款），两张表都新增 `BEFORE TRUNCATE` 拒绝；应用/迁移 DB 角色分离登记为部署待办。
- **B-04 回滚销毁审计（P0，已闭环）**：`0016_account_erasure.down.sql` 改为**有数据即拒绝回滚**（需先归档），并把 0016/0017 纳入 SEC-79 回滚演练。
- **附加项（已闭环）**：`DELETE /auth/me` 复用现有登录限流的滑动窗口做「账号 + IP」配额；`account_erasure_log` 补 `UNIQUE(user_id)`，幂等回执仍返回同一 `receiptId`。

## 2. 逐项整改与依据

### 2.1 B-01 软删画像残留

| 项           | 整改内容                                                                                           | 位置                                       |
| :----------- | :------------------------------------------------------------------------------------------------- | :----------------------------------------- |
| 账号注销     | 取出该 `user_id` 下全部画像（含软删行）→ 聚合统计计划/会话/组记录/安全事件 → 按 `user_id` 物理删除 | `pg-auth.repository.ts` `eraseAccount`     |
| 画像删除接口 | 同上，`DELETE /profiles/me` 一并修正，回执 `deleted.profiles` 为实际行数                           | `pg-profile.repository.ts` `eraseByUserId` |
| 回执语义     | `profileId` 优先返回当前有效画像，无有效画像时退回任一被删画像；不存在画像仍返回 `null`            | 同上                                       |

依据：软删画像（`deleted_at` 非空）同样挂着计划/训练记录与健康密文，授权撤回后只删「当前有效」那一条会留下可关联的健康数据残留，违反「授权撤回后可删除」与最小留存原则。

### 2.2 B-02 `profiles.user_id` 外键

`0017_erasure_audit_hardening.sql` 执行顺序（单事务）：

1. `DELETE FROM profiles WHERE NOT EXISTS (SELECT 1 FROM users ...)`：清理引入账号体系（0013）前的孤儿画像，由其既有外键级联清理风险标记/访问日志/计划/训练数据；清理条数通过 `RAISE NOTICE` 输出。
2. `ALTER TABLE profiles ADD CONSTRAINT profiles_user_fk FOREIGN KEY (user_id) REFERENCES users (id) ON DELETE CASCADE`。
3. `CREATE INDEX profiles_user_id_idx ON profiles (user_id)`：0001 的唯一索引是**部分索引**，无法支撑 `users` 删除时的级联查找，必须补普通索引。

真库用例：`account-erasure.db.e2e-spec.ts` → 「注销后不能再写入画像」直连 `INSERT INTO profiles` 断言 23503，并校验 `profiles_user_fk.confdeltype = 'c'`。

> 说明：引入外键后，`AUTH_MODE=header`（仅 development/test）下用任意 `X-User-Id` 建画像必须先有 `users` 行；真库测试已通过 `test/support/db-test-users.ts` 预置占位账号。

### 2.3 B-03 审计 append-only 与 TRUNCATE

| 对象                  | 约束                                                                                                |
| :-------------------- | :-------------------------------------------------------------------------------------------------- |
| `account_erasure_log` | 既有 `BEFORE UPDATE OR DELETE` 行级触发器（0016）保留                                               |
| `profile_erasure_log` | 新增 `BEFORE UPDATE OR DELETE` 行级触发器（与 account 同款，`RAISE EXCEPTION ... append-only`）     |
| 两张表                | 新增 `BEFORE TRUNCATE ... FOR EACH STATEMENT` 触发器；TRUNCATE 不触发行级触发器，必须语句级单独兜住 |

真库用例：两张表分别断言 `UPDATE` / `DELETE` / `TRUNCATE` 均被拒绝。

### 2.4 B-04 0016 回滚守卫

- `0016_account_erasure.down.sql`：`account_erasure_log` 存在且行数 > 0 时 `RAISE EXCEPTION`，拒绝回滚；表为空时保持原语义删表。
- 回滚顺序要求：先 `0017`（撤销唯一索引与触发器）再 `0016`，文档与 down 脚本内均已注明。
- SEC-79 演练（`migration-rollback.db.e2e-spec.ts`）新增：0017 回滚后外键/触发器撤销、审计行保留 → 0016 有数据被拒绝 → 归档清空后 0016/0015/0014 可回滚且重新 `up` 可恢复。

### 2.5 附加项

- **注销限流**：复用 `LoginRateLimiter` 的滑动窗口与同一存储（键前缀 `erase:account:` / `erase:ip:` 与登录失败键隔离），每次调用计数，账号 10 分钟 5 次、IP 10 分钟 20 次，超限返回 `429 RATE_LIMITED`，不影响幂等重试（配额内重复调用仍返回同一 `receiptId`）。
- **注销审计唯一性**：`account_erasure_log` 增加 `UNIQUE(user_id)`，同一账号至多一条注销审计；若存量存在重复行，迁移会以明确报错中止（append-only 表无法自动去重，需人工归档）。

## 3. 待确认项与登记

### 3.1 部署待办（本次不改，上线前必须落实）

| 编号              | 待办                           | 原因                                                                                                                           | 验收                                                                                                                                                       |
| :---------------- | :----------------------------- | :----------------------------------------------------------------------------------------------------------------------------- | :--------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `DEPLOY-USER-001` | **应用库角色与迁移库角色分离** | 当前应用连接串同时具备 DDL/超管权限，append-only 触发器只防「误操作」，挡不住持有应用凭据的人 `DROP TRIGGER`/`DISABLE TRIGGER` | 应用角色仅有业务表 DML 权限，对 `account_erasure_log` / `profile_erasure_log` 只保留 `INSERT`/`SELECT`；迁移使用独立角色（具备 DDL），凭据不进入应用运行时 |
| `DEPLOY-USER-002` | 注销审计归档链路               | 0016 回滚被数据拒绝后，必须有「归档到独立留存库 → 校验 → 授权清空」的可执行流程                                                | 归档脚本 + 校验输出（行数/校验和）+ 变更单模板                                                                                                             |

### 3.2 后续项（不在本次范围）

| 编号               | 后续项               | 说明                                                                                                                                                                       |
| :----------------- | :------------------- | :------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `R-USER-002-FU-01` | **注销前密码重认证** | 目前仅凭有效 access token 即可注销。后续在 `DELETE /auth/me` 请求体增加当前密码（或二次验证码）校验，防止设备被他人短暂持有时的误注销/恶意注销；本次按复核意见只做文档登记 |

### 3.3 已知取舍

- 限流为**进程内**滑动窗口（与登录限流一致），多实例部署时配额为「每实例」；切换 Redis 计数时接口保持不变。
- `0017` 回滚**不恢复**已清理的孤儿画像（up 时物理删除，无备份），回退后需重新 `up` 或走变更流程重新评估。

## 4. 验证方式

```bash
# 1) 契约/单元/e2e 静态链路
pnpm verify

# 2) 真库用例（需已执行 db:migrate，含 0016/0017）
RUN_DB_TESTS=1 DATABASE_URL=postgresql://.../fitpulse_test \
  pnpm --filter @fitpulse/api test:db

# 3) SEC-79 回滚演练（仅拷贝库）
RUN_ROLLBACK_DRILL=1 ROLLBACK_DRILL_DATABASE_URL=postgresql://.../fitpulse_copy \
  pnpm --filter @fitpulse/api test -- migration-rollback
```

覆盖矩阵：

| 复核项                      | 用例                                                                                |
| :-------------------------- | :---------------------------------------------------------------------------------- |
| B-01 账号注销               | `account-erasure.db.e2e-spec.ts`「软删画像与派生训练数据一并注销，计数同步」        |
| B-01 画像删除               | `profile-erasure.db.e2e-spec.ts`「历史软删画像一并物理删除，回执与审计计数同步」    |
| B-02 外键                   | `account-erasure.db.e2e-spec.ts`「注销后不能再写入画像：profiles.user_id 外键拦截」 |
| B-03 append-only / TRUNCATE | 两个真库 spec 的审计断言                                                            |
| B-04 回滚守卫               | `migration-rollback.db.e2e-spec.ts`（0017 → 0016 拒绝 → 归档 → 0015/0014 → up）     |
| 注销限流                    | `auth.service.spec.ts`「同一账号短时间内重复注销触发 429」                          |

## 5. 下一步

1. 提交 `feature/R-USER-002-account-deletion` 并生成 bundle 交由复核。
2. 复核通过后，由项目经理在迭代计划中登记 `DEPLOY-USER-001`（角色分离）为上线前置项。
3. `R-USER-002-FU-01`（密码重认证）进入下一迭代需求池，按变更流程评估契约影响（`DELETE /auth/me` 请求体变更属破坏性变更，需升 API 版本或在服务端做「可选密码」灰度）。
