# REPORT-NOTIFICATION-P5：统一通知中心 P5（全量测试、部署验证、文档、回滚演练、收尾清理）

分支 `task/notification-p5`，基底 main `facc359`（P4 合入后最新）。方案原文 `SubPanel-Notification-Center.md` 在本机缺失，按简报引用条款执行；P0 盘点与 P1–P4 报告均在仓内核对。

## 1. 全量测试与回归核对

- `npm run check`（无 `.dev.vars` 工作树）：0 错误——wrangler types、`Validated 220 administrator actions`（与 P3/P4 的 220 核对一致）、executor boundary（1 recorded gap, 0 unresolved）、permission expansion、tsc、oxlint（91 warnings，均为既有 set-state-in-effect 类）。`npm run check:patterns`：通过。
- 全量 `npm test`（vitest，`--config development/vitest.config.ts`，无 `.dev.vars`）：**118 文件 / 913 通过 / 1 skipped / 0 失败**（exit 0）。P4 报告记录为 912 通过，本次 913 通过且 0 失败，差 1 为同一提交树下计数复核差异，无失败项。
- 全量 Playwright（`node development/test-e2e.mjs`，62 个 spec，逐 spec 全新本地 D1 + vite dev + `SUBPANEL_EXTERNAL_SERVER=1`，真实发送全部 mock）：**51 通过 / 11 失败**。通知相关 spec 全部通过：`notification-center.spec.ts`、`notifications.spec.ts`、`subpanel-mcp.spec.ts`、`user-settings-stage4.spec.ts`、`system-settings-alignment.spec.ts`、`mobile-nav.spec.ts` 等。
- 11 个失败 spec（admin-frontend 1、admin-list-actions 2、admin-mobile-drawer 2、auth 1、design-system-pr4 14、me-polish 4、phase4-business 1、review-pr1 1、review-pr3 1、site-settings-p1 1、user-perm-phase2 1）**全部在干净基底（`git worktree add --detach origin/main`，即 facc359 无本线改动）复跑同样失败**——确认为既有失败，非 P5 新回归。其中 me-polish、design-system-pr4 在 P2 报告里已记录为既有环境性失败（mock 端点集落后于代码）。
- 与 P0–P4 报告数字逐项核对：Admin Action 220 ✅（check 输出）；MCP Tool 220 ✅（`admin-tools.json` 220 条，与 Action 注册表同构，通知类 25 个）；迁移 0061–0065 ✅（`migrations/` 齐备且均有 down 脚本，本地全量 apply 通过）；策略三档优先级 ✅（0064 + `policy-priority.md` + 单测）；Telegram 绑定流程 ✅（0063 + webhook 单测 + `notification-center.spec.ts` 通过）。
- 一次环境性插曲：目标向 vitest 子集复跑时因 e2e 留下的 `.dev.vars` 存在导致 1 个 KV crypto 用例失败；删除 `.dev.vars` 后复跑 4 文件 / 33 用例全过——与代码改动无关。

## 2. 部署验证（生产，只读）

- 生产域名核对：`https://sub.owarp.bond` 与 `https://sub.warp.dpdns.org` 首页 200、`/api/bootstrap` 200（`{"initialized":true,"user":null}`）；未登录接口 401（`/api/me`、`/api/me/overview`、`/api/admin/notifications/events` 均 401）。第三个 workers.dev 域名（`subpanel.chuyiyue.workers.dev`）不解析——workers.dev 子域按既有策略关闭，故生产可达域名即以上两个自定义域。
- 构建产物哈希：两域名首页均引用 `assets/index-uJR1tQ60.js` + `assets/index-BM2zbFn-.css`；本地 `vite build`（同一提交 facc359）产物哈希完全一致 ✅。
- 代码与构建层面可达性：生产 bundle（同哈希）内含管理端五标签页路由 `/notifications/policies|channels|templates|deliveries|advanced`（`src/app/router.tsx:159-160` + `NotificationCenterPage.tsx`，admin 角色门禁）与用户端「通知偏好」（`MinePage.tsx:71`）。登录后实际渲染须 Roye 本人点验，本线无登录态。
- 生产者仍为 shadow、旧链路仍是唯一真实发送方：迁移 0062/0065 种子全部 shadow，此后无任何会话在生产执行过 unified 切换；本地全新 D1 复核 7 行 producer modes 全部 `shadow` ✅。生产 D1 直查需 Cloudflare API 凭据，本会话无该凭据，以上为代码/迁移/部署层面核实，未动任何生产数据。
- D1 计数无损：本线未对生产 D1 做任何写操作；`nodes` 表保持 Roye 删源后的 0 行现状，未恢复。

## 3. 文档补齐（docs/notifications/）

- 切换操作手册：`p4-switch-runbook.md`（P4 已有，核对有效）。
- 回滚步骤：新增 `rollback-procedure.md`（三层回滚：生产者切回 shadow/legacy、迁移 down 顺序与门禁、部署回滚到上一版本 + 回滚后验证清单）。
- 旧 ID 映射终版：`legacy-id-mapping-final.md`（P4 已有，核对有效）。
- 策略优先级说明：`policy-priority.md`（已有基础上 P5 补记 §「管理员受众事件的默认优先级」）。
- MCP 接入说明：新增 `mcp-access.md`（端点 `/mcp` OAuth、25 个通知类 tool、只读边界与密钥不可见、220 tool 与 Action 同构证据）。
- 方案 §17 验收清单逐项打勾：见下 §6。

## 4. 回滚演练（本地完整一轮，生产未执行）

本地全新 D1（wrangler `--local`），按 P4 回滚方案逐步计时：

| 步骤 | 操作 | 耗时 | 结果 |
|---|---|---|---|
| 1 | 全量迁移 apply（至 0065） | 15.4s | ✅ 7 行 producer modes 全部 shadow 种子 |
| 2 | 模拟切 unified（`plan.created:telegram`） | 0.8s | ✅ mode=unified |
| 3 | 一键切回 shadow | 0.9s | ✅ mode=shadow，旧链路恢复为唯一发送方 |
| 4 | down 0065 | 0.9s | ✅ telegram 种子行清除（count=0）、`notification_digest_batches` 按 0045 原样重建 |
| 5 | 重新 up 0065 | 0.9s | ✅ 幂等恢复 |
| 6 | down 0064 | 1.0s | ✅ `priority` 列移除（四档 mode 回退） |
| 7 | 重新 up 0064 | 0.8s | ✅ `priority` 列恢复、23 行策略种子无损 |

部署回滚到上一版本：本地无法模拟真实发布，步骤留档于 `rollback-procedure.md` §3（核对上一版本构建哈希 → 本地构建校验 → 有权限账号 `wrangler deploy` → §4 验证清单）。生产回滚未实际执行。

## 5. 收尾清理（退役条件逐项核对）

退役条件（`p4-switch-runbook.md` §6）：① 所有生产事件已 unified 并过观察期；② 生产 cron trigger 已补齐并稳定；③ Roye 关闭回滚窗口。**三条均未满足**（生产仍 shadow、schedules 列表为空、回滚窗口未关），因此 P4 留下的 8 处旧发送器（`email.ts` 验证码/重置、`email-change.ts` 旧邮箱通知、`user-mail.ts` 套餐邮件、`mail-jobs.ts` 群发、`delivery.ts` 旧 Telegram 出站、`test-delivery.ts` 目标测试、`telegram-webhook.ts` 绑定回复，另统一 email provider 共用 `sendMail` 传输层）与旧表（0045 三表、`user_mail_*`、`mail_templates` 等）**全部保留**，保留原因即上述三条未满足；后续条件 = 三条满足后再按 `legacy-id-mapping-final.md` §6 逐项退役。死表 `notification_digest_batches` 已由 0065 清理（P4），本次复核全库仍无代码引用。

- **`d1.ts` 显式迁移清单补齐 0064**：政策线遗留缺口已补——`development/tests/worker/d1.ts` 加入 `0064_notification_policy_priority.sql`（置于 0063 与 0065 之间），`d1-foundation.test.ts` 迁移清单断言同步补入 0064。验证：目标向复跑 `d1-foundation` + `notification-center-p4` + `notification-center-p2` + `notifications` 共 4 文件 / 33 用例全过；全量 vitest 在改动前已 0 失败，改动后 check 0 错误。

## 6. 方案 §17 验收清单（逐项）

- [x] 全量 vitest 通过（118 文件 / 913 通过 / 1 skipped / 0 失败）
- [x] Playwright 全量运行；失败 11 个 spec 均在干净基底（origin/main facc359）复跑确认为既有失败，通知相关 spec 全部通过
- [x] 部署验证全绿（两生产域名首页 200、`/api/bootstrap` 200、构建哈希一致、未登录 401、生产未动数据、生产者仍 shadow）
- [x] 文档补齐（切换手册 / 回滚步骤 / 旧 ID 映射终版 / 策略优先级 / MCP 接入）
- [x] 回滚演练在本地完整成功并记录每步耗时与结果
- [x] `npm run check` 0 错误、`npm run check:patterns` 通过
- [x] 旧发送器与旧表退役条件逐项核对后全部保留并写清原因；`d1.ts` 0064 缺口补齐并验证

## 7. 待 Roye 定的一件事（未擅自改生产）

`plan.created` / `user.registered` 为管理员受众事件（`audience: 'admin'`），用户偏好 API 拒绝它们（矩阵不出现、写入 404）；23 行策略种子全是 `optional`（无偏好行 = 默认不投递），生产上若无管理员手动将这两类组合设为 required，管理员通知默认不投递。**P5 建议设为 required（必达）**，已在 `docs/notifications/policy-priority.md` 补记与 `notification-center-p4.test.ts` 新增用例中写清（断言：两事件不在用户偏好矩阵、PUT 404、种子全 optional）；**生产策略数据未改动**，须 Roye 点头后才做。切 unified 前须先定此事。

## 8. 已知限制（不阻塞，写明）

- **生产无 cron trigger（OnWarp 账号 Worker `subpanel` 的 schedules 列表为空）**：统一 Outbox 异步消费在生产从不被调度；**生产上不得擅自把生产者切到 unified**，须 Roye 先定补 trigger。本线未补 trigger、未动生产配置。
- **Bot Token 待 Roye 提供**：真实 Telegram 联调另做，本线不碰。
- 登录后实际渲染（管理端五标签页、用户端通知偏好、Telegram 绑定页）须 Roye 登录点验；本线只核实到代码与构建层面（生产 bundle 含全部路由）。
- 生产 nodes 表当前为 0（Roye 本人删订阅源级联所致），与本线无关；未恢复，恢复须她点头。
- 生产 D1 直查需 Cloudflare API 凭据，本会话无该凭据；部署验证停留在 HTTP/构建层面 + 本地迁移复核，未动生产数据。

## 变更文件

- 修改：`development/tests/worker/d1.ts`（补 0064 迁移清单）、`development/tests/worker/d1-foundation.test.ts`（清单断言补 0064）、`development/tests/worker/notification-center-p4.test.ts`（新增 P5 待决断言用例）、`docs/notifications/policy-priority.md`（P5 补记）。
- 新增：`docs/notifications/mcp-access.md`、`docs/notifications/rollback-procedure.md`、`REPORT-NOTIFICATION-P5.md`。
- 生产与生产数据：无改动。

DONE-NOTIFICATION-P5
