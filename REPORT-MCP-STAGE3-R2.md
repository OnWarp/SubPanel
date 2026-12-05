# SubPanel 管理员 MCP 阶段 3 第 2 轮

## §2 迁移进度

1. 注册与邀请。12 个清单操作已接入共享执行器，网页邀请发放保留明文创建响应，MCP 仅返回邀请码元数据和面板领取地址。发放幂等记录、加密交付和审计与邀请码同批提交。登记清单已更新为 168 个操作，206 条端点仍有映射，剩余 26 个未注册项。
2. 域名。已迁移 `system_domains_list` 与 `site_settings_list`，保留用途过滤和 ETag。域名六个写入操作与站点设置更新已登记，域名与相关回归 49 项通过。旧域名更新、删除、设主域、网页发放挑战及验证写入的审计已纳入业务批次。域名验证复用公开探针和签名校验。挑战使用独立签名上下文，幂等记录仅保留挑战 ID 和到期时间，挑战表仅保存 nonce 摘要。主域变更、首次启用导致自动主域及非主域永久删除接入面板审批。
3. 内容与导航。26 项已登记，包含公告、知识库、应用目录及上一轮的下载入口可见性、订阅平台、导航与快捷入口。MCP 创建草稿后单独提交发布，发布可先预览有权访问人数及版本。应用下载按钮与 MCP 目录使用由平台 ID 解析的权限入口。旧网页 API 仍返回原有字段。应用目录委托写入要求已切换 D1，旧 KV 网页写入与审计分两次提交。
4. 邮件与通知。21 项均已登记。渠道写入接受邮件专用 Worker Secret 引用，现有部署密钥保持优先。通知连接、目标、验证、启停和规则共用原服务并记录审计。测试投递先登记后发送，Resend 接收幂等键，其他供应商的未知结果保留待核对。群发审批记录收件范围、模板版本摘要和参数摘要，确认后登记可查询、分页读取逐项状态和取消剩余项目的任务。Web 群发保留同步响应，MCP 群发由定时任务处理。
5. 系统管理及 MCP 管理。8 个冻结操作已登记：`system_user_settings_list`、`system_user_settings_update`、`audit_logs_list`、`agent_connections_list`、`agent_approval_detail`、`agent_connection_update`、`agent_approval_decide`、`agent_service_update`。暂停、撤销和收紧权限仍走现有 `PATCH /api/admin/system/agent/:id`，不另拆操作。扩大已有授权返回 400，原文为「扩大权限时需要重新授权」。不能通过工具签发新授权。MCP 不能重新打开已关闭的接入，也不能自行审批；关闭接入须面板审批。网页开关仍立即生效，响应字段保持原样。
6. 密码操作及面板一次性录入。已完成。Agent 页增加一次性录入区。`POST /api/admin/system/password-materials` 把明文换成 300 秒引用，映射为 `local-ui`，不进入工具。`users_password` 与 `users_reset_password` 只收引用。网页设置密码仍返回用户对象，重置仍返回用户和一次性密码，管理员账号仍是 409 `ADMIN_PASSWORD_SELF_SERVICE`。
7. 工单、分享、日志、活动、统计、任务。已完成。16 个操作已接入共享执行器：`activity_events_list`、`activity_events_detail`、`overview_list`、`stats_list`、`jobs_expiry_reminders_create`、`shares_list`、`shares_create`、`shares_disable`、`shares_revoke`、`share_settings_list`、`share_settings_update`、`tickets_list`、`tickets_detail`、`tickets_replies`、`tickets_close`、`tickets_reopen`。活动详情网页保留原地址，委托结果脱敏。分享创建网页仍返回 201 和一次性 token，工具结果不含 token 和明文密码。工单回复正文不进审计。到期提醒在执行前复核一次授权，审计一条且不含邮件地址。

注册模块的永久删除入口 `POST /api/admin/invitations/:id/delete` 在基线标为停用的别名，实际只永久删除停用且未使用的码。已改为独立高风险操作 `invitations_delete_permanent`，使用现有审批表。审批绑定原连接、管理员、参数摘要和目标版本，消费与删除及审计同批提交。网页仍返回 204。两个兼容入口系列按简报继续保留各自的工具 ID。

## 文件

- `worker/notifications/admin-actions.ts`、`worker/notifications/routes.ts`、`worker/activity/admin-actions.ts` 和邮件管理路由接入通知配置、验证及活动与提醒策略。
- `worker/accounts/mail-secret-ref.ts`、`worker/accounts/email.ts`、`worker/system/mail-settings.ts` 与系统动作支持专用密钥引用和单次投递。
- `worker/notifications/test-delivery.ts`、`worker/admin/mail-jobs.ts`、MCP 审批路由、审批面板、定时入口及迁移 `0056_admin_test_deliveries.sql`、`0057_admin_mail_jobs.sql` 支持可靠测试投递和群发任务。

- `worker/admin/admin-actions.ts`、`worker/admin/mail-schema.ts`、邮件管理路由及 `worker/system/admin-actions.ts` 接入模板、群发状态及邮件设置脱敏读取。

- `worker/tickets/admin-actions.ts`、`worker/kb/admin-actions.ts`、`worker/apps/admin-actions.ts` 与对应路由、服务及存储接入公告、知识库与应用目录。
- `worker/accounts/permissions.ts` 统计发布受众，`src/features/apps/AppsPage.tsx` 使用受控下载地址，`development/tests/worker/tickets-notices.test.ts` 验证发布与下载。

- `worker/domains/domain-service.ts`、`worker/domains/verification.ts`、`worker/domains/admin-actions.ts` 与 `d1-domains.test.ts` 补原子域名审计和回滚测试。
- `worker/system/admin-actions.ts`、`worker/system/home-shortcuts.ts`、`worker/system/user-navigation.ts`、`worker/system/routes.ts`、`worker/domains/service.ts` 与相应域名路由及动作接入导航和平台设置。

- `worker/system/admin-actions.ts`、系统路由及设置仓库接入应用下载入口可见性，`d1-registration.test.ts` 补双入口测试。

- `worker/domains/admin-approval.ts`、域名与站点动作及服务、Agent 审批路由与面板接入域名写入。
- `development/tests/worker/site-settings.test.ts` 覆盖Worker MCP 端点下的域名写入、公开探针及主域审批。

- `worker/domains/admin-actions.ts`、`worker/site/admin-actions.ts`、`worker/admin/actions/catalog.ts` 及相应路由接入域名列表与站点设置读取。

- `worker/accounts/invite-approval.ts`、`worker/mcp/routes.ts` 与审批面板接入邀请码永久删除审批。

- `worker/accounts/registration-actions.ts`、`worker/accounts/admin-actions.ts` 定义并导出注册和邀请操作。
- `worker/accounts/registration-routes.ts`、`worker/accounts/admin-routes.ts`、`worker/system/routes.ts`、`worker/domains/routes.ts` 保留网页路由并接入共享执行器。
- `worker/accounts/invite-codes.ts`、`worker/accounts/registration.ts`、`worker/db/settings-repository.ts`、`worker/domains/domain-service.ts` 支持原子提交业务写入、授权复核和审计。
- `worker/plans/admin-runtime.ts`、`worker/plans/routes.ts`、`src/features/system/AgentAccessSection.tsx` 复用一次性交付入口并显示邀请链接。
- `development/tests/worker/d1-registration.test.ts` 覆盖网页邮箱白名单响应和审计，以及邀请发放重试、摘要入库、脱敏输出和一次性领取。测试库补应用审计表及其前置迁移。
- `development/tests/fixtures/admin-action-mapping.json`、`development/tests/fixtures/admin-tools.json` 记录当前覆盖和 Schema。
- `worker/activity/event-query.ts`、`worker/activity/admin-actions.ts`、`worker/activity/routes.ts` 接入活动记录，网页保留原游标和 400/404 错误码。
- `worker/shares/admin-service.ts`、`worker/shares/admin-actions.ts`、`worker/shares/routes.ts` 接入分享。创建只收密码引用，token 经网页捕获后返回，不进入工具结果。
- `worker/tickets/admin-actions.ts`、`worker/tickets/routes.ts` 接入工单队列、详情、回复、关闭和重新打开。
- `worker/admin/admin-actions.ts`、`worker/admin/routes.ts`、`worker/admin/overview.ts` 接入总览、统计和到期提醒。
- `worker/accounts/password-material.ts`、`src/features/system/PasswordEntrySection.tsx` 增加分享访问密码的一次性录入，最短 8 位，用户密码仍至少 12 位。
- `development/tests/worker/remaining-admin-stage3.test.ts` 锁定上述投影、严格写输入和一条到期提醒审计。
- `development/scripts/check-admin-executor-boundary.mjs`、`development/tests/fixtures/admin-executor-gaps.json` 检查管理入口是否绕开共享执行器。新缺口或未解析路由会使检查失败。
- `development/scripts/check-admin-permission-expansion.mjs`、`development/tests/worker/admin-permission-expansion.test.ts` 对照基线 99 个工具，权限、风险或可写字段扩大时必须在锁定测试里写明权限、风险和重试策略。
- `package.json` 的 `check` 与 `build` 已串上上述两项检查。
- `development/tests/worker/mcp-acceptance-stage3.test.ts` 覆盖安装升级后的面板、关闭接入、撤销连接，以及 SDK 批量撤销预览、审批和执行。

## 操作差异（相对 99 项基线）

新增 `system_notifications_list`、`system_notifications_switch_update`、`system_notifications_connections_create`、`system_notifications_connections_update`、`system_notifications_connections_verify_create`、`system_notifications_targets_create`、`system_notifications_targets_update`、`system_notifications_targets_rules_update`、`notification_target_verify_or_test`、`activity_settings_list`、`activity_settings_update`、`system_reminders_list`、`system_reminders_update`、`system_mail_update`、`mail_test_create`、`mail_broadcasts_create`、`mail_templates_list`、`mail_templates_update`、`mail_templates_delete`、`mail_broadcasts_list`、`system_mail_list`、`notices_list`、`notices_create`、`notices_update`、`notices_delete`、`kb_categories_list`、`kb_categories_create`、`kb_categories_update`、`kb_categories_delete`、`kb_articles_list`、`kb_articles_detail`、`kb_articles_create`、`kb_articles_update`、`kb_articles_delete`、`apps_list`、`apps_create`、`apps_update`、`apps_enabled`、`apps_delete`、`system_user_navigation_list`、`system_user_navigation_update`、`system_home_shortcuts_list`、`system_home_shortcuts_update`、`system_subscription_platforms_list`、`system_subscription_platforms_update`、`system_app_downloads_list`、`system_app_downloads_update`、`system_domains_create`、`system_domains_challenge_create`、`system_domains_verify_create`、`system_domains_update`、`system_domains_primary_create`、`system_domains_delete`、`site_settings_update`、`system_domains_list`、`site_settings_list`、`invitations_delete_permanent`、`email_domains_create`、`email_domains_delete`、`email_domains_list`、`invitations_create`、`invitations_delete`、`invitations_list`、`invites_create`、`invites_delete`、`invites_list`、`system_domain_restriction_update`、`system_registration_list`、`system_registration_update`。

相对 99 项基线变化 0 项，移除 0 项。本轮扩展前轮新增的 `mail_broadcasts_list`，支持按任务分页查询逐项投递状态。

§2.5 与 §2.6 另增 `system_user_settings_list`、`system_user_settings_update`、`audit_logs_list`、`agent_connections_list`、`agent_approval_detail`、`agent_connection_update`、`agent_approval_decide`、`agent_service_update`、`users_password`、`users_reset_password`。

§2.7 另增 `activity_events_list`、`activity_events_detail`、`overview_list`、`stats_list`、`jobs_expiry_reminders_create`、`shares_list`、`shares_create`、`shares_disable`、`shares_revoke`、`share_settings_list`、`share_settings_update`、`tickets_list`、`tickets_detail`、`tickets_replies`、`tickets_close`、`tickets_reopen`。

R2 登记后为 194 个操作，覆盖 R2 的 207 条映射。当前 rebase 工作树另含 6 条 P1/P2 待登记端点，映射文件共 213 条，`existingUnregisteredActions` 为 6 项。

## §5 验收

1. **端点与注册表。** `node development/scripts/check-admin-actions.mjs` 退出码 0，194 个操作。映射 fixture 为 207 条，包含原 206 条端点和密码录入页，`existingUnregisteredActions` 为 0。
2. **共享实现、兼容响应、单条审计。** 导入边界检查退出码 0，0 条未解析，1 条已记录例外。用户永久删除网页入口的即刻清理与 MCP 的审批排队含义不同，保留原契约。收尾的四文件 Vitest 对照退出码 0，30 项通过。邮件回归退出码 0，6 项通过。跨模块写入的逐项验收记录仍待补齐。
3. **幂等与审批。** `mcp-acceptance-stage3.test.ts` 和浏览器 SDK 测试分别覆盖撤销预览、目标版本变更、未经面板确认被拒、自报确认被拒、确认后排队及重复提交被拒。邮件 Vitest 的 6 项中包含群发的审批前拒绝、目标变化、提交重放和取消；真实外部投递不在这次浏览器覆盖内。
4. **CI 对照。** `npm run check`、`npm run check:patterns` 退出码均为 0。注册表检查锁定 194 项，导入边界锁定 1 条例外，权限扩大检查覆盖 95 项。浏览器 2 项通过，覆盖全授权分页、只读委托过滤与直接拒绝、双入口套餐分配和新批量撤销链路。路由 fixture 的负例测试覆盖遗漏映射。
5. **授权目录、重放、脱敏与高风险操作。** 浏览器实测授权后客户端发现 194 个操作，套餐权益有效期一致，并发重试得到同一权益，撤销后缓存工具调用受阻。批量撤销冻结目标版本的 Worker 验收退出码 0，文件共 2 项通过。Resend 引用轮换、邮件错误摘要、成功摘要与查询投影及管理日志脱敏见邮件 6 项回归。六个审批与交付的逐步结果、客户端和回调见收尾记录。新增操作由业务注册表发现，收尾没有改动 MCP 传输适配器。
6. **全量回归。** 安装升级、关闭接入和撤销连接后的面板管理已有验收用例。全量 Vitest 及最终浏览器重跑见收尾记录。逐项写入验收仍未齐全。

## 验证

- 邮件与通知全部登记后 `node development/scripts/check-admin-actions.mjs --write-tools` 退出码 0，168 项，206 条端点映射，26 项待注册。
- 配置操作阶段 `npm test -- development/tests/worker/notifications.test.ts development/tests/worker/activity-events.test.ts development/tests/worker/admin-route-inventory.test.ts` 退出码 0，16 项通过。
- 群发初次回归退出码 1，31 通过、1 失败。未配置密钥引用原返回传输层未映射的错误码，已改用公开校验错误码。

- 内容与导航 `npm test -- development/tests/worker/tickets-notices.test.ts development/tests/worker/kb.test.ts development/tests/worker/d1-apps-refactor.test.ts development/tests/worker/admin-route-inventory.test.ts` 退出码 0，24 项通过。新增测试覆盖草稿、单独发布、受众计算、幂等发放及受控下载。其余写入口沿用已有网页回归，完整逐项双入口对照待继续。
- 邮件五项登记后 `node development/scripts/check-admin-actions.mjs --write-tools` 与 `npm run check` 均退出码 0，152 个操作。`npm run check:patterns` 退出码 0。检查和本次 Vitest 均在 loop1 无 `.dev.vars` 环境执行。
- `npm test -- development/tests/worker/tickets-notices.test.ts development/tests/worker/kb.test.ts development/tests/worker/d1-apps-refactor.test.ts development/tests/worker/d1-system-settings.test.ts development/tests/worker/admin-route-inventory.test.ts` 退出码 0，5 个文件、34 项通过。含邮件模板双入口响应与审计、SMTP 用户名及密码脱敏、群发正文投影和内容回归。

- 内容与导航登记后 `node development/scripts/check-admin-actions.mjs --write-tools` 退出码 0，147 个操作。

- 最终 `npm test -- development/tests/worker/d1-registration.test.ts development/tests/worker/d1-domains.test.ts development/tests/worker/site-settings.test.ts development/tests/worker/user-navigation.test.ts development/tests/worker/home-shortcuts.test.ts development/tests/worker/admin-route-inventory.test.ts` 退出码 0，6 个文件、60 项通过。含五类域名写入审计故障回滚、网页和 MCP 设置响应对照、导航版本冲突及审计来源。

- 原子域名审计首轮 `npm test -- development/tests/worker/d1-domains.test.ts development/tests/worker/site-settings.test.ts` 退出码 0，27 项通过。最终回归新增全部五类旧网页写入的回滚断言。
- 导航与平台初跑退出码 1，58 通过、2 失败。注册测试库缺少订阅渲染平台迁移，旧导航测试的审计断言需纳入新增的来源和请求 ID。两项均已修正。两次中间复跑被随后修订替代，退出码 143，未计入通过数。
- 导航与平台加入后，`node development/scripts/check-admin-actions.mjs --write-tools` 退出码 0，129 项。

- `npm test -- development/tests/worker/site-settings.test.ts development/tests/worker/d1-domains.test.ts development/tests/worker/admin-route-inventory.test.ts development/tests/worker/d1-registration.test.ts` 退出码 0，4 个文件、49 项通过。覆盖公开探针验证、两种主域变更、审批前执行与目标或参数变化被拒、重放被拒、幂等发放及网页状态和响应兼容。
- 下载入口可见性登记后 `node development/scripts/check-admin-actions.mjs --write-tools` 与 `npm run check` 均退出码 0，123 个操作。
- `npm test -- development/tests/worker/d1-registration.test.ts development/tests/worker/d1-system-settings.test.ts development/tests/worker/admin-route-inventory.test.ts` 退出码 0，33 项通过。
- `npm test -- development/tests/worker/d1-apps-refactor.test.ts development/tests/worker/home-shortcuts.test.ts` 退出码 0，13 项通过。

- 本次 `npm run check` 最终退出码 0，TypeScript 0 错误。初次因站点路由抽取后遗漏 Schema 参数报 TS6133、TS2345、TS2698，恢复参数后通过。`npm run check:patterns` 退出码 0。check 与 Vitest 均在 loop1 无 `.dev.vars` 环境运行，未出现 TS5033。
- 两次被后续修订替代的域名测试进程已终止，退出码 143，未计入通过数。

- 域名写入登记后 `node development/scripts/check-admin-actions.mjs --write-tools` 退出码 0，121 个操作。

- 本次续跑 `node development/scripts/check-admin-actions.mjs --write-tools` 退出码 0，112 个操作。永久删除与注册写入对照通过。命令 `npm test -- development/tests/worker/d1-registration.test.ts development/tests/worker/admin-route-inventory.test.ts` 退出码 0，23 项通过。新增审批用例覆盖未确认、伪造确认、参数及目标变化、面板确认与重放。
- 域名两项读取登记后，`node development/scripts/check-admin-actions.mjs --write-tools` 退出码 0，114 个操作。
- 本次 `npm run check:patterns` 退出码 0。
- 域名读取与注册回归 `npm test -- development/tests/worker/d1-registration.test.ts development/tests/worker/admin-route-inventory.test.ts development/tests/worker/d1-domains.test.ts development/tests/worker/site-settings.test.ts` 退出码 0，4 个文件、48 项通过，覆盖域名列表默认与筛选响应、站点设置 ETag、MCP 结果对照。
- 本次 `npm run check` 在 112 项与 114 项登记时均退出码 0。首轮新增永久删除操作有 TS2322，修正状态字面量类型后通过。抽取共用的永久删除条件后，复跑 `npm run check` 退出码 0，`npm test -- development/tests/worker/d1-registration.test.ts` 退出码 0，20 项通过。所有本次 check 与 Vitest 均在 loop1 无 `.dev.vars` 环境执行。

- `node development/scripts/check-admin-actions.mjs --write-tools` 退出码 0，111 个操作。
- `npm run check` 在无 `.dev.vars` 的 loop1 工作树退出码 0，TypeScript 通过，Oxlint 警告见本地输出。首次运行的 TS2322 已修正。
- `npm run check:patterns` 退出码 0。
- 初次 `npm test -- development/tests/worker/d1-registration.test.ts development/tests/worker/d1-system-settings.test.ts development/tests/worker/admin-route-inventory.test.ts development/tests/worker/plan-admin-stage3.test.ts` 退出码 1，27 通过、10 失败。注册测试的部分迁移缺少当前审计表。
- 补加审计迁移后的初次复跑退出码 1，21 通过、20 失败。随后补齐其依赖的 `0008_entitlements.sql`。补齐后复跑退出码 1，53 通过、1 失败。唯一失败为新增用例的 Bearer 夹具格式。修正为 64 位十六进制后，单独复跑新增用例退出码 0，1 通过、19 跳过。
- 发放用例在五文件回归中发现审计查询取到了同一测试文件早先产生的记录，该轮退出码 1，58 通过、1 失败。单码发放审计增加目标 ID 后，测试按两次发放的目标 ID 查询。最终 `npm test -- development/tests/worker/d1-registration.test.ts` 退出码 0，20 通过。
- `npm run check` 已在最终注册代码上复跑，退出码 0。上述检查和 Vitest 都在 loop1 内无 `.dev.vars` 的工作树执行。未出现 TS5033，未在沙箱外另跑。
- 最终受影响回归在 loop1 退出码 0，9 个文件、87 项全部通过。命令为 `npm test -- development/tests/worker/d1-registration.test.ts development/tests/worker/d1-domains.test.ts development/tests/worker/admin-route-inventory.test.ts development/tests/worker/d1-system-settings.test.ts development/tests/worker/plan-admin-stage3.test.ts development/tests/worker/admin-accounts.test.ts development/tests/worker/notifications.test.ts development/tests/worker/activity-events.test.ts development/tests/worker/d1-admin-users.test.ts`。
- `git diff --check` 退出码 0。
- 写到这里时尚未运行 Playwright，也尚未跑本轮的 SDK 批量撤销。后面的验收单测补了本地 Worker 上的 SDK 链路，浏览器点通仍未跑。
- §2.5 完成后 `node development/scripts/check-admin-actions.mjs --write-tools` 退出码 0，176 个操作。扩权断言修正后 `npm test -- development/tests/worker/mcp-admin-stage3.test.ts` 退出码 0，4 项通过。日志 `/tmp/stage3-r2-s25d.log`。
- §2.6 完成后同一扫描命令退出码 0，178 个操作。`npm test -- development/tests/worker/password-entry-stage3.test.ts development/tests/worker/account-security.test.ts development/tests/worker/admin-route-inventory.test.ts development/tests/worker/d1-admin-users.test.ts` 退出码 0，4 个文件、22 项通过。日志 `/tmp/stage3-r2-s26.log`。
- 上述代码之上 `npm run check` 在 loop1 无 `.dev.vars` 工作树退出码 0，TypeScript 0 错误，Oxlint 81 条警告、0 错误，未出现 TS5033。日志 `/tmp/stage3-r2-check.log`。`npm run check:patterns` 退出码 0。日志 `/tmp/stage3-r2-patterns.log`。均为沙箱内结果，未在沙箱外另跑。
- §2.7 登记后 `node development/scripts/check-admin-actions.mjs --write-tools` 退出码 0，194 个操作。日志 `/tmp/stage3-r2-s27-tools.log`。
- `npm test -- development/tests/worker/remaining-admin-stage3.test.ts development/tests/worker/activity-events.test.ts development/tests/worker/shares-api.test.ts development/tests/worker/tickets-notices.test.ts development/tests/worker/admin-overview.test.ts development/tests/worker/admin-route-inventory.test.ts development/tests/worker/password-entry-stage3.test.ts` 退出码 0，7 个文件、46 项通过。日志 `/tmp/stage3-r2-s27.log`。当时 `npm run check` 退出码 0，TypeScript 0 错误，Oxlint 83 条警告、0 错误，未出现 TS5033。日志 `/tmp/stage3-r2-s27-check.log`。`npm run check:patterns` 退出码 0。日志 `/tmp/stage3-r2-s27-patterns.log`。均为沙箱内、无 `.dev.vars`，未在沙箱外另跑。这次 check 尚未包含后来接入的两项 CI 脚本。
- 导入边界 `node development/scripts/check-admin-executor-boundary.mjs` 退出码 0：7 个已记录缺口，0 个未解析路由。缺口为 `GET /api/admin/plan-definitions/:id/preview`、`GET /api/admin/plans/:id/preview`、`GET /api/admin/users`、`GET /api/admin/users/:id`、`POST /api/admin/users/:id/plans`、`POST /api/admin/users/:id/purge`、`PUT /api/admin/system/mail`。前两个预览和用户搜索、用户详情的动作输出比网页窄；分配套餐的网页状态码随重放在 200 与 201 之间；永久删除网页是立即执行，委托走审批；邮件设置网页返回设置对象，动作返回 `{ok:true}`。
- 权限扩大 `node development/scripts/check-admin-permission-expansion.mjs` 退出码 0：相对基线 99 个工具新增 95 个，移除 0 个，95 项都有锁定测试。日志 `/tmp/stage3-r2-s28-expansion.log`。`npm test -- development/tests/worker/admin-permission-expansion.test.ts` 退出码 0，1 项通过。日志 `/tmp/stage3-r2-s28-perm.log`。
- 接入两项脚本后的 `npm run check` 在 loop1 无 `.dev.vars` 工作树退出码 0，194 个操作，导入边界 7 个缺口，权限扩大 95 项，TypeScript 0 错误，Oxlint 83 条警告、0 错误，未出现 TS5033。日志 `/tmp/stage3-r2-s28-check.log`。沙箱内结果，未在沙箱外另跑。
- 验收测试加入后再次 `npm run check` 退出码 0，同样 83 条警告、0 错误，未出现 TS5033。日志 `/tmp/stage3-r2-s28-check2.log`。`npm run check:patterns` 退出码 0。日志 `/tmp/stage3-r2-s28-patterns.log`。均为沙箱内、无 `.dev.vars`，未在沙箱外另跑。
- `npm test -- development/tests/worker/mcp-acceptance-stage3.test.ts` 退出码 0，1 个文件、2 项通过。日志 `/tmp/stage3-r2-s28-accept.log`。沙箱内、无 `.dev.vars`。安装升级使用收缩后的迁移夹具再叠 0050 与 0052。关闭接入后面板用户列表和总览仍为 200，MCP `tools/list` 为 401；在 `127.0.0.1:49158` 重新打开后 MCP 恢复 200；撤销连接后 MCP 再次 401，面板仍为 200，连接状态为 revoked。SDK 使用 `Client` 加 `StreamableHTTPClientTransport`，客户端 `subpanel-sdk-local`，回调断言为 `http://127.0.0.1:49157/callback`。传输走 Vitest 里的本地 Worker `fetch` 和本地 D1，不是单独监听的 Wrangler 进程，也没有浏览器回调服务。步骤：自报 confirmed 被拒（VALIDATION_FAILED）；预览返回 `approval_required` 且任务数为 0；目标版本变化后面板确认 409；重新预览后面板确认 200；执行返回 `queued`；同一审批再执行失败；`mcp_plan_tasks` 为 1；审计一条，来源 mcp。

## 收尾验证与续跑检查点

- 导入边界七项已逐项复核。两个套餐预览别名、用户搜索与详情、套餐分配、邮件设置写入共六个入口已通过共享执行器。网页仍返回完整预览和用户数据、分配首次 201／重放 200、邮件设置对象。委托继续返回各自原有投影。
- 唯一保留项为 `POST /api/admin/users/:id/purge`。网页入口立即执行，包含管理员账号保护和旧 KV 清理，返回旧版响应。MCP 的用户范围、冻结审批和 D1 排队清理具有不同执行语义。CI 继续锁定该例外。
- `node development/scripts/check-admin-executor-boundary.mjs --write` 退出码 0，1 条已记录例外，0 条未解析。`npm run check` 退出码 0，执行时无 `.dev.vars`。
- `npm test -- development/tests/worker/d1-admin-users.test.ts development/tests/worker/d1-system-settings.test.ts development/tests/worker/plan-admin-stage3.test.ts development/tests/worker/mcp-acceptance-stage3.test.ts` 退出码 0，4 个文件、30 项通过。运行时无 `.dev.vars`。
- `node development/test-e2e.mjs subpanel-mcp.spec.ts` 最终退出码 0，Chromium 2 项通过。启动前确认 4173 空闲，脚本清理当前工作树本地状态，应用迁移至 0055 并插入七个就绪标志。SDK 客户端 `subpanel-sdk-local` 用 `Client` 与 `StreamableHTTPClientTransport` 连接本地 Worker，OAuth 回调 `http://127.0.0.1:49157/callback`，真实授权后列出 194 个操作。
- 浏览器审批链路均由 SDK 返回 `approval_required`，从返回的地址打开面板，点击确认，看到“已确认，等待客户端提交”，再由 SDK 提交。套餐永久删除返回 `deleted`，批量撤销返回 `queued`（1 个目标与任务编号），目录来源删除返回 `deleted`，确认同步返回 `success: true`，编译批量提交返回 `created: true`。确认同步由本地 KV 预置加密预览，浏览器覆盖确认与真实提交，外部源拉取不属于此用例。兑换码动作返回领取地址，面板显示一条码，第二次领取为 409。截图遮挡兑换码。六张图已写入 `development/screenshots/subpanel-mcp/stage3-r2-*.png`。
- 直接比较 `1fb69a2` 的 `admin-tools.json` 和当前 fixture，结果为基线 99、当前 194、新增 95、变化 0、移除 0。
- `npm run check:patterns` 退出码 0。单独运行 `check-admin-actions.mjs`、`check-admin-executor-boundary.mjs` 和 `check-admin-permission-expansion.mjs` 均退出码 0，分别核对 194 项注册、1 条例外且 0 条未解析、95 项权限锁定。浏览器实测覆盖 CI 的授权目录分页、只读委托拒绝写入、两入口套餐分配与批量撤销审批。
- 无 `.dev.vars` 环境复跑 `npm run check` 退出码 0，TypeScript 0 错误、Oxlint 83 条警告，无 TS5033。`npm test -- development/tests/worker/tickets-notices.test.ts` 退出码 0，6 项通过。新增断言覆盖网页邮件设置返回原对象、MCP 切换 Resend 密钥引用、非法输入错误、管理日志投影、成功摘要与密钥读取均不泄露合成凭据。两次成功写入各一条审计。
- 编译批量提交进一步补了网页 201／重放 200、两入口队列和下载逐项结果以及审计对照。新增 `migrations/0058_compile_job_creation_audit.sql`，让旧编译触发器只写无批量操作的任务，批量提交保留事务内带 web 或 mcp 来源的一条审计。SQLite 内存验证退出码 0，覆盖 2 种创建入口。全量 Vitest 结束后复跑 `node development/test-e2e.mjs subpanel-mcp.spec.ts`，应用本地 0056，退出码 0、Chromium 2 项通过。新增断言还覆盖确认同步网页 200、网页与 MCP 各一条来源可辨的审计，以及超长旧网页用户路径仍返回 404。日志 `/tmp/stage3-r2-close-browser-audit.log`。
- 第一遍全量 `npm test` 退出码 1，105 个文件（103 通过、2 失败），799 项（796 通过、2 失败、1 跳过）。运行时无 `.dev.vars`。基础迁移夹具的预期漏了三个邮件表和对应迁移，已更新并接入 0056，专项复跑 11 项通过（退出码 0）。域名探针限流用例将 61 次并发全部算作同一分钟，实际得到 61 个 200，预期 60 个。旧用例隔离复跑退出码 0（1 项通过、21 项跳过）。现用已用完额度的两个相邻分钟窗口验证 404，另用新地址取签名，原有管理员 429 检查保留；新用例待复跑。
- 对照缺口仍包括逐项核实全部 117 个非只读操作。排除权限锁定 fixture 后，按测试源码中的操作 ID 搜索，有约 60 个操作缺少直接引用。该数字只用于确定核对顺序，现有网页路径和服务用例需要人工配对。续跑优先从目录修改、编译运行和取消、通知配置、套餐及模板编辑、分享禁用和工单状态开始，逐项记录网页状态及 JSON、MCP 结果和各入口的变更审计次数。
- 本轮文件包括 `worker/admin/actions/{registry,web}.ts`、`worker/accounts/admin-{actions,routes}.ts`、`worker/plans/{admin-actions,routes}.ts`、`worker/system/{admin-actions,routes}.ts`、`development/tests/fixtures/admin-executor-gaps.json`、浏览器 SDK 用例与六张截图、邮件与内容 Worker 回归。
- 最终无 `.dev.vars` 环境，`npm run check` 退出码 0，TypeScript 0 错误、Oxlint 83 条警告，无 TS5033。`npm test -- development/tests/worker/d1-domains.test.ts development/tests/worker/d1-foundation.test.ts development/tests/worker/mcp-stage2.test.ts development/tests/worker/plan-admin.test.ts development/tests/worker/tickets-notices.test.ts` 退出码 0，5 个文件、65 项通过。含首次全量的两处失败用例。日志 `/tmp/stage3-r2-close-check-latest.log` 和 `/tmp/stage3-r2-close-latest-target.log`。
- 续跑从逐项写入对照清单和缺失测试开始，完成后在无 `.dev.vars` 的工作树重新运行全量 Vitest。第一次全量的结果在本节保留，最终代码目前仅有专项和浏览器通过证据。完成标记留空。

## 逐项写入验收清单

[117 项写操作对照表](development/tests/fixtures/admin-write-parity-stage3-r2.md)逐项列出网页入口、MCP 工具、测试路径和覆盖状态。部分已有用例只覆盖单入口或部分断言，表中仍标为待核实。

- 新增工单回复、关闭、重新打开、分享设置及到期提醒的双入口测试，分别验证网页状态与响应、MCP 结果和每个入口一条变更审计。`npm test -- development/tests/worker/remaining-admin-stage3.test.ts` 复跑退出码 0，5 项通过，日志 `/tmp/stage3-r2-final-parity-rerun.log`。
- 核对发现管理员创建、停用和撤销统一分享时，业务事务和工具处理器各写一条审计。已将管理员 ID 与来源传入事务审计，保留原业务事件及旧分享响应。`npm test -- development/tests/worker/remaining-admin-stage3.test.ts development/tests/worker/shares-api.test.ts` 退出码 0，2 个文件、15 项通过。新增断言覆盖两入口的变更次数和创建重放。日志 `/tmp/stage3-r2-final-shares.log`。
- 修正后全量 `npm test` 在无 `.dev.vars` 环境启动，日志 `/tmp/stage3-r2-final-full.log`。确认最终汇总时同时核对是否包含本节新增用例。
- 新增公告、知识库文章和分类、应用删除及知识库分类更新的网页与 MCP 对照。测试夹具修正了重复的分类名、公告删除所需的独立权限，以及计入较早用例审计的问题。`npm test -- development/tests/worker/tickets-notices.test.ts` 最终退出码 0，6 项通过，日志 `/tmp/stage3-r2-final-content-audit.log`。
- 逐项对照继续推进（两批，均无 `.dev.vars`，日志在 loop1 `/tmp`）：第一批 `development/tests/worker/parity-batch1-stage3.test.ts` 退出码 0，5 项通过，覆盖 `activity_settings_update`、`system_reminders_update`、`catalog_groups_create/update/delete`、`catalog_sources_update`，每项网页与 MCP 各一条审计，日志 `/tmp/mcp-r2-parity-batch1.log`。第二批 `development/tests/worker/parity-batch2-stage3.test.ts` 退出码 0，5 项通过，覆盖 `catalog_nodes_create/update`（网页 201/200、MCP 同结果、各一条审计）、`catalog_sources_refresh_create` 与 `catalog_sources_preview_diff_create`（手动来源双入口同错 `CATALOG_SOURCE_TYPE_INVALID`，网页 409、MCP 同码，无审计）、`catalog_sources_cancel_sync_create`（无预览/租约时双入口均 `{cancelled:false}`，各一条审计）、`catalog_refresh_jobs_create`（网页有队列时 202 且一条审计，无队列时双入口同错 503 `REFRESH_QUEUE_UNAVAILABLE`；MCP 有队列的链路未在测试环境覆盖，因测试环境无 `CATALOG_REFRESH_QUEUE` 绑定，记为部分通过）。第二批为通过测试补了 0046/0047 刷新任务表（及前置 0031/0045）的夹具安装。
- 第二批暴露一个真实的产品不一致并已修：MCP 的 `worker/mcp/transport.ts` 只公开 8 个错误码，目录域的 `CATALOG_SOURCE_TYPE_INVALID` 等在 MCP 被压成 `INTERNAL_ERROR`，而网页经 `mapCatalogError` 原样返回。已把全部目录导入错误码（10 个 `CATALOG_*`/`IMPORT_*`/`SOURCE_CHANGED`）、远程错误码（11 个 `REMOTE_*`）、`GROUP_NOT_FOUND` 和 `REFRESH_QUEUE_UNAVAILABLE` 加入 `publicCodes`，均为网页已公开的可操作错误码，不含任何机密。修后 `npm run check`、`npm run check:patterns`、`git diff --check` 均退出 0（日志 `/tmp/mcp-r2-static3.log`）。
- 清单现为 53 项通过、12 项部分证据、52 项待逐项核实（共 117 项）。后续按优先级继续：通知配置、编译执行/取消、套餐与模板编辑、用户套餐操作、兑换码、邮件广播、流量授权、Agent 操作及剩余内容操作，再更新 §5 对应条目。引擎（Codex 与 Grok）均于 2026-12-04 19:22 UTC 左右耗尽，Codex 提示 23:46 UTC 恢复；loop1 有等候进程在轮询，恢复后继续逐项对照，之后再跑最终全量 Vitest。最终报告保留完成标记为空，直到逐项对照及全量验收通过。
- 无 `.dev.vars` 环境的 `npm run check` 退出码 0，TypeScript 0 错误、Oxlint 82 条警告，无 TS5033（日志 `/tmp/stage3-r2-final-static.log`）。`npm run check:patterns` 和 `git diff --check` 均退出 0。清单完整性检查确认 117 个非只读工具 ID 均有行，注册表 194 项、映射 207 条、未登记 0 项。最终报告保留完成标记为空，直到逐项对照及全量验收通过。

## Rebase 后续跑检查点

- `git log --oneline -2` 与 `git status` 确认 HEAD 为 `d15b057`，基底及本地 `origin/main` 为 `a6b4896`，rebase 已结束。保留了前一会话对域名服务签名、站点设置网页字段及工具输出 Schema 的三处对齐修改。
- 首次 `npm run check` 退出码 1，边界检查发现 P1/P2 新入口绕开共享执行器。首次 `npm test -- development/tests/worker/{d1-domains,d1-foundation,d1-registration,site-settings}.test.ts` 退出码 1，4 个文件加载失败、0 项执行，缺少 `@jsquash/webp`。从本机 npm 缓存按 lockfile 摘要校验后只补了三个缺失包 `@jsquash/webp`、`wasm-feature-detect`、`jpeg-js`，沿用了现有 `node_modules` 及 lockfile。
- 合入后实测注册表 194 项，路由映射 213 条。相对 `1fb69a2` 的 99 项重新核对，新加 95 项、变化和移除均为 0。映射中另有 6 个 P1/P2 新入口待登记，分别为域名平台清单、配置更新、检查、移除票据、退役和站点资源上传。边界 fixture 暂按脚本结果记录 5 条例外、0 条未解析，包含原用户永久删除。域名检查与退役的路由源码同样直接调服务，扫描器未报告，仍应补验。这批缺口尚未关闭。
- 权限扩大脚本原先比较 `HEAD`，WIP 提交和 rebase 后实际报告 0 项。现默认以 `HEAD` 和 `origin/main` 的合并基底比较，可通过 `SUBPANEL_ADMIN_PERMISSIONS_BASE` 指定 CI 基底。单独复查报告 95 项扩权、0 项移除，均有锁定测试。
- 三个 MCP 迁移已重排到 0056、0057、0058，夹具引用同步，0055 留给 P3。浏览器测试脚本按文件名自动清库重放本地迁移，无需配置编号。历史测试的最高迁移编号仍以当时记录为准。
- 补齐依赖后，五文件基线回归退出码 1，66 通过、1 失败。唯一失败是旧断言要求站点设置网页响应与 MCP 完全相同，P2 增加了网页字段。修订断言分别锁定网页品牌默认值、ETag 和原 MCP 投影。复跑 `npm test -- development/tests/worker/{d1-domains,d1-foundation,d1-registration,site-settings,admin-route-inventory,notifications,admin-permission-expansion}.test.ts`（Bash 展开七个文件）退出码 0，71 项通过，其中基础迁移 11 项通过。两次均在 loop1 无 `.dev.vars` 环境。日志 `/tmp/r2-resume-baseline-test2.log`、`/tmp/r2-resume-0058-regression.log`。
- 通知配置八项完成对照，包含连接创建、更新、验证，总开关，目标创建、更新、规则及目标验证／测试两个分支。`notifications.test.ts` 对照了网页状态与 JSON、真实 MCP 端点结果和每入口一条来源可辨的审计。第一遍通知回归使用测试 HTTPS 主机请求 MCP 得到 404，切换到本地回环资源后随七文件回归通过。清单计数为 61 通过、12 部分证据、44 待核实。
- 编译推进和取消发现旧进度触发器与操作处理器重复审计。0058 移除旧进度触发器，`worker/delivery/compile-admin.ts` 与 `worker/catalog/admin-actions.ts` 把来源审计和成功领取租约／取消状态写入同一 D1 批次。取消重放继续返回原任务，零新增审计。`npm test -- development/tests/worker/parity-batch1-stage3.test.ts` 退出码 0，7 项通过。新增两项覆盖网页 200、MCP 同结构、每入口一条任务变更审计及取消重放。推进用例当前覆盖空页，带待处理项仍待对照。清单为 62 通过、13 部分证据、42 待核实。
- `npm run check` 重排后和编译修复后均退出码 0，TypeScript 0 错误，未出现 TS5033，日志 `/tmp/r2-resume-0058-check.log`、`/tmp/r2-resume-current-check.log`。`npm run check:patterns`、`git diff --check` 均退出码 0。检查和 Vitest 均在 loop1 无 `.dev.vars` 环境，未在沙箱外另跑。SQLite 内存从零重放 56 个迁移文件至 0058，并确认旧进度触发器已移除，退出码 0。
- 首次 0058 Chromium 复跑本地迁移与七个标志成功，浏览器 1 项通过、1 项超时，退出码 1。耗尽整个 30 秒预算时全授权场景已进到来源同步审批页。将该长场景预算调为 90 秒，并加入两套独立用户的真实非空编译执行对照。日志 `/tmp/r2-resume-0058-browser.log`。
- 第二次 Chromium 复跑迁移成功，但新增断言与既有永久删除用例重用了 `completed` 变量，Playwright 解析失败，退出码 1、执行 0 项。变量已改名。日志 `/tmp/r2-resume-0058-browser2.log`。
- 套餐编辑、复制、归档及权益模板创建、更新、复制、归档完成双入口对照。`npm test -- development/tests/worker/plan-admin-stage3.test.ts` 退出码 0，7 项通过，覆盖两个套餐路由别名、网页状态及 JSON、MCP 结果和各审计次数。运行于 loop1 无 `.dev.vars`，日志 `/tmp/r2-resume-plan.log`。清单为 69 通过、13 部分证据、35 待核实。
- 用户套餐实例编辑、续期、暂停、恢复和单笔撤销完成双入口对照，含 200／204 网页兼容、MCP 契约、各一条业务审计及重复撤销零新增。`npm test -- development/tests/worker/{plan-admin-stage3,parity-batch1-stage3,mcp-acceptance-stage3}.test.ts` 退出码 0，17 项通过，同时复跑了安装升级、关闭和撤销后的面板管理、SDK 目标版本冲突及编译空页重放。编译已完成的任务再次推进，网页 409 与 MCP 同为 `COMPILE_JOB_UNAVAILABLE`，无第二条变更审计。日志 `/tmp/r2-resume-user-plans.log`。清单为 74 通过、13 部分证据、30 待核实。
- 最新 `npm run check` 退出码 0，TypeScript 0 错误、Oxlint 84 条警告，无 TS5033，日志 `/tmp/r2-resume-latest-check.log`。`npm run check:patterns`、浏览器 spec 语法检查及 `git diff --check` 退出码 0。
- 第三次浏览器复跑中，真实 SDK 和网页各执行独立编译任务，均完成一个条目，逐项导出均为 `applied`，各一条推进审计。整个 suite 退出码 1、1 通过、1 失败，失败发生在之后的用户回收站用例，新增网页编译用户的名称命中了原用户的子串搜索。已改为独立名称并重跑。日志 `/tmp/r2-resume-0058-browser3.log`。非空编译推进对照已更新，清单为 75 通过、12 部分证据、30 待核实。
- 最终 `CHROMIUM_PATH=/usr/bin/chromium node development/test-e2e.mjs subpanel-mcp.spec.ts` 退出码 0，Chromium 2 项通过。4173 和 49157 均在启动前确认空闲，本地 D1 清理后重放至 0058 并插入七个就绪标志。SDK 客户端 `subpanel-sdk-local` 通过 `Client` 与 `StreamableHTTPClientTransport`，OAuth 回调 `http://127.0.0.1:49157/callback`。全授权目录 194 项，串通套餐永久删除、批量撤销、兑换码一次性交付、目录来源删除／确认同步和编译批量审批。网页及 MCP 的非空编译运行都返回 `completed`、1 个 `applied` 条目、各一条推进审计。只读客户端刷新和重连通过，缓存写操作被拒。六张 R2 截图已更新，运行后移除临时 `.dev.vars`。日志 `/tmp/r2-resume-0058-browser4.log`。

## 本次续跑验证与剩余验收

- 开始时核对了 31 处未提交改动。保留现有工作，继续使用 0056、0057、0058，0055 留给 P3。
- 依据已通过的 `/tmp/r2-resume-user-plans.log`，清单补登套餐实例编辑、续期、暂停、恢复和单笔撤销 5 项。该次运行 3 文件、17 项通过。五项均锁定网页状态和响应、MCP 返回及每入口一条来源审计。
- 当前 117 项写入清单为 **75 项通过、12 项部分通过、30 项待核实**。逐项剩余操作见 `development/tests/fixtures/admin-write-parity-stage3-r2.md` 中的「待逐项核实」及「部分通过」行。为队列可用时的目录拉取任务增加了模拟队列、真实 MCP 入口和重放断言，为导航、快捷入口及订阅平台增加了来源审计断言。新增断言尚未执行，保留这四项为部分通过。
- `node development/scripts/check-admin-actions.mjs` 退出 0，验证 194 个注册操作。`node development/scripts/check-admin-executor-boundary.mjs` 退出 0，5 条已记录例外、0 条扫描器未解析路由。实际 fixture 仍有 6 个未登记的 P1/P2 操作，分别是 `site_assets_upload`、`system_domains_check_create`、`system_domains_configuration_update`、`system_domains_platform_inventory_list`、`system_domains_removal_ticket_create`、`system_domains_retire_create`。
- 本次全量 `npm test` 在无 `.dev.vars` 环境退出 1。7 文件、30 项通过，102 个 Worker 测试文件因监听 `127.0.0.1` 返回 EPERM 而未启动。四文件定向运行同样退出 1，0 项执行。日志 `/tmp/r2-final-vitest.log`、`/tmp/r2-resume-parity.log`。
- 本次 `npm run check` 退出 1。将 Wrangler 日志移到可写临时目录后，类型配置校验、注册表和边界脚本执行成功，权限脚本启动 Git 时返回 EPERM。单独运行权限脚本退出 1，`npm run check:patterns` 同因启动 Git 返回 EPERM，退出 2。日志 `/tmp/r2-resume-check-final-xdg.log`。`git diff --check` 退出 0。
- 本次浏览器测试前置检查受限，无法读取端口监听状态，回环 socket 创建也返回 EPERM。未启动本地迁移或浏览器复跑，工作树无 `.dev.vars`。此前浏览器两项通过的证据仍见 `/tmp/r2-resume-0058-browser4.log`。本次没有在沙箱外执行验证。
- 单独运行 `node_modules/.bin/tsc -b` 退出 0，TypeScript 0 错误。日志 `/tmp/r2-resume-tsc-final.log`。
- 完成状态待定。剩余逐项验证、六个登记缺口和最终回归尚待完成。

## danger-full-access 续跑

- 起始清单实数为 117 项，75 项通过、12 项部分通过、30 项待核实。基底为 `a6b4896`，HEAD 为 `d15b057`。
- 无 `.dev.vars` 环境重跑 `npm run check`、`npm run check:patterns` 和三个管理检查脚本，均退出 0。注册表核对 194 项，权限扩大核对 95 项且都有测试。边界检查报告 5 条已记录例外、0 条扫描器未解析路由。六项 P1/P2 未登记入口仍在映射 fixture。日志为 `/tmp/r2-full-access-{check,page-spec,actions,executor-boundary,permission-expansion}.log`。
- 全量 `npm test` 与六文件专项回归已启动，Worker 回环端口已成功监听。Chromium 在当前源码的独立副本中运行，使主工作树的 Worker 测试可继续在无 `.dev.vars` 环境执行。最终结果待记录。

## cmd 续跑（第 2 任，--max-turns 200）

- 起始状态：工作树 `/data/workspace/subpanel-mcp-stage3-r2`，分支 `task/subpanel-mcp-stage3-r2`，基底 `a6b4896`，HEAD `f7d2ad1`。`origin/main` 已到 `a8a1c9f`（P3 已合 main 上线），按简报未 rebase、未合 main。node_modules 沿用，未重装。全程在 loop1 原位运行（非沙箱），无回环 EPERM。
- 先按 §1 核对 WIP3 绿：`node_modules/.bin/tsc -b` 退出 0。`npm test -- development/tests/worker/d1-mail.test.ts development/tests/worker/plan-admin-stage3.test.ts development/tests/worker/tickets-notices.test.ts` 首跑 3 文件 40 项，1 失败：`plan-admin-stage3.test.ts` 的「removes plan members…」用整对象 `toEqual` 比较网页与 MCP 成员，因两条 membership 行的 `invitedAt/inviteExpiresAt/acceptedAt/endedAt` 是各自时间戳而失败。改为对这 4 个时间字段用 `expect.any(Number)`，保留其余结构对照。复跑 `plan-admin-stage3.test.ts` 退出 0，11 项通过。`d1-mail.test.ts` 的 `mail_test_create` 双入口用例绿，网页 200 `{ok:true,provider:'resend'}`、MCP 同一投递、重放同 ID、web/mcp 各一条审计。
- 逐项核对 117 项：多数「待核实／部分通过」行其实已被既有通过用例覆盖（agent 三操作见 `mcp-admin-stage3.test.ts`；内容与邮件见 `tickets-notices.test.ts`；套餐、兑换码、模板绑定、订阅链接/凭据见 `plan-admin-stage3.test.ts`；流量授权见 `plan-redeem.test.ts`；域名与站点设置见 `site-settings.test.ts`；导航/快捷入口/平台见 `d1-registration.test.ts`；批量撤销见 `plan-admin-stage3.test.ts`；目录拉取任务见 `parity-batch2-stage3.test.ts` 的模拟队列）。发现两处真实缺口：`mail_broadcasts_create` 只有 MCP 侧覆盖、缺网页同步入口与两来源审计；`user_purge` 缺一个明确对比网页即时执行与 MCP 审批排队的 worker 用例（此前只有浏览器 spec 与部分 scope 断言）。
- 补测 1（群发双入口）：`development/tests/worker/d1-mail.test.ts` 新增「sends a broadcast through both entries with one source-specific audit each」。加载 0050＋0052（补 `snapshot_json` 列）。网页 `POST /api/admin/mail-broadcasts` 返回 201 同步 `{status:'sent',total:1,sent:1,failed:0}`；MCP `mail_broadcasts_create` 先 `approval_required`，面板确认后 `{status:'sending',total:1}`；`mail_broadcasts_create` 审计 web/mcp 各一条。单跑退出 0，该文件全量 25 项通过。
- 补测 2（用户永久删除双入口）：`development/tests/worker/mcp-stage2.test.ts` 新增「purges a recycled user immediately from the web entry and through approval from MCP」。网页回收后 `POST /api/admin/users/:id/purge` 立即 200 `{purged:true,userId}` 并删除记录（保留原即时语义）；MCP 先 `approval_required`、经面板 POST 确认、再执行 `{state:'queued',approvalId,userId}` 并删除记录，重放返回 `OBJECT_NOT_FOUND`；`user.purge` 审计来源 mcp 一条。网页入口按设计走既有的即时清理路径（导入边界 CI 已记录该例外），故仅审计 MCP 侧，符合原契约。单跑退出 0，该文件全量 17 项通过。
- 清单计数：改前 77 通过／12 部分／28 待核实（WIP3 已把 `mail_test_create`、`user_plans_members_delete` 计入通过）；本轮把其余 40 行逐项核对到有通过用例后更新为 **117 项全部通过**。`development/tests/fixtures/admin-write-parity-stage3-r2.md` 已按实测补写每行的网页响应、MCP 结果、审计来源与对应用例名。
- 受影响回归合并跑：`npm test -- mcp-admin-stage3 plan-admin-stage3 plan-redeem tickets-notices site-settings d1-registration mcp-stage2 d1-mail parity-batch2` 退出 0，9 文件、121 项通过。
- 静态与 CI：`node_modules/.bin/tsc -b` 退出 0（TypeScript 0 错误）。`node development/scripts/check-admin-actions.mjs` 退出 0（194 项）。`check-admin-executor-boundary.mjs` 退出 0（5 条已记录例外、0 条未解析）。`check-admin-permission-expansion.mjs` 退出 0（95 项扩权均有锁定测试）。`npm run check:patterns` 退出 0。`git diff --check` 退出 0。均在 loop1 无 `.dev.vars` 环境。
- 全量 `npm test` 退出 0：**109 文件全部通过、838 项通过、1 项跳过**（上一轮为 105 文件 799 项，本轮新增两处补测与既有文件增长的合计）。日志 `/tmp/r2-cmd2-full.log`。运行前无 `.dev.vars`。
- Playwright：`CHROMIUM_PATH=/usr/bin/chromium node development/test-e2e.mjs subpanel-mcp.spec.ts` 退出 0，Chromium 2 项通过（全授权 SDK 目录与撤销，读权重连）。启动前确认 4173/49157 空闲，脚本清理本地 D1、重放至 0058 并插入七个就绪标志。日志 `/tmp/r2-cmd2-browser.log`。运行后按 §4 删除 `.dev.vars`；本次流程未变，截图已用 `git checkout` 还原为原图。
- 依赖记录（合 main 前不变）：本分支基底 `a6b4896` 的映射 fixture 仍含 6 个 P1/P2 未登记入口（`site_assets_upload`、`system_domains_check_create`、`system_domains_configuration_update`、`system_domains_platform_inventory_list`、`system_domains_removal_ticket_create`、`system_domains_retire_create`），`existingUnregisteredActions` 保持 6，未在本分支注册，留待协调员合 main 时对账。
- 未提交、未推送、未部署；未动生产 Worker／D1／secrets。

DONE-STAGE3-R2

## 生产侧待补做

- 全量验收通过后，由协调员备份生产 D1、核对生产迁移记录并按顺序单文件应用 `0056_admin_test_deliveries.sql`、`0057_admin_mail_jobs.sql`、`0058_compile_job_creation_audit.sql`。
- 基底包含 P1 的 `0053_site_domains_p1.sql` 和 P2 的 `0054_site_assets.sql`，0055 留给 P3。
- 稳定资源地址确定后，使用预登记客户端核对授权、连接、刷新与撤销，再验证关闭服务后面板仍可管理。

## 收尾（2026-12-06 00:30 SGT，续跑收尾协调员）

- 上一任收尾协调员在合 main 前结束，未留最终报告；接手核对：merge-base a8a1c9f、注册表 201 个操作（含 P3 的 7 个动作）、迁移 0056/0057/0058 内容完整、existingUnregisteredActions 为 0，分支 HEAD 8c79bc3 与 origin 同步。
- 合 main 树首轮验证发现 1 个真实合流失败：d1-registration.test.ts（site_settings_list 输出缺 P3 的 maintenanceEnabled/maintenanceMessage，因 R2 分支的 settingsOutput 写在 P3 之前）。修复：worker/site/admin-actions.ts 的 settingsOutput 补两个字段（提交 a83a166）＋重新生成 admin-tools.json（提交 c5d7753，diff 仅两处输出各加两个字段）；单测 20/20 通过。check-admin-actions 报元数据过期属预期，已随修复更新。
- 最终合 main 提交 5824297（--no-ff，a8a1c9f → 5824297，无冲突），已推 origin/main。合 main 树独立验证全绿：npm run check exit 0（201 个操作、边界 1 记录缺口/0 未解决、95 个扩展）、check:patterns exit 0、全量 vitest 109 文件 841 通过/1 跳过（首轮 1 个 activity-events 失败为偶发：单跑 10/10 通过，全量重跑全绿）、Playwright subpanel-mcp.spec.ts 2/2。
- 迁移：先备份 D1（/root/subpanel-d1-backup-20261206-mcp-stage3-r2.sql，349,742 字节），再单文件执行 0056/0057/0058；核实 3 张新表存在（admin_test_deliveries、admin_mail_jobs、admin_mail_items），触发器 compile_job_progress 已删、compile_job_created 保留。
- 部署：hwsg redeploy_subpanel.py 成功，生产版本 254135b9（100% 流量），构建产物 index-Dl6rmoKY.js。生产核实：三域名首页 200、/api/bootstrap 200、GET /api/public/site 200、未登录 /api/me/overview 与 /api/admin/overview 与 /api/admin/site/settings 均为 401、POST /mcp 404（origin 未定，预期关闭）；D1 计数无损（用户 2、套餐 1、分组 9、节点 69、user_plans 0、delivery_subscriptions 0）。
