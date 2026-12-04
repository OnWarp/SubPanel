# SubPanel 管理员 MCP 阶段 1 报告

## 交付状态

- 盘点基线 `04d7d18b8d734e0d8a090caf5f8dc670e4d5d3f4`
- 本地实现提交 `0a7c6fdf23bc931f21e2271e92389f245251b775`，分支 `task/subpanel-mcp`，已在临时可写检出中 rebase 到本地记录的 `origin/main` `2e151a2daa70fe1dfab3f3de6c4af1a44c746694`
- 原工作树关联的共享 Git 元数据为只读。按简报执行 SSH push 时系统 SSH 配置权限检查失败。用空 SSH 配置重试时无法解析 `github.com`。GitHub 连接器要求重新认证。远端 main 最新状态和分支推送均未验证
- 未合并 main，未部署，未访问或修改生产 D1。未进入阶段 2–4

## 对照设计 §9.1

| 项目 | 实现 |
| --- | --- |
| 后台入口盘点 | 从基线实际挂载的 Hono 路由提取 193 个唯一 HTTP 方法与完整路径组合。排除中间件。复查基线守卫未发现该前缀以外的管理员专用入口。基线数据保存在测试 fixture |
| 操作注册表和执行器 | 注册表验证 ID、权限、风险、重试策略和 Zod JSON Schema。构建检查扫描业务目录中的操作声明，并与静态导入清单比对。执行器加载当前身份、授权、参数与审计策略 |
| MCP | Worker 独立 `/mcp` 使用 SDK Web Standards Streamable HTTP，无状态 JSON 响应，基线 2025-11-25，不声明列表变更通知 |
| OAuth | 受保护资源及授权服务器发现、401 Bearer challenge、授权码与 PKCE S256、回调匹配、绑定资源与管理员会话版本、短期访问令牌、刷新轮换和重放撤销 |
| D1 | `0050_mcp_admin.sql` 提供授权、授权码、令牌、审批、幂等记录、清理任务。复用 users、audit_logs、system_settings、rate_limits。永久删除的 D1 变更、审批消费、审计和清理任务在同一批次 |
| 界面骨架 | 设置 → Agent 接入、默认关闭、地址复制、连接详情、收窄授权、暂停和撤销。桌面详情使用抽屉，移动端详情使用独立视图。永久删除通过面板审批 |
| 风险控制 | 搜索按连接对象范围过滤并省略私密字段。服务开关、授权状态、权限、会话版本每次调用复核。审批与授权版本绑定，未来权限默认关闭。访问令牌、刷新令牌和授权码仅存 SHA-256 摘要 |

## 验证

| 验证 | 通过 | 失败或阻塞 | 结果 |
| --- | ---: | ---: | --- |
| `npm run check` | 1 | 0 | 0 错误。77 条 lint 警告。3 条操作通过构建校验 |
| `wrangler types --check` | 1 | 0 | 类型定义有效 |
| `npm run check:patterns` | 0 | 1 | `spawnSync git EPERM`。用命令行 Git 提供相同增量，再执行原规则函数，3 个文件通过、0 个违规 |
| 受影响 Vitest | 0 | 4 | 4 个 Worker 文件均在监听本地地址时发生 EPERM |
| 全量 `npm test` | 30 | 88 | UI 30 条通过，0 条断言失败。88 个 Worker 文件在启动时因监听 EPERM 未运行 |
| SDK 传输隔离测试 | 1 | 0 | 真实 SDK Client 经进程内 fetch 验证发现、严格输入、授权变化和重新连接 |
| SDK OAuth 与纵向样例 | 1 | 0 | 实际 Hono app、真实 SDK Client、进程内 fetch、隔离 SQLite。验证 PKCE、授权回调、令牌轮换、重新连接和重复使用撤销 |
| 路由清单复核 | 193 | 0 | rebased Worker 保留全部基线路由。新增 2 个来自 main 的用户端设置入口和 5 个 Agent 管理入口 |
| 本地 D1 迁移 | 0 | 1 | Wrangler 指定 `--local` 和临时状态目录后仍因监听 EPERM 失败 |
| SQLite 迁移替代验证 | 49 | 0 | 全部实际迁移文件应用至隔离 SQLite。编号跳过 0013。外键完整性检查无问题 |
| Playwright 阶段 1 spec | 0 | 1 | Vite 在 127.0.0.1:4179 启动时无法枚举网络接口。单独运行 spec 时 Chromium 的 Crashpad `setsockopt` 被拦截。无可提交截图 |

check、types 和 Vitest 均在没有 `.dev.vars` 的检出中执行。

## 三条纵向样例

| 样例 | 隔离验收 |
| --- | --- |
| 用户搜索 | SDK 返回授权范围的分页结果。网页和 Agent 共用既有查询与分页，Agent 的字段投影限制为 ID、用户名、角色和启用状态 |
| 套餐分配 | 60 秒套餐的到期时间较分配起始时间多 60,000 毫秒。相同键和参数返回同一权益。更改参数返回 `IDEMPOTENCY_CONFLICT`，数据库中仅生成一条权益 |
| 回收站永久删除 | 首次只返回预览，用户仍存在。自报 `confirmed` 被拒绝。面板确认后 SDK 提交审批 ID，D1 删除并登记 KV 清理任务。样例策略限制为 D1 内回收站普通用户 |

## 未决事项

- 预登记清单只有使用 SDK Client 实测的本地测试客户端 `subpanel-sdk-local`。确切回调为 `http://127.0.0.1:49157/callback`，测试由进程内 fetch 核对重定向，浏览器回调另有待跑 spec。该客户端仅限本机资源。
- Roye 待定生产客户端、精确回调和稳定 HTTPS `MCP_PUBLIC_ORIGIN`。OAuth 采用公开预登记客户端、2 分钟授权码、最长 5 分钟访问令牌和最长 30 天连接。DCR、客户端元数据文档、长连接与列表变更通知留待后续确定。
- 真实 Workerd/D1 回归、浏览器与截图、KV 清理故障恢复、生产域名行为仍需验证。操作声明通过构建时目录扫描校验，静态导入清单仍需随声明更新。
- 需在允许本地监听及 GitHub 推送的环境完成剩余验证。下表破折号表示阶段 1 尚无对应工具。完成标记待验收与推送后追加。

## 后台入口映射

| HTTP 方法 | 完整路径模板 | 阶段 1 操作 |
| --- | --- | --- |
| DELETE | `/api/admin/apps/:id` | — |
| DELETE | `/api/admin/catalog/groups/:groupId` | — |
| DELETE | `/api/admin/catalog/sources/:sourceId` | — |
| DELETE | `/api/admin/email-domains/:domain` | — |
| DELETE | `/api/admin/invitations/:id` | — |
| DELETE | `/api/admin/invites/:id` | — |
| DELETE | `/api/admin/kb/articles/:id` | — |
| DELETE | `/api/admin/kb/categories/:id` | — |
| DELETE | `/api/admin/mail-templates/:key` | — |
| DELETE | `/api/admin/notices/:id` | — |
| DELETE | `/api/admin/plan-definitions/:id` | — |
| DELETE | `/api/admin/plan-definitions/:id/permanent` | — |
| DELETE | `/api/admin/plan-templates/:id` | — |
| DELETE | `/api/admin/plans/:id` | — |
| DELETE | `/api/admin/redeem-codes/:id` | — |
| DELETE | `/api/admin/system/domains/:kind/:id` | — |
| DELETE | `/api/admin/user-plans/:id` | — |
| DELETE | `/api/admin/user-plans/:instanceId/members/:membershipId` | — |
| DELETE | `/api/admin/users/:id` | — |
| DELETE | `/api/admin/users/:id/template-bindings/:templateId` | — |
| GET | `/api/admin/activity-events` | — |
| GET | `/api/admin/activity-events/:id` | — |
| GET | `/api/admin/activity-settings` | — |
| GET | `/api/admin/apps` | — |
| GET | `/api/admin/audit-logs` | — |
| GET | `/api/admin/catalog` | — |
| GET | `/api/admin/catalog/groups/:groupId` | — |
| GET | `/api/admin/catalog/groups/:groupId/plans` | — |
| GET | `/api/admin/catalog/refresh-jobs` | — |
| GET | `/api/admin/catalog/refresh-jobs/:id` | — |
| GET | `/api/admin/catalog/refresh-jobs/:id/attempts` | — |
| GET | `/api/admin/catalog/refresh-jobs/:id/items` | — |
| GET | `/api/admin/catalog/sources/:sourceId/sync-runs` | — |
| GET | `/api/admin/compile-jobs` | — |
| GET | `/api/admin/compile-jobs/:id` | — |
| GET | `/api/admin/compile-jobs/:id/items` | — |
| GET | `/api/admin/compile-jobs/batch/capabilities` | — |
| GET | `/api/admin/email-domains` | — |
| GET | `/api/admin/invitations` | — |
| GET | `/api/admin/invites` | — |
| GET | `/api/admin/kb/articles` | — |
| GET | `/api/admin/kb/articles/:id` | — |
| GET | `/api/admin/kb/categories` | — |
| GET | `/api/admin/mail-broadcasts` | — |
| GET | `/api/admin/mail-templates` | — |
| GET | `/api/admin/notices` | — |
| GET | `/api/admin/operations/status` | — |
| GET | `/api/admin/overview` | — |
| GET | `/api/admin/plan-assignments/:id` | — |
| GET | `/api/admin/plan-definitions` | — |
| GET | `/api/admin/plan-definitions/:id` | — |
| GET | `/api/admin/plan-definitions/:id/assignment-versions` | — |
| GET | `/api/admin/plan-definitions/:id/preview` | — |
| GET | `/api/admin/plan-definitions/:id/users` | — |
| GET | `/api/admin/plan-templates` | — |
| GET | `/api/admin/plan-templates/:id` | — |
| GET | `/api/admin/plan-templates/:id/versions` | — |
| GET | `/api/admin/plans` | — |
| GET | `/api/admin/plans/:id` | — |
| GET | `/api/admin/plans/:id/preview` | — |
| GET | `/api/admin/plans/:id/users` | — |
| GET | `/api/admin/redeem-codes` | — |
| GET | `/api/admin/redeem-codes/:id/redemptions` | — |
| GET | `/api/admin/share-settings` | — |
| GET | `/api/admin/shares` | — |
| GET | `/api/admin/stats` | — |
| GET | `/api/admin/subscriptions` | — |
| GET | `/api/admin/system/app-downloads` | — |
| GET | `/api/admin/system/domains` | — |
| GET | `/api/admin/system/home-shortcuts` | — |
| GET | `/api/admin/system/mail` | — |
| GET | `/api/admin/system/notifications` | — |
| GET | `/api/admin/system/registration` | — |
| GET | `/api/admin/system/reminders` | — |
| GET | `/api/admin/system/status` | — |
| GET | `/api/admin/system/subscription-platforms` | — |
| GET | `/api/admin/system/user-navigation` | — |
| GET | `/api/admin/tickets` | — |
| GET | `/api/admin/tickets/:id` | — |
| GET | `/api/admin/user-plans/:id/preview` | — |
| GET | `/api/admin/user-plans/:instanceId/members` | — |
| GET | `/api/admin/users` | user_search |
| GET | `/api/admin/users/:id` | — |
| GET | `/api/admin/users/:id/permissions` | — |
| GET | `/api/admin/users/:id/plans` | — |
| GET | `/api/admin/users/:id/subscription/fetch-stats` | — |
| GET | `/api/admin/users/:id/subscription/preview` | — |
| GET | `/api/admin/users/:id/subscription/summary` | — |
| GET | `/api/admin/users/:id/template-bindings` | — |
| GET | `/api/admin/users/:id/template-bindings/:templateId/preview` | — |
| PATCH | `/api/admin/catalog/nodes/:nodeId` | — |
| PATCH | `/api/admin/plan-definitions/:id` | — |
| PATCH | `/api/admin/plan-templates/:id` | — |
| PATCH | `/api/admin/plans/:id` | — |
| PATCH | `/api/admin/redeem-codes/:id` | — |
| PATCH | `/api/admin/system/domains/:kind/:id` | — |
| PATCH | `/api/admin/user-plans/:id` | — |
| PATCH | `/api/admin/users/:id` | — |
| PATCH | `/api/admin/users/:id/permissions` | — |
| POST | `/api/admin/apps` | — |
| POST | `/api/admin/apps/:id/enabled` | — |
| POST | `/api/admin/catalog/groups` | — |
| POST | `/api/admin/catalog/groups/preview` | — |
| POST | `/api/admin/catalog/nodes` | — |
| POST | `/api/admin/catalog/nodes/:nodeId/details` | — |
| POST | `/api/admin/catalog/nodes/:nodeId/test-output` | — |
| POST | `/api/admin/catalog/preview` | — |
| POST | `/api/admin/catalog/refresh-jobs` | — |
| POST | `/api/admin/catalog/sources` | — |
| POST | `/api/admin/catalog/sources/:sourceId/cancel-sync` | — |
| POST | `/api/admin/catalog/sources/:sourceId/confirm-sync` | — |
| POST | `/api/admin/catalog/sources/:sourceId/preview-diff` | — |
| POST | `/api/admin/catalog/sources/:sourceId/refresh` | — |
| POST | `/api/admin/compile-jobs/:id/cancel` | — |
| POST | `/api/admin/compile-jobs/:id/retry` | — |
| POST | `/api/admin/compile-jobs/:id/run` | — |
| POST | `/api/admin/compile-jobs/batch` | — |
| POST | `/api/admin/compile-jobs/batch/preview` | — |
| POST | `/api/admin/email-domains` | — |
| POST | `/api/admin/invitations` | — |
| POST | `/api/admin/invitations/:id/delete` | — |
| POST | `/api/admin/invites` | — |
| POST | `/api/admin/jobs/expiry-reminders` | — |
| POST | `/api/admin/kb/articles` | — |
| POST | `/api/admin/kb/categories` | — |
| POST | `/api/admin/mail-broadcasts` | — |
| POST | `/api/admin/mail/test` | — |
| POST | `/api/admin/notices` | — |
| POST | `/api/admin/plan-assignments` | — |
| POST | `/api/admin/plan-assignments/:id/cancel` | — |
| POST | `/api/admin/plan-assignments/preview` | — |
| POST | `/api/admin/plan-definitions` | — |
| POST | `/api/admin/plan-definitions/:id/duplicate` | — |
| POST | `/api/admin/plan-definitions/preview` | — |
| POST | `/api/admin/plan-templates` | — |
| POST | `/api/admin/plan-templates/:id/copy` | — |
| POST | `/api/admin/plans` | — |
| POST | `/api/admin/plans/:id/duplicate` | — |
| POST | `/api/admin/plans/preview` | — |
| POST | `/api/admin/redeem-code-batches/:id/disable` | — |
| POST | `/api/admin/redeem-codes` | — |
| POST | `/api/admin/shares` | — |
| POST | `/api/admin/shares/:id/disable` | — |
| POST | `/api/admin/shares/:id/revoke` | — |
| POST | `/api/admin/system/domains/:kind` | — |
| POST | `/api/admin/system/domains/:kind/:id/challenge` | — |
| POST | `/api/admin/system/domains/:kind/:id/primary` | — |
| POST | `/api/admin/system/domains/:kind/:id/verify` | — |
| POST | `/api/admin/system/notifications/connections` | — |
| POST | `/api/admin/system/notifications/connections/:id/verify` | — |
| POST | `/api/admin/system/notifications/targets` | — |
| POST | `/api/admin/system/notifications/targets/:id/:action{verify|test}` | — |
| POST | `/api/admin/tickets/:id/close` | — |
| POST | `/api/admin/tickets/:id/reopen` | — |
| POST | `/api/admin/tickets/:id/replies` | — |
| POST | `/api/admin/traffic-grants/:id/revoke` | — |
| POST | `/api/admin/user-plans/:id/pause` | — |
| POST | `/api/admin/user-plans/:id/renew` | — |
| POST | `/api/admin/user-plans/:id/reset-token` | — |
| POST | `/api/admin/user-plans/:id/resume` | — |
| POST | `/api/admin/user-plans/:id/subscription-link` | — |
| POST | `/api/admin/users/:id/aggregate-subscription-link` | — |
| POST | `/api/admin/users/:id/password` | — |
| POST | `/api/admin/users/:id/plans` | user_plan_assign |
| POST | `/api/admin/users/:id/purge` | user_purge |
| POST | `/api/admin/users/:id/reset-aggregate-token` | — |
| POST | `/api/admin/users/:id/reset-password` | — |
| POST | `/api/admin/users/:id/restore` | — |
| POST | `/api/admin/users/:id/subscription/reset-token` | — |
| POST | `/api/admin/users/:id/template-bindings/private-template` | — |
| POST | `/api/admin/users/:id/template-bindings/replace` | — |
| PUT | `/api/admin/activity-settings` | — |
| PUT | `/api/admin/apps/:id` | — |
| PUT | `/api/admin/catalog/groups/:groupId` | — |
| PUT | `/api/admin/catalog/sources/:sourceId` | — |
| PUT | `/api/admin/kb/articles/:id` | — |
| PUT | `/api/admin/kb/categories/:id` | — |
| PUT | `/api/admin/mail-templates/:key` | — |
| PUT | `/api/admin/notices/:id` | — |
| PUT | `/api/admin/share-settings` | — |
| PUT | `/api/admin/system/app-downloads` | — |
| PUT | `/api/admin/system/domain-restriction` | — |
| PUT | `/api/admin/system/home-shortcuts` | — |
| PUT | `/api/admin/system/mail` | — |
| PUT | `/api/admin/system/notifications/connections/:id` | — |
| PUT | `/api/admin/system/notifications/switch` | — |
| PUT | `/api/admin/system/notifications/targets/:id` | — |
| PUT | `/api/admin/system/notifications/targets/:id/rules/:event` | — |
| PUT | `/api/admin/system/registration` | — |
| PUT | `/api/admin/system/reminders` | — |
| PUT | `/api/admin/system/subscription-platforms` | — |
| PUT | `/api/admin/system/user-navigation` | — |
| PUT | `/api/admin/users/:id/template-bindings/:templateId` | — |

Rebase 后另外确认 `GET`、`PUT /api/admin/system/user-settings` 来自 main。阶段 1 新增 `GET`、`PUT /api/admin/system/agent`，`PATCH /api/admin/system/agent/:id`，以及 `GET`、`POST /api/admin/system/agent/approvals/:id`。
