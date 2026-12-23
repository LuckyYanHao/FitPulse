# DEPLOY-004 正式部署报告（fee8313 / R-USER-002 账号注销，安全复评有条件 GO）

> 角色：DevOps 工程师
> 服务器：47.109.200.14 ｜ 目录 `/data/fitpulse/app-new` ｜ 入口 https://depending-processed-compile-trout.trycloudflare.com
> 执行时间：2026-12-23 11:12 – 11:17（CST）
> 上位记录：`/data/fitpulse/deploy/DEPLOY-new.md`（已追加）

## 一、结论

1. 已**精确检查出并部署 `fee8313e559f8a58db3b0c78e4dfe4cd20ddce74`**（`fix(user): 闭环账号注销安全复核 4 项 P0（B-01～B-04）`），未跟随 main 漂移，HEAD 校验一致。
2. 迁移前预检发现 **18 条孤儿画像**（15 计划 / 11 会话 / 18 风险事件 / 20 访问日志），判定为 2026-12-21 的 demo/seed 测试数据，已**定向 + 全库备份**后由 0017 清理，孤儿清零。
3. 迁移按序执行：**0016 applied 11:13:48.635**、**0017 applied 11:13:48.675**（RC=0，无手工绕过）。
4. `.env` 的 `RULESET_EXPECTED_SHA256` 仍为 `2606e808…`（本次规则集未变），启动加载 checksum 一致。
5. 构建、重启完成（Web 产物 `index-XcOnZx4D.js`），主链路 30/30 请求通过；**新增账号注销端到端全部通过**，注销审计不可篡改已在生产库验证。
6. 取证：`account-erasure.db`（prod-copy）**5/5 通过**；SEC-79 `migration-rollback.db`（空 drill 库）**1/1 通过**；生产库未做 rollback / 清库。

## 二、部署 commit

| 项目 | 值 |
| --- | --- |
| 部署前 | `1fe743430bdad66cb94ddfce17a1bb5addad8dca` |
| 部署后 | **`fee8313e559f8a58db3b0c78e4dfe4cd20ddce74`** |
| 拉取 | `git fetch --depth 1 origin fee8313…` + `git reset --hard`（不使用 main 引用） |
| 校验 | `COMMIT_MATCH=YES`；工作区仅 `.deploy-source` |
| 依赖/构建 | `pnpm install --frozen-lockfile` + `pnpm build` 成功；API dist 11:14 |
| Web 产物 | **`index-XcOnZx4D.js`（328.89 kB）** + `index-fN-NCzwU.css`（39.89 kB），index.html 已同步 |
| 备份目录 | `/data/fitpulse/backup/pre-fee8313-20261223-111305/` |

## 三、迁移前预检（孤儿画像）

**原始查询结果：18**

明细特征：`user_id` 为合成 ID（`eeeeeeee-eeee-4eee-8eee-0000000000xx` 16 条、`ffffffff-ffff-4fff-8fff-ffffffffffff` 1 条、`0af3cbe7-…` 1 条）；创建时间集中在 2026-12-21 10:58–15:26；`profile_access_log` 最后一条同为 2026-12-21 15:26；无 `profile_erasure_log` 记录；当前真实账号（含 `1014104779@qq.com`、demo A～D）均有 `users` 行，不在孤儿集合内。

判定：**预 0013 账号体系遗留的 demo/seed 测试数据**，按预案备份后继续迁移（若为无法判定的真实数据则应停止，本次不属此情形）。

| 关联数据 | 数量 |
| --- | --- |
| 孤儿画像 | 18 |
| 计划 | 15 |
| 训练会话 | 11 |
| 风险事件 | 18 |
| 访问日志 | 20 |
| 注销审计 | 0 |

迁移前备份：
- 全库：`backup/db/fitpulse-20261223-111305.dump`（164,382 B）
- 定向表：`backup/pre-fee8313-20261223-111305/orphan-tables/{profiles,plans,workout_sessions,workout_set_logs,profile_risk_events,profile_access_log}.dump`
- 孤儿清单 `orphan-profiles.csv`、旧 `.env`、迁移前 `migrate-status.before`

## 四、迁移结果

| 版本 | applied_at (+08) |
| --- | --- |
| 0016_account_erasure | 2026-12-23 11:13:48.635122 |
| 0017_erasure_audit_hardening | 2026-12-23 11:13:48.674905 |

0017 清理效果：`profiles 23→5`、`plans 32→17`、`workout_sessions 22→11`、`profile_risk_events 32→14`，孤儿复查 **0**（与预检数量完全吻合，无额外误删）。

结构核验：`profiles_user_fk`、`profiles_user_id_idx`、`account_erasure_log_user_uq` 存在；`account_erasure_log_append_only_trg`、`account_erasure_log_no_truncate_trg`、`profile_erasure_log_append_only_trg`、`profile_erasure_log_no_truncate_trg` 全部 `tgenabled='O'`。

规则集：`RULESET_EXPECTED_SHA256=2606e808…`（未变），启动日志 `checksum=2606e808677c…`。

## 五、主链路 + 账号注销复验（公网，30/30 请求通过）

| 环节 | 结果 |
| --- | --- |
| health / 首页 / 静态资源（`index-XcOnZx4D.js`） | 200 / 200 / 200 |
| 登录、`/auth/me` | 200、200 |
| 画像建档、`/profiles/me` | 201、200 |
| 计划生成 | 201，`riskSnapshotDigest` / `riskSnapshot` / `restrictionSnapshot` 三者齐备，`startAllowed=true` |
| 开始训练 / 记录组 / 结束 | 201 / 201 / 201（`completionRate=0.0588`） |
| 历史 / 周统计 | 200（1 条）/ 200 |
| `DELETE /profiles/me` → 复查 | 200 → 404 |

### 账号注销端到端（qa 账号：注册→建档→计划→开始训练→注销）

| 步骤 | 结果 |
| --- | --- |
| `DELETE /api/v1/auth/me` | **200**，`erased=true`、`alreadyErased=false`、`receiptId=1b288b85-2bc8-4afc-842b-9020dcd7715c` |
| 擦除计数 | `users:1, profiles:1, plans:1, workoutSessions:1, workoutSetLogs:0, workoutSafetyEvents:0, refreshTokens:2` |
| scope | `profile / profile_risk_flags / profile_access_log / plans / workout_sessions / workout_set_logs / workout_safety_events / refresh_tokens / users` |
| 旧 access token | `/auth/me`、`/profiles/me`、`/plans/current`、`/training-sessions/history` → **401 UNAUTHENTICATED**（「登录状态已失效」） |
| 旧 refresh token / 重新登录 | `/auth/refresh` → **401**；同邮箱原密码登录 → **401 INVALID_CREDENTIALS** |
| 二次 `DELETE /auth/me` | **200**，`erased=false`、`alreadyErased=true`，`receiptId` 与首次**完全一致** |
| 注销后残留 | 该邮箱 `users` 行 0、孤儿 0 |

### 审计留痕与不可篡改（生产库实测）

现有 2 条回执（本轮）：
- `3d269279…`：users=1（主链路账号：先删画像再注销）
- `1b288b85…`：users/profiles/plans/sessions 各 1（注销端到端账号）

表内字段仅 `id/user_id/profile_id/request_id/scope/deleted_*/source/created_at`，**无邮箱、口令哈希、令牌摘要或健康字段**。篡改尝试（事务内执行后放弃）：

```
UPDATE  → ERROR: account_erasure_log is append-only: UPDATE is forbidden
DELETE  → ERROR: account_erasure_log is append-only: DELETE is forbidden
TRUNCATE→ ERROR: account_erasure_log is append-only: TRUNCATE is forbidden
执行后行数：2（未变）
```

## 六、取证（拷贝库，生产库零改动）

| 项 | 环境 | 结果 |
| --- | --- | --- |
| `RUN_DB_TESTS=1 test/account-erasure.db.e2e-spec.ts` | prod 全量拷贝（schema 0017） | **5/5 通过**：级联擦除 + 令牌失效 + 审计留痕 + 幂等；软删画像一并注销（B-01）；注销后写画像被 `profiles.user_id` 外键拦截（B-02）；并发注销仅 1 条审计；未建档账号注销后可用同邮箱重注册 |
| `RUN_ROLLBACK_DRILL=1 test/migration-rollback.db.e2e-spec.ts`（SEC-79） | **空 drill 库** | **1/1 通过**：0017 回滚撤销 FK/TRUNCATE 触发器 → 0016 有审计时拒绝回滚 → 授权归档后回滚至 0015/0014 → 再 `up` 恢复结构与审计事件 |
| 同上 | prod 全量拷贝库 | **失败（预期）**：库内既有 2 条注销审计使 `down 3` 被 0016 守卫拒绝 |

**测试工程问题（非产品缺陷）**：SEC-79 用例只清理自己插入的那条审计行，对库内既有 `account_erasure_log` 行不隔离，因此在「带真实审计数据的拷贝库」上必然失败；演练必须在独立空库执行（CI 即空库）。建议后续改为表级隔离或提供显式「归档并清空」授权路径。日志：`backup/fee8313-evidence-20261223-111533.log`、`backup/fee8313-audit-guard-20261223-111600.log`。

## 七、生产库最终状态

- schema **0017**；`users=19`、`profiles=5`、`plans=17`、`workout_sessions=11`、`account_erasure_log=2`。
- `fitpulse-api` / `nginx` / `fitpulse-tunnel` 均 active；API 仅监听 `127.0.0.1:3000`；启动后 ERROR 0 行。
- 取证用 `fitpulse_copy` / `fitpulse_drill` 已 DROP。

## 八、遗留风险与待办

| 级别 | 项 | 说明 / 建议 |
| --- | --- | --- |
| 中 | SEC-79 演练库不隔离历史审计 | 只能在空 drill 库复现通过；建议测试改为独立 schema/表级清空，或在 0016 down 前提供显式归档授权流程，避免演练结果被数据状态左右。 |
| 中 | 0017 孤儿清理不可逆 | 本次 18 条为 demo/seed 数据且已定向备份；后续若预检出现**无法判定归属**的孤儿画像，必须停止迁移、先归档再评估，禁止直接依赖 0017 的 DELETE。 |
| 中 | 0016 down 守卫收紧回滚窗口 | 一旦产生注销审计，回滚到 0015 会以「拒绝回滚 0016」中止；需先把审计归档到独立留存库并按变更流程授权清空。运维手册需补此回滚前置条件。 |
| 中 | 重启后 ready 短暂 503 | 本次重启后约 6s `/health/ready` 返回 degraded（redis 未就绪），随后 200；建议就绪探针内部重试或 systemd 加健康等待，避免发布窗口误判。 |
| 低 | 外键生效后的写入约束 | `profiles.user_id → users(id) ON DELETE CASCADE` 已生效，任何绕过账号表的导入/脚本写入将被拒（预期），历史数据导入脚本需适配。 |
| 低 | 既有项不变 | Quick Tunnel 临时入口（重启换 URL）、浅克隆单 commit（回滚需重新 fetch）、历史计划 `risk_snapshot_digest` 为 NULL（既定策略）、main 后续纯文档合并未包含。 |
