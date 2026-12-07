# 旧 ID → 新 ID 映射终版（P4 核对）

> 统一通知中心重构 P4 交付物。按 `p0-legacy-mapping.md` 逐类核对旧事件、模板、发送入口、设置和历史记录的映射完整性，并给出每一项的最终落位。凡代码里没有的能力一律记为「未实现」，不写成可用。
> 状态标记：✅ 已迁移并接线 / 🔁 已映射、旧链路保留为回滚备份 / 🗑 已退役清理 / ➖ 死配置，不迁移（未实现）。

## 1. 事件 ID 映射终版

| 旧事件 / 旧 item | 旧位置 | 新事件 ID | 状态 | 终版说明 |
|---|---|---|---|---|
| `plan.created`（live） | `shared/notification-events.ts:19` | `plan.created` | 🔁 | ID 不变；旧 0045 Telegram 链路接入生产者开关（0065 种子 shadow，P4），unified 时走 `emitNotification({recipients:[{type:'admins'}]})` |
| `user.registered`（live） | `shared/notification-events.ts:17` | `user.registered` | 🔁 | 同上；`registrationMethod` 进 payload |
| `user_plan.assigned` / `user_plan.redeemed` / `user_plan.revoked` | `user-settings-registry.ts` + `user-mail.ts` | 同名 | 🔁 | P2 接入生产者开关（email）；P3 起支持 telegram；旧入队按模式跳过，无双发 |
| `user_plan.expiring` | 定时扫描 `user-mail.ts:155` | `user_plan.expiring` | 🔁 | P2 接入生产者开关；unified 时由扫描直接 emit（幂等键 `nc-user-mail:user_plan.expiring:{id}:{expiresAt}`） |
| `admin.login` / `user.login`（死配置） | `shared/notification-events.ts:14-15` | 无 | ➖ | 旧入队白名单从未放行（`delivery.ts:14` 过滤）；P0 实查为死配置。未注册进统一中心（不得把死配置洗成已实现）。若未来要做异常登录通知，须先建异常判定，再按新 ID（如 `account.login`）注册 |
| `subscription.fetch`（死配置） | `shared/notification-events.ts:25` | 无 | ➖ | 同上死配置，量级大，不迁移；需要时再按 digest/cooldown 模式设计 |
| `expiry_reminder` 邮件（订阅到期提醒） | `mail_templates` + `admin/service.ts:57` | `subscription.expiring` | 🔁 | P2 迁移模板 + 生产者开关（email） |
| `broadcast`（群发） | `mail_templates` + `admin_mail_jobs` | `mail.broadcast` | 🔁 | 事件与模板已就位（P2）；job 结构保留独立域，发送路径仍走旧 job（P0 映射允许），接线留 P5 |
| 注册/绑定/换邮箱/重置验证码 | `accounts/email.ts` 等 | `account.verification` / `account.password_reset` | 🔁 | 事务型事件（P1），策略恒 required、不受偏好影响；旧事务链路原样保留 |
| 换邮箱后旧邮箱通知 | `accounts/email-change.ts:87` | 无独立事件 | ➖ | 事务性硬编码通知，P0 映射建议 `tx.account.email_changed_notice`，未注册（未实现），保留旧路径 |
| 密码修改 / 异常登录 / 激活 / 到期 / 续期 / Token 重置 / 工单回复 / 公告推送 / 节点同步失败 / 系统异常 | 无 | 无 | ➖ | P0 实查全部未实现；统一中心未注册，UI 不展示为可用 |

## 2. 模板 ID 映射终版

| 旧模板 | 新模板 | 状态 | 说明 |
|---|---|---|---|
| 9 个内联 Telegram 模板（`notification-events.ts`） | `notification_templates` 各事件主模板 v1（0061 种子） | 🔁 | 旧内联模板继续服务旧 0045 链路（`renderNotification`），unified 用新模板 |
| `notification_rules.template`（自定义覆盖） | 无自动迁移 | 🔁 | 仅作用于旧链路目标；统一中心的渠道覆盖模板在「通知模板」页维护（`notification_center_template_update`） |
| `mail_templates('verification')` / `('expiry_reminder')` / `('broadcast')` | `account.verification` / `subscription.expiring` / `mail.broadcast` 模板 v1（0062 导入，幂等） | 🔁 | `mail_templates` 表保留为旧链路与回滚备份，不删 |
| `user-mail.ts` `mailTexts` 4 项硬编码 | `notification_templates` `<事件>:email` v1（0061 种子） | 🔁 | 硬编码继续服务旧链路；unified 走新模板 |
| 换邮箱旧邮箱通知硬编码 | 无 | ➖ | 保留旧路径 |

## 3. 发送入口映射终版（P0 盘点 8 处）

| # | 旧发送入口 | 位置 | 状态 | 说明 |
|---|---|---|---|---|
| 1 | 验证码邮件 deliverer | `accounts/email.ts:248`（`sendMail`） | 🔁 | 事务域保留；统一中心同用 `sendMail`（email provider） |
| 2 | 密码重置邮件 | `accounts/email.ts:263` | 🔁 | 同上 |
| 3 | 换邮箱旧邮箱通知 | `accounts/email-change.ts:87` | 🔁 | 保留 |
| 4 | 用户套餐邮件 | `notifications/user-mail.ts:311` | 🔁 | 生产者开关（P2）：unified 改走 emitNotification，旧入队跳过 |
| 5 | 管理群发 job | `admin/mail-jobs.ts:154` | 🔁 | 独立 job 域保留（P0 映射 2.4），P5 再评估接线 |
| 6 | 旧 Telegram 出站 | `notifications/delivery.ts`（`channel.send`） | 🔁 | 生产者开关（P4）：unified 改走 emitNotification（管理员受众），旧入队跳过 |
| 7 | Telegram 目标测试 | `notifications/test-delivery.ts` | 🔁 | 旧链路测试入口保留 |
| 8 | Telegram Webhook 回复 | `notifications/telegram-webhook.ts`（P3 起） | ➖ | 绑定流程专用，非业务通知入口 |

统一中心自身的 email provider 也调用 `sendMail`（`core/providers.ts:78`）——同一传输层、不同策略与队列，切换无双重发送（单测断言）。

## 4. 设置 key 映射终版

| 旧 key | 新落位 | 状态 | 说明 |
|---|---|---|---|
| `notifications_enabled` | 旧 0045 链路总开关 | 🔁 | 旧链路保留读取；unified 模式下旧链路不入队，该开关只影响 shadow/legacy 模式 |
| `user_settings.user_mail_enabled` / `user_mail_items` | 旧链路三因子 | 🔁 | 兼容层继续读取（`user-mail.ts`）；统一中心对应渠道启用 + 策略矩阵 |
| `mail_provider`/`mail_from`/smtp 四项/secret 引用 | 统一 email provider 复用同一配置 | 🔁 | 不迁移，`system_mail_list/update` 输出不含任何密钥值 |
| `reminder_days` | `subscription.expiring` 提醒窗口 | 🔁 | 旧 job 与 unified emit 共用 |
| `user_mail_preferences.opt_out_json` | `notification_preferences`（0062 幂等迁移） | 🔁 | 新表为唯一数据源（P2）；旧表保留为回滚备份，不再写 |
| `TELEGRAM_BOT_*` / `MCP_MAIL_*` secret 引用 | telegram 渠道 config 只存引用名 | 🔁 | 密钥值只存在于 Worker secret，D1/API/MCP/前端均不可读（单测断言） |

## 5. 历史记录与表映射终版

| 旧表 | 新表 / 处理 | 状态 | 说明 |
|---|---|---|---|
| `notification_digest_batches` | 迁移 0065 `DROP TABLE` | 🗑 | P0 实查死表（建表起零代码读写，全库 grep 仅 0045 建表与 0065 清理）；down 脚本按 0045 原样可恢复 |
| `notification_connections/targets/rules`（0045 三表） | 保留，无自动迁移 | 🔁 | 旧 targets 只有 chat 地址、无用户身份，无法映射到统一中心的 per-user 模型；unified 后管理员改走 P3 绑定流程（`notification_telegram_bindings`）。旧配置 UI 嵌入「高级设置」页 |
| `notification_outbox` | 保留在原表 | 🔁 | 旧 Telegram 投递历史；收件人模型（target）与统一投递（user）不同构，不归档进 `notification_deliveries`；清理随旧链路退役（P5） |
| `user_mail_outbox` | 终态行已归档为统一投递记录（0062，幂等键 `legacy-user-mail:<id>`） | 🔁 | pending/sending 行由旧消费者按 24h 窗口收敛；表保留 |
| `user_mail_preferences` | → `notification_preferences`（0062） | 🔁 | 旧表保留为回滚备份，不再写 |
| `mail_templates` | 内容导入统一模板（0062） | 🔁 | 表保留为旧链路（验证码/群发/订阅提醒）数据源与回滚备份 |
| `user_subscription_reminders` | 保留 | 🔁 | `subscription.expiring` 双链路共用的去重表 |
| `mail_broadcasts` / `admin_mail_jobs` / `admin_mail_items` / `admin_test_deliveries` | 保留 | 🔁 | 运营 job 域，不改 |
| `email_verifications` | 保留 | 🔁 | 事务域不动 |

## 6. P4 实际清理与保留清单

- 已清理：`notification_digest_batches`（0065 DROP + down 可恢复）；无引用的死代码 `src/features/user/mail-preferences.tsx`（P2 起被统一偏好页取代，全仓无 import）。
- 明确不清理（未验证完 / 生产依赖）：8 处旧发送入口、旧 0045 三表与配置 UI、旧设置 key、旧偏好/模板/Outbox 表——生产尚未切换 unified（cron trigger 待 Roye 决定，见 `p4-switch-runbook.md` §5），旧链路仍是唯一真实发送方与回滚路径。退役清单移交 P5。
