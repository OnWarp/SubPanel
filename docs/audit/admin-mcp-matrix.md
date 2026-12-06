# Admin Action ↔ MCP Tool ↔ Web 路由矩阵（Phase 1）

实查依据：`worker/admin/actions/registry.ts`（`defineAdminAction` 校验 + `buildAdminActionRegistry` 去重）、`worker/admin/actions/catalog.ts`（16 个模块聚合）、`worker/mcp/transport.ts`（tools 1:1 映射）、`worker/mcp/routes.ts`（MCP 挂载与鉴权）、`worker/admin/actions/web.ts`（`executeWebAction` web 侧执行策略）。

## 1. 总览数字

- Admin Action 注册总数：**204**（`defineAdminAction({` 调用计数 204；registry 构建时抛重）。risk 分布：read 80 / write 108 / high 16。
- MCP Tool 数：**204**，与 Admin Action **1:1**（`tools/list` 按 grant 的 permissions 过滤 action.permission 后分页 50/页，cursor `tools:<id>`；`tools/call` 按 name 直接执行）。
- Web 侧：admin 页面经 HTTP 路由 → `executeWebAction(c, action, input)` 执行同一 action；web 端 `allows` = admin 角色全权限（permission 仅作 MCP 侧过滤与审计分类）。
- 鉴权：web 走 session cookie（`requireAuth` → `requireAdmin`/`adminGuard`，域名管理子路径单独 `adminGuard('FORBIDDEN')`）；MCP 走 Bearer token + `activeAdmin`（grant 未暂停/吊销/过期 + `mcp_enabled` + 管理员 sessionVersion 匹配），另有 `requireGlobalScope` 与速率限制 `limitPlanRequest`。

## 2. 按模块的 Action 清单（id / permission / risk）

### accounts（24）— `worker/accounts/admin-actions.ts` + registration-actions + mail-test-action
user_search, user_detail, users_permissions_list, user_update, user_recycle, user_restore, users_permissions_update, users_password, users_reset_password, user_purge(high), invitations_list, invitations_create, invites_list, invites_create, invitations_delete, invites_delete, invitations_delete_permanent(high), email_domains_list/create/delete, system_registration_list/update, system_domain_restriction_update, mail_test_create
（permission 前缀：users.*, invitations.*, registration.*, email_domains.*, mail.test.send）

### activity（4）— `worker/activity/admin-actions.ts`
activity_settings_list/update, activity_events_list, activity_events_detail（activity.*）

### admin/mail（11）— `worker/admin/admin-actions.ts`
overview_list, stats_list, audit_logs_list, mail_templates_list/update/delete, mail_broadcasts_list, mail_broadcasts_create(high), system_reminders_list/update, jobs_expiry_reminders_create

### apps（5）— `worker/apps/admin-actions.ts`
apps_list/create/update/enabled/delete（content.apps.*）

### catalog（34）— `worker/catalog/admin-actions.ts`
catalog_list, catalog_preview_create, catalog_groups_preview_create, catalog_sources_sync_runs_list, catalog_nodes_details_create, catalog_nodes_test_output_create, catalog_groups_detail/plans_list, catalog_refresh_jobs_{list,detail,items_list,attempts_list,create}, compile_jobs_{list,detail,items_list,batch_capabilities_list,batch_preview_create,run,cancel,batch_create(high),retry}, catalog_sources_{create,update,refresh_create,preview_diff_create,cancel_sync_create,delete(high),confirm_sync_create(high)}, catalog_nodes_create/update, catalog_groups_create/update/delete

### domains（9 + 5）— `worker/domains/admin-actions.ts` + configuration-admin-actions.ts
system_domains_list/create/update(high)/delete(high)/primary_create(high)/challenge_create/verify_create, system_domains_platform_inventory_list, system_domains_check_create, system_domains_removal_ticket_create, system_domains_configuration_update(high), system_domains_retire_create(high), system_subscription_platforms_list/update

### kb（9）— `worker/kb/admin-actions.ts`
kb_categories_{list,create,update,delete}, kb_articles_{list,detail,create,update,delete}（content.kb.*）

### mcp 管理（5）— `worker/mcp/admin-actions.ts`
agent_connections_list, agent_connection_update, agent_service_update(high), agent_approval_detail, agent_approval_decide（mcp.*）

### notifications（9）— `worker/notifications/admin-actions.ts`
system_notifications_list, system_notifications_switch_update, system_notifications_connections_{create,update,verify_create}, system_notifications_targets_{create,update}, system_notifications_targets_rules_update, notification_target_verify_or_test

### plans（57）— `worker/plans/admin-actions.ts` + admin-remainder.ts
plan_definitions_{list,detail,create,update,duplicate,archive,delete_permanent(high),preview,preview_saved,users_list,assignment_versions_list}, plan_assignments_{create,preview_create,detail,cancel}, users_plans_list, subscriptions_list, users_subscription_{summary,preview,fetch_stats}_list, user_plans_{preview_list,members_list,members_delete,batch_revoke(high),batch_revoke_cancel,batch_revoke_detail,reset_token,subscription_link,pause,resume,renew,revoke,update}, user_plan_assign, users_{plans_list,aggregate_subscription_link,reset_aggregate_token,subscription_reset_token,subscription_summary_list,subscription_preview_list,subscription_fetch_stats_list,template_bindings_*}, plan_templates_{list,detail,create,update,delete,copy,versions_list}, redeem_codes_{list,create,update,delete,redemptions_list}, redeem_code_batches_disable, traffic_grants_revoke, plan_definitions_assignment_versions_list

### shares（6）— `worker/shares/admin-actions.ts`
shares_list, shares_create/disable/revoke, share_settings_list/update

### site（4）— `worker/site/admin-actions.ts` + settings-admin-actions.ts
site_settings_list/update(high), site_assets_upload, site_maintenance_update(high)

### system（13）— `worker/system/admin-actions.ts`
system_{app_downloads,user_navigation,home_shortcuts,mail,user_settings}_{list,update}, system_user_settings_{snapshots_list,snapshot_detail,rollback}, system_reminders_list/update

### tickets/notices（9）— `worker/tickets/admin-actions.ts`
tickets_list/detail/replies/close/reopen, notices_list/create/update/delete

## 3. Web 路由 → Action 映射（executeWebAction 调用点）

- `worker/admin/routes.ts`：stats / audit-logs / mail-templates / mail-broadcasts / system/reminders / jobs/expiry-reminders（10 条）
- `worker/mcp/routes.ts` mcpManagementRoutes：`/system/agent*` 5 条
- 其余各模块路由文件（plans 48 条、catalog 20 条、accounts/admin-routes 14 条等）均通过 `executeWebAction` 落到上述 action；`development/tests/worker/admin-route-inventory.test.ts` 用 `fixtures/admin-action-mapping.json` 对 `/api/admin/*` 路由与 action 做双向对账断言，`admin-permission-expansion.test.ts` 断言 action→permission→risk 清单一致。

## 4. 未挂载（死代码）文件

- `worker/templates/routes.ts`：21 条路由，无任何 import（ISSUE-01）
- `worker/delivery/backfill-routes.ts`：4 条路由，无任何 import（ISSUE-02）

## 5. MCP OAuth 流程（worker/mcp/oauth.ts）

`GET /.well-known/oauth-protected-resource/mcp`、`GET /.well-known/oauth-authorization-server` → `GET|POST /oauth/authorize`（PKCE S256，code 120s，grant 30 天，默认 scope `{"users":"all"}`）→ `POST /oauth/token`（authorization_code / refresh_token，token 300s）。已注册 client 仅 `subpanel-sdk-local`（loopback 127.0.0.1）。
