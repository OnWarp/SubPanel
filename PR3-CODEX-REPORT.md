# PR 3 套餐和交付联调

## 实施前基线复核

基底为 `7e436de`。指定位置的方案文件不可读（该路径不存在），以下按简报七行及当前源码入口核对。

| 合同 | 当前入口及响应 | 基线缺口 |
| --- | --- | --- |
| 1 套餐和分配 | `PlanEditor` 调用 `/api/admin/plans/preview`，返回节点组、空组及去重计数。`plans/routes.ts` 将定义更新、用户分配及实例更新分开。 | 编辑预览缺少新增、保留、移除范围。编辑器把长期套餐的空时长初始化为 30 天。 |
| 2 生命周期 | `HomePage`、`MyNodesPage` 通过 Worker 的概览及节点接口读取。套餐交付由 `plans/entitlements.ts` 计算，公开入口在 `delivery/unified-routes.ts`，聚合重置另有独立操作。 | 需用同一组节点验证截止边界、暂停、撤销和令牌连续性。 |
| 3 兑换 | `RedeemPlanDialog` 预览后提交给 `plans/routes.ts`。`plans/redeem.ts` 按请求键回放，使用 D1 批处理扣次数、发放和登记。显式激活的有效期从兑换起算。 | 成功页对普通兑换缺少明确的生效方式。 |
| 4 注册与账号 | `RegisterPage` 调用 `/api/register/config`、发码、注册。`accounts/registration.ts` 判定开放、邀请、关闭及域名限制。邀请替代邮件验证码。`accounts/admin-routes.ts` 分设删除、恢复和永久删除。 | 预填链接不提示邮箱限制。现有邀请表没有精确邮箱或单码域名绑定；全局允许域名由 Worker 判定。 |
| 5 域名 | `DomainSettingsSection` 调用 `domains/routes.ts` 的分类域名配置、验证和设主域。服务端阻止禁用当前主域，启用和设主域检查验证状态。 | 需验证主域切换与旧链接连续性。 |
| 6 客户端下载 | `HomePage` 根据 `/api/apps` 隐藏快捷入口，`AppsPage` 直接访问时处理模块关闭，按应用的平台链接渲染，可选文档有条件显示。 | 平台标签固定，空平台仍显示。 |
| 7 来源和通知 | `catalog/refresh-jobs.ts` 记录来源结果和保留状态，任务租约到期投影为 interrupted，重试追加记录。`notifications/routes.ts` 管理通知配置，`activity/routes.ts` 提供管理员活动查询。 | 通知配置 API 没有按事件查看投递明细或追加人工重试的入口。来源待办解除仍需核对。 |

## 七行实现结论

| 合同 | Verdict | 本次结果与回归入口 |
| --- | --- | --- |
| 1 套餐和分配 | 已修复 | 编辑器保存前列出新增、保留、移除节点组，长期默认时长保持为空。现有套餐定义与实例编辑操作分开。新增浏览器检查编辑预览、两份实例到期字段和两个独立链接，新增 Worker 用例核对稳定节点 ID。 |
| 2 生命周期 | 未验证 | 当前 resolver 使用 `starts_at <= now`、`expires_at > now`，且仅选择有效、已激活的实例。新增 Worker 回归检查起止边界、暂停、恢复、撤销、到期前后输出及聚合令牌重置。 |
| 3 兑换 | 已修复 | 成功页补充立即生效或手动激活及起算点，网络断开提示在原对话框重试以复用请求键。现有 `plan-redeem.test.ts` 包含同键回放、并发最后一份及事务回滚，本次浏览器 spec 补充提交已落库但响应丢失。 |
| 4 注册与账号 | 未验证 | 预填链接提示填写符合限制的邮箱并明确邀请免邮件验证码。开放无邀请时要求邮件验证码，开放带邀请与邀请模式复用同一校验，关闭时注册与发码均拒绝。现有 `d1-registration.test.ts` 覆盖域名拒绝及过期和用尽区别，`d1-admin-users.test.ts` 分别覆盖软删、恢复、永久删除。本次 spec 检查旧会话和公开订阅在软删时停止访问，以及恢复后原订阅可读。精确邮箱绑定待做。 |
| 5 域名 | 未验证 | 域名验证检查面板实例签名标识，切换仅改变链接生成域名。启用域名限制后，禁用的旧域被 host gate 拒绝。限制关闭时，域名启停不控制访问。现有 `d1-domains.test.ts` 覆盖设主域和启停约束，新 spec 校验导入链接与聚合地址相符。 |
| 6 客户端下载 | 已修复 | 平台列表只包含可用应用的平台，首选平台不可用时自动选首个可用平台。新增浏览器断言检查直接访问下载关闭页、首页快捷入口、空平台、缺文档链接。现有 `apps-api.test.ts` 覆盖链接校验、应用禁用、平台及全局开关。 |
| 7 来源和通知 | 未验证 | `admin-overview.test.ts` 已覆盖保留旧节点、失败／成功／部分完成、任务租约及互斥、追加重试记录。现有 `notifications.test.ts` 和 `activity-events.test.ts` 覆盖投递状态和活动日志权限。新 spec 补充普通用户访问管理活动接口返回 403。按事件查询投递及人工重试仍缺。 |

“已修复”指修改已经写入工作树。运行验证结果以下表为准。

## 改动文件与新增回归

- `src/features/plans/PlanEditor.tsx` 展示范围差异并保留长期时长。
- `src/features/plans/RedeemPlanDialog.tsx` 补齐兑换生效方式与同请求重试提示。
- `src/features/accounts/RegisterPage.tsx` 补齐邀请预填时的邮箱及验证码说明。
- `src/features/apps/AppsPage.tsx` 过滤无应用平台。
- `development/tests/worker/plan-regression.test.ts` 新增一个 D1 用例，断言稳定节点 ID 去重、起止时刻、到期／暂停／撤销和聚合链接重置。
- `development/tests/browser/review-pr3.spec.ts` 新增一个联调用例。沿用单套数据走管理员分配 A、用户兑换 B、导入聚合、A 到期、节点集合变化。额外断言旧测试账号读值、邀请预填、长期编辑预览、空平台、响应丢失后的复用及软删恢复。
- `PR3-CODEX-REPORT.md` 基线、实现与验证报告。

## 验证与发布门槛

| 命令 | 结果 |
| --- | --- |
| `npm run check` | 退出 0，类型定义一致，TypeScript 和 lint 0 错误。lint 有警告。 |
| `npm run test` | 基底及改动后都在 Cloudflare 测试池初始化遇到 `listen EPERM 127.0.0.1`。改动后统计为 0 通过、0 失败、0 跳过、84 个测试文件启动错误。 |
| `npm run build` | 通过。Vite 报告客户端大分块警告。 |
| Playwright | `--list` 识别新增用例 1 个。实际浏览器执行留给沙箱外执行环境。 |

运行前确认根目录没有 `.dev.vars`。验证期间临时使用本工作树内的依赖目录，逐项链接已有的共享依赖，只把工具缓存写入工作树。无需安装依赖。测试池未启动，无法把任何测试失败归因于基底业务代码。

| 门槛 | 预期覆盖 | 验证结论 |
| --- | --- | --- |
| 刷新／拉取任务到终态 | `admin-overview.test.ts` 的正常推进、租约超时中断、队列重投 | 未验证 |
| 同次兑换不重复发放 | `plan-redeem.test.ts` 事务和同键回放及浏览器丢响应重试 | 未验证 |
| 失效实例不输出节点 | 新增 D1 生命周期用例及浏览器 A 到期 | 未验证 |
| 有效链接不意外作废 | 新增 D1 聚合重置用例及浏览器导入链接重用 | 未验证 |

**四项门槛均待实跑，当前不具备发布条件。**

## 沙箱外执行前置

1. 保留历史本地 D1，复制或使用专用测试数据。执行 `npx wrangler d1 migrations apply subpanel-d1 --local`。既有测试账号可设 `SUBPANEL_PR3_OLD_USERNAME` 和 `SUBPANEL_PR3_OLD_PASSWORD`，否则 spec 创建一个发放前已存在的对照账号。
2. 本地 D1 设置 `accounts_d1_ready`、`catalog_d1_ready`、`apps_d1_ready`、`delivery_d1_ready`、`shares_d1_ready` 为 `true`，写入方式见 `development/test-e2e.mjs` 中的 `readyFlags`。迁移种入订阅主域。保持本地测试的域名限制关闭，以便通过 localhost 读取客户端导入 URL 的同一路径。
3. 注入本地测试密钥 `BOOTSTRAP_SECRET`、`SESSION_KEY`、`DATA_ENCRYPTION_KEY`、`P5_REDEMPTION_FINGERPRINT_KEY`。各原始密钥使用 32 字节编码成 43 字符 base64url。另注入 JSON 形状为 `{"active":"v1","keys":{"v1":"<43 字符 base64url 测试密钥>"}}` 的 `REDEMPTION_HMAC_KEYS`。复用既有本地数据时使用该库对应的测试密钥。
4. 从仓根启动 `CLOUDFLARE_INCLUDE_PROCESS_ENV=true npm run dev -- --host 127.0.0.1 --port 4173 --strictPort`。运行 `SUBPANEL_EXTERNAL_SERVER=1 npx playwright test -c development/playwright.config.ts review-pr3.spec.ts`。浏览器用例只解析客户端将收到的 Clash 格式，真实客户端安装或导入行为还需实测。

## 迁移演练与后续

- 本次无 schema 改动。精确邮箱与单邀请码域名绑定需要新增持久字段、创建表单、后端原子校验与旧邀请码兼容。当前环境不能启动历史 D1 副本所需的服务，未保留 0049。
- 通知投递详情和独立重试历史仍待实现。现有 outbox 单行状态缺少独立的重试记录实体，后续要连同通知详情、重试幂等和历史 D1 演练完成。
- 主域切换后的复制、二维码和客户端导入一致性，旧形态数据的实际读取对照，以及来源恢复后的待办解除，仍需执行环境实测。
- PR 4 页面内重排独立处理。

## 分支与提交

- 分支 `task/review-pr3-package-delivery`，当前 HEAD 和基底均为 `7e436de`。
- 提交身份已确认为 `92413270+chuyiyue@users.noreply.github.com`。暂存时共享 Git 元数据目录拒绝创建 `index.lock`，因此没有生成新提交 SHA。GitHub SSH 推送预检同时被系统 SSH 配置的属主／权限校验拒绝，分支尚未推送。

## 执行代理复核与实测（2026-12-02，沙箱外完成）

Codex 在写完代码与初版报告后撞上用量上限中断（141,067 tokens，提示 8:24 PM 后重试），未提交、未推送。剩余收尾（复核、修正、验证、提交、rebase、推送）由执行代理直接在工作树完成，未另派引擎。

### 对 Codex 交付的修正（共 3 处，均已验证）

1. 新增生命周期用例前提错误（测试错、不是产品错）：永久实例与 grant 实例的 startsAt 相同（均为 now-1000），`starts_at - 1` 时刻两者都未生效，期望 `[shared]` 是错的，实测返回 `[]` 才是正确行为。已把永久实例 startsAt 改为 now-2000 并加注释，单文件 4/4 通过。产品侧 `[start, end)` 语义本身正确。
2. Playwright spec 第 82 行：`默认时长`是自定义 Select（button combobox），不是原生 select，`toHaveValue` 报 Not an input element；改为 `toHaveText('永久')`（与 phase4-business.spec.ts 的用法一致）。
3. Playwright spec 第 88 行：`filter({ has: editor.getByText(...) })` 的内层定位含 dialog 祖先，无法在候选 div 内匹配；改为 `locator('dl > div', { hasText: label })`。另修正 spec 头注释：`.dev.vars` 不是可选的，vite dev Worker 只读它，`CLOUDFLARE_INCLUDE_PROCESS_ENV=true` 喂不进 Worker。

### Playwright 第一轮失败根因（环境问题，不是产品问题）

第一轮跑在 4173 上已有的旧 vite 服务器上：test-e2e.mjs 的等待循环在自家 vite 报 EADDRINUSE 之前就 fetch 到 200，误认服务已起，整轮跑在旧代码服务器上（注册页显示旧文案为证）。之后改用独立 runner：起 vite 前校验 4173 空闲、重置本地 D1 并种 7 个就绪标志、vite 起后 curl 核对 served 模块含新文案才跑 spec；另发现 npx 包装进程导致 kill 失效、旧 vite 残留占端口，已修 runner 的 kill 逻辑并清理。第一轮的请求可能写进了另一条线的本地 D1，事后在全部 worktree 的本地 D1 里 grep `pr3-` 无命中（对方 harness 每次运行都会清 `.wrangler/state`，或数据本就未落库）。

### 最终验证结果（基底已 rebase 到 origin/main 4491650，用户端四页阶段 2）

| 命令 | 结果 |
| --- | --- |
| `npm run check` | 0 错误，78 警告（与 rebase 前一致，改动文件上的 3 条为既有用 effect 模式） |
| `npm run test`（vitest 全量，无 `.dev.vars`） | 84 文件全部通过；696 通过、1 跳过、0 失败（基底 695＋本线新增 1） |
| `npm run build` | 通过（仅既有大分块警告） |
| Playwright `review-pr3.spec.ts` | 1/1 通过（10.4 秒，rebase 前后各通过一次） |

### 发布门槛四项（全部实测通过）

| 门槛 | 覆盖 |
| --- | --- |
| 任务永不结束 | `admin-overview.test.ts` 既有用例（正常推进、租约超时中断、队列重投）全量通过 |
| 同次兑换重复发放 | `plan-redeem.test.ts` 既有用例（事务、同键回放、并发最后一份）＋ Playwright 丢响应后重试只产生一份 |
| 失效实例继续输出节点 | 新增生命周期用例（到期／暂停／恢复／撤销边界）＋ Playwright A 到期后聚合剩 2 节点 |
| 有效链接意外作废 | 新增生命周期用例（非重置聚合 token 不变、重置后旧 token 404）＋ Playwright A 到期后聚合地址不变 |

### 分支与提交

- 分支 `task/review-pr3-package-delivery`，提交 `77d69c3`（rebase 后），基底 `origin/main` 4491650，已推到 GitHub。
- 本次无 schema 改动，无 0049 迁移。精确邮箱绑定、通知投递详情与人工重试留给后续阶段（见上文“迁移演练与后续”）。

### 补记（执行代理，2026-12-02）：UI 子集回归

- 默认 vitest 配置只含 `development/tests/worker/**`，`user-pages-style.test.tsx` 在另一配置 `development/vitest-pages-node.config.ts` 里。复核时发现它断言旧提示文案“请向管理员获取邀请码”，被本次 RegisterPage 改动打破（1 失败 / 5 通过）。
- 已把断言改为新文案，随本分支一并提交。`vitest-pages-node` 子集重跑：299 通过、1 失败；唯一失败是 `data-cache.test.ts`（基底既有，阶段 B 已记录为 pages 子集 299/300 的唯一失败，与本线改动无关）。
- 因此最终验证补充：Worker 全量 696 通过、1 跳过、0 失败；UI 子集 299 通过、1 失败（基底既有 data-cache）。
