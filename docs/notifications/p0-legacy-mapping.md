# P0 旧配置映射与迁移计划（方案 §14 第 1 步）

> 统一通知中心重构 P0 交付物。本文建立「旧 ID → 新 ID」的全量映射，并给出新增兼容 Schema 建议与各类数据的迁移路径。**只出方案，不执行迁移；本文中的 SQL 均为 P1 实施草案，未在任何环境运行。**
> 旧 ID 与代码位置以 `p0-inventory.md` 的实查为准。

## 1. 新 ID 体系约定（建议）

- 事件 ID：`<域>.<对象>.<动作>` 小写点分（沿用现有 activity/notification key 的命名习惯）。
- 渠道 ID：`inapp` / `email` / `telegram`（首期三个，见方案）。
- 模板 ID：`<事件ID>:<渠道>` 或独立模板 key + 版本号。
- 新表统一加 `nc_` 前缀（notification center），避免与旧表混用。

## 2. 事件 ID 映射（旧 → 新）

### 2.1 Telegram 通知事件目录（`shared/notification-events.ts:13-26`，9 个 key）

| 旧 ID | 现状 | 新事件 ID | 备注 |
|---|---|---|---|
| `user.registered` | live（入队白名单内） | `account.registered` | 保持 details.registrationMethod（invite/email） |
| `plan.created` | live | `plan.created` | ID 不变；resourceId=planId |
| `admin.login` | 死配置（入队被 `delivery.ts:14` 过滤） | `account.login`（合并，role 作为事件属性） | 或保留两个 ID，P1 定夺；建议合并并在 payload 带 `role` |
| `user.login` | 死配置 | `account.login`（同上） | 同上 |
| `user_plan.assigned` | 死配置（Telegram 侧） | `user_plan.assigned` | 用户邮件侧同名，见 2.2 |
| `user_plan.redeemed` | 死配置 | `user_plan.redeemed` | 同上 |
| `user_plan.revoked` | 死配置 | `user_plan.revoked` | 同上 |
| `subscription.fetch` | 死配置 | `subscription.fetch`（P1 再决定是否进通知中心；量大，建议默认仅 digest/cooldown 模式开放） | outcomes: returned/empty/not_modified/denied/failed |
| `user_plan.expiring` | 目录中有、Telegram 侧死配置；用户邮件侧经定时扫描实际生效 | `user_plan.expiring` | 触发源是扫描而非活动事件，新事件由扫描发布点直接 emit |

### 2.2 用户邮件项（`shared/user-settings-registry.ts:9-14` → `worker/notifications/user-mail.ts:102-122`）

| 旧 item ID | 旧文案 key | 新事件 ID | 新模板 ID（email） |
|---|---|---|---|
| `user_plan.expiring` | `mailTexts['user_plan.expiring']`（硬编码） | `user_plan.expiring` | `user_plan.expiring:email` |
| `user_plan.assigned` | `mailTexts['user_plan.assigned']` | `user_plan.assigned` | `user_plan.assigned:email` |
| `user_plan.redeemed` | `mailTexts['user_plan.redeemed']` | `user_plan.redeemed` | `user_plan.redeemed:email` |
| `user_plan.revoked` | `mailTexts['user_plan.revoked']` | `user_plan.revoked` | `user_plan.revoked:email` |

三个因子（站点开关 / 管理允许项 / 用户 opt-out）在新体系中分别落位：站点开关 → `nc_policies` 的站点级策略；管理允许项 → 默认策略模板；用户 opt-out → 用户级策略覆盖。语义必须保持「无行 = 订阅」。

### 2.3 事务性邮件（不进策略矩阵，作为独立事务模板保留）

| 旧流程 | 代码位置 | 新事务模板 ID |
|---|---|---|
| 注册验证码（purpose `register`） | `worker/accounts/registration.ts:110` | `tx.account.verification`（参数 purpose） |
| 绑定邮箱（`bind_email`） | `worker/accounts/email-binding.ts:47` | 同上 |
| 更换邮箱（`change_email`） | `worker/accounts/email-change.ts:45` | 同上 |
| 密码重置（`reset_password`） | `worker/accounts/public-routes.ts:193` | `tx.account.password_reset`（沿用 `verification` 变量渲染） |
| 换邮箱后旧邮箱通知 | `worker/accounts/email-change.ts:83-89` | `tx.account.email_changed_notice` |

防枚举与冷却语义（60s、已注册静默、仅已验证邮箱发重置）必须在事务模板的投递前置条件中原样保留，不进用户偏好。

### 2.4 管理员邮件运营（建议进事件中心或保留为独立 job）

| 旧入口 | 代码位置 | 新 ID |
|---|---|---|
| 群发（新版 job 队列） | `worker/admin/mail-jobs.ts:74-201`，表 `admin_mail_jobs/admin_mail_items` | `job.mail.broadcast`（保留 job 结构，发送走新 Provider Registry；事件 ID 仅作记录用） |
| 群发（旧版同步 `broadcast()`） | `worker/admin/service.ts:35-52`，表 `mail_broadcasts` | 并入上项；旧表转历史归档 |
| 订阅到期提醒 `expiryReminders`（target=expiring） | `worker/admin/service.ts:57-76`，表 `user_subscription_reminders` | `subscription.expiring` 事件（区别于 `user_plan.expiring`：面向订阅而非套餐实例） |
| 测试邮件 `mail_test_create` | `worker/accounts/mail-test-action.ts:9-20` | `job.mail.test`（保留幂等记录表 `admin_test_deliveries`） |
| Telegram 目标测试 | `worker/notifications/admin-actions.ts:205-246` | `job.telegram.test`（共用 `admin_test_deliveries`） |

### 2.5 尚无事件、P1 需新建发布点的业务动作（方案 §4 已列）

`account.password_changed`（`worker/accounts/account-routes.ts:45`、`worker/accounts/admin-actions.ts:324,353`）、`account.login_anomaly`（需先建异常判定）、`user_plan.activated`（`p5_instance_activations`）、`user_plan.expired`、`user_plan.renewed`（`worker/plans/service.ts:446,467`）、`user_plan.token_reset`（`worker/plans/admin-remainder.ts:663,707`）、`ticket.replied`（`worker/tickets/service.ts:140-158`）、`notice.published`（`worker/tickets/admin-actions.ts:42-97`）、`catalog.sync_failed`（`worker/catalog/refresh-jobs.ts:138-168` 等）、`system.error`（`worker/app.ts:171-188`）。**在 P1 发布点落地前，这些事件一律视为未实现，不得在 UI 展示为可用。**

## 3. 模板 ID 映射

| 旧模板 | 位置 | 新模板 ID |
|---|---|---|
| `notification-events.ts` 内联 Telegram 模板（9 个） | `shared/notification-events.ts:13-26` | `<事件ID>:telegram`，迁入 `nc_templates`，版本 1 即当前文案 |
| `notification_rules.template`（自定义覆盖） | 0045 表 | 迁入 `nc_policies.template_override`（按 target+event） |
| `mail_templates('verification')` | `worker/admin/templates.ts:4` + 0010 表 | `tx.account.verification` |
| `mail_templates('expiry_reminder')`（订阅到期） | `worker/admin/templates.ts:5` | `subscription.expiring:email` |
| `mail_templates('broadcast')` | `worker/admin/templates.ts:6` | `job.mail.broadcast`（模板正文即 job 快照来源） |
| `user-mail.ts` `mailTexts`（4 项硬编码） | `worker/notifications/user-mail.ts:102-122` | `<事件ID>:email`（见 2.2），迁移时以现有中文文案为版本 1 默认值 |

## 4. 配置/设置 key 映射

| 旧 key（system_settings） | 默认 | 新落位 |
|---|---|---|
| `notifications_enabled` | 关 | `nc_policies` 站点级总开关（建议 key `nc.master_enabled`），或保留原 key 由兼容层读取 |
| `user_settings.user_mail_enabled` | false | 站点级 email 渠道策略 |
| `user_settings.user_mail_items` | [] | 事件级默认策略（哪些事件允许 email 投递给用户） |
| `mail_provider` / `mail_from` | smtp / 空 | `nc_providers`（email 渠道 provider 配置，`from` 为渠道属性） |
| `mail_smtp_host/port/user/pass` | 空 | 同上（生产仍建议走 secret 引用，明文路径保留 `REQUIRE_WORKER_SECRETS` 禁令） |
| `mail_smtp_url_ref` / `mail_resend_api_key_ref` | — | 同上，secret 引用机制原样保留（`MCP_MAIL_*` 变量名不变） |
| `reminder_days` | 3 | `subscription.expiring` 事件的策略参数 |
| Worker secrets `RESEND_API_KEY` / `SMTP_URL` / `MAIL_FROM` | — | 不迁移，Provider Registry 直接沿用同一 secret 名 |
| `TELEGRAM_BOT_*` 动态 secret | — | 不迁移，Telegram provider 沿用 `secretReference` 正则（`worker/notifications/telegram.ts:7`） |
| `user_mail_preferences.opt_out_json` | 无行=订阅 | `nc_user_policies`（用户级 per-event opt-out；**保持缺省订阅语义**，迁移时无行用户不生成行） |
| `notification_connections/targets/rules`（0045 三表） | 空 | 管理员 Telegram 渠道绑定 + 规则：`nc_targets`/`nc_policies` 管理员域（见 §5） |
| `shared/user-settings-registry.ts` 中通知相关 UI 定义项（`notifications_enabled` 只读、`notification_targets/rules` 只读计数、mail 凭据只读状态、`mine.show_notification_prefs_entry`） | — | 兼容层继续从新表聚合这些只读视图，key 不变，避免前端/设置文档大改 |

## 5. 数据库表映射与新增兼容 Schema 建议

### 5.1 旧表 → 新表

| 旧表 | 新表 | 迁移内容 |
|---|---|---|
| `notification_connections` | `nc_channels`（管理员渠道） | channel='telegram' 行：id、name、secret_ref、version、verified_at、credential_hash、bot_identity 原样映射 |
| `notification_targets` | `nc_targets` | address → telegram chat_id；enabled/address_version/verified_at/verified_connection_version 原样 |
| `notification_rules` | `nc_policies`（管理员 target 域） | (target_id,event_key) → (target_id, 新事件ID)；outcome/mode/interval/time_zone/template → 策略字段。**注意：mode 为 cooldown/digest 的行当前无实现，迁移时保留配置但标记 `pending_feature`** |
| `notification_outbox` | `nc_outbox`（或归档表 `nc_outbox_legacy`） | 历史投递记录转 `nc_delivery_log`；pending/sending 行在切换窗口内由旧消费者清空后才切换 |
| `notification_digest_batches` | 不迁移 | 死表（无代码读写），P4 清理阶段直接 DROP |
| `user_mail_preferences` | `nc_user_policies` | (user_id, item) opt-out → (user_id, 新事件ID, channel='email', opt_out)；无行不迁移 |
| `user_mail_outbox` | `nc_delivery_log` + 切换窗口清空 | 同 notification_outbox 处理 |
| `mail_broadcasts` / `admin_mail_jobs` / `admin_mail_items` | 保留原表（运营 job 域），投递结果字段不动 | 仅把发送路径切到 Provider Registry |
| `admin_test_deliveries` | 保留 | 双渠道测试共用，不改 |
| `user_subscription_reminders` | 保留（`subscription.expiring` 去重仍需要）或并入事件 dedupe | P1 决定；建议保留 |
| `email_verifications` | 保留 | 事务域不动 |

### 5.2 新增兼容 Schema 建议（P1 草案，不执行）

```sql
-- 事件目录（含 outcomes/payload schema 版本），替代 shared/notification-events.ts 硬编码
CREATE TABLE nc_events (
  key TEXT PRIMARY KEY, domain TEXT NOT NULL, label TEXT NOT NULL,
  outcomes TEXT NOT NULL, payload_version INTEGER NOT NULL DEFAULT 1,
  live INTEGER NOT NULL DEFAULT 0,           -- 未实现的发布点不得置 1
  created_at INTEGER NOT NULL
);
-- 策略：站点级 / 事件级 / 用户级 / 管理员目标级统一表达
CREATE TABLE nc_policies (
  scope TEXT NOT NULL CHECK (scope IN ('site','event','user','admin_target')),
  scope_id TEXT, event_key TEXT, channel TEXT NOT NULL,
  enabled INTEGER NOT NULL DEFAULT 0, params TEXT CHECK (json_valid(params)),
  PRIMARY KEY (scope, scope_id, event_key, channel)
);
-- 用户渠道绑定（首期 telegram 用户绑定 + email 地址从 users 表派生）
CREATE TABLE nc_user_channels (
  user_id TEXT NOT NULL, channel TEXT NOT NULL, address TEXT NOT NULL,
  verified_at INTEGER, enabled INTEGER NOT NULL DEFAULT 0,
  PRIMARY KEY (user_id, channel)
);
-- 模板与版本
CREATE TABLE nc_templates (
  event_key TEXT NOT NULL, channel TEXT NOT NULL, version INTEGER NOT NULL,
  subject TEXT, body TEXT NOT NULL, updated_by TEXT, updated_at TEXT NOT NULL,
  PRIMARY KEY (event_key, channel, version)
);
-- 统一 Outbox（投递队列）
CREATE TABLE nc_outbox (
  id INTEGER PRIMARY KEY, event_key TEXT NOT NULL, event_id TEXT NOT NULL,
  recipient_type TEXT NOT NULL CHECK (recipient_type IN ('user','admin_target')),
  recipient_id TEXT NOT NULL, channel TEXT NOT NULL,
  dedupe_key TEXT NOT NULL UNIQUE, snapshot TEXT NOT NULL CHECK (json_valid(snapshot)),
  status TEXT NOT NULL DEFAULT 'pending', attempts INTEGER NOT NULL DEFAULT 0,
  next_attempt_at INTEGER NOT NULL, expires_at INTEGER NOT NULL,
  lease_until INTEGER, delivered_at INTEGER, created_at INTEGER NOT NULL
);
-- 投递历史（替代五张表分散记录的查询视图）
CREATE TABLE nc_delivery_log (...);  -- P1 细化
```

兼容层建议：

1. `shared/notification-events.ts` 保留为只读目录来源，由构建脚本从 `nc_events` 生成或反向同步，保证 `isNotificationEvent` 等旧接口不变。
2. 旧 HTTP 路由（`/api/admin/system/notifications/*`、`/system/mail`）与 MCP action id 原样保留，内部改写为新表（P4 再决定清理）；204 Action 注册表数量校验（`check-admin-actions.mjs`）必须在每次改动后通过。
3. `user_settings.user_mail_enabled`/`user_mail_items` 两个 system_settings key 由兼容层从 `nc_policies` 聚合回填，旧前端与设置文档无感。

## 6. 迁移计划（分步，全部待 P1+ 执行）

1. **建表**（新增迁移，不动旧表）：`nc_events/nc_policies/nc_user_channels/nc_templates/nc_outbox/nc_delivery_log` + `nc_events` 目录数据（9 个旧 key + 新事件占位，`live=0`）。
2. **配置迁移**（幂等 INSERT SELECT，可重跑）：
   - `notification_connections/targets/rules` → `nc_channels/nc_targets/nc_policies`（管理员 Telegram 域）。
   - `user_mail_preferences` → `nc_user_policies`（用户 opt-out，保持无行=订阅）。
   - `user_settings.user_mail_enabled`、`user_mail_items`、`notifications_enabled` → `nc_policies` 站点/事件级。
   - `mail_provider/from` 与 secret 引用 key → `nc_providers`。
   - 模板：内联 Telegram 模板 + `mail_templates` 3 key + `mailTexts` 4 项 → `nc_templates` 版本 1。
3. **双写灰度**：业务发布点先接新事件总线（影子模式见 `p0-migration-test.md`），旧链路继续真实发送。
4. **切换**：按渠道分批（email → telegram → inapp），每批：旧 outbox 清空 → 兼容层改读新表 → 观察期。
5. **历史归档**：`notification_outbox`/`user_mail_outbox` 已终结行（sent/failed/cancelled/skipped）转 `nc_delivery_log` 归档分区；pending/sending 行在切换窗口内由旧消费者清空后才切换。
6. **清理**（P4）：DROP `notification_digest_batches`（死表）；旧表与旧入口的退役清单见 §5.1 与 `p0-inventory.md` §10。

回滚要点：每步迁移前保留旧表原样（只读镜像），兼容层读旧写新可一键切回；`nc_policies` 迁移用 INSERT SELECT 幂等，回滚即恢复旧 key 读取路径。

## 7. 旧发送入口与旧设置完整性核对

对照 `p0-inventory.md` §2–§4，旧发送入口共 8 个（`sendMail` 5 个调用方 + Telegram `channel.send` 2 处 + 事务 deliverer hook 1 处）、旧设置 key 共 11 个 system_settings 项 + 2 个 secret 引用 + 3 个 Worker secret + `TELEGRAM_BOT_*` 动态引用，全部纳入 §2–§5 映射，无遗漏。
