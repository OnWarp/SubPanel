# REPORT-SUBSCRIPTION-TIMEOUT

- 分支：`task/subscription-timeout`（基底 main `aaba780`）
- 日期：2026-12-06
- 执行者：Vibe（Mistral Large 4）
- 事件：Roye 2026-12-06 23:22 报告——任意代理客户端导入订阅全部显示超时；面板本身正常，订阅页显示有效、到期 2027/1/5、37 个节点。

## 1. 根因结论

**代码侧根因：公开订阅链路 `/s/:token`（`/sub/:token` 同款）每次请求在 D1 上同步承担 4 次独立的限流写往返 + 十余次顺序读。D1 按库串行化写事务，生产环境从 loop1 实测单次 D1 往返约 0.2–0.5s；单次订阅拉取因此需要数秒，多客户端并发拉取时在写锁上互相排队，超过代理客户端的订阅下载超时阈值，客户端显示「超时」。面板热路径基本只读，所以面板一直正常。**

不是限流误杀（429 是快速 JSON 错误，见下）、不是严格模式网关拦截（订阅渲染链路无任何出站请求）、不是渲染慢（本地 37 节点全格式 13–28ms）、不是节点数问题。

## 2. 排查证据

### 2.1 生产 curl 实测（loop1；只用了随机生成的测试 token，未使用任何真实订阅 token，未向生产 D1 写入任何业务数据）

| 请求 | D1 特征 | 状态 | TTFB / 总耗时 |
| --- | --- | --- | --- |
| `GET /api/health` | 不查 D1 | 200 | 0.45s / 0.45s |
| `GET /robots.txt` | 1–2 次读 | 200 | 0.58s / 0.58s |
| `GET /api/public/site` | 少量读 | 200 | 1.05s / 1.05s |
| `GET /s/<43位未知token>/clash` | 3 次限流写 + 少量读 | 404 | 1.2–1.6s（6 路并发时最高 2.0s，可见写排队） |
| `GET /sub/<未知token>` | 3 次写 + 读 | 404 | 1.9s |

两个订阅域名 `sub.owarp.bond`、`sub.warp.dpdns.org` 表现一致（未知 token 404，TTFB 0.8–1.6s）。
结论：生产环境每次 D1 往返约 0.2–0.5s。真实 token 的 `/s/:token` 请求 = 上述 3 写之外再加 subscription scope 1 写 + 约 15 次顺序读 + 渲染，估计单次 3–6s 起步，并发更慢——落在常见代理客户端的订阅超时阈值内。

### 2.2 本地复现（workerd + 本地 D1，测试数据，37 节点）

- 修复前：`/s/:token` 对 clash / singbox / surge / v2rayn / loon / quantumultx / shadowrocket / 自动检测 8 种格式全部 200，耗时 13–28ms；未知 token 404 约 8–12ms。
- 修复后：同上 200，耗时 10–23ms；404 约 5ms。
- 渲染链路本身 CPU 成本很低；37 个节点不是瓶颈。

### 2.3 关键代码位置（修复前）

- `worker/delivery/unified-routes.ts` `limitPublicFetch`：address、global 两个限流检查是两次顺序写往返。
- 同文件 `/s/:token` handler：token scope 限流写 + `planStorageAvailable` + `readPlanToken` 共 3 个往返。
- 同文件 `renderPlanLink`：subscription scope 限流写与 `readUserAccess` 读各一个往返；`readPlanUser` 与 `readOwnedInstance` 顺序执行。
- `worker/delivery/public-rate-limit.ts`：每次检查一条 `INSERT … ON CONFLICT … RETURNING` 写。
- `worker/delivery/user-access.ts` `requireUnifiedSubscription`：4 个就绪标志逐个顺序 `isModuleReady` 读。

### 2.4 逐项排除

- **限流 429**：`allowSubscriptionFetch` 触顶时返回 429 + `Retry-After: 60` + JSON 错误体（`core-f.test.ts` 覆盖），是快速响应不是挂起；阈值 240/min/IP、120/min/token、2400/min/global（`PUBLIC_FETCH_GLOBAL_LIMIT` 未配置时的默认值），单用户单 IP 不易触发。排除为超时原因。
- **严格模式网关**（subpanel-fetch-gateway，DoH 逐跳 + 12s 超时 + 5MiB 上限）：订阅渲染链路中没有任何出站 fetch。grep 证据：远程抓取只出现在 `worker/catalog/remote.ts` / `egress-policy.ts`，调用方为目录导入/刷新（`import-service.ts`、`refresh-jobs.ts`）与模板规则库管理路由（`templates/routes.ts`、`rule-library.ts`），均非 `/s/:token` 路径。排除。
- **服务端渲染慢**：本地实测 13–28ms，排除。
- **CF Worker 日志/部署版本**：本环境 `wrangler whoami` 未认证，**无权限查看生产日志**，如实记录，未编造。
- **客户端网络**：无法从 loop1 排除 Roye 本地网络到订阅域名的路径质量，列为环境侧待她自查（见 §6）。

## 3. 本次修改（同分支代码侧修复）

目标：减少公开订阅热路径上的 D1 往返数，特别是串行写事务数。

1. `worker/delivery/public-rate-limit.ts`
   - 新增 `subscriptionFetchStatement` / `subscriptionFetchAllowed` / `allowSubscriptionFetchBatch`：多个限流检查合并为一次 `db.batch`（一个往返、一个原子写事务）。
   - `allowSubscriptionFetch` 保持原签名，内部委托给 batch 版本，既有调用方（`/sub/:token`）行为不变。
2. `worker/delivery/unified-routes.ts`
   - `limitPublicFetch`：address + global 合并为一次 batch 写（2 写往返 → 1）。
   - `/s/:token` handler：token scope 限流写与 `subscription_tokens` 存在性、token 查询合并为一次 batch（3 往返 → 1）。
   - `renderPlanLink`：`readPlanUser` + `readOwnedInstance` 并行化；subscription scope 限流写与 `readUserAccess` 合并为一次 batch（2 往返 → 1）。
3. `worker/delivery/user-access.ts`
   - `requireUnifiedSubscription`：4 个就绪标志改为 `Promise.all` 并发读（4 顺序读往返 → 并发，墙钟约 1 个往返），语义（404/503 判定）不变。
   - `readUserAccess` 拆出 `readUserAccessStatement`，供上面的 batch 复用。

效果：真实 token 的 `/s/:token` 请求写往返 4 → 3（其中 2 次合并为 1 个写事务），顺序读明显减少；未知 token 的 404 路径写往返 3 → 2。

## 4. 回归测试

新增 `development/tests/worker/subscription-fetch-latency.test.ts`（8 例，全部通过）：

- 真实 token 拉取 200 + 节点内容正确 + ETag/304 契约保持。
- 未知 token 快速 JSON 404（非限流错误）。
- address 窗口触顶 → 429 + `Retry-After: 60`（经合并后的 batch 中间件路径）。
- global 窗口触顶 → 429（同上）。
- token scope 触顶 → 429（address/global 正常时仍生效，覆盖 `/s/:token` handler 内合并的 token 写）。
- per-user subscription scope 触顶 → 429（覆盖 `renderPlanLink` 内合并的写）。
- `allowSubscriptionFetchBatch` 并发 100 次、限额 90 → 恰好放行 90（batch 的原子性）。
- `requireUnifiedSubscription` 就绪标志语义保持：缺 public 标志 + publicAccess → 404；缺 accounts 标志 → 503。

## 5. 验证数字

- `npm run check`：通过，0 错误（`wrangler types --check`、三个 admin-actions 检查脚本、`tsc -b`、oxlint 84 个既有警告 / 0 错误）。运行时工作树无 `.dev.vars`。
- `npm run check:patterns`：通过。
- 全量 vitest（`npm test`，`--config development/vitest.config.ts`，运行前确认无 `.dev.vars`）：**113 个文件、876 项通过、1 项跳过，rc=0**。
- 受影响单测/相关套件：`subscription-fetch-latency`（8)、`core-f`、`delivery-api`、`activity-events`、`plan-entitlements`、`plan-regression`、`unified-subscription`、`subscription-v2-p4` 共 61 项全部通过。
- Playwright（本地 vite dev 127.0.0.1:4391，`SUBPANEL_EXTERNAL_SERVER=1`，本地 playwright 二进制，cacheDir `node_modules/.vite-4391` 隔离，本地 D1 已种 7 个就绪标志）：`user-subscriptions`、`loading-timing`、`user-settings-stage3`、`plan-user` 共 **13 例全部通过**。运行后已删除临时 `.dev.vars` 与包装 config，截图产物已 `git checkout` 还原。
- 本地复现复测：修复后 `/s/:token` 8 格式 200 耗时 10–23ms，404 约 5ms（见 2.2）。
- 生产复测（loop1，测试 token）：修复**未部署**（本任务禁止部署），生产仍是旧代码，未知 token 404 TTFB 仍为 1.5–1.7s，与修复前一致、无回归。部署后由发布流程复测：预期 404 路径写往返 3→2，应能观察到 TTFB 相应下降。

## 6. 未做事项与给 Roye 的建议

- 未合并 main、未部署、未触碰生产 D1、未使用任何真实订阅 token；生产日志无权限查看（未认证）。
- 环境侧待 Roye 自查（不改代码）：其网络到 `sub.owarp.bond` / `sub.warp.dpdns.org` 的路径质量（可在她设备上 `curl -w` 测 TTFB 对比 `/api/health`）、客户端订阅下载超时设置（调大到 30s 以上）、同一出口 IP 下多设备高频自动刷新触发 240/min 地址限流（429 快错而非超时，形态不同但值得留意）。
- 后续：部署本分支后从 loop1 复测订阅链接耗时，并观察 `subscription_fetch_rate_limited` 日志与 D1 写入排队指标。

DONE-SUBSCRIPTION-TIMEOUT
