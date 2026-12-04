# SubPanel 管理员 MCP 阶段 2 执行报告

基底 `42b3606`，分支 `task/subpanel-mcp-stage2`。五项验收均在 instabox 内完成。生产侧连接验收待协调员确定正式 origin 和客户端后执行。

## 改动文件

| 文件 | 变更 |
| --- | --- |
| `worker/platform/cursor.ts` | 编解码并校验不透明游标，提供稳定错误码。 |
| `worker/mcp/transport.ts` | 对当前授权工具目录进行按名称排序的游标分页。 |
| `worker/accounts/admin-actions.ts`、`worker/accounts/admin-search.ts`、`worker/accounts/d1-repository.ts` | 在 MCP 用户搜索中增加基于用户 ID 的游标和续页探测，兼容旧的 `page` 和 `pageSize`。网页搜索继续使用原有偏移分页。 |
| `worker/plans/service.ts`、`worker/admin/audit.ts` | 网页和 MCP 分配各写入一条随分配事务提交的业务审计，来源分别为 `web` 和 `mcp`。 |
| `development/tests/worker/mcp-transport.test.ts`、`development/tests/worker/mcp-stage2.test.ts` | 覆盖目录、权限、失效、分页、脱敏、审计和双入口对照。 |
| `development/tests/browser/subpanel-mcp.spec.ts` | 复用浏览器授权基础流程，增设阶段 2 只读场景。 |
| `development/screenshots/subpanel-mcp/stage2-authorization.png`、`development/screenshots/subpanel-mcp/stage2-connections.png` | 本地只读授权页和连接管理页的截图。 |

## 五项验收

1. **发现。** `tools/list` 每页固定最多 50 项，按工具名继续翻页，仅在还有结果时返回 `nextCursor`。非法字符串游标返回 JSON-RPC `-32602`，业务码为 `INVALID_CURSOR`。53 项目录测试覆盖翻页过程中权限变化和主动刷新。浏览器测试覆盖重连后的当前目录。授权页已有「同意只读授权」和「同意所列权限」两个档位，权限来自本次 OAuth scope。两条浏览器场景分别验证只读档列出一个工具、所列权限档列出三个工具，以及授权收窄后目录立即更新。
2. **授权。** 只读连接直接调用写工具得到 `FORBIDDEN`，执行器的 `allows` 检查也由独立测试覆盖。过期访问令牌调用 `/mcp` 返回 401，审计、审批、清理任务、分配与幂等记录计数保持原值。刷新令牌重放返回 400 并撤销连接，轮换后的访问与刷新令牌随即失效。逐项验证降权、禁用、会话版本变化、撤销、暂停及总开关关闭，均拒绝目录和调用（401）及刷新（400）。现有 `activeAdmin` 在访问和刷新时检查 `revoked_at` 及其他连接和管理员状态。
3. **分页与脱敏。** `user_search` 支持按稳定用户 ID 续页。结果超过 `pageSize` 时返回 `nextCursor`，末页省略。测试对照游标第二页和旧偏移第二页。结果只投影 `id`、`username`、`role`、`enabled`，邮箱也无法通过关键词匹配。测试核对成功读取每次只写一条 `source=mcp` 审计。分配与清理工具对越权和不存在目标返回相同的 `OBJECT_NOT_FOUND`，搜索对越权和不存在用户返回相同的空结果。配置读取验收不适用，目录中的三项操作均面向用户或套餐。
4. **真实 Agent。** 使用 `@modelcontextprotocol/sdk` 的 `Client` 和 `StreamableHTTPClientTransport`，预登记客户端 `subpanel-sdk-local`，回调 `http://127.0.0.1:49157/callback`，本地 Worker `http://127.0.0.1:49158`，数据库为本地 D1。
   - 连接与同意成功。SDK 通过真实浏览器 OAuth 和 PKCE 授权，回调状态匹配，授权码换取 `users.read` 令牌。
   - `tools/list` 成功，只返回 `user_search`。
   - `tools/call` 成功，返回测试用户的稳定 ID 和脱敏字段。直接调用写工具返回 `FORBIDDEN`。
   - 刷新成功，刷新令牌轮换，权限仍为 `users.read`。
   - 主动断开并用轮换后的令牌重连成功。目录仍只含读工具，搜索返回同一用户。
5. **旧网页 API。** 对照测试使用两个初始状态等价的用户和同一套餐与起始时间。网页搜索保持原响应，网页分配仍返回 201。两种分配均得到有效权益、有效期 60 秒和 `active` 状态，并各生成一个有效套餐订阅令牌。处理后的 `audit_logs` 精确增加两条 `plan.instance.assign`，业务字段一致，来源依次可辨。MCP 幂等重试复用分配结果，审计计数保持原值。

## 验证结果

| 命令 | 退出码 | 结果 |
| --- | ---: | --- |
| `npm ci`（隔离目录） | 0 | 原符号链接目标缺少已锁定的 MCP SDK。按锁文件安装 293 个包，将工作树的 `node_modules` 链接指向独立临时目录 `/tmp/subpanel-stage2-deps.AwobZC/node_modules`。 |
| `npm run check` | 0 | 0 错误，77 条现有 lint 警告，检查了 3 个管理员操作。 |
| `npm run check:patterns` | 0 | 模板检查通过。 |
| `npm test -- mcp-stage2 mcp-transport d1-admin-users plan-admin` | 0 | 4 个测试文件、34 项通过。 |
| `node node_modules/wrangler/bin/wrangler.js d1 migrations apply subpanel-d1 --local` | 0 | 在全新本地状态应用 49 个迁移，至 `0050_mcp_admin.sql`。 |
| `node node_modules/wrangler/bin/wrangler.js d1 execute subpanel-d1 --local --command …` | 0 | 插入 7 项就绪标志。 |
| `node node_modules/vite/bin/vite.js --host 127.0.0.1 --port 49158 --strictPort` | 143（SIGTERM） | 端口启动前经检查空闲，`/api/bootstrap` 就绪。 |
| `node node_modules/playwright/cli.js test -c development/playwright.config.ts subpanel-mcp.spec.ts` | 0 | Chromium，2 项通过。包含阶段 1 全权限回归和阶段 2 只读场景。 |
| `git diff --check` | 0 | 通过。 |

类型检查和 Vitest 运行时工作树根目录没有 `.dev.vars`。浏览器验证使用 `SUBPANEL_EXTERNAL_SERVER=1` 和临时本地测试变量，结束后删除 `.dev.vars`。复跑前将本任务的上一次本地 D1 状态移到 `.wrangler` 下的独立备份目录，并在新状态中重建。将依赖临时移入 `.wrangler` 的浏览器试跑因 Vite 返回 HTML 而无法加载前端模块，已恢复原先通过的依赖路径。该路径会触发 Vite 字体资源警告，浏览器使用回退字体。所有验证均在 instabox 内完成，没有留给协调员的沙箱外重跑项。此次改动无需新增迁移。

## 未完成项与生产侧待办

本地交付无未完成项。协调员确定正式 HTTPS origin 后，需使用获准的生产客户端和精确回调地址执行连接测试，验证发现元数据、只读授权、目录、只读调用、刷新、断开重连和撤销后的拒绝。当前预登记的 `subpanel-sdk-local` 仅用于本地回环 issuer。本阶段交付未提交、未推送、未部署，生产 Worker、D1 和 secrets 未操作。

DONE-STAGE2
