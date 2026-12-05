# 管理员写操作对照

共 117 项非只读操作。网页入口来自映射 fixture。标为待核实的测试链接是检索线索，须人工确认是否覆盖双入口、网页原契约及单条来源审计。

| 写操作 | 网页入口 | MCP 工具 | 对照测试 | 结果 |
| --- | --- | --- | --- | --- |
| 设置活动记录配置 | `PUT /api/admin/activity-settings` | `activity_settings_update` | [parity-batch1-stage3.test.ts](../worker/parity-batch1-stage3.test.ts) | 通过。网页 200、MCP 结果及两入口各一条审计 |
| 确认 Agent 审批 | `POST /api/admin/system/agent/approvals/:id` | `agent_approval_decide` | [mcp-admin-stage3.test.ts](../worker/mcp-admin-stage3.test.ts) | 待逐项核实网页响应、MCP 结果和审计。 |
| 管理 Agent 连接 | `PATCH /api/admin/system/agent/:id` | `agent_connection_update` | [mcp-admin-stage3.test.ts](../worker/mcp-admin-stage3.test.ts) | 待逐项核实网页响应、MCP 结果和审计。 |
| 设置 Agent 接入开关 | `PUT /api/admin/system/agent` | `agent_service_update` | [mcp-admin-stage3.test.ts](../worker/mcp-admin-stage3.test.ts) | 待逐项核实网页响应、MCP 结果和审计。 |
| 创建应用草稿 | `POST /api/admin/apps` | `apps_create` | [tickets-notices.test.ts](../worker/tickets-notices.test.ts) | 待逐项核实网页响应、MCP 结果和审计。 |
| 删除应用草稿 | `DELETE /api/admin/apps/:id` | `apps_delete` | [tickets-notices.test.ts](../worker/tickets-notices.test.ts) | 通过。网页 204 或 200、MCP 结果和每入口一条变更审计 |
| 发布或撤回应用 | `POST /api/admin/apps/:id/enabled` | `apps_enabled` | [tickets-notices.test.ts](../worker/tickets-notices.test.ts) | 待逐项核实网页响应、MCP 结果和审计。 |
| 更新应用草稿 | `PUT /api/admin/apps/:id` | `apps_update` | 待补 | 待逐项核实网页响应、MCP 结果和审计。 |
| 新建节点组 | `POST /api/admin/catalog/groups` | `catalog_groups_create` | [parity-batch1-stage3.test.ts](../worker/parity-batch1-stage3.test.ts) | 通过。网页 201、MCP 结果及两入口各一条审计 |
| 删除节点组 | `DELETE /api/admin/catalog/groups/:groupId` | `catalog_groups_delete` | [parity-batch1-stage3.test.ts](../worker/parity-batch1-stage3.test.ts) | 通过。网页 204、MCP 结果及两入口各一条审计 |
| 更新节点组 | `PUT /api/admin/catalog/groups/:groupId` | `catalog_groups_update` | [parity-batch1-stage3.test.ts](../worker/parity-batch1-stage3.test.ts) | 通过。网页 200、MCP 结果及两入口各一条审计 |
| 新建节点 | `POST /api/admin/catalog/nodes` | `catalog_nodes_create` | 通过 | 通过。parity-batch2：网页 201、MCP 同结果、审计各 1 条（web/mcp）；凭证经 stageMaterial 暂存。 |
| 更新节点 | `PATCH /api/admin/catalog/nodes/:nodeId` | `catalog_nodes_update` | 通过 | 通过。parity-batch2：网页 200 重命名、MCP 同结果、审计各 1 条（web/mcp）。 |
| 创建目录拉取任务 | `POST /api/admin/catalog/refresh-jobs` | `catalog_refresh_jobs_create` | 部分通过 | 部分通过。既有用例验证网页有队列时 202 且一条 web 审计，无队列时网页 503、MCP 同为 REFRESH_QUEUE_UNAVAILABLE。已加模拟队列验证 MCP 创建、重放及来源审计，运行被回环监听权限阻断。日志 `/tmp/r2-resume-parity.log`。 |
| 取消来源同步 | `POST /api/admin/catalog/sources/:sourceId/cancel-sync` | `catalog_sources_cancel_sync_create` | 通过 | 通过。parity-batch2：无预览/租约时双入口均 `{cancelled:false}`，审计各 1 条（web/mcp）。 |
| 提交来源同步 | `POST /api/admin/catalog/sources/:sourceId/confirm-sync` | `catalog_sources_confirm_sync_create` | [subpanel-mcp.spec.ts](../browser/subpanel-mcp.spec.ts) | 通过。浏览器 2 项，网页与 SDK 对照 |
| 新建节点来源 | `POST /api/admin/catalog/sources` | `catalog_sources_create` | [catalog-admin-stage3.test.ts](../worker/catalog-admin-stage3.test.ts) | 通过。网页响应与 MCP 幂等重试 |
| 删除节点来源 | `DELETE /api/admin/catalog/sources/:sourceId` | `catalog_sources_delete` | [catalog-admin-stage3.test.ts](../worker/catalog-admin-stage3.test.ts) | 通过。网页 204、MCP 审批和两入口来源审计 |
| 预览来源同步差异 | `POST /api/admin/catalog/sources/:sourceId/preview-diff` | `catalog_sources_preview_diff_create` | 通过（错误对照） | 通过（错误对照）。parity-batch2：手动来源双入口同错 CATALOG_SOURCE_TYPE_INVALID（网页 409、MCP 同码），无审计。MCP 此前把该码压成 INTERNAL_ERROR，transport.ts publicCodes 已补齐目录域错误码。 |
| 刷新或重试节点来源 | `POST /api/admin/catalog/sources/:sourceId/refresh` | `catalog_sources_refresh_create` | 通过（错误对照） | 通过（错误对照）。parity-batch2：手动来源双入口同错 CATALOG_SOURCE_TYPE_INVALID（网页 409、MCP 同码），无审计；与 preview-diff 同一批次验证。 |
| 更新节点来源 | `PUT /api/admin/catalog/sources/:sourceId` | `catalog_sources_update` | [parity-batch1-stage3.test.ts](../worker/parity-batch1-stage3.test.ts) | 通过。网页 200、MCP 结果及两入口各一条审计 |
| 提交批量订阅变更 | `POST /api/admin/compile-jobs/batch` | `compile_jobs_batch_create` | [subpanel-mcp.spec.ts](../browser/subpanel-mcp.spec.ts) | 通过。浏览器 2 项，网页与 SDK 对照 |
| 取消编译任务剩余项 | `POST /api/admin/compile-jobs/:id/cancel` | `compile_jobs_cancel` | `parity-batch1-stage3.test.ts` | 通过。网页 200、MCP 同结构 `{job}`，状态为 `cancelled`，保留已执行结果和待处理明细。每入口一条变更审计，重放零新增。 |
| 推进编译任务 | `POST /api/admin/compile-jobs/:id/run` | `compile_jobs_run` | `parity-batch1-stage3.test.ts`、`subpanel-mcp.spec.ts` | 通过。网页 200、MCP 同结构 `{job}`。真实非空任务各完成一个条目，逐项结果为 `applied`，各一条推进审计。空页完成后重放，网页 409 与 MCP 同为 `COMPILE_JOB_UNAVAILABLE`，零新增。 |
| 添加注册邮箱域名 | `POST /api/admin/email-domains` | `email_domains_create` | [d1-registration.test.ts](../worker/d1-registration.test.ts) | 通过。网页状态、MCP 结果及来源审计 |
| 删除注册邮箱域名 | `DELETE /api/admin/email-domains/:domain` | `email_domains_delete` | [d1-registration.test.ts](../worker/d1-registration.test.ts) | 通过。网页状态、MCP 结果及来源审计 |
| 发放邀请码 | `POST /api/admin/invitations` | `invitations_create` | [d1-registration.test.ts](../worker/d1-registration.test.ts) | 通过。双入口发放、单条审计及一次性交付 |
| 停用邀请码 | `DELETE /api/admin/invitations/:id` | `invitations_delete` | [d1-registration.test.ts](../worker/d1-registration.test.ts) | 通过。网页状态、MCP 结果及来源审计 |
| 永久删除邀请码 | `POST /api/admin/invitations/:id/delete` | `invitations_delete_permanent` | [d1-registration.test.ts](../worker/d1-registration.test.ts) | 通过。网页状态、MCP 结果及来源审计 |
| 发放一天期邀请 | `POST /api/admin/invites` | `invites_create` | [d1-registration.test.ts](../worker/d1-registration.test.ts) | 通过。双入口发放、单条审计及一次性交付 |
| 停用邀请 | `DELETE /api/admin/invites/:id` | `invites_delete` | [d1-registration.test.ts](../worker/d1-registration.test.ts) | 通过。网页状态、MCP 结果及来源审计 |
| 发送到期提醒 | `POST /api/admin/jobs/expiry-reminders` | `jobs_expiry_reminders_create` | [remaining-admin-stage3.test.ts](../worker/remaining-admin-stage3.test.ts) | 通过。网页结果、MCP 结果及两入口各一条审计 |
| 创建知识库草稿 | `POST /api/admin/kb/articles` | `kb_articles_create` | [tickets-notices.test.ts](../worker/tickets-notices.test.ts) | 待逐项核实网页响应、MCP 结果和审计。 |
| 删除知识库草稿 | `DELETE /api/admin/kb/articles/:id` | `kb_articles_delete` | [tickets-notices.test.ts](../worker/tickets-notices.test.ts) | 通过。网页 204 或 200、MCP 结果和每入口一条变更审计 |
| 编辑或发布知识库文章 | `PUT /api/admin/kb/articles/:id` | `kb_articles_update` | [tickets-notices.test.ts](../worker/tickets-notices.test.ts) | 待逐项核实网页响应、MCP 结果和审计。 |
| 创建知识库分类 | `POST /api/admin/kb/categories` | `kb_categories_create` | [tickets-notices.test.ts](../worker/tickets-notices.test.ts) | 待逐项核实网页响应、MCP 结果和审计。 |
| 删除空知识库分类 | `DELETE /api/admin/kb/categories/:id` | `kb_categories_delete` | [tickets-notices.test.ts](../worker/tickets-notices.test.ts) | 通过。网页 204 或 200、MCP 结果和每入口一条变更审计 |
| 修改知识库分类 | `PUT /api/admin/kb/categories/:id` | `kb_categories_update` | [tickets-notices.test.ts](../worker/tickets-notices.test.ts) | 通过。网页 204 或 200、MCP 结果和每入口一条变更审计 |
| 审批、发起或取消邮件群发 | `POST /api/admin/mail-broadcasts` | `mail_broadcasts_create` | [tickets-notices.test.ts](../worker/tickets-notices.test.ts) | 待逐项核实网页响应、MCP 结果和审计。 |
| 恢复默认邮件模板 | `DELETE /api/admin/mail-templates/:key` | `mail_templates_delete` | [tickets-notices.test.ts](../worker/tickets-notices.test.ts) | 通过。网页与 MCP 响应及来源审计 |
| 保存邮件模板 | `PUT /api/admin/mail-templates/:key` | `mail_templates_update` | [tickets-notices.test.ts](../worker/tickets-notices.test.ts) | 通过。网页与 MCP 响应及来源审计 |
| 发送测试邮件 | `POST /api/admin/mail/test` | `mail_test_create` | 待补 | 待逐项核实网页响应、MCP 结果和审计。 |
| 新建公告草稿 | `POST /api/admin/notices` | `notices_create` | [tickets-notices.test.ts](../worker/tickets-notices.test.ts) | 待逐项核实网页响应、MCP 结果和审计。 |
| 删除公告草稿 | `DELETE /api/admin/notices/:id` | `notices_delete` | [tickets-notices.test.ts](../worker/tickets-notices.test.ts) | 通过。网页 204 或 200、MCP 结果和每入口一条变更审计 |
| 编辑或发布公告 | `PUT /api/admin/notices/:id` | `notices_update` | [tickets-notices.test.ts](../worker/tickets-notices.test.ts) | 待逐项核实网页响应、MCP 结果和审计。 |
| 验证或测试通知目标 | `POST /api/admin/system/notifications/targets/:id/:action{verify|test}` | `notification_target_verify_or_test` | `notifications.test.ts` | 通过。网页验证和测试均 200 `{ok:true}`。MCP 验证同结果，测试另返回投递 ID、`sent` 和 `telegram`。两个分支分别为每入口一条审计。 |
| 取消批量套餐分配 | `POST /api/admin/plan-assignments/:id/cancel` | `plan_assignments_cancel` | 待补 | 待逐项核实网页响应、MCP 结果和审计。 |
| 提交批量套餐分配 | `POST /api/admin/plan-assignments` | `plan_assignments_create` | 待补 | 待逐项核实网页响应、MCP 结果和审计。 |
| 归档套餐定义 | `DELETE /api/admin/plan-definitions/:id`<br>`DELETE /api/admin/plans/:id` | `plan_definitions_archive` | `plan-admin-stage3.test.ts` | 通过。两个网页别名均 204 空响应，MCP 返回 `{planId,status:'archived'}`。归档入库，各一条审计。 |
| 创建套餐定义 | `POST /api/admin/plan-definitions`<br>`POST /api/admin/plans` | `plan_definitions_create` | [plan-admin-stage3.test.ts](../worker/plan-admin-stage3.test.ts) | 通过。网页与 MCP 响应、重试或脱敏已对照 |
| 永久删除套餐定义 | `DELETE /api/admin/plan-definitions/:id/permanent` | `plan_definitions_delete_permanent` | [subpanel-mcp.spec.ts](../browser/subpanel-mcp.spec.ts) | 通过。浏览器 2 项，网页与 SDK 对照 |
| 复制套餐定义 | `POST /api/admin/plan-definitions/:id/duplicate`<br>`POST /api/admin/plans/:id/duplicate` | `plan_definitions_duplicate` | `plan-admin-stage3.test.ts` | 通过。两个网页别名均 201，MCP 返回同结构 `{plan}`。复制描述和名称，新 ID、版本 1，各一条审计。 |
| 编辑套餐定义 | `PATCH /api/admin/plan-definitions/:id`<br>`PATCH /api/admin/plans/:id` | `plan_definitions_update` | `plan-admin-stage3.test.ts` | 通过。两个网页别名均 200，MCP 返回同结构 `{plan}`。描述变更且版本递增，各一条审计。 |
| 复制权益模板 | `POST /api/admin/plan-templates/:id/copy` | `plan_templates_copy` | `plan-admin-stage3.test.ts` | 通过。网页 201，MCP 返回同结构 `{template}`。副本停用、配置一致，新 ID，各一条审计。 |
| 创建权益模板 | `POST /api/admin/plan-templates` | `plan_templates_create` | `plan-admin-stage3.test.ts` | 通过。网页 201，MCP 返回同结构 `{template}`。启用且版本 1，各一条审计。 |
| 归档权益模板 | `DELETE /api/admin/plan-templates/:id` | `plan_templates_delete` | `plan-admin-stage3.test.ts` | 通过。网页 200，MCP 返回同结构 `{template}`。状态 `archived`、修订递增，各一条审计。 |
| 更新权益模板 | `PATCH /api/admin/plan-templates/:id` | `plan_templates_update` | `plan-admin-stage3.test.ts` | 通过。网页 200，MCP 返回同结构 `{template}`。描述变更、修订递增，各一条审计。 |
| 停用兑换码批次 | `POST /api/admin/redeem-code-batches/:id/disable` | `redeem_code_batches_disable` | 待补 | 待逐项核实网页响应、MCP 结果和审计。 |
| 生成兑换码 | `POST /api/admin/redeem-codes` | `redeem_codes_create` | [plan-admin-stage3.test.ts](../worker/plan-admin-stage3.test.ts) | 通过。网页与 MCP 响应、重试或脱敏已对照 |
| 停用或删除兑换码 | `DELETE /api/admin/redeem-codes/:id` | `redeem_codes_delete` | 待补 | 待逐项核实网页响应、MCP 结果和审计。 |
| 更新兑换码 | `PATCH /api/admin/redeem-codes/:id` | `redeem_codes_update` | 待补 | 待逐项核实网页响应、MCP 结果和审计。 |
| 保存分享设置 | `PUT /api/admin/share-settings` | `share_settings_update` | [remaining-admin-stage3.test.ts](../worker/remaining-admin-stage3.test.ts) | 通过。网页 200、MCP 结果及两入口各一条审计 |
| 创建分享 | `POST /api/admin/shares` | `shares_create` | [remaining-admin-stage3.test.ts](../worker/remaining-admin-stage3.test.ts) | 通过。网页 201 或 200、MCP 投影与重放、每次变更仅一条审计 |
| 停用分享 | `POST /api/admin/shares/:id/disable` | `shares_disable` | [remaining-admin-stage3.test.ts](../worker/remaining-admin-stage3.test.ts) | 通过。网页 201 或 200、MCP 投影与重放、每次变更仅一条审计 |
| 撤销分享 | `POST /api/admin/shares/:id/revoke` | `shares_revoke` | [remaining-admin-stage3.test.ts](../worker/remaining-admin-stage3.test.ts) | 通过。网页 201 或 200、MCP 投影与重放、每次变更仅一条审计 |
| 更新站点设置 | `PATCH /api/admin/site/settings` | `site_settings_update` | [site-settings.test.ts](../worker/site-settings.test.ts) | 部分通过。MCP 写入、挑战或审批及来源审计，网页对照待逐项汇总 |
| 设置应用下载入口 | `PUT /api/admin/system/app-downloads` | `system_app_downloads_update` | [d1-registration.test.ts](../worker/d1-registration.test.ts) | 通过。网页状态、MCP 结果及来源审计 |
| 设置访问域名限制 | `PUT /api/admin/system/domain-restriction` | `system_domain_restriction_update` | [d1-registration.test.ts](../worker/d1-registration.test.ts) | 通过。网页状态、MCP 结果及来源审计 |
| 签发域名验证挑战 | `POST /api/admin/system/domains/:kind/:id/challenge` | `system_domains_challenge_create` | [site-settings.test.ts](../worker/site-settings.test.ts) | 部分通过。MCP 写入、挑战或审批及来源审计，网页对照待逐项汇总 |
| 添加域名 | `POST /api/admin/system/domains/:kind` | `system_domains_create` | [site-settings.test.ts](../worker/site-settings.test.ts) | 部分通过。MCP 写入、挑战或审批及来源审计，网页对照待逐项汇总 |
| 删除域名绑定 | `DELETE /api/admin/system/domains/:kind/:id` | `system_domains_delete` | [site-settings.test.ts](../worker/site-settings.test.ts) | 部分通过。MCP 写入、挑战或审批及来源审计，网页对照待逐项汇总 |
| 切换主域名 | `POST /api/admin/system/domains/:kind/:id/primary` | `system_domains_primary_create` | [site-settings.test.ts](../worker/site-settings.test.ts) | 部分通过。MCP 写入、挑战或审批及来源审计，网页对照待逐项汇总 |
| 修改域名绑定 | `PATCH /api/admin/system/domains/:kind/:id` | `system_domains_update` | [site-settings.test.ts](../worker/site-settings.test.ts) | 部分通过。MCP 写入、挑战或审批及来源审计，网页对照待逐项汇总 |
| 验证域名所有权 | `POST /api/admin/system/domains/:kind/:id/verify` | `system_domains_verify_create` | [site-settings.test.ts](../worker/site-settings.test.ts) | 部分通过。MCP 写入、挑战或审批及来源审计，网页对照待逐项汇总 |
| 更新首页快捷入口 | `PUT /api/admin/system/home-shortcuts` | `system_home_shortcuts_update` | [d1-registration.test.ts](../worker/d1-registration.test.ts) | 部分通过。网页 200 与 MCP 版本或输出已对照。新增每入口一条来源审计断言，运行被回环监听权限阻断。日志 `/tmp/r2-resume-parity.log`。 |
| 更新邮件渠道 | `PUT /api/admin/system/mail` | `system_mail_update` | [tickets-notices.test.ts](../worker/tickets-notices.test.ts) | 通过。网页与 MCP 响应及来源审计 |
| 创建通知连接 | `POST /api/admin/system/notifications/connections` | `system_notifications_connections_create` | `notifications.test.ts` | 通过。网页 201、MCP 返回 `{id}`。各一条审计。 |
| 更新通知连接 | `PUT /api/admin/system/notifications/connections/:id` | `system_notifications_connections_update` | `notifications.test.ts` | 通过。网页 200、MCP 均返回 `{ok:true}`。各一条审计。 |
| 验证通知连接 | `POST /api/admin/system/notifications/connections/:id/verify` | `system_notifications_connections_verify_create` | `notifications.test.ts` | 通过。模拟 Telegram Bot 校验成功，网页 200、MCP 均返回 `{ok:true}`。各一条审计。 |
| 设置通知总开关 | `PUT /api/admin/system/notifications/switch` | `system_notifications_switch_update` | `notifications.test.ts` | 通过。网页 200、MCP 均返回 `{enabled:false}`。各一条审计。 |
| 创建通知目标 | `POST /api/admin/system/notifications/targets` | `system_notifications_targets_create` | `notifications.test.ts` | 通过。网页 201、MCP 返回 `{id}`。各一条审计。 |
| 设置通知规则 | `PUT /api/admin/system/notifications/targets/:id/rules/:event` | `system_notifications_targets_rules_update` | `notifications.test.ts` | 通过。保存 `plan.created` 规则，网页 200、MCP 均返回 `{ok:true}`。各一条审计。 |
| 更新通知目标 | `PUT /api/admin/system/notifications/targets/:id` | `system_notifications_targets_update` | `notifications.test.ts` | 通过。启用目标，网页 200、MCP 均返回 `{ok:true}`。各一条审计。 |
| 设置注册模式 | `PUT /api/admin/system/registration` | `system_registration_update` | [d1-registration.test.ts](../worker/d1-registration.test.ts) | 通过。网页状态、MCP 结果及来源审计 |
| 设置到期提醒策略 | `PUT /api/admin/system/reminders` | `system_reminders_update` | [parity-batch1-stage3.test.ts](../worker/parity-batch1-stage3.test.ts) | 通过。网页 200、MCP 结果及两入口各一条审计 |
| 更新订阅平台 | `PUT /api/admin/system/subscription-platforms` | `system_subscription_platforms_update` | [d1-registration.test.ts](../worker/d1-registration.test.ts) | 部分通过。网页 200 与 MCP 版本或输出已对照。新增每入口一条来源审计断言，运行被回环监听权限阻断。日志 `/tmp/r2-resume-parity.log`。 |
| 更新用户导航 | `PUT /api/admin/system/user-navigation` | `system_user_navigation_update` | [d1-registration.test.ts](../worker/d1-registration.test.ts) | 部分通过。网页 200 与 MCP 版本或输出已对照。新增每入口一条来源审计断言，运行被回环监听权限阻断。日志 `/tmp/r2-resume-parity.log`。 |
| 更新用户端设置 | `PUT /api/admin/system/user-settings` | `system_user_settings_update` | [mcp-admin-stage3.test.ts](../worker/mcp-admin-stage3.test.ts) | 通过。网页与 MCP 各一条来源审计 |
| 关闭工单 | `POST /api/admin/tickets/:id/close` | `tickets_close` | [remaining-admin-stage3.test.ts](../worker/remaining-admin-stage3.test.ts) | 通过。网页 200、MCP 结果及两入口各一条审计 |
| 重新打开工单 | `POST /api/admin/tickets/:id/reopen` | `tickets_reopen` | [remaining-admin-stage3.test.ts](../worker/remaining-admin-stage3.test.ts) | 通过。网页 200、MCP 结果及两入口各一条审计 |
| 回复工单 | `POST /api/admin/tickets/:id/replies` | `tickets_replies` | [remaining-admin-stage3.test.ts](../worker/remaining-admin-stage3.test.ts) | 通过。网页 200、MCP 结果及两入口各一条审计 |
| 撤销流量加额 | `POST /api/admin/traffic-grants/:id/revoke` | `traffic_grants_revoke` | 待补 | 待逐项核实网页响应、MCP 结果和审计。 |
| 为用户分配套餐 | `POST /api/admin/users/:id/plans` | `user_plan_assign` | [subpanel-mcp.spec.ts](../browser/subpanel-mcp.spec.ts) | 通过。浏览器 2 项，网页与 SDK 对照 |
| 暂停套餐实例 | `POST /api/admin/user-plans/:id/pause` | `user_plan_pause` | [plan-admin-stage3.test.ts](../worker/plan-admin-stage3.test.ts) | 通过。网页 200、MCP 均返回状态为 paused 的 {instance}。两入口各一条来源审计。日志 `/tmp/r2-resume-user-plans.log`。 |
| 续期套餐实例 | `POST /api/admin/user-plans/:id/renew` | `user_plan_renew` | [plan-admin-stage3.test.ts](../worker/plan-admin-stage3.test.ts) | 通过。网页 200、MCP 均返回 {instance}，到期时间增加 30 秒且版本递增。两入口各一条来源审计。日志 `/tmp/r2-resume-user-plans.log`。 |
| 恢复套餐实例 | `POST /api/admin/user-plans/:id/resume` | `user_plan_resume` | [plan-admin-stage3.test.ts](../worker/plan-admin-stage3.test.ts) | 通过。网页 200、MCP 均返回状态为 active 的 {instance}。两入口各一条来源审计。日志 `/tmp/r2-resume-user-plans.log`。 |
| 撤销单笔套餐实例 | `DELETE /api/admin/user-plans/:id` | `user_plan_revoke` | [plan-admin-stage3.test.ts](../worker/plan-admin-stage3.test.ts) | 通过。网页 204 空响应、MCP 返回 {id,status:revoked}，重放零新增审计。两入口各一条来源审计。日志 `/tmp/r2-resume-user-plans.log`。 |
| 编辑套餐实例 | `PATCH /api/admin/user-plans/:id` | `user_plan_update` | [plan-admin-stage3.test.ts](../worker/plan-admin-stage3.test.ts) | 通过。网页 200、MCP 均返回更新后的 {instance}，备注与版本一致。两入口各一条来源审计。日志 `/tmp/r2-resume-user-plans.log`。 |
| 批量撤销套餐实例 | `POST /api/admin/user-plans/batch-revoke` | `user_plans_batch_revoke` | [plan-admin-stage3.test.ts](../worker/plan-admin-stage3.test.ts) | 部分通过。网页 202、MCP 经审批排队；网页审计待精确核实 |
| 取消批量撤销任务 | `POST /api/admin/user-plans/batch-revoke/:taskId/cancel` | `user_plans_batch_revoke_cancel` | [plan-admin-stage3.test.ts](../worker/plan-admin-stage3.test.ts) | 待逐项核实网页响应、MCP 结果和审计。 |
| 移除套餐成员 | `DELETE /api/admin/user-plans/:instanceId/members/:membershipId` | `user_plans_members_delete` | 待补 | 待逐项核实网页响应、MCP 结果和审计。 |
| 重置套餐订阅凭据 | `POST /api/admin/user-plans/:id/reset-token` | `user_plans_reset_token` | [plan-admin-stage3.test.ts](../worker/plan-admin-stage3.test.ts) | 通过。网页与 MCP 响应、重试或脱敏已对照 |
| 复制套餐订阅链接 | `POST /api/admin/user-plans/:id/subscription-link` | `user_plans_subscription_link` | 待补 | 待逐项核实网页响应、MCP 结果和审计。 |
| 永久删除回收站用户 | `POST /api/admin/users/:id/purge` | `user_purge` | [subpanel-mcp.spec.ts](../browser/subpanel-mcp.spec.ts)、[mcp-stage2.test.ts](../worker/mcp-stage2.test.ts) | 待逐项核实网页响应、MCP 结果和审计。 |
| 将用户移入回收站 | `DELETE /api/admin/users/:id` | `user_recycle` | [mcp-stage2.test.ts](../worker/mcp-stage2.test.ts) | 通过。网页契约、MCP 结果及来源审计 |
| 从回收站恢复用户 | `POST /api/admin/users/:id/restore` | `user_restore` | [mcp-stage2.test.ts](../worker/mcp-stage2.test.ts) | 通过。网页契约、MCP 结果及来源审计 |
| 更新用户账户 | `PATCH /api/admin/users/:id` | `user_update` | [mcp-stage2.test.ts](../worker/mcp-stage2.test.ts) | 通过。网页契约、MCP 结果及来源审计 |
| 复制聚合订阅链接 | `POST /api/admin/users/:id/aggregate-subscription-link` | `users_aggregate_subscription_link` | 待补 | 待逐项核实网页响应、MCP 结果和审计。 |
| 设置用户密码 | `POST /api/admin/users/:id/password` | `users_password` | [password-entry-stage3.test.ts](../worker/password-entry-stage3.test.ts) | 通过。网页响应与短时引用已对照 |
| 更新用户权限 | `PATCH /api/admin/users/:id/permissions` | `users_permissions_update` | [mcp-stage2.test.ts](../worker/mcp-stage2.test.ts) | 通过。网页契约、MCP 结果及来源审计 |
| 重置聚合订阅凭据 | `POST /api/admin/users/:id/reset-aggregate-token` | `users_reset_aggregate_token` | 待补 | 待逐项核实网页响应、MCP 结果和审计。 |
| 重置用户密码 | `POST /api/admin/users/:id/reset-password` | `users_reset_password` | [password-entry-stage3.test.ts](../worker/password-entry-stage3.test.ts) | 通过。网页响应与短时引用已对照 |
| 重置统一订阅凭据 | `POST /api/admin/users/:id/subscription/reset-token` | `users_subscription_reset_token` | 待补 | 待逐项核实网页响应、MCP 结果和审计。 |
| 撤销用户模板授权 | `DELETE /api/admin/users/:id/template-bindings/:templateId` | `users_template_bindings_delete` | 待补 | 待逐项核实网页响应、MCP 结果和审计。 |
| 创建用户专属模板 | `POST /api/admin/users/:id/template-bindings/private-template` | `users_template_bindings_private_template` | 待补 | 待逐项核实网页响应、MCP 结果和审计。 |
| 替换用户模板授权 | `POST /api/admin/users/:id/template-bindings/replace` | `users_template_bindings_replace` | 待补 | 待逐项核实网页响应、MCP 结果和审计。 |
| 更新用户模板授权 | `PUT /api/admin/users/:id/template-bindings/:templateId` | `users_template_bindings_update` | 待补 | 待逐项核实网页响应、MCP 结果和审计。 |
