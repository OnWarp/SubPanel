# P0 迁移测试与影子模式方案

> 统一通知中心重构 P0 交付物。定义新旧策略决策的影子对比方法（**不进行双重真实发送**）、迁移结果的数量与抽样校验方法、切换开关与回滚方案要点。只出方案，不执行。

## 0. 前置条件（P0 发现，必须先核实）

1. **生产 cron trigger 状态**：生产 `wrangler.jsonc` 无 `triggers.crons`（见 `p0-inventory.md` §6.3），scheduled 驱动的通知兜底投递、到期扫描、群发 job 是否在线上实际运行，取决于 Cloudflare 控制台的手工 cron 配置。影子与切换验证前必须先 `wrangler triggers` / 控制台核实，否则「新系统没投递」会被误判为策略不一致。
2. 邮件渠道（Resend/SMTP secret）与 Telegram Bot secret 的生产配置状态需先盘点（代码侧无默认凭据，未配置即静默不达）。
3. 生产 nodes 表当前为 0（订阅源已删），catalog 相关事件在影子对比中样本可能为零，属预期，不算缺陷。

## 1. 影子模式：新旧策略决策对比（不双重真实发送）

### 1.1 原则

- **旧链路继续是唯一真实发送方**，直到切换完成；新中心在影子阶段只「计算决策」并落日志，绝不调用 provider。
- 对每一次业务触发（活动事件 / 定时扫描 / 管理动作），旧代码产出「旧决策」，新中心在同一输入上产出「新决策」，两者以 (event_id, recipient, channel) 对账。

### 1.2 决策记录表（新增，影子阶段专用）

```sql
CREATE TABLE nc_shadow_decisions (
  event_id TEXT NOT NULL,          -- 与旧 outbox dedupe 前缀同源（activity event id / 扫描实例 id）
  event_key TEXT NOT NULL,         -- 新事件 ID
  recipient_id TEXT NOT NULL, channel TEXT NOT NULL,
  old_decision TEXT NOT NULL,      -- 'send' | 'skip:<reason>'
  old_reason TEXT,                 -- 旧三因子/开关命中的具体键
  new_decision TEXT NOT NULL,     -- 'send' | 'skip:<reason>'
  new_reason TEXT,
  match INTEGER NOT NULL,         -- old==new ? 1 : 0
  created_at INTEGER NOT NULL,
  PRIMARY KEY (event_id, recipient_id, channel)
);
```

- 插入点：旧决策在旧入队函数（`enqueueNotification` `worker/notifications/delivery.ts:13`、`enqueueUserMail`/`enqueueExpiringUserMail` `worker/notifications/user-mail.ts:131,155`）返回处旁路记录；新决策在兼容层读 `nc_policies` 计算后记录。
- skip 原因必须枚举（`master_off`、`item_disabled`、`user_opt_out`、`no_email`、`no_verified_target`、`rule_off`、`expired_window`），两边对齐后才能解释分歧。

### 1.3 对比指标与判定

- **决策一致率**：`match=1` 占比，按 (event_key × channel) 分桶。切换门槛：连续 7 天、每桶样本 ≥ N（建议 email ≥ 100，Telegram ≥ 20，样本不足的桶顺延观察）且一致率 ≥ 99.5%。
- **分歧抽样**：每天对每个 `match=0` 桶导出全量，人工复核 ≤20 条/桶，归类为：迁移错误（须修）、预期改进（新事件/新策略覆盖面不同，如新增事件默认关）、旧系统缺陷（如死配置 key 终于生效）。
- **渲染对比**：对一致决策中的 `send` 行，附加对比新旧模板渲染文本（不发送，仅比对字符串与哈希），抽样 20 条/事件/渠道；差异只允许出现在已声明的模板版本升级处。
- **量级对账**：每日汇总 `count(old send) vs count(new send)`、`count(old skip) vs count(new skip)`，偏差 > 0.5% 自动告警。

### 1.4 影子阶段的排除项

- 事务性邮件（验证码/重置/换邮箱）不走影子对比：它们不进策略矩阵，只做「切换后 24 小时送达率与失败率」对比。
- `subscription.fetch`、`user.login/admin.login` 等当前死配置事件，新中心必须保持 `live=0`（不投递）才算一致——**影子对比反向校验「不把死配置洗成已实现」**。

## 2. 迁移结果的数量与抽样校验

### 2.1 数量校验（每张映射表，迁移脚本内置，跑完输出报告）

按 `p0-legacy-mapping.md` §5.1 的映射，逐表执行计数断言（示例语义，D1 支持）：

| 校验项 | 断言 |
|---|---|
| `notification_connections` → `nc_channels` | `count(*)` 相等；`count(distinct id)` 相等 |
| `notification_targets` → `nc_targets` | 行数相等；`enabled=1` 行数相等；`verified_at IS NOT NULL` 行数相等 |
| `notification_rules` → `nc_policies(admin_target)` | 行数相等；`event_key` 全部命中 `nc_events.key` 映射表；`mode='immediate'`/`cooldown`/`digest` 各自计数相等 |
| `user_mail_preferences` → `nc_user_policies` | 行数相等；`opt_out` 总条目数 = 各行 `json_array_length` 之和；无行用户不产生新行（保持缺省订阅） |
| system_settings 三开关 → `nc_policies(site/event)` | 值一一对应（on/off 布尔语义不变） |
| 模板迁移 | `nc_templates` 中 9（telegram 内联）+ 3（mail_templates）+ 4（mailTexts）= 16 条版本 1 记录；渲染对比通过（§1.3） |
| outbox 历史归档 | `nc_delivery_log` 归档行数 = 旧表 `status IN ('sent','failed','cancelled','skipped')` 行数；`pending/sending` 行数在切换窗口内降为 0 后才允许退役旧消费者 |

### 2.2 抽样校验

- 每表随机抽 20 行（`ORDER BY random() LIMIT 20`），人工比对字段级映射（secret_ref 正则、address 格式、时区、outcome 枚举）。
- `credential_hash`/`bot_identity` 等敏感字段只校验存在性与哈希格式，不回显。
- 校验脚本可重复执行（幂等迁移 + 计数断言），P1 将其纳入 `migrations` 后置校验任务并在 CI 的 `npm run check` 外单独跑（需 D1 本地实例）。

## 3. 切换开关与回滚方案要点

### 3.1 开关设计（建议 system_settings，兼容层读取）

1. `nc.mode`：`off` → `shadow` → `dual_write`（新链路入队但不投递，影子继续）→ `primary`（新链路真实投递，旧链路停发）→ `cleanup`。
2. 渠道粒度开关：`nc.mode.email` / `nc.mode.telegram` / `nc.mode.inapp` 独立推进，单渠道可回退。
3. 旧开关在 `cleanup` 前保持只读兼容（`notifications_enabled`、`user_settings.user_mail_*` 由兼容层聚合回填）。

### 3.2 切换步骤（每渠道）

1. 影子达标（§1.3 门槛）→ 2. `dual_write`：新 outbox 开始入队，投递侧保持 dry-run（标记 `shadow_send`，不调 provider）→ 3. 二次对账 `dual_write` 的入队量与影子决策一致 → 4. `primary`：新链路真实发送；旧 outbox 停止入队，存量 pending/sending 由旧消费者清空（≤24h 过期窗口天然收敛）→ 5. 观察期 7 天（送达率、失败率、重试率对比旧基线）→ 6. `cleanup`。

### 3.3 回滚触发与动作

- 触发条件：观察期内真实投递失败率超过旧基线 2 倍、决策一致率跌破 99%、或发现任何用户可见的错误投递（内容/收件人错误）。
- 动作：`nc.mode.<channel>` 回拨到 `dual_write` 或 `off`（旧链路未退役前秒级恢复真实发送）；`nc_policies` 回滚为读旧 key 兼容路径（§6 of mapping doc）；模板回滚 = `nc_templates` 停用新版本、沿用版本 1。
- 数据回滚：迁移全部为 INSERT SELECT 幂等镜像，旧表在 `cleanup` 前不被修改或删除；任何一步可回到「只读旧表」状态。**P0 未发现 0044/0045/0056/0057/0059 的 down 迁移（`migrations/down/` 仅 0031–0034），因此回滚依赖「不删旧表」纪律，P1 新增迁移必须随附 down 脚本。**

### 3.4 与现有机制的衔接

- 新中心的投递仍复用现有 Workers 能力：scheduled 处理器模式（`worker/index.ts:16-28`）与请求内联投递模式（`worker/activity/events.ts:88-98`）二选一或并行，切换期保持与旧链路相同的「内联 + scheduled 兜底」双路径，避免回归。
- cron trigger 缺失问题（§0.1）在切换前必须解决，否则 `dual_write`/`primary` 的兜底投递不可用。
- 测试环境基线：`wrangler.test.jsonc` 已有 `*/15 * * * *` cron，影子模式的端到端演练先在 test 环境跑（`npm run test` 的 vitest 套件已有邮件/通知测试 hook，如 `setEmailVerificationDeliverer` `worker/accounts/email.ts:53`，P1 需为 Provider Registry 提供同等的测试注入点）。
