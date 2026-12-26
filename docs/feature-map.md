# 功能 · 入口 · 数据表 · 动作 映射清单

本台账逐项记录全系统功能的管理员入口、用户端入口、API、D1 表和 Admin Action / MCP 工具。
新增或改动功能时必须同步更新本文件。

维护规则见 [`docs/duplicate-prevention.md`](./duplicate-prevention.md)。本文件由 `task/global-dedup-audit` 盘点产出，基底 `origin/main@2c5885f`。

## 0. 盘点口径与计数

| 项目 | 数量 | 来源 |
|---|---|---|
| 前端 `<Route>` | 46 | `src/app/router.tsx` |
| 页面组件（`*Page.tsx`） | 38 | `src/features/**` |
| 管理员导航域 / 子页签 | 8 / 25 | `src/app/navigation.ts`（`adminDomains`） |
| 系统设置分区 | 7 | `SECTIONS`，`src/features/system/SystemPage.tsx` |
| 用户端设置分区 | 5 | `userSettingsSections`，`shared/user-settings-registry.ts` |
| Admin Action（= MCP Tool，1:1） | 221（read 85 / write 120 / high 16） | `development/tests/fixtures/admin-tools.json`，`node development/scripts/check-admin-actions.mjs` |
| HTTP 路由（其中管理员） | 328（225） | Worker 挂载与 `development/tests/fixtures/admin-action-mapping.json` |
| 迁移文件 | 77（0001–0078，缺 0013） | `migrations/*.sql` |
| 本地重放后表数 | 147 | migrations/*.sql 顺序重放，跳过 0069（0078 删除 8 张分组表） |

MCP 工具名与 Admin Action id 一一对应，`worker/mcp/transport.ts` 按授权范围过滤后分页暴露，故下表「动作」列写 action id 即为 MCP 工具名。

## 1. 管理员入口（`/src/app/navigation.ts` → 页面 → API → 表 → 动作）

| 域 | 子页签 / 路由 | 页面组件 | 主要 API | 主要 D1 表 | Admin Action |
|---|---|---|---|---|---|
| 概览 | `/dashboard` | `dashboard/DashboardPage` | `GET /api/admin/overview`、`/api/admin/stats`、`/api/admin/catalog/refresh-jobs*`、`/api/admin/operations/status` | `catalog_refresh_jobs/items/attempts`、`cron_task_status`、`cron_runs` | `overview_list`、`stats_list`、`catalog_refresh_jobs_*` |
| 节点管理 | `/catalog/nodes` | `catalog/NodesPage`（地区标注展示/筛选、详情内手动修正） | `POST /api/admin/catalog/nodes`、`PATCH …/nodes/:id`、`POST …/nodes/:id/details`、`…/test-output`、`PUT …/nodes/:id/region` | `nodes`（含地区标注/原始名列）、`node_raw_variants` | `catalog_nodes_*`（含 `catalog_nodes_region_update`） |
| 节点管理 | `/catalog/sources` | `catalog/SourcesPage`（编辑内入站筛选关键词/开关、入站重命名+预览、过滤计数与名称） | `/api/admin/catalog/sources*`（含 refresh / preview-diff / confirm-sync / cancel-sync / sync-runs / egress / inbound） | `sources`（含入站筛选/重命名与过滤计数列）、`catalog_sync_runs`、`catalog_sync_leases`、`catalog_refresh_*` | `catalog_sources_*`（含 `catalog_sources_inbound_update`） |
| 套餐管理 | `/plans`、`/plans/:id`（详情「节点」页签：按来源分组看成员、按地区/来源/名称选节点、来源自动纳入+地区限定、出站重命名+预览） | `plans/PlansPage`、`PlanDetailPage`、`PlanNodesPanel` | `/api/admin/plan-definitions*`（含 `…/preview`、`…/:id/duplicate`、`…/:id/users`、`…/:id/preview`、`…/:id/permanent`、`…/:id/assignment-versions`） | `plan_definitions`（含出站重命名列）、`plan_node_members`、`plan_source_rules`、`user_plans`、`p5_assignment_jobs/items` | `plan_definitions_*`、`plan_nodes_*`、`plan_source_rules_update`、`plan_outbound_rename_update` |
| 套餐管理 | `/delivery/shares` | `delivery/AdminSharesPage` | `/api/admin/shares*`，只读 `GET /api/admin/subscriptions` | `shares`、`system_settings` | `shares_*` |
| 套餐管理 | `/delivery/redemptions` | `plans/RedeemCodesPage` | `/api/admin/redeem-codes*`、`/redeem-code-batches/:id/disable`、`/traffic-grants/:id/revoke` | `redeem_codes`、`p5_redeem_batches`、`p5_redemption_effects`、`p5_traffic_grants` | `redeem_codes_*`、`redeem_code_batches_disable`、`traffic_grants_revoke` |
| 用户管理 | `/users`、`/users/:id` | `accounts/UserManagementPage`、`UserDetailPage` | `/api/admin/users*`、`/users/:id/permissions`、`…/plans`、`…/template-bindings*`、`…/subscription/*`、`/user-plans*` | `users`、`user_permission_overrides`、`user_plans`、`plan_definitions`、`subscription_tokens`、`audit_logs`、`username_history` | `user_search`、`user_detail`、`user_update*`、`users_permissions_*`、`user_plan_*`、`user_plans_*`、`plan_assignments_*`、`users_template_bindings_*`、`users_subscription_*` |
| 用户管理 | `/invites` | `accounts/UserManagementPage` → `InviteCodesSection` | `/api/admin/invitations*` | `invite_codes`、`invite_code_redemptions` | `invitations_*` |
| 用户管理 | `/users/recycle-bin` | `accounts/UserManagementPage`（trash 视图） | `GET /api/admin/users?deleted=only`、`POST /users/:id/restore`、`…/purge` | `users`（软删列） | `user_recycle`、`user_restore`、`user_purge` |
| 运营 | `/activity-events`、`/activity-events/:id` | `activity/ActivityPage` | `GET /api/admin/activity-events(/:id)`、`GET/PUT /api/admin/activity-settings` | `activity_events`、`activity_event_ips` | `activity_events_*`、`activity_settings_*` |
| 运营 | `/notifications/{policies,channels,templates,deliveries,advanced}` | `notifications/NotificationCenterPage` | 通知中心一组（见 §5 双轨说明） | `notification_*` | `notification_center_*` |
| 运营 | `/delivery/tickets`、`/delivery/tickets/:id` | `tickets/AdminTicketsPage`、`AdminTicketDetailPage` | `/api/admin/tickets*` | `tickets`、`ticket_replies` | `tickets_*` |
| 运营 | `/operations/notices` | `system/AdminNoticesPage`（`NoticesSection`） | `/api/admin/notices*` | `notices` | `notices_*` |
| 运营 | `/kb/manage` | `kb/AdminKbPage` | `/api/admin/kb/{categories,articles}*` | `kb_categories`、`kb_articles` | `kb_categories_*`、`kb_articles_*` |
| 运营 | `/catalog/apps` | `catalog/AppsPage` | `/api/admin/apps*`、`GET/PUT /api/admin/system/app-downloads`（见 §4） | `apps`、`app_platforms` | `apps_*`、`system_app_downloads_*` |
| 系统 | `/system/registration` | `system/SystemPage` | `GET/PUT /api/admin/system/registration`、`/api/admin/email-domains*` | `system_settings`、`allowed_email_domains` | `system_registration_*`、`email_domains_*` |
| 系统 | `/system/mail` | `SystemPage` + `AdminMailSection` | `GET/PUT /api/admin/system/mail`、`/mail-templates*`、`/mail-broadcasts*`、`POST /mail/test` | `mail_templates`、`mail_broadcasts`、`admin_mail_jobs`、`admin_mail_items`、`admin_test_deliveries`、`system_settings` | `system_mail_*`、`mail_templates_*`、`mail_broadcasts_*`、`mail_test_create` |
| 系统 | `/system/site` | `system/SiteSettingsSection` | `/api/admin/site/settings`、`/site/maintenance`、`/site/assets` | `site_settings`、`site_assets` | `site_settings_*`、`site_maintenance_update`、`site_assets_upload` |
| 系统 | `/system/distribution` | `system/domain-settings/*` + `ShareSettingsSection` | `/api/admin/system/domains*`、`/system/domain-restriction`、`/system/subscription-platforms`、`/api/admin/share-settings` | `domain_bindings`、`system_settings`、`subscription_platform_settings` | `system_domains_*`、`system_domain_restriction_update`、`system_subscription_platforms_*`、`share_settings_*` |
| 系统 | `/system/user-settings` | `system/UserSettingsSection` + `UserNavigationSection` + `HomeShortcutsSection` | `GET/PUT /api/admin/system/user-settings`（含 `…/snapshots`、`…/rollback`），`…/user-navigation`、`…/home-shortcuts`（兼容路径） | `system_settings`、`user_navigation_settings`、`home_shortcuts_settings`、`user_settings_snapshots`、`user_mail_preferences` | `system_user_settings_*`、`system_user_navigation_*`、`system_home_shortcuts_*` |
| 系统 | `/system/agent` | `system/AgentAccessSection` + `PasswordEntrySection` | `/api/admin/system/agent*`、`POST /system/password-materials` | `mcp_grants`、`mcp_connections` 相关表（`mcp_*`） | `agent_*` |
| 系统 | `/system/status` | `SystemPage`（`HealthSection` + `StatusSection`） | `GET /api/admin/system/status`、`GET /api/admin/operations/status` | `migration_runs`、`cron_runs`、`cron_task_status` | 无（`reason: status`） |
| 系统 | `/audit-logs` | `admin/AuditLogsPage` | `GET /api/admin/audit-logs` | `audit_logs` | `audit_logs_list` |

`/system/:section` 里只有 7 个 `SECTIONS` 成员，历史 `?section=` / `#` 值经 `aliases` 或默认注册设置跳转。`/delivery/templates` 是到 `/plans` 的旧书签重定向，`/notifications` 重定向到策略页。

## 2. 用户端入口（`src/app/router.tsx` → 页面 → API → 表）

| 路由 | 页面 | 可见性来源 | 主要 API | 主要 D1 表 |
|---|---|---|---|---|
| `/home` | `user/HomePage` | 角色 user | `/api/me/overview`、`/api/me/home-shortcuts`、`/api/notices` | `user_plans`、`home_shortcuts_settings`、`notices` |
| `/subscriptions` | `delivery/MySubscriptionsPage` | `user_settings.subscriptions.page_enabled` | `/api/user/subscription*`、`/api/me/subscriptions*`、`/api/shares*` | `user_plans`、`shares` |
| `/nodes` | `user/MyNodesPage` | `user_settings.nodes.page_enabled` | `/api/user/nodes`（权益解析，成员模式一致）、node-browser | `nodes`、`plan_node_members`、`user_plans` |
| `/me` | `user/MinePage` | 角色 user | `/api/me/overview`、`/api/account/profile` | `user_plans`、`users` |
| `/me/plans`、`/me/plans/:instanceId` | `plans/MyPlansPage`、`MyPlanDetailPage` | 角色 user | `/api/me/plans*` | `user_plans` |
| `/me/security` | `accounts/AccountPage`（embedded） | 角色 user | `/api/account*` | `users`、`revoked_sessions` |
| `/me/notifications` | `user/notification-preferences` | `user_settings.mine.show_notification_prefs_entry` | `/api/me/notifications*` | `notification_preferences`、`notification_read_states`、`notification_user_locales`、`notification_telegram_bindings`，浏览器本地到期提醒 |
| `/me/display` | `MobileBarOptions` | 角色 user | 无（localStorage） | — |
| `/notices` | `notices/NoticesPage` | 角色 user | `/api/notices` | `notices` |
| `/kb`、`/kb/:id` | `kb/KbPage`、`KbArticlePage` | `KbAccess` 能力门禁 | `/api/kb*` | `kb_categories`、`kb_articles` |
| `/tickets`、`/tickets/:id` | `tickets/TicketsPage`、`TicketDetailPage` | 角色 user | `/api/tickets*` | `tickets`、`ticket_replies` |
| `/apps` | `apps/AppsPage` | `app.download` 能力 + `show_app_downloads` | `/api/apps`、`/api/apps/:id` | `apps`、`app_platforms` |
| `/account` | `accounts/AccountPage` | 角色 admin | `/api/account*` | `users` |
| `/s/:token`、`/invite/:token`、`/setup`、`/login`、`/register` | 公开页 | 无 | `/api/shares/:token/*`、`/api/invites/:token`、`/api/setup|login|register*` | `shares`、`invite_codes`、`users` |

移动端底栏（`user-destinations.ts`）与「我的」目录共用 `resolveUserNavigation`。移动端目录会略过底栏已显示的项。管理员在 `/system/user-settings#user-settings-navigation` 配置的项目经 `GET /api/user/navigation` 下发，60 秒刷新一次。

## 3. 设置入口逐项

| 功能 | 唯一编辑入口 | 读取/展示入口 | 数据 | 动作 |
|---|---|---|---|---|
| 注册模式 | `/system/registration` | 同页 | `system_settings.registration_mode` | `system_registration_update` |
| 邮箱域名白名单 | `/system/registration` | 同页 | `allowed_email_domains` | `email_domains_*` |
| 用户邮件通知总开关与允许项 | `/system/user-settings#user-settings-mine` | `/api/me/mail-preferences` 存取本人偏好，通知中心用户页读取自身偏好接口 | `system_settings`、`user_mail_preferences` | `system_user_settings_update` |
| 邮件服务（SMTP/Resend） | `/system/mail` | 同页 | `system_settings`（`system_mail_*`） | `system_mail_update` |
| 邮件模板 / 群发 / 测试 | `/system/mail` | 同页 | `mail_templates`、`mail_broadcasts`、`mail_test_deliveries` | `mail_templates_*`、`mail_broadcasts_*`、`mail_test_create` |
| 站点品牌 / 维护模式 | `/system/site` | 公开 `GET /api/public/site` | `site_settings`、`site_assets` | `site_settings_*`、`site_maintenance_update` |
| 订阅域名 / 主域 / 访问限制 | `/system/distribution` | `/system/user-settings#user-settings-subscriptions`（只读 + 跳转） | `domain_bindings` | `system_domains_*`、`system_domain_restriction_update` |
| 订阅平台（订阅输出格式） | `/system/distribution` | `/system/user-settings#user-settings-subscriptions`（只读 + 跳转） | `subscription_platform_settings` | `system_subscription_platforms_*` |
| 分享策略 | `/system/distribution` | `/system/user-settings#user-settings-subscriptions`（只读 + 跳转） | `system_settings.share_settings` | `share_settings_*` |
| 用户端页面开关 / 首页 / 个人中心 | `/system/user-settings` | 同页（导航、首页、订阅、节点、个人中心） | `system_settings`（`user_settings.*`） | `system_user_settings_*` |
| 移动端底栏 | `/system/user-settings#user-settings-navigation` | 同页内嵌编辑器 | `user_navigation_settings` | `system_user_navigation_*` |
| 首页快捷入口 | `/system/user-settings#user-settings-home` | 同页内嵌编辑器 | `home_shortcuts_settings` | `system_home_shortcuts_*` |
| 应用下载总开关 | `/catalog/apps`、`/system/user-settings#user-settings-mine`（同一全站设置） | `/apps` 的访问门禁 | `system_settings.show_app_downloads` | `system_app_downloads_*`、`system_user_settings_update` |
| 应用列表（单个 APP 上下架/平台链接） | `/catalog/apps` | `/apps`（用户端） | `apps`、`app_platforms` | `apps_*` |
| 通知（旧发送器） | `/notifications/advanced` → `NotificationSection`（既定保留） | `/system/notifications` 重定向至高级设置，用户端设置只读展示 | `notification_connections`、`notification_targets`、`notification_rules`、`notification_outbox` | `system_notifications_*`、`notification_target_verify_or_test` |
| 通知（通知中心） | `/notifications/{policies,channels,templates,deliveries,advanced}` | 用户 `/me/notifications` 编辑本人偏好及查看收件箱 | `notification_events/policies/channels/templates/deliveries` | `notification_center_*` |
| MCP / Agent 连接与审批 | `/system/agent` | 同页 | `mcp_*` | `agent_*` |
| 到期提醒天数 | `/system/mail`（`system_reminders_*` 区块） | 同页 | `system_settings` | `system_reminders_*` |
| 审计日志 | `/audit-logs` | 同页 | `audit_logs` | `audit_logs_list` |
| 运行状态 | `/system/status` | 同页 | `migration_runs`、`cron_runs`、`cron_task_status` | 无 |

## 4. 客户端下载边界

- 运营管理「客户端下载」`/catalog/apps` 是唯一的客户端下载系统。`AppDownloadsSection` 管理全站下载开关，应用与平台链接由 `/api/admin/apps*` 管理，存放于 `apps` 和 `app_platforms`。用户从个人中心进入 `/apps`，页面读取 `/api/apps*`。
- `/system/user-settings#user-settings-mine` 可编辑同一个全站开关 `show_app_downloads`，也可单独设置个人中心下载入口的可见性。
- 旧 `/system/client-apps` 设置入口与 API 已移除。主线合并提交 `2c5885f` 包含迁移 `0075_consolidate_downloads.sql`，删除迁移 0074 创建的 `client_apps` 表和索引。

## 5. 既定保留（不判定为重复，改动须另经 Roye 确认）

| 项 | 位置 | 保留理由 |
|---|---|---|
| 通知中心旧发送器与旧表 | `worker/notifications/admin-actions.ts`、`worker/notifications/telegram-binding.ts`、表 `notification_connections/targets/rules/outbox`（0045） | 既定生产处置记录显示旧表仍有数据，`system_notifications_*` 与 `notification_target_verify_or_test` 仍需要旧结构，通知中心侧尚无对等替代 |
| 旧面板域名独立入口 | `worker/domains/*`、`/system/distribution` | 移除须 Roye 另定，涉及生产域名与订阅链接 |
| F08 迁移 `0069_sensitive_delivery_plaintext_purge.sql` | `migrations/` | 生产状态为未应用，本盘点本地重放跳过 0069。测试夹具单独按照 0052 先决条件覆盖该迁移 |
| cron 不恢复 | `wrangler.jsonc` 无 `triggers.crons` | Roye 2026-12-10 拍板不补生产触发器 |
| 邮件未配置 | `system_settings` 邮件项 | 生产未配 SMTP/Resend，`mail_test_create` 报「未配置」属预期 |
| 支付手动 | 兑换码 / 套餐发放 | 无在线支付，兑换与发放为人工流程 |

## 6. API 与动作索引

`development/tests/fixtures/admin-action-mapping.json` 逐条记录 225 个管理员 HTTP 入口及 action 或例外原因，`development/tests/fixtures/admin-tools.json` 逐条记录 221 个 action 的权限、风险、输入与输出。MCP 经 `/mcp` 及 `/oauth/*` 使用同一 action 注册表并按 grant 过滤。以下为页面表外的入口与兼容关系。

| 能力 | 路由组 | 表或数据 |
|---|---|---|
| 公开状态、引导和品牌 | `/api/health`、`/api/readiness`、`/api/bootstrap`、`/api/system/instance`、`/api/public/site*`、`/robots.txt` | `system_settings`、`users`、`site_settings`、`site_assets` |
| 注册、邀请、找回密码、账户资料/凭据 | `/api/setup`、`/api/login`、`/api/register*`、`/api/invites/:token`、`/api/password/*`、`/api/account*` | `users`、`invite_codes`、`allowed_email_domains`、`revoked_sessions`，部分验证码和旧数据由 KV 提供 |
| 旧模板与绑定管理 | `/api/admin/plan-templates*`、`/api/admin/users/:id/template-bindings*`，无管理页面 | `plan_definitions`（`source_type=template`）、`plan_node_members`、`user_plans`，具体读写见 `worker/delivery/entitlement-templates.ts` 和 `worker/plans/admin-remainder.ts` |
| 用户套餐与兑换 | `/api/me/plans*`、`/api/me/shared-plans*`、`/api/me/redeem` | `user_plans`、`redeem_codes`、`p5_subscription_memberships`，旧兑换路径调用同一个 handler |
| 用户分享与公开订阅 | `/api/shares*`、`/s/:token/:client?`、`/sub/:token/:client?` | `shares`、`user_subscription_shares`、`subscription_tokens`，前端公开页使用分享元数据接口 |
| 任务、队列与内部运维 | `/api/admin/compile-jobs*`、`/api/admin/catalog/refresh-jobs*`、`/api/admin/operations/status` | `compile_jobs`、`catalog_refresh_jobs`、`cron_task_status`，队列入口 `worker/index.ts` |
| 删除 MoneyBack 运维（一次性） | `POST /api/ops/delete-moneyback-20261226` | `OPS_ONE_TIME_KEY` 鉴权的一次性端点，调用 `deleteApp` 删除 MoneyBack（app_2/plt_1）且成功后防重放，用完即回滚 |
| Telegram 与域名验证 | `/api/telegram/webhook`、`/.well-known/subpanel-verify` | `notification_telegram_webhook_updates`、`domain_verification_challenges` |
| 旧浏览器书签 | `/delivery/templates`、`/system/templates` → `/plans`，`/me/subscription(s)` → `/subscriptions`，`/me/redemption` → `/me/plans`，`/notifications` → `/notifications/policies` | 重定向 |
| 路由控制 | `/`、`*`、`/__examples/patterns/:pattern` | 按会话/初始化状态跳转，示例仅开发模式可访问 |

本轮收敛到 `/api/admin/plan-definitions*` 与 `/api/admin/invitations*`，移除孤儿模板管理界面。管理员用户操作日志继续读取用户订阅摘要中的 `logs`，发放页继续使用套餐实例接口。

## 7. 节点模型重构阶段 A/B/C（套餐直含节点，分组已删除）

- 数据：`plan_node_members`（套餐—节点成员，included/excluded，逐节点排除阻止自动纳入）、`plan_source_rules`（按来源自动纳入，可限定地区标注）、`nodes.region_label/region_label_manual/original_name`、`sources.inbound_filter/inbound_rename/last_filtered_count/last_filtered_names`、`plan_definitions.outbound_rename`（迁移 0076/0077）
- 管线：来源同步入站先过滤信息节点（默认关键词，计数与名称记录在来源上）再入站重命名（原始名保留）并填充地区标注；目录持久化同批物化来源自动纳入并清理孤儿成员
- 订阅生成：成员模式是唯一路径，权益只读 included 成员与快照/直选 `nodeIds`，并应用出站重命名（不改库名）；阶段 C 已删除分组页面、分组 API/动作、旧预览与回填动作，不再有分组回退
- 入口：`GET/PUT /api/admin/plan-definitions/:id/nodes`、`GET …/node-candidates`、`GET …/preview`（已保存套餐节点预览）、`PUT …/source-rules`、`PUT …/outbound-rename`、`PUT /api/admin/catalog/sources/:sourceId/inbound`、`PUT /api/admin/catalog/nodes/:nodeId/region`
- 迁移 0078：把 `delivery_group_order` 与快照配置 `groupIds` 的静态成员冻结为直选节点后，删除 `groups`、`group_sources`、`group_nodes`、`group_node_order`、`plan_node_groups`、`delivery_group_order` 及历史 `subscription_groups`、`plan_groups`，并删除 `compile_jobs.group_id` 与 `next_group_id` 设置
