# 前端 ↔ 后端映射矩阵（Phase 1）

范围：`src/app/router.tsx` 全部路由、`src/app/navigation.ts` + `src/app/user-destinations.ts` 导航入口、`src/app/api.ts` 请求封装、`worker/app.ts` 挂载的全部后端路由。全部为代码实查结果。

## 1. 前端路由 → 页面 → API（50 条路由）

| 路由 | 页面 | 角色 | 主要后端 API | 状态 |
|---|---|---|---|---|
| `/s/:token` | SharePage（公开分享） | 公开 | `GET /api/shares/:token/meta`, `POST …/verify`, `GET …/export`；`GET /s/:token/:client?` | complete |
| `/` | RootRedirect | — | `GET /api/bootstrap`（session） | complete |
| `/invite/:token` | InvitePage | 公开 | 重定向 `/register?inviteCode=`，无直接 API | deprecated（纯重定向壳） |
| `/setup` `/login` `/register` | Setup/Login/RegisterPage | 未登录 | `/api/setup`, `/api/login`, `/api/password/forgot|reset`, `/api/register*` | complete |
| `/activity-events/:id?` | ActivityPage | admin | `GET /api/admin/activity-events(/:id)`, `GET|PUT /api/admin/activity-settings` | complete |
| `/audit-logs` | AuditLogsPage | admin | `GET /api/admin/audit-logs` | complete（守卫行为不一致见 ISSUE-06） |
| `/dashboard` | DashboardPage | admin | `GET /api/admin/overview`, `/api/admin/stats`, `/api/admin/catalog/refresh-jobs*`, `POST …/sources/:id/refresh` | complete |
| `/catalog/sources` | SourcesPage | admin | `/api/admin/catalog` 全套 | complete |
| `/catalog/apps` | catalog AppsPage | admin | `/api/admin/apps*`, `/api/admin/system/app-downloads` | complete |
| `/catalog/nodes` | NodesPage | admin | `/api/admin/catalog/nodes*` | complete |
| `/catalog/groups` | GroupsPage | admin | `/api/admin/catalog/groups*`, `/api/admin/subscriptions` | complete |
| `/delivery/conversions` `/delivery/templates` | — | admin | 重定向 `/plans` | deprecated |
| `/delivery/subscriptions/*` `/delivery/migration` | — | admin | 重定向 `/users` | deprecated |
| `/delivery/redemptions` | RedeemCodesPage | admin | `/api/admin/redeem-codes*`, `/api/admin/redeem-code-batches/:id/disable`, `/api/admin/traffic-grants/:id/revoke`, `/api/admin/plans` | complete |
| `/redeem-codes` | — | admin | 重定向 `/delivery/redemptions` | deprecated |
| `/delivery/shares` | AdminSharesPage | admin | `GET|POST /api/admin/shares`, `POST /api/admin/shares/:id/{disable,revoke}`, `/api/admin/subscriptions` | complete |
| `/plans` `/plans/:id` | PlansPage / PlanDetailPage | admin | `/api/admin/plans*` + `/plan-definitions*` + `/api/admin/catalog` | complete |
| `/delivery/tickets` `/delivery/tickets/:id` | AdminTicketsPage / Detail | admin | `/api/admin/tickets*` | complete |
| `/kb/manage` | AdminKbPage | admin | `/api/admin/kb/categories*`, `/api/admin/kb/articles*` | complete |
| `/users` `/users/:id` `/users/recycle-bin` `/invites` | UserManagementPage / UserDetailPage | admin | `/api/admin/users*`（14 条挂 `/api/admin` accounts/admin-routes） | complete |
| `/apps` | 用户 AppsPage | 任意登录用户 | `GET /api/apps`, `GET /api/apps/:id` | complete |
| `/home` | HomePage | user | `GET /api/me/overview`, `/api/me/home-shortcuts`, `/api/me/subscriptions?view=account`, `/api/notices` | complete |
| `/entitlement` `/entitlements` | — | user | 重定向 `/subscriptions` | deprecated |
| `/me` + `index`/`plans`/`plans/:instanceId`/`:section` | MinePage / MyPlansPage / MyPlanDetailPage / MineSettingsPage | user | `GET /api/me/plans*`, `POST /api/me/plans/:id/activate`, `POST /api/me/plans/redeem*`, `GET|PATCH /api/account/profile`, `GET|PUT /api/me/mail-preferences` 等 | complete |
| `/subscriptions` | MySubscriptionsPage（UserPageGate） | user | `/api/user/subscription*`, `POST /api/shares/revoke-all`, `POST /api/me/subscriptions/copy` | complete |
| `/nodes` | MyNodesPage（UserPageGate） | user | `GET /api/user/nodes` | complete |
| `/notices` | NoticesPage | user | `GET /api/notices` | complete |
| `/kb` `/kb/:id` | KbPage / KbArticlePage（KbAccess 门禁） | user | `GET /api/kb`, `/api/kb/search`, `/api/kb/articles/:id` | complete |
| `/tickets` `/tickets/:id` | TicketsPage / TicketDetailPage | user | `GET|POST /api/tickets`, `GET /:id`, `POST /:id/replies`, `POST /:id/close` | complete |
| `/system` `/system/:section` | SystemPage（9 个设置段） | admin | `/api/admin/system/*`、`/api/admin/mail-*`、`/api/admin/notices*`、`/api/admin/site/*`、`/api/admin/invitations*`、`/api/admin/email-domains*`、`/api/admin/jobs/*` | complete |
| `/operations/notices` | AdminNoticesPage | admin | `/api/admin/notices*` | complete |
| `/account` | AccountPage | admin | `/api/account/*` | complete |
| `/__examples/patterns/:pattern` | PatternExamples | 登录用户 | 仅 DEV 注册 | internal_only |
| `*` | 重定向 | — | — | complete |

## 2. 导航入口盘点

- 管理端 `adminDomains`（navigation.ts）：7 个域 —— 概览 `/dashboard`；节点管理（节点/来源/节点组）；套餐管理（套餐/分享/兑换码）；用户管理（用户/邀请/回收站）；操作记录；运营管理（工单/公告/知识库/客户端下载）；系统设置（9 个 section tabs）。全部有对应路由与页面。
- 用户端桌面 `userSidebar`：4 项（首页/订阅/节点/我的）。移动端 `userDestinationMap`：8 个目的地（home, subscriptions, nodes, notices, tickets, knowledge, downloads, me），由 `GET /api/user/navigation` 配置 + 能力过滤（`useUserNavigation`）。8 个目的地全部有对应路由。
- 用户端页面开关：`UserPageGate` 依据 `GET /api/user/settings` 的 `subscriptions/nodes.pageEnabled`（对应 USER_PAGE_DISABLED 后端拒绝）。

## 3. API Client（src/app/api.ts）

- `api<T>()`：同源 fetch，自动 JSON content-type；仅 `cacheable()` 前缀的 GET 走内存缓存/请求合并（`data-cache.ts`，sessionStorage 持久化 `subpanel:data-cache:v1`，5 分钟 TTL）；写操作按 `writeFamilies` 失效缓存族并额外失效 `/api/admin/stats`、`/api/admin/audit-logs`、`/api/admin/system/status`；`sessionWrites` 触发会话广播。
- 错误统一为 `ApiClientError(status, code, message)`；401+AUTH_REQUIRED 清会话。
- 分页加载器：`loadSubscriptionTemplates` 等模板分页读取。

## 4. 前后端双向对账异常项（详见 issues.md）

1. **前端死代码调用不存在的 API**：`src/features/redemption/api.ts` 调用 `GET /api/admin/redemption-batches`、`GET /api/admin/redemption-records`、`GET /api/me/redemptions`；`AdminRedemptionsPage` 调用 `GET /api/admin/redemption-codes/:id/revoke`——worker 中均无对应路由；且该目录三个文件无任何 import（ISSUE-03）。
2. **后端死代码路由**：`worker/templates/routes.ts`（21 条）、`worker/delivery/backfill-routes.ts`（4 条）定义 Hono 实例但无任何 import，未挂载（ISSUE-01/02）。
3. **缓存失效族残留前缀**：`writeFamilies` 中含 `/api/admin/delivery`、`/api/account/entitlement`、`/api/account/plans`、`/api/subscriptions`、`/api/password` 等当前无对应路由的前缀（ISSUE-07，低优先级）。
4. **遗留壳路由**：见 §1 标注 deprecated 的 7 条。
