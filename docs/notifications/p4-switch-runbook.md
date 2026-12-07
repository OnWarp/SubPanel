# 通知中心 P4：生产者切换操作手册与回滚步骤

> 统一通知中心重构 P4 交付物。适用范围：管理员在「通知中心 → 高级设置」按事件 × 渠道把生产者从旧链路切到统一中心（unified），以及一键回滚。
> 前置阅读：`docs/notifications/p0-migration-test.md`（影子对比方法）、`docs/notifications/legacy-id-mapping-final.md`（ID 映射终版）。

## 1. 机制概览

- 开关存于 D1 表 `notification_producer_modes`（event_key × channel_id → `legacy` / `shadow` / `unified`），迁移 0062（邮件 5 项）与 0064（管理员 Telegram 2 项）种子为 `shadow`。
- 三态语义（任一模式下都不产生双重真实发送）：
  - `legacy`：只有旧链路真实发送，不记录对比。
  - `shadow`：旧链路仍是唯一真实发送方；统一中心对同一输入只计算策略决策并写入 `notification_shadow_decisions`（`send`/`skip:<reason>` + `match`），绝不调用 provider。
  - `unified`：本次触发改走 `emitNotification`（统一 Outbox），旧入队完全跳过。
- 管理端入口：`/notifications/advanced`「生产者切换与回滚」。操作走 Admin Action `notification_center_producer_mode_update`（HTTP `PATCH /api/admin/notifications/producer-modes`，MCP 同名 tool），逐事件 × 渠道独立切换。
- 门禁：目标渠道未启用时切 `unified` 返回 409（防止静默停发）；切回 `shadow`/`legacy`（回滚）无任何前置条件。

## 2. 切换前：影子对比达标判定

按 `p0-migration-test.md` §1.3 的方法观察「高级设置」页的每桶统计（`notification_center_shadow_mismatches_list` 提供最近分歧明细）：

1. **样本量**：连续观察期内每 (event × channel) 桶样本 email ≥ 100、telegram ≥ 20（样本不足顺延观察）。
2. **一致率**：`shadowMatched/shadowTotal ≥ 99.5%`。
3. **分歧复核**：每个 `match=0` 桶逐条归类——`master_off`、`item_disabled`、`channel_disabled`、`no_bound_admin` 等 reason 属于「预期分歧」（旧开关关闭/新渠道未启用导致的覆盖面差异），修配置后会消失；无法归类的分歧必须先查明，不得带病切换。
4. **渲染对比**：对一致决策抽样比对新旧模板渲染文本，差异只允许出现在已保存的新模板版本。

## 3. 切换步骤（每个事件 × 渠道独立执行）

1. 确认目标渠道已在「通知渠道」页启用且配置校验通过（email：Resend/SMTP 可用；telegram：Bot Token/Webhook Secret 两个 Worker secret 就位，需要 TG 投递的管理员已完成绑定）。
2. 确认该事件 × 渠道在策略矩阵中不是 `disabled`。
3. 「高级设置」把对应行切到「统一中心」；渠道未启用会直接被拒绝。
4. **验证无双重发送**：
   - 触发一次该事件（或等待自然触发），检查「投递记录」出现新的统一投递且状态收敛到 sent；
   - 旧 outbox 不再新增行（email：`user_mail_outbox`；telegram：`notification_outbox`）；
   - 每次触发收件方只收到一条（站内 + 已启用渠道各一条，互不重复）。
5. 观察期：投递失败率、重试率与旧基线对比，无异常后处理下一桶。

## 4. 回滚（一键切回 shadow / legacy）

- 动作：同一下拉把该行切回「影子对比」或「旧链路」，立即生效，无数据迁移。
- 触发条件（任一）：观察期真实投递失败率超过旧基线 2 倍、一致率跌破 99%、出现任何用户可见的错误投递。
- 回滚后状态：旧链路恢复为唯一真实发送方；`unified` 期间已入统一 Outbox 的存量任务仍会按其状态收敛（sent/failed），不会重复发送（幂等键防重放）。
- 数据回滚：所有迁移均为幂等镜像，旧表在清理前不被修改或删除；回滚到「只读旧表」状态不损失数据。

## 5. 生产环境限制（P0 已核实，切换前必须解决）

- **生产 `wrangler.jsonc` 无 `triggers.crons`**：统一 Outbox 的 scheduled 兜底消费、到期扫描在生产不被调度。**生产上不得把生产者切到 `unified`**，直到补齐 cron trigger；否则异步投递跑不起来（仅剩请求内联路径）。
- cron trigger 的补齐须 Roye 决定（控制台配置或修改 wrangler 配置），本线未动生产配置。
- Telegram 真实联调还需 Roye 提供 Bot Token（P3 起流程与界面已就绪，全部 mock 验证）。

## 6. 清理时机（P5 或之后）

旧发送器（P0 盘点的 8 处）、重复模板表、旧设置 key 的退役必须同时满足：

1. 所有生产事件已完成 `unified` 切换并通过观察期；
2. 生产 cron trigger 已补齐并稳定运行;
3. 回滚窗口关闭（Roye 确认不再回切）。

P4 已完成的清理：死表 `notification_digest_batches`（迁移 0064 DROP，down 可恢复）、无引用的旧用户邮件偏好组件。其余旧链路全部保留为回滚备份。
