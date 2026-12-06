# SubPanel 用户端设置整合 — 阶段④完工报告（个人中心＋公共功能）

- 工作树：`/data/workspace/subpanel-user-settings-stage4`，分支 `task/user-settings-stage4`，基底 `e3c82d6`（main）
- 本会话为阶段④第一任也是唯一一任执行会话（`--max-turns 400` 内完工，未触达停机线）
- 实施依据：`SubPanel-user-settings.md` 原文（§2 设置项与归属、§3 依赖与保存规则、§4.3 用户侧有效配置、§6 验收场景）

## 一、实现内容

### 个人中心分区接线（方案 §2「个人中心」行）

- `UserEffectiveSettings`（`shared/user-settings-registry.ts`）新增 `mine` 分区：`showSubscriptionSummary` / `showRedeemEntry` / `showAppDownloadEntry` / `showNotificationPrefsEntry` / `redeemAllowed` / `appDownloadsEnabled` / `userMailEnabled` / `userMailItems`，`effectiveUserSettings` 集中计算（兑换入口 = mine 开关 ∧ 全站兑换策略；下载入口 = mine 开关 ∧ 全站下载开关）。`GET /api/user/settings`（`worker/system/user-settings.ts`）沿用统一读层自动带出，无新旧两份状态。
- 用户端个人中心（`src/features/user/MinePage.tsx`）按有效配置渲染：关闭订阅摘要时隐藏「套餐概览」卡片（头像与账户区域、常用功能、安全/显示设置保持可达）；关闭下载入口时「常用功能」目录移除「下载」项（底栏不受影响，底栏仍由导航分区管）；关闭通知偏好入口时设置目录移除「通知设置」项；「去兑换套餐」链接随兑换入口开关与全站策略隐藏。加载失败/未加载保持默认开启（fail-open），编辑资料、修改密码、退出登录等基础操作始终可达。
- 通知偏好页（`/me/notifications`，新组件 `src/features/user/mail-preferences.tsx`）：仅列出管理员当前允许的通知项，用户可逐项开关并保存（PUT `/api/me/mail-preferences`）；总开关关闭时显示「管理员未启用通知邮件」；既有浏览器本地「到期提醒」开关保留。

### 公共功能集中管理（方案 §2「公共功能」行，三策略各只有一个编辑控件）

- 三项全站策略均已在阶段①登记于个人中心分区的「公共功能」组（`user_settings.redeem_allowed`、`show_app_downloads`（沿用已有键，不新增第二份状态）、`user_settings.user_mail_enabled`＋`user_mail_items`），本阶段把描述更新为已生效语义并完成接线：
  - **允许兑换套餐**：`requireRedeemAllowed`（`worker/system/user-settings.ts`，缺表/缺行/非法值回退允许）在 `worker/plans/routes.ts` 的 `POST /api/me/redeem`、`POST /api/me/plans/redeem`、`POST /api/me/plans/redeem/preview` 首行执行，**位于限流器 `limitPlanRedeem` 之前**——禁用期间 403 `REDEEM_DISABLED`，不消耗兑换码次数也不写任何 `plan_redeem_*` 限流桶；恢复后按原规则继续校验。前端五处兑换入口（个人中心概览、我的套餐、套餐详情、首页服务摘要、订阅页）随 `redeemAllowed=false` 隐藏，`RedeemPlanDialog` 增加 `REDEEM_DISABLED` 文案兜底。
  - **启用应用下载**：沿用已有键 `show_app_downloads` 与既有服务端过滤（`/api/apps` 返回 `downloadsEnabled:false`＋空列表、`/api/apps/:id` 404、首页快捷入口过滤），本阶段补齐个人中心目录入口与 mine 开关的联动（见上），关闭时用户应用列表停用（浏览器实测 `/apps` 显示「APP 下载暂未开放」）。
  - **允许用户接收通知邮件＋允许的通知项**：按方案 §3「邮件策略单独计算」实现三因素规则——总开关（`user_settings.user_mail_enabled`，默认关=现状）∧ 管理员允许项（`user_settings.user_mail_items`）∧ 用户偏好（`user_mail_preferences` 的 opt-out 列表，无行=订阅，与既有群发对全体用户投递的口径一致）。发送前重判：入队时做总开关＋允许项预过滤，投递时（`worker/notifications/user-mail.ts` `deliverUserMail`）三因素全部重读再投递，任一不满足记 `skipped`（§6「待发通知按新策略跳过」）。管理员关闭的项从偏好页隐藏，用户已存选择保留、重新允许后原样恢复。注册验证码、密码重置等身份验证邮件走既有独立流程，不经此开关（单测实测总开关关闭时验证邮件照常发出）。
- 事件接线：`worker/activity/events.ts` 的 `writeActivity` 对 `user_plan.assigned/redeemed/revoked` 事件尽力入队（预过滤关闭时零开销），web/用户动作路径在 `recordActivity` 的 waitUntil 中入队后立即投递一次；`user_plan.expiring` 无活动事件，由 `worker/index.ts` scheduled 的 `runUserMailExpiryScan` 扫描 7 天内到期的有效 `user_plans`（按实例到期时间 dedupe，每个实例一次）入队并投递。

### 键与值（方案 §5）

- 零键名变更：`show_app_downloads` 保留已有键只换管理入口；mine 四开关与三项公共策略键为阶段①已登记键，本阶段只接线。停用保留子配置：关闭总开关后 `user_mail_items` 已选项目保留，重新开启即恢复。
- **新增迁移 `migrations/0059_user_mail.sql`**（与简报「预计零新迁移」不符，如实说明）：用户通知偏好与待发队列是逐用户数据，全仓无既有表可沿用（`system_settings` 为全站作用域，`user_profiles` 为资料列），故新建两张表——`user_mail_preferences(user_id PK, opt_out_json, updated_at)` 与 `user_mail_outbox(id, user_id, item, dedupe_key UNIQUE, payload, status, attempts, created_at, expires_at, next_attempt_at)`。纯新增，无数据搬迁，测试基建（`development/tests/worker/d1.ts`）与 `d1-foundation.test.ts` 迁移清单已同步。**未在本地执行任何 `--remote` 迁移**（收尾协调员的活）。

### 顺带修复（接线过程中发现的真实缺陷）

- `worker/system/user-settings.ts` 的 `settingsStatement` 原用逐键 `UNION ALL` 构造批量写入，运行时 SQLite 的 compound SELECT 限制使**一次保存 6 个及以上字段时整批 500**（阶段①—③测试均只保存 ≤3 键故未暴露）。已改为 `json_each(?)` 单语句（仓库既有用法），任意键数保存正常；新增单测「reflects the mine section switches and the shared public policies」一次保存 7 键覆盖此路径。
- 模板合规：`MyPlansPage` 外壳改用 `ListPage`（`ListPage` header 透传新增 `leading`），`MyPlanDetailPage` 手写 button 改公共 `Button`，使 `check:patterns` 在本阶段改动集上保持通过。

## 二、验证记录（全部在工作树删掉 `.dev.vars` 后跑）

### 静态检查

- `npm run check` → **0 errors**（84 warnings 均存量）：`wrangler types --check` + 3 个 admin 检查脚本 + `tsc -b` + oxlint，整链 exit 0
- `npm run check:patterns` → 「通过，未发现不符合模板的改动」

### 单测（vitest 走 `npm test` = `--config development/vitest.config.ts`）

- 新增 `development/tests/worker/user-mail.test.ts`（6 例）：默认策略关闭时零入队且验证邮件照常、允许项外事件拒绝＋事件去重＋无邮箱跳过、发送前三因素逐项重判（opt-out/管理员关闭项/总开关关闭 → `skipped` 不发）、偏好按用户隔离、到期提醒每实例一次且投递成功、策略关闭时到期扫描零入队
- 受影响既有文件：`plan-redeem.test.ts`（新增兑换门禁整链用例：403×2＋限流桶零消耗＋码零消耗＋恢复后 201）、`user-effective-settings.test.ts`（默认 mine 分区块＋7 键单次保存反映＋偏好 API 三例：未登录 401/默认隐藏、opt-out 保存与管理员关闭项隐藏且选择保留、清单外 opt-out 400）、`user-settings.test.ts`、`activity-events.test.ts`、`apps-api.test.ts`、`home-shortcuts.test.ts`、`d1-mail.test.ts`、`d1-foundation.test.ts` → 相关子集全过
- **全量 `npm test`** → **111 files passed，861 passed + 1 skipped (862)，exit 0**（阶段③为 847 passed，+14 为本阶段新增用例）
- 离线配置 `vitest-pages-node.config.ts` 有 2 例失败（`navigation-structure.test.ts` 系统设置导航路由清单）：**在基底 e3c82d6 的干净工作树复跑同样失败**，属基底既有、与本阶段无关、且不在 `npm test` 清单内，未处理

### Playwright（按简报手动起 vite：`--host 127.0.0.1`＋`SUBPANEL_EXTERNAL_SERVER=1`，用 `./node_modules/.bin/playwright`；避开 4180）

| spec | 结果 |
|---|---|
| `user-settings-stage4.spec.ts`（新增，5 例） | **5 passed** (29.2s)：禁用兑换（入口隐藏＋preview/兑换 403 REDEEM_DISABLED＋恢复后 200/可用）；个人中心四入口关闭与恢复（账户信息/安全/显示设置保持可达）；关闭下载（目录入口隐藏＋`/api/apps` 空表＋`/apps` 空态）＋恢复；通知偏好三因素（默认关闭提示→允许两项→opt-out 保存→管理员关闭项隐藏→重新允许恢复原选择→总开关关闭）；管理页个人中心分区保存（三策略各一控件、通知项 4 复选框、保存后 API 值往返） |
| `user-settings-stage4-shots.spec.ts`（新增） | **2 passed** × 2 轮（before=基底代码 / after=本阶段代码），12 张截图入仓 |
| 回归：`user-settings`(7) + `user-settings-stage3`(4) + `plan-user`+`user-four-pages-stage4`(12) + `mobile-nav`+`settings-controls`+`user-navigation-settings`+`user-subscriptions`(26) + `admin-list-actions`(2) | **51 passed，0 failed**，exit 0 |

截图：`development/screenshots/user-settings/stage4-admin-mine` / `stage4-user-mine` / `stage4-user-notifications` 各 before+after × 390/1440 共 **12 张**。

### §6 验收场景逐条（本阶段相关）

1. **同一页调整底栏顺序、公告显示及个人中心摘要，再保存 → 一次提交全部生效** — `user-settings.spec.ts`「saves the whole page and keeps the value after reload」整页多分区保存（回归通过）＋新增 7 键单次 PUT 单测（覆盖本次修复的批量写路径）。✅
2. **禁用兑换期间请求被拒且不消耗次数、恢复后继续校验** — 单测（403×2、`rate_limits` 的 `plan_redeem_user` 桶零增长、码 `used:0`、恢复后 preview 200＋兑换 201）＋浏览器实测。✅
3. **管理员关闭通知项后用户页隐藏、待发跳过、验证邮件照常** — 浏览器实测（隐藏→恢复原选择）＋单测（待发行 `skipped`、总开关关闭时验证邮件照常 capture）。✅
4. **两位管理员同版本先后保存、后一次收版本冲突** — 既有 `user-settings.spec.ts` 冲突用例与 `user-settings.test.ts` CAS 用例，本阶段回归全过；批量写语句改写后 CAS 语义不变。✅
5. **带关闭项/空列表/自定义排序的旧站升级前后呈现一致、旧入口能定位到新分区** — 零键名变更、迁移 0059 纯新增无搬迁；mine/公共策略键缺省回退既有行为（默认开/默认关与现状一致）；旧入口跳转用例回归通过。✅

## 三、环境备注（如实记录，供协调员）

- 本工作树目录下 vite dev 的 workerd 调度持续 500「fetch failed」（静态资源 200、`/api/health` 500），**把工作树全部代码还原到基底 e3c82d6 仍复现**，而同一份 node_modules（符号链接）在 `/tmp` 工作树内同样步骤服务正常——判定为该目录的环境问题而非代码问题。Playwright 全部改在 `/tmp` 的分离工作树（本分支 HEAD＋未提交文件，同 D1 迁移＋就绪标志＋`.dev.vars`）上运行，截图已拷回本工作树入仓。该问题不影响 vitest/check（均在本工作树跑通）。
- 本地 e2e 用端口 4190/4191/4192（4173/4180 按简报避开），`.dev.vars` 5 项本地密钥验证完已删除，密钥值不入仓。

## 四、未做事项与判断依据

- **`user_mail_items` 四项清单待产品确认**：按注册表现有四项（套餐即将到期/发放套餐/兑换套餐/撤销套餐）原样接线，未编造新项；报告留此备注待她确认。
- **MCP**：全仓 `worker/mcp` 无 user-settings 消费者（与阶段①②③相同），按简报「未接入则跳过，不阻塞」处理；本阶段未新增管理字段定义，无需第二套清单。
- **用户邮件浏览器级投递未测**：本地 e2e 无邮件服务商凭据，投递链路以单测（stub Resend fetch）覆盖；浏览器级仅验证偏好页与策略开关联动。
- 旧入口迁移与回滚快照（阶段⑤，并行进行中）未动其文件、未合其分支；不合 main、不部署、不执行 `--remote` 迁移——均为收尾协调员的活。

## 五、本线表现（如实记录，供 Large 4 / GLM 5.3 对比）

- 单任会话完工，约 155/400 回合，未触达 20 回合停机线。
- 返工点：① `settingsStatement` 批量写 500（真实产品缺陷，bisect 定位后改 `json_each`，过程中先踩 `json_each` 别名 SQL 错误）；② bisect 时 `git checkout e3c82d6 -- src` 误覆盖未提交的模板合规小改（ListPage leading/MyPlansPage/MyPlanDetailPage/d1-foundation 测试行），按改动记录重做后 tsc＋patterns 复验通过；③ 本地 vite 环境问题改用 `/tmp` 分离工作树跑 Playwright（见三）；④ 两处测试自身问题（限流基线应为发码桶、到期扫描计数应只计实际插入行）。
- 验证通过率：check 0 错误（84 存量 warnings）、patterns 通过、全量 vitest 861 passed + 1 skipped（较阶段③ +14 新用例）、Playwright 新增 5＋2×2、回归 51 全绿；`vitest-pages-node` 离线配置 2 例基底既有失败与本阶段无关。

DONE-STAGE4
