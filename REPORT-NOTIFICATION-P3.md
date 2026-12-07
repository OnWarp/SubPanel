# REPORT-NOTIFICATION-P3：统一通知中心 P3（Telegram 配置、绑定、用户偏好与投递记录）

分支 `task/notification-p3`，基底 main `3f3ace0`（P2 已合入）。方案原文 `~/workspace/user/files/SubPanel-Notification-Center.md` 在本机不存在（`~/workspace/user/files/` 目录缺失），本阶段按 P3 执行简报 + P0 盘点文档 + P1/P2 代码实读执行；凡涉及方案措辞处均以简报转述为准。以下只写事实与验证数字。

## 交付内容

1. **Telegram Provider（方案 §8/§10）** `worker/notifications/core/telegram-provider.ts`，注册进 P1 Provider Registry（id `telegram`，capabilities `{text, retryAfter, test}`，含 validateConfig / resolveRecipient / render / send / test）。Bot Token 与 Webhook Secret 只以 **secret 引用名** 存在 `notification_channels.config`（默认 `TELEGRAM_BOT_TOKEN` / `TELEGRAM_WEBHOOK_SECRET`），运行时从 Worker env 解析；密钥不入 D1、不进日志、不进 API/MCP 响应、不进前端（单测断言 channels 列表 JSON 不含密钥值）。validateConfig 只做格式校验（引用名格式、token 值格式、bot 用户名格式、secret 长度），不发起任何真实 Bot API 调用；新渠道迁移 seed 为 **禁用**。
2. **绑定流程（方案 §10）** `worker/notifications/telegram-binding.ts` + 用户路由：绑定令牌为 32 字节随机数的 64 位 hex（不可预测），只存 SHA-256 哈希，有效期 10 分钟，单次原子消费（`UPDATE ... WHERE consumed_at IS NULL AND expires_at>?`，meta.changes 判胜负，防重放）；新令牌签发使旧令牌失效。一个 Telegram 身份绑定一个站点账户（`chat_id UNIQUE`），一个账户绑定一个 TG 身份（`user_id` PK），冲突明确拒绝（`chat_bound_to_other` / `user_bound_to_other`，webhook 回复明确报错，绝不静默转移）。解绑删除绑定、作废未消费令牌，并把该用户待投递 TG 任务置为 `cancelled`。绑定状态展示在用户端「通知偏好」顶部渠道绑定状态区（生成绑定链接 / 已绑定信息 / 解绑）。
3. **Webhook（方案 §10）** `worker/notifications/telegram-webhook.ts` 挂在 `POST /api/telegram/webhook`（公开，在 originGuard 中豁免——Telegram 不带 Origin 头，改用 secret token 认证）：校验 `X-Telegram-Bot-Api-Secret-Token`（常量时间比较，密钥在请求时从 Worker secret 读取，轮换后旧密钥立即失效）、私聊类型、`/start <token>` 形態；按 `update_id` 去重（`notification_telegram_webhook_updates` PK，重放返回 `duplicate:true`）；其他消息只 200 应答、不入业务库。
4. **用户偏好（方案 §6）** 8 个业务事件的 supportedChannels 加入 `telegram`（事务性事件保持 email only）；迁移 0063 为 8 个业务事件 × telegram 种子策略 `opt_out`。管理员 `disabled` 的组合在用户端矩阵隐藏且 PUT 返回 409、待投递取消（沿用 P1/P2 机制，单测覆盖）。
5. **投递记录（方案 §12）** TG 投递走统一 Outbox：`notification_deliveries` / `notification_delivery_attempts`；429 遵守 `parameters.retry_after`（`retryAfterMs` 优先于退避表），临时错误指数退避+抖动（P1 `backoffDelay`），400/403/404 永久错误不自动重试；管理端「投递记录」标签页渠道筛选新增 Telegram，可查状态与手动重试。
6. **管理端配置** 「通知渠道」标签页对 telegram 渲染专属表单（Bot Token 引用名 / Webhook Secret 引用名 / Bot 用户名 / 启用开关 / 注册 Webhook 按钮）；保存走既有 `centerChannelUpdate`（保存前 validateConfig，422 拒绝非法配置）；新增 Admin Action `notification_center_telegram_webhook_register`（219→220）调用 setWebhook，缺密钥时 409、不发请求。

## 迁移 0063_notification_center_p3.sql

新表 `notification_telegram_bindings`（user_id PK + chat_id UNIQUE）、`notification_telegram_bind_tokens`（token_hash PK）、`notification_telegram_webhook_updates`（update_id PK）；种子 telegram 渠道（enabled=0，config 为引用名）与 8 条 telegram 策略。本地 SQLite 验证：可重复应用（幂等）、down 脚本完整回滚（三表删除、渠道与策略行清除）。只在本地验证，未对生产 D1 应用。

## 验证结果（全部本地执行）

- `npm run check`（已删 .dev.vars）：0 错误（wrangler types、220 Admin Action 校验、executor boundary、permission expansion 锁定新 action、tsc、oxlint 91 warnings 均为既有 set-state-in-effect 类）。`npm run check:patterns`：通过。
- 全量 `npm test`（删 .dev.vars）：117 文件 / 905 通过 / 1 skipped，0 失败。新增 `development/tests/worker/notification-center-p3.test.ts` 8 用例全过：渠道 seed 禁用且 config 仅含引用名；validateConfig 纯格式校验（断言全程无出站调用）、坏引用 422；令牌一次性/短时/不可预测/原子消费/过期失效；webhook 错密钥 401、update_id 去重、私聊与 /start 过滤、双向冲突明确拒绝；TG 投递走统一 outbox（sent / 429 Retry-After=120s 生效 / 403 永久失败不重试）、管理端投递记录可查 telegram；解绑取消待投递且新 emit 跳过；偏好矩阵 telegram 开关与管理员禁用隐藏+409；setWebhook 注册 action（缺密钥 409 不出站，有密钥走 mock 200，密钥只出现在出站调用里、D1 config 不含密钥）。受影响既有单测（notification-center / p2、notifications 表清单、d1-foundation 迁移清单与 D1_TABLES、admin-permission-expansion 113→114、admin-route-inventory、mcp-stage2）全部通过。
- Playwright（本地 Worker，真实发送一律 mock；e2e harness `.dev.vars` 生成器新增假的 TELEGRAM_BOT_TOKEN 与随机 TELEGRAM_WEBHOOK_SECRET，均为本地随机值，非任何真实 Bot）：
  - notification-center.spec.ts 3/3 通过（新增用例：管理端 Telegram 配置表单、绑定链接生成、webhook 错密钥 401 + 正确密钥 /start 绑定成功 + update_id 去重 + 令牌重用拒绝、偏好页绑定状态展示与解绑）。
  - notifications.spec.ts 1/1、user-settings-stage4.spec.ts 5/5 通过（各自独立 fresh D1 单独跑；多 spec 共享一次 runSuite 会因 admin 已存在 409，属既有 harness 行为，非本线引入）。

## 已知限制（不阻塞，写明）

- **Bot Token 待 Roye 提供**：本机与仓库均无任何既有 Telegram Bot Token，P3 不凭空编造。全部流程与配置界面已建成，真实发送与 setWebhook 注册均用 mock 验证。上线后真实联调（填入真实 Token、注册 Webhook、绑一个真实账号收一条测试通知）须 Roye 提供 Bot Token 后另做——这是下一步待她的动作。
- **生产无 cron trigger（P0 已核实）**：TG 的 Outbox 异步消费在本地验证；生产 scheduled 未配置，trigger 补齐须 Roye 另定，本线未动生产配置、未擅自补 trigger。
- Telegram 渠道默认禁用：管理员未启用前不产生任何 TG 投递；旧链路（0045 管理员 Telegram、user_mail 等）一律保留未动，新旧并存期间无双重发送（telegram 无旧生产者，天然不双发）。
- 方案原文文件在本机缺失，未能逐字回读 §10/§6/§12/§16/§17；实现以 P3 简报条款为准，与 P1/P2 既有机制（策略矩阵、outbox、模板解析）对齐。

## 变更文件

- 新增：migrations/0063_notification_center_p3.sql、migrations/down/0063_notification_center_p3.down.sql、worker/notifications/core/telegram-provider.ts、worker/notifications/telegram-binding.ts、worker/notifications/telegram-webhook.ts、development/tests/worker/notification-center-p3.test.ts、REPORT-NOTIFICATION-P3.md。
- 修改：worker/notifications/core/{providers,events,routes}.ts、worker/notifications/center-admin-actions.ts、worker/{app.ts,app-env.ts}、worker/platform/http.ts（webhook 路径 originGuard 豁免）、src/features/notifications/NotificationCenterPage.tsx、src/features/user/notification-preferences.tsx、development/test-e2e.mjs、development/tests/browser/notification-center.spec.ts、development/tests/worker/{d1.ts,d1-foundation.test.ts,notifications.test.ts,notification-center.test.ts,admin-permission-expansion.test.ts}、development/tests/fixtures/{admin-tools.json,admin-action-mapping.json}。
- Admin Action：219 → 220（notification_center_telegram_webhook_register；MCP 同构生成）。

DONE-NOTIFICATION-P3
