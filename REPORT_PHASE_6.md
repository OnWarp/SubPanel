# 阶段 6 报告 — 用户端 + 个人中心

分支 `task/plan-refactor-phase6`。实现提交（本分支）：`dca509a6d`（页面与 `/api/me/*`）、`970d66ccc`（侧栏网格修复 + 截图）、`602653160`（Playwright 规格可重复化）、`94c84c37e`（报告 + rebase 后截图）、`2f44c02e1`（补 1440px 详情/订阅截图，当前 HEAD）。

基底：本分支由协调侧 rebase 到 `origin/main` `66d6e940e`（原基底 `7d96fa32d`，rebase 期间主分支合入平台渲染器两条线）。

## 0. 推送状态：被拦下（未强推，按简报停止）

`git push` 返回 non-fast-forward，远端仍是 rebase 之前的旧提交。原样如下：

```
To github.com:OnWarp/SubPanel.git
 ! [rejected]            task/plan-refactor-phase6 -> task/plan-refactor-phase6 (non-fast-forward)
error: failed to push some refs to 'github.com:OnWarp/SubPanel.git'
hint: Updates were rejected because the tip of your current branch is behind
hint: its remote counterpart. If you want to integrate the remote changes,
hint: use 'git pull' before pushing again.
hint: See the 'git push --help' for details.
```

`git ls-remote origin task/plan-refactor-phase6` → `c68f4d689c9fe615051547e74f30c6f5d54f0f2e`（远端头，rebase 前的原始提交）。

原因：本分支在会话中被 rebase 到新 `origin/main`（`66d6e940e`），本地与远端不再线性；远端仍指向 rebase 前的 `c68f4d689`。要让远端更新只能强推（`--force-with-lease`）。简报要求「推送如被执行风险检查拦下：停下，把拦下的原样写进报告，不要硬闯」，且强制改写远端历史属需确认操作，故**未强推**。请协调员决定：强推该分支，或以当前远端头重建分支后重放这 5 个提交。

工作区干净，无未提交改动；`git status --short` 为空。

## 1. 先审查再动手（§14 要求）

### 现有实现与方案映射

| 方案建议 | 仓库实际 | 处理 |
|---|---|---|
| `GET /api/me/overview` | 无 | 新增，`worker/plans/me.ts` + `worker/plans/routes.ts` |
| `GET /api/me/plans?status&limit&cursor` | 已有 `GET /api/me/plans`，返回 `{ plans: [...] }`，仅 offset 分页 | 改为 `{ items, nextCursor, summary, serverTime }`；保留 `offset` 兼容，新增 `cursor` |
| `GET /api/me/plans/:instanceId` | 无 | 新增 |
| `POST /api/me/plans/redeem` | 阶段 4 已有 `POST /api/me/redeem`（原子化，幂等） | 同一处理函数注册两个路径，复用 `redeemForUser`，不另建逻辑 |
| 聚合订阅 + 独立链接 | `GET /api/user/subscription`（模板模型）、`GET /api/me/subscriptions` | 用户拥有套餐实例时改读套餐模型（`source: "plans"`，附 `packages[]`）；无实例保持模板模型 |
| 个人中心 `/me` | `MinePage.tsx`：订阅卡片、兑换按钮、账户信息、设置列表 | 重写：用户行 + 套餐概览卡 + 设置列表；删除订阅卡片与兑换按钮 |
| 我的套餐 `/me/plans`、详情 `/me/plans/:instanceId` | 无 | 新增两个路由与页面 |
| 兑换弹窗 | `/me/redemption` 旧权益兑换（`PersonalRedemptions`），走 `/api/me/redemptions` | 新增 `RedeemPlanDialog` 走 `/api/me/plans/redeem`；旧路径 `/me/redemption` 重定向到 `/me/plans` |

### 数据与语义差异

- 方案示例用 `user_plans.status: active/pending/...` 的枚举；实际库只有持久状态 `active/paused/revoked`，显示状态由真实字段与时间计算。实现按实际：`revoked → plan_disabled → expired → paused → pending → active`，与服务端 `EntitlementResolver`、`instanceDisplayStatus` 完全一致，避免 UI 显示有效而订阅接口拒绝。
- 方案建议分页用 `cursor`；实际接口原用 `offset`。两者并存：游标编码 `offset`、`limit`、`status`，用不同 `limit`/`status` 重放返回 `400`，避免静默跳行。
- 方案 §9 的 `validUntil` 与永久套餐：存在永久有效实例时返回 `null`，同时 `hasPermanentActivePlan: true`，与方案“必须结合状态解释，不得把 null 一律渲染为永久”一致。
- 方案 §5「无有效且有停用 → 暂无有效套餐」：概览 `accessStatus` 新增 `disabled`，UI 文案为「暂无有效套餐」。
- 未新增任何数据库迁移。阶段 4 的 `0031_plan_schema.sql` 已含所需索引 `user_plans(user_id,status,expires_at)`、`user_plans(plan_id)`、`plan_node_groups(group_id)`，列表与汇总一次查询完成，无 N+1。

## 2. 交付内容

### 后端

- `GET /api/me/overview`：`user{id,username,email,avatarUrl}`、`plans{total,active,expired,pending,disabled,accessStatus,validUntil,hasPermanentActivePlan,nextExpiryAt,expiringSoonCount,lastExpiredAt}`、`serverTime`。`total` 等于四桶之和；撤销实例不计。
- `GET /api/me/plans`：`status=all|active|pending|expired|disabled`、`limit`（1–100，默认 20）、`cursor` 或 `offset`、`search`。返回 `items[]`、`nextCursor`、**全量** `summary`、`serverTime`。服务端排序：有效优先 → 有限期到期升序 → 永久随后 → 待生效生效升序 → 已过期到期降序 → 停用按更新时间降序 → 实例 ID 稳定排序。
- `GET /api/me/plans/:instanceId`：本人实例详情，追加 `source`、`description`、`nodeGroups`、`remainingSeconds`。他人或不存在统一 `404 SUBSCRIPTION_NOT_FOUND`，响应相同。
- `POST /api/me/plans/redeem`：与 `POST /api/me/redeem` 同一处理函数，复用 `redeemForUser`，语义/幂等/限流/错误完全一致。
- 定义缺失（导入数据）时列表与详情回退「已移除套餐」，不崩溃。
- `GET /api/user/subscription`、`/nodes`：用户有 `user_plans` 实例时改读套餐模型并返回 `packages[]`；无实例保持原模板模型，旧订阅链接与客户端导入不变。
- 响应统一 `Cache-Control: private, no-store`、`Referrer-Policy: no-referrer`；不含兑换码明文、凭据或其他用户信息（测试断言）。

### 前端

- `/me` 重写：头像/用户名/邮箱（截断保留 title）、套餐概览卡（上方有效期与状态、下方套餐总数与分桶、整行可点进 `/me/plans`）、设置列表（安全、通知设置、显示设置、帮助与支持）。请求失败保留设置并可局部重试；加载骨架与最终布局等高。删除旧订阅卡片与兑换按钮。
- `/me/plans`：标题、返回个人中心、右上「兑换套餐」；全量统计行；筛选（全部/有效/已过期，待生效与停用仅在实际存在时出现，移动端横向滚动）；卡片含名称、状态点、到期/生效时间、节点组数、查看详情；服务端分页（每页 20），空态区分「暂无套餐」与「筛选无结果」。
- `/me/plans/:instanceId`：名称、状态、日期区间、说明（非空时）、生效/到期/剩余有效期/领取方式、授权节点组；「查看此套餐订阅」进入 `/subscriptions?subscription=<instanceId>`；非有效实例禁用导入并说明原因。
- 兑换弹窗：桌面 Dialog、移动端同一 Dialog（视觉视口追踪，键盘弹出时输入与按钮可见）；输入仅去首尾空白；提交中禁用；失败保留输入；成功显示套餐名与有效期，可进入详情；输入幂等键随重试轮换，网络错误提示「结果可能已生效，请先刷新」。
- 订阅页：聚合订阅优先，新增「套餐订阅」逐实例列表并聚焦 `?subscription=` 指定的实例；不展示虚构统一到期时间，以「最近到期」标注；旧模板模型渲染不变。
- 数据缓存：兑换成功后失效 `overview`、`plans`、`subscriptions`、`user/nodes` 等用户级缓存；`/api/me/overview` 与 `/api/me/plans` 不走内存缓存（状态随到期时刻翻转）。
- 旧入口去向：`/me/subscription`、`/me/subscriptions` → `/subscriptions`；`/me/redemption` → `/me/plans`。

### 修复的既有缺陷

- `src/styles/app.css`：`.sidebar` 显式 `grid-template-columns: minmax(0, 1fr)`。此前侧栏内 `.sidebar-nav` 以 309px 最小内容宽撑开会话，覆盖右侧内容约 107px，在较宽的页面（本次新增的 720px 用户页）上实际拦截了「导入客户端」等按钮点击。补 `MyPlansPage` 后暴露，属既有布局缺口，改一行网格列定义。

### 文档

- `docs/plan-user-api.md`（8 KB）：`/api/me/*` 契约、状态语义、排序分页、错误码、索引复用。
- `docs/plan-redeem-api.md`：补充 `/api/me/redeem` 与 `/api/me/plans/redeem` 的别名关系。

## 3. 文件清单

| 文件 | 大小 | 说明 |
|---|---|---|
| `worker/plans/me.ts` | 16 KB | 概览、列表、详情、汇总与游标 |
| `worker/plans/routes.ts` | 20 KB | 新增 4 个 `/api/me` 路由与兑换别名 |
| `worker/plans/subscription-summary.ts` | 8.0 KB | 套餐模型的订阅摘要（`source: plans`） |
| `worker/delivery/unified-routes.ts` | 24 KB | 按实例存在切换订阅来源 |
| `docs/plan-user-api.md` | 8.0 KB | 新契约文档 |
| `docs/plan-redeem-api.md` | 8.0 KB | 别名关系 |
| `src/features/plans/my-plan-model.ts` | 8.0 KB | 类型、状态/日期/剩余文案 |
| `src/features/plans/use-plan-overview.ts` | 4.0 KB | overview 加载钩子 |
| `src/features/plans/MyPlansPage.tsx` | 12 KB | 我的套餐列表 |
| `src/features/plans/MyPlanDetailPage.tsx` | 8.0 KB | 套餐详情 |
| `src/features/plans/RedeemPlanDialog.tsx` | 8.0 KB | 兑换弹窗 |
| `src/features/user/MinePage.tsx` | 8.0 KB | 个人中心重写 |
| `src/features/delivery/MySubscriptionsPage.tsx` | 12 KB | 聚合优先 + 逐套餐列表 |
| `src/features/delivery/unified-subscription.ts` | 4.0 KB | 摘要类型扩展 |
| `src/styles/pages-plans-me.css` | 16 KB | 阶段 6 样式（令牌驱动，深浅色） |
| `src/styles/app.css` | 16 KB | 侧栏网格列修复（1 行） |
| `src/app/router.tsx` | 12 KB | `/me/plans`、`/me/plans/:instanceId` |
| `src/app/api.ts` | 24 KB | 兑换后的缓存失效族 |
| `src/app/data-cache.ts` | 8.0 KB | 套餐读取不缓存 |
| `src/main.tsx` | 4.0 KB | 引入新样式表 |
| `development/tests/worker/plan-me.test.ts` | 24 KB | 15 项后端验收 |
| `development/tests/ui/my-plans.test.tsx` | 8.0 KB | 状态语义与页面结构 |
| `development/tests/ui/user-pages-style.test.tsx` | 16 KB | 个人中心断言更新 |
| `development/tests/worker/plan-entitlements.test.ts` | 12 KB | `/api/me/plans` 契约更新 |
| `development/tests/browser/plan-user.spec.ts` | 12 KB | 390px + 桌面、深浅色 |
| `development/test-phase6-screenshots.mjs` | 8.0 KB | 截图脚本 |
| `development/screenshots/phase6/*.png` | 400 KB（10 张） | 见 §5 |

## 4. 测试结果

- `npm run check`：**0 错误**。oxlint 73 → 78 条 warning；新增 5 条均为既有类型的 `react(set-state-in-effect)`（新增加载页沿用项目现有写法），无新增错误。`wrangler types --check` 与 `tsc -b` 通过。
  - 注意：`.dev.vars` 存在时 `wrangler types --check` 会把本地密钥写进 `worker-configuration.d.ts`；验收时已移出 `.dev.vars`。
- 全量 vitest：**600 passed，1 skipped**（76 个文件；基线 576/73）。新增 `plan-me.test.ts` 15 项。分支已由协调侧 rebase 到 `origin/main` `66d6e940e`（含平台渲染器改动），上述数字为 rebase 后复跑结果。
- `vitest-pages-node` 套件：255 passed（含新增 `my-plans.test.tsx` 9 项）。
- Playwright `plan-user.spec.ts`：**6/6 通过**（390px 与 1440px、深浅色、无横向溢出、兑换成功与失败、筛选、订阅页暗色）。
- 回归：`user-subscriptions.spec.ts` 1/1 通过；`plan-admin.spec.ts` 1/1 通过（均在本地全新 D1 上）。

### 验收矩阵（用户侧 §13）覆盖

| 场景 | 覆盖 |
|---|---|
| 无套餐 | `plan-me` 空 overview + 空列表；Playwright 390/桌面深浅色 |
| 单一有效 | overview 日期与计数 |
| 多套餐不同到期 | `validUntil` 取最晚、`nextExpiryAt` 取最近 |
| 有效与过期混合 | 计数、`accessStatus`、过期不进有效 |
| 永久与有限期混合 | `hasPermanentActivePlan`、`validUntil=null`、仍提示最近到期 |
| 仅待生效 / 停用 | `pending`/`disabled` 桶与文案 |
| 到期边界 | `expiresAt<=now` 即过期 |
| 跨时区 | 服务端 UTC 计算，前端按显示时区格式化 |
| 节点组重叠 | 复用 `EntitlementResolver` 去重（阶段 4 已覆盖） |
| 同套餐多次兑换 | 每实例一行，不合并 |
| 重复提交/幂等 | 两个兑换端点同一幂等键返回原实例 |
| 最后一份并发 | 阶段 4 并发测试仍通过 |
| 非法/过期兑换码 | 同一 422 正文，UI 保留输入 |
| 超时重试 | 网络错误提示可先刷新（幂等键随失败轮换） |
| 他人实例 ID | 404 与不存在同响应 |
| 定义停用/删除 | 停用→`plan_disabled`；缺失→「已移除套餐」 |
| 主域名切换 | 订阅页使用主域名（阶段 4/域名服务） |
| 刷新失败 | 概览失败保留设置并局部重试 |
| 旧订阅客户端 | 无实例安装保持模板模型；旧 token 兼容 |
| 深浅主题/移动端 | Playwright 390 深浅 + 1440 |
| 设置/返回/退出 | 设置路由保留，返回箭头，退出沿用原流程 |

## 5. 截图

目录 `development/screenshots/phase6/`（真实本地接口数据，非示例数据），共 12 张：

- `me-390-light.png`、`me-390-dark.png`、`me-1440-light.png`
- `plans-390-light.png`、`plans-390-dark.png`、`plans-1440-light.png`
- `plan-detail-390-light.png`、`plan-detail-390-dark.png`、`plan-detail-1440-light.png`
- `subscriptions-390-light.png`、`subscriptions-390-dark.png`、`subscriptions-1440-light.png`

## 6. 已知限制

- 未动生产 D1、未部署。成果为分支代码，未经生产数据验证。
- `/api/me/plans` 响应结构从 `{ plans }` 改为 `{ items, nextCursor, summary }`；仓库内唯一调用方已同步，外部调用方需按 `docs/plan-user-api.md` 调整。
- 概览与列表的 `status` 由服务端按毫秒计算；页面跨过到期边界需重新请求（未加前端定时器，符合方案“后端每次授权独立检查”）。
- 订阅摘要按首次查看时创建聚合 token（与旧模板读取器一致），migrated token 无密文时只能重置后再复制。
- 列表游标与 offset 并存但游标本就是 offset 编码；并发新增实例时后续页可能重复或跳过（键集分页需索引改造，本次未做）。
- 本地 Playwright 依赖 `.dev.vars`（BOOTSTRAP_SECRET、两把 256 位密钥、REDEMPTION_HMAC_KEYS）与预应用迁移 + 7 个模块标志；脚本 `reset-local.sh` 在 `/data/home/phase6/`，不入库。
- `d1-foundation.test.ts` 在并行全量运行时曾出现一次迁移列表不一致（单独运行与复跑均通过），属既有测试对共享 D1 状态的敏感，与本阶段改动无关。
