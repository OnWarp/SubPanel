# 审查问题清单（Phase 1 —— 只记问题，不修复）

每项均附代码位置与复现/验证路径（均为本次会话代码实查，非历史报告断言）。

## ISSUE-01 后端死代码：templates 路由未挂载 — 严重度：中
- 位置：`worker/templates/routes.ts`（21 条 `.get/.post/...` 路由定义），`worker/app.ts` 无对应 `app.route` 挂载。
- 验证：`grep -rn "templates/routes" worker --include='*.ts'` 除文件自身外无任何 import；`worker/app.ts` 挂载清单（app.ts:57–135）不含该模块。
- 影响：该文件若承载仍被引用的功能则已失效；若为遗留则属死代码。需第二阶段确认其承载功能是否已迁移到 `worker/plans` / `worker/delivery/unified-routes.ts`。
- 状态：`已不存在`（2026-12 深度清理 PR #1 已删除 `worker/templates/routes.ts`；当前 `worker/templates/` 仅剩 layers/repository/validation，均被 renderers 与 delivery 正常引用）

## ISSUE-02 后端死代码：backfill 路由未挂载 — 严重度：中
- 位置：`worker/delivery/backfill-routes.ts`（4 条路由），无任何 import，未挂载。
- 验证：`grep -rn "backfill-routes" worker --include='*.ts'` 仅文件自身。
- 状态：`已不存在`（深度清理已删除 `worker/delivery/backfill-routes.ts`，`grep -rn backfill worker` 无任何残留引用）

## ISSUE-03 前端死代码且调用不存在的后端 API — 严重度：高（contract_mismatch）
- 位置：`src/features/redemption/AdminRedemptionsPage.tsx`、`src/features/redemption/PersonalRedemptions.tsx`、`src/features/redemption/api.ts`。
- 现象：三个文件互相引用但无任何页面/路由 import（`grep -rln "AdminRedemptionsPage\|PersonalRedemptions\|redemption/api" src` 仅命中自身）；`api.ts` 调用 `GET /api/admin/redemption-batches`、`GET /api/admin/redemption-records`、`GET /api/me/redemptions`，`AdminRedemptionsPage` 调用 `GET /api/admin/redemption-codes/:id/revoke`——在 `worker/**` 中均无对应路由（兑换记录实际为 `GET /api/admin/redeem-codes/:id/redemptions`，见 `worker/plans/routes.ts`）。
- 验证：上述 grep 命令；对照 `worker/app.ts` 挂载清单。
- 状态：`已不存在`（深度清理已删除 `src/features/redemption/` 整目录，grep 命中为零；问题中列举的 4 个 API 路径在 worker 与 src 下均无任何引用）

## ISSUE-04 生产配置缺少 cron 触发器，定时任务链路未验证 — 严重度：高
- 位置：`wrangler.jsonc` 无 `triggers.crons` 字段；`worker/index.ts` 的 `scheduled` 注册了 9 个 `waitUntil` 任务（processMailJobs、deliverNotifications、runUserMailExpiryScan、expireInvitations、runAssignments、runPlanRevokes、AssetService.cleanup、runMcpCleanup、runCron）；仅 `wrangler.test.jsonc:27-29` 配置了 `*/15 * * * *`。
- 影响：邮件群发/通知投递/来源定时刷新/过期清理等全部依赖 scheduled 触发；生产配置未声明触发器时这些任务不会执行（或依赖部署平台额外配置，本仓库内无证据）。
- 验证：对比 `wrangler.jsonc` 与 `wrangler.test.jsonc` 的 `triggers` 字段；`worker/index.ts:13-29`。
- 状态：`已决定不修`（Roye 2026-12-10 拍板：生产 cron trigger 暂不补，不改 `wrangler.jsonc`、不切通知生产者；仅 `wrangler.test.jsonc` 保留测试用触发器）

## ISSUE-05 遗留壳路由未清理 — 严重度：低
- 位置：`src/app/router.tsx` —— `/entitlement`、`/entitlements`（重定向 `/subscriptions`）、`/delivery/conversions`、`/delivery/templates`（重定向 `/plans`）、`/delivery/subscriptions/*`、`/delivery/migration`（重定向 `/users`）、`/redeem-codes`（重定向 `/delivery/redemptions`）、`/invite/:token`（重定向 register）。
- 验证：router.tsx:103-108、126-127、117。均为纯 `<Navigate>`，无页面组件。
- 状态：`已修复`（第二阶段删除了无内部引用的纯重定向 `/entitlement`、`/entitlements`、`/delivery/conversions`、`/delivery/subscriptions/*`、`/delivery/migration`、`/redeem-codes`；`/delivery/templates` 因 `SystemPage.tsx` 与 `UserSubscriptionPlan.tsx` 仍有内部链接指向而保留）

## ISSUE-06 `/audit-logs` 非管理员重定向目标不一致 — 严重度：低
- 位置：`src/app/router.tsx` —— `/audit-logs` 对非 admin 重定向到 `signedOut`（登录页），而其余 admin 路由对已登录非 admin 重定向到其 home（如 `/subscriptions`）。
- 验证：对比 router.tsx 中 `/audit-logs` 与 `/dashboard` 等路由的 Navigate 目标。
- 状态：`已修复`（`/audit-logs` 非 admin 已登录用户的重定向目标由 `signedOut` 改为 `/subscriptions`，与其余 admin 路由一致）

## ISSUE-07 API 客户端缓存失效族包含无对应路由的前缀 — 严重度：低
- 位置：`src/app/api.ts` 的 `writeFamilies` / `src/app/data-cache.ts` 的 `cacheable` 排除前缀中含 `/api/admin/delivery`、`/api/account/entitlement`、`/api/account/delivery`、`/api/account/plans`、`/api/subscriptions`、`/api/password` 等当前无对应后端路由的路径。
- 验证：前端 grep 这些前缀无页面直接请求；worker 挂载清单无对应路由。
- 影响：仅残留的失效/排除规则，无功能影响，但易误导后续开发。
- 状态：`已修复`（第二阶段从 `src/app/api.ts` 与 `src/app/data-cache.ts` 中移除了无对应后端路由且无前端请求的残留前缀 `/api/admin/delivery*`、`/api/admin/entitlements`、`/api/account/entitlement`、`/api/account/delivery*`、`/api/account/plans`、`/api/subscriptions`、`/api/user/subscriptions`；`/api/password`、`/api/admin/subscriptions`、`/api/account/subscriptions` 有真实路由或前端请求，保留）

## ISSUE-08 MCP 仅注册一个 loopback client — 严重度：观察项
- 位置：`worker/mcp/clients.ts`（`registeredClients` 仅 `subpanel-sdk-local`，redirect `http://127.0.0.1:49157/callback`）。
- 说明：外部 MCP 客户端无法完成 OAuth 注册；如属设计如此（仅本地 SDK）则无问题，否则 Agent 接入受限。
- 状态：`待产品决定`（MCP_PUBLIC_ORIGIN 域名未定，`worker/mcp/clients.ts` 保持仅注册 loopback client，未改动）
