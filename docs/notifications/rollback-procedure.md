# 通知中心完整回滚步骤（P5 终版）

> 统一通知中心重构 P5 交付物。覆盖三层回滚，按需逐层执行：① 生产者切回（秒级，无数据变更）；② 迁移 down（仅在对应 up 已应用且需要彻底回退时）；③ 部署回滚到上一生产版本。逐事件 × 渠道的一键回滚见 `p4-switch-runbook.md` §4。所有迁移均为幂等镜像且旧表在清理前不被修改或删除，因此任何一层回滚都不丢数据。

## 0. 适用与门禁

- 触发条件（任一）：观察期内真实投递失败率超过旧基线 2 倍、影子一致率跌破 99%、出现任何用户可见的错误投递、或 Roye 决定整体回退。
- 生产限制：生产无 cron trigger（已知限制），回滚动作本身不受影响；**生产上始终不得把生产者切到 unified**，回滚到 shadow/legacy 在生产随时可做。
- 禁止：删库、删旧表、改生产策略数据（`plan.created`/`user.registered` 默认优先级须 Roye 点头后才改）。

## 1. 第一层：生产者切回 shadow / legacy（首选，秒级）

1. 管理端「通知中心 → 高级设置 → 生产者切换与回滚」，或 Admin Action / MCP `notification_center_producer_mode_update`（HTTP `PATCH /api/admin/notifications/producer-modes`），把目标 event × channel 行从 `unified` 切回 `shadow`（或 `legacy`）。
2. 立即生效：旧链路恢复为唯一真实发送方，新入队停止；`unified` 期间已入统一 Outbox 的存量任务按状态自然收敛（幂等键防重放，不会重复发送）。
3. 验证：触发一次该事件，旧 outbox 新增行、统一 events 不再新增、收件方只收到一条。

## 2. 第二层：迁移 down（仅当需要彻底回退某迁移时）

- 迁移与 down 脚本一一对应（`migrations/down/`）：0061–0066 均有 down；0065 的 down 只删仍为 shadow 的种子行并按 0045 原样重建 `notification_digest_batches`；0066 的 down 只把两类管理员事件（plan.created / user.registered）的策略恢复为 optional/opt_out。
- 操作（本地先演练，生产须 Roye 批准）：`wrangler d1 execute subpanel-d1 --remote --file migrations/down/00XX_*.down.sql`（或本地 `--local`），按 0065 → 0064 → 0063 → 0062 → 0061 顺序逐个回退，每步后跑对应单测（如 `notification-center-p2.test.ts` 的 0064 down 断言）。
- 注意：0064 down 把策略表恢复为四档 `mode` 源真值（priority 列消失），此后依赖 `priority` 的代码不可用——即 down 0064 等价于回退到优先级模型之前的版本，须与部署回滚配套。

## 3. 第三层：部署回滚到上一生产版本

1. 确认上一生产版本号与构建产物哈希（如 P4 生产版本 `308fa284`、构建 `index-*.js` 文件名可从该版本首页 HTML 核对）。
2. 本地 `git checkout <上一版本 tag/commit>`，`npm run build`，核对产物哈希与该版本一致。
3. `npx wrangler deploy`（须由有生产部署权限的账号执行；本线只出步骤，不擅自部署）。
4. 部署后验证：三域名首页 200、`/api/bootstrap` 200（`{"initialized":true,...}`）、未登录接口 401、构建哈希匹配、D1 计数无损（见 §4）。

## 4. 回滚后验证清单

- 生产三域名 `/` 200、`/api/bootstrap` 200；未登录 `/api/me/*`、`/api/admin/*` 401。
- 构建产物哈希 = 目标版本哈希（首页 HTML 中 `assets/index-*.js` 文件名）。
- D1 计数无损：`notification_producer_modes` 仍为 shadow 种子、旧表（0045 三表 / user_mail_* / mail_templates）行数不变、`nodes` 表保持现状（当前 0，恢复须 Roye 点头）。
- 旧链路恢复真实发送：触发一次事件，旧 outbox 新增、无双重发送。

## 5. P5 本地回滚演练记录

- 演练内容、每步耗时与结果见 `REPORT-NOTIFICATION-P5.md` §回滚演练；生产回滚不实际执行，本手册即生产操作留档。
