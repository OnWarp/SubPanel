# P0 现状盘点：通知事件、模板、配置、数据库、队列、定时任务与 MCP Action

> 统一通知中心重构 P0 交付物。基底：main `3902039`（分支 `task/notification-p0`）。
> 全部结论来自对当前工作树代码与迁移文件的实查（`文件:行号` 为证据），不依赖历史开发报告。
> 本文只盘点现状，不改代码、不应用迁移。

## 1. 现有通知能力总览

当前仓库共有四条真实的消息投递链路和两类纯拉取的信息渠道，彼此完全独立：

| # | 链路 | 渠道 | 面向 | 默认状态 | 迁移 |
|---|------|------|------|----------|------|
| A | 管理员业务通知（通知一期） | Telegram（Bot API 出站） | 管理员 | 总开关关、只接 2 个事件 | 0045 |
| B | 用户套餐通知邮件（设置阶段④） | Email | 用户 | 三因子全关 | 0059 |
| C | 身份验证邮件（验证码/重置） | Email | 用户/匿名 | 邮件渠道未配置即静默不达 | 0002 |
| D | 管理员群发 / 到期提醒 / 测试邮件 | Email | 用户 | 手动触发 | 0010/0056/0057/0027 |
| E | 公告（notices） | 站内拉取 | 用户 | 常开（仅列表过滤） | 0009 |
| F | 工单（tickets） | 站内拉取 | 用户 | 常开，零触达 | 0009 |

不存在的能力（全库实查为零命中，**记为未实现**，不得写成已实现）：

- 面向用户的站内通知收件箱：无任何 per-user 通知表、未读计数、收件箱 API（`inbox|user_notification|notification_inbox` 全库零命中；`migrations/0045_notification_tables.sql` 是管理员 Telegram 推送体系，无用户维度）。
- Telegram 用户绑定 / Telegram 用户通知：无。Telegram 仅以管理员 Bot 出站调用 `api.telegram.org`（`worker/notifications/telegram.ts:33-52`），无 Webhook、无入站路由（`worker/app.ts` 中无 telegram 相关路由，全库 `webhook` 零命中）。
- 工单回复、公告发布、节点同步失败、系统异常的任何通知行为（详见 §2、§7）。

## 2. 事件清单（方案 §4 建议事件逐项核对）

### 2.1 事件 key 目录现状（代码中定义的）

- **Telegram 通知事件**（`shared/notification-events.ts:13-26`，共 9 个 key）：`admin.login`、`user.login`、`user.registered`、`plan.created`、`user_plan.assigned`、`user_plan.redeemed`、`user_plan.revoked`、`subscription.fetch`、`user_plan.expiring`。
  其中 `liveNotificationEvents = ['plan.created', 'user.registered']`（`shared/notification-events.ts:28`），且入队侧硬编码只接受这两个事件（`worker/notifications/delivery.ts:14`）。**其余 7 个 key 只是可配置的目录项，永远不会产生投递**。
- **用户邮件事件项**（`shared/user-settings-registry.ts:9-14`，共 4 项）：`user_plan.expiring`（套餐即将到期）、`user_plan.assigned`（发放套餐）、`user_plan.redeemed`（兑换套餐）、`user_plan.revoked`（撤销套餐）。
- **活动事件（触发总线）**（`worker/activity/events.ts:21-24`）：`subscription.fetch`、`user.login`、`admin.login`、`user.registered`、`plan.created`、`user_plan.assigned`、`user_plan.redeemed`、`user_plan.revoked`（8 类，无 `user_plan.expiring`——该项由定时扫描直接入队，`worker/notifications/user-mail.ts:133-135` 注释明确）。

### 2.2 逐项核对表

| 方案建议事件 | 实际状态 | 触发点（代码位置） | 接收人 | 当前渠道 | 当前模板 | 当前开关/策略 |
|---|---|---|---|---|---|---|
| 注册成功 | 部分实现 | `worker/accounts/registration-routes.ts:51` 发布 `user.registered` 活动事件 | 管理员 | Telegram（唯一渠道） | 内联默认模板 `用户注册 · {{time}} · {{outcome}} · {{registrationMethod}}`（`shared/notification-events.ts:17`） | `notifications_enabled` 默认关；需管理员先建连接/目标/规则 |
| （注册）验证码邮件 | 已实现（事务性，非“事件”） | `worker/accounts/registration.ts:110` `issueVerificationCode(purpose:'register')` | 注册用户 | Email | `verification` 模板（`worker/admin/templates.ts:4`） | 绕开所有通知开关；同邮箱同 purpose 60s 冷却（`email-verification.ts:18,169-176`）；已注册邮箱防枚举静默不发（`registration.ts:105-107`） |
| 密码修改 | **通知未实现** | 用户自助改密 `POST /api/account/password`（`worker/accounts/account-routes.ts:45`）；管理员改密/重置 `POST /api/admin/users/:id/password|reset-password`（`worker/accounts/admin-routes.ts`，审计动作 `users_password`/`users_reset_password`） | — | 无 | 无 | 仅审计日志，无事件、无通知 |
| 异常登录 | **未实现** | 无异常登录检测；`user.login`/`admin.login` 只写入 activity_events（`worker/accounts/public-routes.ts:147`） | — | 无 | 目录里有 `user.login`/`admin.login` 事件 key（`shared/notification-events.ts:14-15`）但入队被 `delivery.ts:14` 过滤，死配置 | 无 |
| 邮箱验证（绑定/更换） | 已实现（事务性） | 绑定 `worker/accounts/email-binding.ts:47`（purpose `bind_email`）；更换 `worker/accounts/email-change.ts:45`（purpose `change_email`）；更换后通知旧邮箱 `email-change.ts:83-89`（best-effort） | 用户 | Email | `verification` 模板；旧邮箱通知为硬编码文案 `账户邮箱已更换` | 同上绕开开关；未配置邮件渠道则静默失败 |
| 密码重置 | 已实现（事务性） | `POST /api/password/forgot` / `POST /api/password/reset`（`worker/accounts/public-routes.ts:160-219`，purpose `reset_password`） | 用户 | Email | `verification` 模板（purpose 行 `email.ts:207`） | 仅对已验证邮箱用户真实发送（`public-routes.ts:188-193`），其余静默 |
| 套餐分配（发放） | 部分实现 | 活动事件 `user_plan.assigned`：管理发放 `worker/plans/service.ts:440`、批量任务 `worker/plans/assignments.ts:203` | 用户（邮件）/管理员（Telegram 目录死配置） | 用户 Email（`user-mail.ts:131-153` 入队 → `:222` 发送） | 硬编码 `mailTexts['user_plan.assigned']`（`user-mail.ts:102-110`，主题 `已发放套餐：{plan}`） | 三因子：`user_settings.user_mail_enabled` 默认 false、`user_settings.user_mail_items` 默认 []、用户 opt-out（无行=订阅）；发送前全量复检（`user-mail.ts:190-194`） |
| 套餐激活（首次激活） | **通知未实现** | P5 首次激活业务存在于 `p5_instance_activations`（`worker/plans/service.ts:164-172` 展示状态），无活动事件、无通知 | — | 无 | 无 | — |
| 套餐即将到期 | 部分实现 | 定时扫描 `enqueueExpiringUserMail`（`user-mail.ts:155-197`）：7 天窗口、每轮 ≤200 行、每实例到期只提醒一次（dedupe `user_plan.expiring:{id}:{expires_at}`） | 用户 | Email | 硬编码 `mailTexts['user_plan.expiring']`（`user-mail.ts:118-122`） | 同上三因子；**依赖 scheduled 处理器被 cron 触发（见 §6 风险）** |
| 套餐到期 | **通知未实现** | 到期只影响展示状态（`subscription.fetch` details 的 `reason:'expired'`，`worker/activity/subscription.ts`） | — | 无 | 无 | — |
| 套餐续期 | **通知未实现** | 续期业务存在：`mutateInstance` action `renew`（`worker/plans/service.ts:446,467`），无事件无通知 | — | 无 | 无 | — |
| 套餐撤销 | 部分实现 | 活动事件 `user_plan.revoked`：`worker/plans/service.ts:498`；批量撤销 `worker/plans/batch-revoke.ts`（scheduled 消费） | 用户 | Email | 硬编码 `mailTexts['user_plan.revoked']`（`user-mail.ts:114-117`） | 同发放项三因子 |
| 订阅 Token 重置 | **通知未实现** | 管理端 `user_plans_reset_token` / `users_reset_aggregate_token`（`worker/plans/admin-remainder.ts:663,707`；路由 `worker/plans/routes.ts:212,214`）；仅审计 `plan.token.reset`（`service.ts:556`） | — | 无 | 无 | — |
| 兑换成功 | 部分实现 | 活动事件 `user_plan.redeemed`：兑换码兑换 `worker/plans/routes.ts:423`（`grant.replayed` 不重复） | 用户 | Email | 硬编码 `mailTexts['user_plan.redeemed']`（`user-mail.ts:111-114`） | 同发放项三因子 |
| 工单回复 | **通知未实现** | 管理员回复 `replyAsAdmin`（`worker/tickets/service.ts:140-158`）只写 `ticket_replies` 并重开工单；`worker/tickets/` 全目录零活动事件、零邮件调用 | 用户（应通知，实际无） | 无（用户只能拉取 `GET /api/tickets`，`worker/tickets/routes.ts:59-70`） | 无 | 管理端 `toast.notify` 只是本地 UI（`src/features/tickets/AdminTicketDetailPage.tsx:61,77,93`） |
| 公告 | **通知未实现**（发布无推送） | 管理端 `notices_create/update`（`worker/tickets/admin-actions.ts:42-97`）；用户端拉取 `GET /api/notices`（`worker/app.ts:89-90,131`；`worker/tickets/repository.ts:227-228` 仅 `visible=1` 过滤） | 全站用户 | 站内拉取列表 | 无 | `notices` 表无 user_id、无已读状态、无投递记录（`migrations/0009_tickets_notices.sql:36-47`） |
| 节点同步失败 | **通知未实现** | 失败只落库：`catalog_refresh_items.outcome='failed'` + `error_code`（`worker/catalog/refresh-jobs.ts:138-168`）、`consecutiveFailures`/`catalog_sync_runs`（`worker/catalog/import-service.ts:426-436,695,741-789`）、队列重试耗尽仅 `console.warn`（`worker/catalog/refresh-queue.ts:49-51`） | — | 无 | `worker/catalog/`、`worker/operations/` 全目录 grep `notif|mail|telegram|alert` 零命中 | — |
| 系统异常 | **通知未实现** | `worker/app.ts:171-188` onError 仅 `console.error` + 500；scheduled 各任务异常仅 `console.warn`（`worker/index.ts:17-27`） | — | 无 | 无 | — |

**结论：方案 §4 列出的 15 类事件中，事务性邮件 4 类（验证码 ×2、重置、换邮箱通知）已实现；业务通知仅套餐生命周期 4 项有“代码路径完整但默认关闭”的实现；注册成功仅 Telegram 单渠道；其余（密码修改、异常登录、激活、到期、续期、Token 重置、工单回复、公告推送、节点同步失败、系统异常）全部未实现。**

## 3. 模板现状

| 模板 | 存放位置 | 使用方 |
|---|---|---|
| Telegram 默认模板（9 个事件 key 各一条，内联字符串） | `shared/notification-events.ts:13-26`（`entry()` 生成 `label · {{time}} · {{outcome}} · …`），渲染 `renderNotification`（`:33-41`，`{{time}}` 按时区格式化，截断 4000 字符） | 通知一期；规则可覆盖（`notification_rules.template`，校验 `validNotificationRule` `:46-52` 只允许目录字段） |
| 邮件模板（数据库 `mail_templates` 表，3 个 key） | 默认值 `worker/admin/templates.ts:3-7`：`verification`、`expiry_reminder`（订阅到期，非套餐）、`broadcast`；变量插值 `interpolate`（`:9-11`），品牌 HTML `brandedMailHtml`（`:27+`） | 验证码、到期提醒、群发；管理端可改（`mail_templates_list/update/delete`，`worker/admin/admin-actions.ts:53-97`） |
| 用户套餐邮件文案（4 项，硬编码） | `worker/notifications/user-mail.ts:102-122` `mailTexts`（中文主题/正文 + UTC 到期行） | 用户套餐邮件；**无模板表、无管理端编辑** |
| 换邮箱旧邮箱通知（硬编码） | `worker/accounts/email-change.ts:87` | 事务性 |
| 群发 job 模板快照 | `admin_mail_jobs.template_subject/template_body`（`migrations/0057_admin_mail_jobs.sql:1-22`，创建时从 `mail_templates('broadcast')` 渲染快照，`worker/admin/mail-jobs.ts:74-121`） | 管理员群发 |

## 4. 配置与设置现状

### 4.1 system_settings（D1，表建自 `migrations/0001_init.sql:78-82`）

| key | 默认值 | 定义位置 | 说明 |
|---|---|---|---|
| `notifications_enabled` | 缺省即关（SQL 判断 `='true'`） | `worker/notifications/delivery.ts:6`；只读 UI 定义 `shared/user-settings-registry.ts:435-449` | Telegram 管理通知总开关，入队与投递两侧都查（`delivery.ts:15,33,60,69`） |
| `user_settings.user_mail_enabled` | `false` | `shared/user-settings-registry.ts:403-417`；读取 `user-mail.ts:15` | 用户通知邮件总开关（注册验证/密码重置不走它） |
| `user_settings.user_mail_items` | `[]` | `shared/user-settings-registry.ts:420-433`；读取 `user-mail.ts:16` | 管理员允许的用户邮件项 |
| `mail_provider` / `mail_from` / `mail_smtp_host` / `mail_smtp_port` / `mail_smtp_user` / `mail_smtp_pass` / `mail_resend_api_key` | `provider:'smtp'`，其余空 | key 定义 `worker/db/settings-repository.ts:17-25` 与 `worker/system/mail-settings.ts:9-17`；默认值 `mail-settings.ts:43-51` | 明文凭据路径在 `REQUIRE_WORKER_SECRETS='true'`（生产 `wrangler.jsonc:15`）下被禁用（`worker/accounts/email.ts:164`），只能走 secret 或 secret 引用 |
| `mail_smtp_url_ref` / `mail_resend_api_key_ref` | — | `worker/accounts/mail-secret-ref.ts:5`（值形如 `MCP_MAIL_SMTP_URL_*` / `MCP_MAIL_RESEND_KEY_*`，从 Worker env 变量解析 `:8-13`） | secret 引用，绕开明文禁令 |
| `reminder_days` | `3`（`migrations/0010_stage3_admin.sql` 写入） | 读取/校验 `worker/admin/service.ts:68-70` | 订阅到期提醒提前天数 |
| `activity_log_enabled` / `activity_log_collect_ip` | `true` / `false` | `worker/activity/events.ts:10-14` | 活动日志开关（通知入队不依赖它，仅 activity_events 落库依赖） |

注意：`migrations/0051_site_settings.sql` 本身不含任何邮件/通知 key（只建站点名/域名等默认值）。

### 4.2 用户级偏好

- `user_mail_preferences`（`migrations/0059_user_mail.sql:1-5`）：`opt_out_json` 数组，**无行 = 订阅**（`user-mail.ts:56-71`）；保存合并保留被管理端关闭项的原选择（`user-mail.ts:86-100`）。API：`GET/PUT /api/me/mail-preferences`（`worker/plans/routes.ts:447-461`；前端 `src/features/user/mail-preferences.tsx:10,48-58`）。
- `src/features/user/MinePage.tsx:56` 另有一个「到期提醒」开关，**纯 localStorage 本地提醒**（`:41-53` 注释「仅在此浏览器生效」），不属于服务端通知。

### 4.3 Worker secrets 与环境

- 固定 secret（类型声明 `worker/app-env.ts:4-31`）：`RESEND_API_KEY`、`SMTP_URL`、`MAIL_FROM`、`SESSION_KEY`、`BOOTSTRAP_SECRET`、`MCP_PUBLIC_ORIGIN` 等 13 个。
- Telegram 凭据：`TELEGRAM_BOT_[A-Z0-9_]{1,64}` 动态引用（`worker/notifications/telegram.ts:7-11`），值须匹配 `\d+:[\w-]+`。
- vars（`wrangler.jsonc:13-17`）：`REQUIRE_WORKER_SECRETS="true"`、`REMOTE_FETCH_ORIGINS`、`REDEMPTION_ROLLOUT_PERCENT="100"`。

## 5. 数据库表现状（通知相关）

| 表 | 迁移 | 用途 | 关键约束/保留 |
|---|---|---|---|
| `notification_connections` | 0045 | Telegram 连接（secret 引用 + 版本 + credential_hash） | 改 secret_ref 使验证失效（`admin-actions.ts:110-122`） |
| `notification_targets` | 0045 | 通知目标（chat 地址 + address_version + 验证链） | 默认 `enabled=0` |
| `notification_rules` | 0045 | 每 (target,event) 规则：outcome/mode(cooldown,digest)/interval/time_zone/template | `validNotificationRule` 禁止 live 事件非 immediate（`shared/notification-events.ts:49`） |
| `notification_outbox` | 0045 | 投递队列：dedupe、lease 30s、attempts、24h 过期 | status IN (pending,sending,sent,failed,cancelled) |
| `notification_digest_batches` | 0045 | 摘要批次窗口 | **建表后无任何代码读写（grep 零命中）——死表** |
| `user_mail_preferences` | 0059 | 用户邮件 opt-out | 见 §4.2 |
| `user_mail_outbox` | 0059 | 用户邮件队列：attempts、5 分钟重试一次、24h 过期 | status IN (pending,sending,sent,skipped,failed) |
| `activity_events` / `activity_event_ips` / `activity_event_watermark` | 0044 | 活动事件总线（同时是通知触发器） | 保留 30 天 / IP 7 天（`events.ts:158-175`）；用户软删匿名化触发器 |
| `email_verifications` | 0002 | 验证码（HMAC token_hash），purpose IN (register,bind_email,change_email,reset_password) | 60s 冷却 |
| `mail_templates` | 0010 | 3 个邮件模板（§3） | key 主键 |
| `mail_broadcasts` | 0010 | 旧版同步群发记录（target all/active/expiring） | `worker/admin/service.ts:35-52` 仍可用 |
| `user_subscription_reminders` | 0027（`migrations/0027_unified_subscription_operations.sql:35`） | 订阅到期提醒去重（每 expires_at 一次） | `worker/admin/service.ts:57-76` |
| `admin_test_deliveries` | 0056 | 测试投递幂等记录（needs_review 初始态） | `worker/notifications/test-delivery.ts:12-34` |
| `admin_mail_jobs` / `admin_mail_items` | 0057 | 新版群发 job 队列（模板快照；卡死 120s → needs_review；MCP grant 失效 → cancelled） | `worker/admin/mail-jobs.ts:74-201` |
| `audit_logs` | 0001→0010 重建 | 管理动作审计（非通知，但通知 Action 均写审计） | — |

无 `down` 迁移：`migrations/down/` 仅含 0031–0034；0044/0045/0056/0057/0059 无回滚脚本。

## 6. 队列、定时任务与调度

### 6.1 队列（唯一一个）

- `subpanel-catalog-refresh`（`wrangler.jsonc:40-56`）：producer binding `CATALOG_REFRESH_QUEUE`，consumer `max_batch_size=1, max_concurrency=1, max_retries=6, retry_delay=30s`。与通知无关（订阅源目录刷新）。
- 消费：`handleRefreshQueue`（`worker/catalog/refresh-queue.ts:35-56`）；生产者：Admin Action `catalog_refresh_jobs_create` / `catalog_sources_refresh_create`（`worker/catalog/admin-actions.ts:578,252` → `refresh-jobs.ts:70-76`）+ 消费者自续发（`:31`）。

### 6.2 scheduled 处理器（`worker/index.ts:16-28`）

9 项任务，**不区分 cron 表达式，每次触发全跑**，各失败仅 `console.warn`：

1. `processMailJobs`（管理群发 job，≤4 个/次）— `index.ts:17`
2. `deliverNotifications`（Telegram outbox 兜底，40 条/次、5 并发）— `:18`
3. `runUserMailExpiryScan`（套餐到期扫描 + 用户邮件投递）— `:19`
4. `expireInvitations` — `:20`
5. `runAssignments`（批量发放，cron 写入的事件由此消费）— `:21`
6. `runPlanRevokes` — `:22`
7. 站点资产清理 — `:23`
8. `runMcpCleanup` — `:24`
9. `runCron`（activity 清理、rate_limits 清理、到期源同步刷新、KV `state:cron` 状态）— `:25-27`，`worker/operations/cron.ts:58-99`

### 6.3 风险：生产配置没有 cron trigger

- 生产 `wrangler.jsonc` **没有 `triggers.crons` 键**；只有测试配置 `wrangler.test.jsonc:22-24` 配了 `"*/15 * * * *"`。
- 因此仓库内配置部署时 `scheduled` 永不触发：outbox 兜底投递、到期扫描、群发 job、批量发放/撤销全部失效（仅剩请求内联投递路径：`worker/activity/events.ts:88-89,96-98`）。若线上依赖 Cloudflare 控制台手工配置的 cron trigger，则该配置不在版本控制内，**迁移测试方案必须先核实生产 cron trigger 实际状态**（P0 已标记为最高优先核对项）。
- 无 durable objects（全库零命中）。

## 7. MCP Action 与管理路由

- Admin Action 注册表：`worker/admin/actions/catalog.ts:20` 聚合 16 个模块；去重校验 `worker/admin/actions/registry.ts:79-83`。**实跑 `node development/scripts/check-admin-actions.mjs` 输出 `Validated 204 administrator actions`**（fixture `development/tests/fixtures/admin-tools.json` 亦 204 条）。
- MCP Tool 由注册表动态生成（`worker/mcp/transport.ts:51-58` ListTools、`:64-66` CallTool），**Admin Action = MCP Tool = 204，严格 1:1，工具名即 action id**。
- 204 的构成：16 模块直接定义 148（notifications 9、system 13、admin 11、accounts 10、tickets 9、kb 9、domains 9+5、shares 6、mcp 5、apps 5、activity 4、site 2+2、catalog 34、plans 15）+ `worker/accounts/admin-actions.ts:364-368` re-export 注册动作 13 + `:369` mail-test 1 + `worker/plans/admin-actions.ts:362-368` re-export `admin-remainder.js` 42。

通知/邮件相关 Action（均挂在 `/api/admin` HTTP 路由 + MCP 双入口）：

- 通知（`worker/notifications/admin-actions.ts`）：`system_notifications_list`(:45)、`system_notifications_switch_update`(:78)、`system_notifications_connections_create`(:90)/`_update`(:110)/`_verify_create`(:125)、`system_notifications_targets_create`(:145)/`_update`(:170)、`system_notifications_targets_rules_update`(:188)、`notification_target_verify_or_test`(:205-246，幂等测试消息)。HTTP 路由 `/api/admin/system/notifications`（`worker/notifications/routes.ts:12-46`，`worker/app.ts:110`）。
- 邮件渠道：`system_mail_list`/`system_mail_update`（`worker/system/admin-actions.ts:94,112`；HTTP `GET/PUT /api/admin/system/mail`，`worker/system/routes.ts:91-99`）。
- 邮件运营：`mail_test_create`（`worker/accounts/mail-test-action.ts:9-20`）、`mail_templates_list/update/delete`、`mail_broadcasts_list/create`、`system_reminders_list/update`、`jobs_expiry_reminders_create`（`worker/admin/admin-actions.ts:53-238`）。
- 公告：`notices_list/create/update/delete`（`worker/tickets/admin-actions.ts:33-113`）。
- 活动事件查询：`activity_events_list`（`worker/activity/admin-actions.ts:47-61`；HTTP `GET /api/admin/activity-events`）。

## 8. 前端入口

- 管理端：`src/features/system/NotificationSection.tsx`（Telegram 通知配置）、`AdminMailSection.tsx`（邮件渠道）、`NoticesSection.tsx` / `AdminNoticesPage.tsx`（公告）、`TemplateList.tsx`/`TemplateEditor.tsx`/`TemplatesSection.tsx`（mail_templates）。
- 用户端：`src/features/user/mail-preferences.tsx`（邮件偏好）、`MinePage.tsx:55,251`（通知设置分区，受 `show_notification_prefs_entry` 控制）、`src/features/notices/NoticesPage.tsx:40`、`src/features/user/home-notices.ts:4`（首页公告条）。
- 上述所有用户触达均为拉取式；无任何通知角标/轮询逻辑。

## 9. 传输方式（Cloudflare Workers 实测可用）

- 统一入口 `sendMail`（`worker/accounts/email.ts:182`）：解析顺序 Worker secret（`RESEND_API_KEY` → Resend HTTPS API `:169-180`，带 Idempotency-Key；否则 `SMTP_URL` → SMTP 客户端）→ system_settings secret 引用 → 明文（生产禁用）。重试：无幂等键 1+1 次，有幂等键仅 1 次（`:188-192`）。
- SMTP 客户端：`cloudflare:sockets` `connect()`（`worker/accounts/mail-smtp.ts:144-145`），AUTH LOGIN，非 465 端口要求 STARTTLS 否则拒绝明文发凭据（`:153-158`），15s 命令超时。
- Telegram：出站 `api.telegram.org/bot{token}/{method}`，`redirect:'error'`、8s 超时（`worker/notifications/telegram.ts:24-31`）。
- 未配置邮件渠道时 `sendMail` 返回 `{ok:false}`，各调用方 `.catch` 吞掉，仅 `mail_provider_unavailable` 日志（`email.ts:185-190`）——验证码仍写入 D1（隐式「只记录不发送」，非设计分支）。

## 10. 缺口汇总（供 P1 设计对齐）

1. 用户侧站内通知收件箱（表、API、未读概念）完全缺失。
2. Telegram 无用户绑定，无 Webhook；通知一期只覆盖管理员 Telegram 单渠道 2 个事件。
3. 事件目录与实际入队白名单不一致（9 个 key 只有 2 个生效），`notification_digest_batches` 为死表，cooldown/digest 模式无实现。
4. 工单回复、公告、节点同步失败、系统异常、密码修改、Token 重置、激活、到期、续期均无事件发布点。
5. 模板分散三处（shared 内联、mail_templates 表、user-mail.ts 硬编码），无统一模板管理。
6. 生产 wrangler 无 cron trigger（scheduled 9 项任务的驱动缺位，需核实控制台配置）。
7. 用户邮件默认全关（总开关 false + 允许项 []），历史投递记录分散在 `user_mail_outbox`、`notification_outbox`、`mail_broadcasts`、`admin_mail_items`、`admin_test_deliveries` 五张表。
