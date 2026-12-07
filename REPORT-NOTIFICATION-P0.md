# 执行报告：SubPanel 统一通知中心重构 P0（仓库审查、事件清单、旧配置映射及迁移测试）

- 分支：`task/notification-p0`（基底 main `3902039`）
- 范围：纯文档改动。未改代码、未应用迁移、未删旧实现、未动生产 D1。

## 交付物

| 文件 | 内容 |
|---|---|
| `docs/notifications/p0-inventory.md` | 现状盘点：四条投递链路 + 两类拉取渠道；方案 §4 建议 15 类事件的逐项核对表（含触发点/接收人/渠道/模板/开关，全部带 `文件:行号` 证据）；模板、配置、数据库表、队列、定时任务、MCP Action、前端入口、传输方式全清单；缺口汇总 |
| `docs/notifications/p0-legacy-mapping.md` | 旧 ID → 新 ID 全量映射（事件 key、用户邮件项、事务性邮件、管理员运营入口、模板、设置 key、数据库表、发送入口），新增兼容 Schema 建议（`nc_*` 表族），六步迁移计划与回滚要点；只出方案未执行 |
| `docs/notifications/p0-migration-test.md` | 影子模式决策对比方案（旧链路唯一真实发送，新中心只算决策落 `nc_shadow_decisions`，不双重发送）、一致率门槛与分歧抽样、逐表数量断言与抽样校验、`nc.mode` 分渠道切换开关与回滚触发条件 |

## 核查结论（与方案自述差异）

1. 通知一期确认为 9 个事件 key 中仅 `plan.created`、`user.registered` 实际入队（`worker/notifications/delivery.ts:14`），总开关 `notifications_enabled` 默认关；`notification_digest_batches` 为无代码读写的死表。
2. 用户邮件四项确认为 `user_plan.assigned/redeemed/revoked/expiring`（0059），三因子开关默认全关（`user_settings.user_mail_enabled=false`、`user_mail_items=[]`、无偏好行=订阅）。
3. MCP 注册表实跑 `check-admin-actions.mjs` 验证：204 个 Admin Action = 204 个 MCP Tool，严格 1:1（工具名即 action id）。
4. 方案称 Telegram「已有」的能力中，仅存在管理员 Bot 出站推送；用户绑定、Webhook、用户 Telegram 通知均为**未实现**。站内通知收件箱**不存在**。工单回复与公告发布对用户**零触达**（纯拉取）。节点同步失败与系统异常**无任何通知**。
5. 方案 §4 事件清单中，密码修改、异常登录、套餐激活/到期/续期、Token 重置、工单回复、公告、节点同步失败、系统异常均**未实现**，已在清单中如实标注，未展示为可用功能。
6. **新发现的高优先级风险**：生产 `wrangler.jsonc` 无 `triggers.crons`（仅 `wrangler.test.jsonc` 有 `*/15 * * * *`），scheduled 处理器的 9 项任务（含通知投递、到期扫描、群发 job）在仓库配置下不会被调度；线上是否依赖控制台手工 cron 需在影子/切换前核实（已写入迁移测试方案前置条件）。
7. 邮件传输为 Resend HTTPS API 与 `cloudflare:sockets` SMTP 客户端两条（生产 `REQUIRE_WORKER_SECRETS=true` 禁用 D1 明文凭据路径），为 Cloudflare Workers 环境已验证可用的方式，迁移方案沿用。

## 验收自检

- 清单覆盖方案 §3–§13 涉及的现状维度：事件（§2.1–2.2）、模板（§3）、配置（§4）、数据库（§5）、队列与定时任务（§6）、MCP Action（§7）、前端入口（§8）、传输（§9）。
- 每项均有代码位置；「已有」但代码没有的能力一律记为「未实现」。
- 旧发送入口 8 处、旧设置 key（11 个 system_settings 项 + secret 引用 + Worker secrets）全部纳入映射，无遗漏（见 `p0-legacy-mapping.md` §7）。
- `npm run check` 通过（0 errors；84 条为存量 lint 警告，与本次文档改动无关）。
- 抽查计数与代码实查一致：204 Action（脚本实跑）、9 事件 key、4 邮件项、3 模板 key、16 个迁移中通知相关表、1 个队列、scheduled 9 项任务。

## 未尽事项

- 生产 Cloudflare 控制台的 cron trigger 与 secret 实际配置状态无法从仓库核实，已在测试方案中列为切换前置条件。
- 新事件 ID 命名与 `nc_*` 表结构为 P0 建议，须在 P1 设计阶段与方案原文对齐后定稿。

DONE-NOTIFICATION-P0
