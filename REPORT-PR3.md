# REPORT-PR3 — 设计系统 PR 3：三类页面模板

- 分支：`task/design-system-pr3-templates`
- 基底：`origin/main` `b5eb2e4`（合并设计系统 PR 2 之后；本线开工基底为 `7e436de`，PR 2 合 main 后 rebase 到 `b5eb2e4`，无冲突）
- 提交 SHA：`e149949`
- 执行：Codex@loop1（前半程）＋ 执行代理本人（后半程，见“执行过程说明”）

## 执行过程说明

Codex 在完成三类模板、两个真实页面接入、示例与测试后撞上用量上限退出（`ERROR: You've hit your usage limit ... try again at 8:24 PM`，119,000 tokens，EXIT:1），当时未写 `UI_GUIDE.md` 与本报告、未跑验证。续跑路线逐一验证均不可用：cmd 无额度（`Insufficient credits`）、Grok 未登录（须 Roye device-code 重登）、Pi 请求中断。剩余工作（UI_GUIDE.md 与组件索引、设置试点补全、全部验证、基准审阅与更新、本报告、提交推送准备）由执行代理本人在沙箱外直接完成，未另派引擎。

## 交付了什么

| 文件 | 改动 |
| --- | --- |
| `src/ui/patterns/ListPage.tsx`（新） | `ListPage`（标题 + 主操作 + 内容区）与 `ListResults`（筛选 + 批量操作 + 表格/空态/失败 + 分页），状态机 loading / refreshing / error / empty / ready |
| `src/ui/patterns/SettingsPage.tsx`（新） | `SettingsPage`（标题 + 分区）；`SettingsSection` 为 PR 2 `SettingsSection` 的薄组合（见下） |
| `src/ui/patterns/DetailPage.tsx`（新） | `DetailPage`（返回入口 + 名称 + 关键状态 + 分区属性 + 次要操作）与 `DetailAttributes`（空属性显示“暂无属性”，不渲染空 `<dl>`） |
| `src/ui/patterns/__examples__/`（新） | `ListExample` / `SettingsExample` / `DetailExample` / `PatternExamples`，挂在仅 DEV 可见路由 `/__examples/patterns/:pattern`（`import.meta.env.DEV` 守门，不进正式导航），`?state=` 切换边界状态 |
| `src/features/accounts/UserManagementPage.tsx` | 列表页接入：`PageContainer` + `PageHeader` 手工组合改为 `ListPage` |
| `src/features/accounts/UsersPage.tsx` | 列表体接入 `ListResults`；新增 `refreshing` 阶段（更新中保留旧列表）；全空与筛选无结果的空态文案现在区分 |
| `src/features/plans/MyPlanDetailPage.tsx` | 详情页接入 `DetailPage` + `DetailAttributes`；状态徽标从详情区头部移到页头状态位，删 `.upd-plan-detail-head` |
| `src/features/system/UserNavigationSection.tsx` | 设置试点补全：`SettingsSection` 改为从 patterns 模板引入，`SettingsActionBar` / `SettingsIconButton` / `SettingsConfirmation` 仍用 PR 2 的抽取；渲染 DOM 不变 |
| `src/ui/Dialog.tsx`、`src/ui/focus-field.ts` | 焦点恢复逻辑从 `Dialog` 内移到 `focus-field.ts` 的 `restoreFocus`（行为不变，供 `ConfirmDialog` 复用）；修掉重构引入的一处 oxlint `exhaustive-deps` 警告 |
| `src/styles/content-ui.css` | 详情页长标题换行（`.detail-page .topbar-page-title h1`：`white-space: normal` + `overflow-wrap: anywhere`）与页头操作换行 |
| `src/styles/pages-plans-me.css` | 删已无调用的 `.upd-plan-detail-head` 规则 |
| `src/app/router.tsx` | 仅 DEV 的示例路由 |
| `UI_GUIDE.md`（新） | “按任务找模板”表、最小可运行示例、页面规则、组件索引、本线行为变化、测试入口 |
| `development/tests/ui/page-patterns.test.tsx`（新） | 5 项单元用例 |
| `development/tests/browser/design-system-pr3.spec.ts`（新） | 8 项浏览器用例 |
| `development/vitest.controls.config.ts` | 接入 `page-patterns.test.tsx` |
| `development/design-system-pr1/baselines/` | 更新 8 张图（users / plan-detail × 390/1440 × 浅/深），理由见“基准更新”一节；user-navigation 4 张为 PR 2 已更新版本，本线不动 |

依赖方向已核查：`src/ui/patterns/` 只导入基础组件（`PageContainer`、`PageHeader`、`Section`、`FilterBar`、`DataTable`、`DetailList`、`Pagination`、`BatchToolbar`、`EmptyState`、`ErrorState`、`Button` 等）与 PR 2 的 `SettingsActionBar.tsx`，不导入套餐类型、Worker API、管理员会话或导航配置。

## 逐项交付记录

提交 SHA 一栏待协调员提交后统一填。每项状态：已通过 / 失败 / 未验证。

| # | 用户角色及入口 | 测试数据 | 操作 | 预期 / 实际 | 接口结果或截图 | 回退结果 | 状态 |
| --- | --- | --- | --- | --- | --- | --- | --- |
| 1 | 管理员，`/users` | PR 1 基准夹具：3 用户（启用管理员、启用成员、停用成员） | 打开用户管理列表 | 列表模板渲染，筛选/行/分页完整 / 与预期一致（表格区块上移 24px，见基准一节） | 基准图 `users-*-*.png` 已更新 | 回退：恢复 `ListPage`/`ListResults` 调用为原手工组合（单提交可 revert） | 已通过 |
| 2 | 管理员，`/users` | 同上，筛选无结果 | 搜索框填无匹配内容 | 空态“暂无匹配用户” / 实际一致（旧文案为“暂无用户，请先创建邀请”，本次有意区分） | Playwright `design-system-pr3` 列表用例覆盖 | 同上 | 已通过 |
| 3 | 管理员，`/users` | 同上，翻页 | 点“下一页” | 更新中保留旧行、`aria-busy`，500ms 后切页 / 实际一致 | Playwright 列表用例覆盖 | 同上 | 已通过 |
| 4 | 管理员，`/users` | 同上，选中行 | 勾选规则/用户 | 批量操作工具栏出现、可清除 / 实际一致 | Playwright 列表用例覆盖 | 同上 | 已通过 |
| 5 | 普通用户，`/me/plans/baseline-plan` | PR 1 基准夹具：已激活标准月度套餐 | 打开套餐详情 | 详情模板渲染，状态徽标在标题旁、属性/成员/节点组/操作完整 / 与预期一致 | 基准图 `plan-detail-*-*.png` 已更新 | 回退：恢复 `DetailPage` 调用为原手工组合（单提交可 revert） | 已通过 |
| 6 | 普通用户，示例详情页 `/__examples/patterns/detail` | 长名称规则、过期场景 | 打开过期详情、点“撤销规则” | 危险操作不可用；正常详情弹窗确认/取消后焦点回到触发按钮 / 实际一致 | Playwright 详情用例覆盖 | 示例路由仅 DEV 可见，不影响生产路由 | 已通过 |
| 7 | 管理员，`/system/user-navigation` | PR 1 基准夹具：版本 7 默认顺序 | 打开用户导航设置（试点补全后） | 与 PR 2 行为一致：保存/恢复默认、排序、预览、冲突、离开确认 / 实际一致 | 基准图 `user-navigation-*-*.png` 未动、复跑通过；PR 2 `settings-controls` 4/4 通过 | 回退：把 `SettingsSection` import 指回 `../../ui/SettingsActionBar`（一行） | 已通过 |
| 8 | 管理员，示例设置页 `/__examples/patterns/settings` | 错误/冲突/只读场景 | 改字段后保存失败→重试、冲突保留草稿、只读查看 | 失败保留草稿、反馈区获焦、Tab 到“重试保存”回车可保存成功；冲突后“保留草稿并继续编辑”焦点回字段；只读字段 `readonly`、保存禁用 / 实际一致 | Playwright 设置用例覆盖 | 示例路由仅 DEV 可见 | 已通过 |
| 9 | 开发者，`UI_GUIDE.md` | — | 按“按任务找模板”表选模板、复制最小示例 | 三类模板均可按示例接线 / 示例随 `npm run check` 编译、Playwright 覆盖 | 见验证一节 | 文档可独立 revert | 已通过 |
| 10 | 开发者，完成定义抽查 | 示例设置页只填字段、数据和事件 | 用模板搭一个普通设置页 | 得到正确桌面布局、手机布局、保存反馈、失败重试与键盘焦点 / 基本得到，仍需手动微调处见“仍需手动微调”一节 | Playwright 设置用例 + 响应式 4 档覆盖 | — | 已通过（有留项） |

## 验证结果

| 检查 | 结果 |
| --- | --- |
| `npm run check`（删 `.dev.vars` 后） | 0 错误，78 警告（均为基底既有；Dialog 重构引入的 1 处 `exhaustive-deps` 已修掉，79→78） |
| vitest 全量 `npm test`（删 `.dev.vars` 后） | 693 通过、1 跳过（与基底 `7e436de` / `b5eb2e4` 计数一致，无回归）；注：默认配置只含 `development/tests/worker/**`，新 UI 用例不在其中 |
| vitest controls `npx vitest run --config development/vitest.controls.config.ts` | 9 文件、41 通过（含新增 `page-patterns.test.tsx` 5/5） |
| Playwright `design-system-pr3.spec.ts`（4175 端口） | 8/8 通过 |
| Playwright `settings-controls.spec.ts`（PR 2 试点回归，4175 端口） | 4/4 通过 |
| PR 1 基准 12/12 | 12/12，两次全矩阵复跑均通过；更新前为 8 失败（users / plan-detail 有意变更）+ 4 通过（user-navigation） |
| 响应式 | 320 / 767 / 768 / 1440 四档包含在 pr3 spec 内，8/8 通过；无横向溢出，主操作、分页、弹窗确认可点击 |

验证环境说明（两次踩坑，均已处理）：
- 4173 端口被并行 PR 2 线的 dev server 占用（首次 pr3 spec 全挂的根因：请求落到旧代码的 `/dashboard`，触发未 stub 的 `/api/admin/overview`），改用 4175（`SUBPANEL_BASELINE_PORT=4175`；pr3 spec 用临时配置 `development/playwright.pr3-4175.config.ts`，提交前删除）。
- Playwright 登录须临时 `.dev.vars`（DATA_ENCRYPTION_KEY＋SESSION_KEY＋BOOTSTRAP_SECRET，43 字符 base64url）；验证完删除，`git status` 确认无残留；vitest 全量与 `npm run check` 均在删掉它之后跑。本地 D1 先清 `.wrangler/state` 再重应用迁移 0001–0048。
- 每次 Playwright 运行会清 `test-results/design-system-pr1/`，候选基准图须逐张生成、立即复制到 `baselines/`，不可批量生成后再统一复制。

## 基准更新理由（逐项，8 张）

审阅方式：8 张 actual 图逐张与旧基准像素比对（差异像素数、差异带、区域位移搜索）＋肉眼看浅色 1440/390 与深色 1440；深色 390 与像素差异率（与浅色差值 <0.1%）作一致性佐证。无重叠、无截断、无内容缺失。

### users × 4（`users-390/1440-light/dark.png`）

- 改了什么：表格区块整体上移 24px（1440 与 390 一致）。筛选行、操作按钮、表格行、分页汇总位置与内容不变。
- 为什么：`ListResults` 的结果区容器统一用 `content-stack`（与 `ListPage` 的内容栈同一样式），筛选行与表格的间距由模板接管，收紧 24px。这是模板化的直接后果，不是回归。
- 数据：1440 差异像素 8.34%（差异带只在 y[200,600) 表格区，y[0,200) 与 y[600,900) 为 0.00%）；区域位移搜索最佳 dy=-24，残留 2.64%（表头/表尾间距）。

### plan-detail × 4（`plan-detail-390/1440-light/dark.png`）

- 改了什么：状态徽标“● 有效”从详情卡右上角移到标题“标准月度套餐”旁（`DetailPage` 的 `status` 插槽）；删 `.upd-plan-detail-head` 后卡片以下内容整体上移约 27–28px（1440 为 28px，390 为 27px）。
- 为什么：详情模板规定“关键状态”属于页头区，不再由业务区在卡片内另起一行右对齐；这是本次模板迁移的核心视觉改动。
- 数据：1440 差异像素 5.95%；区域位移搜索（标题行以下）最佳 dy=-28，残留 4.78%（徽标新旧位置两处）；390 差异像素 12.23–12.90%（同为徽标移动＋整体上移，另含底部底栏遮挡范围变化）。

### user-navigation × 4

- 未动。PR 2 已更新的版本，复跑通过。

## 选用的列表页与详情页及理由

- 列表页：`/users`（`UserManagementPage` + `UsersPage`）。PR 1 样本，已有 `PageContainer` + `FilterBar` + `DataTable` + `BatchToolbar` + `Pagination` 的完整组合，复用度最高；迁移后结构一一对应进 `ListPage` / `ListResults`，无行为损失（`BatchToolbar` 在选中数为 0 时本来就返回 null，`selectedIds.size > 0` 守卫等价）。
- 详情页：`/me/plans/:instanceId`（`MyPlanDetailPage`）。PR 1 样本，已有 `PageContainer(detail)` + 内联 `PageHeader` + `DetailList`，与 `DetailPage` 结构一一对应；唯一有意视觉变化是状态徽标移位。
- 设置页：`/system/user-navigation` 的 `UserNavigationSection`（试点补全）。不另选整页：正式设置页是多分区的 `SystemPage`，其分区走 `SettingsSection`；试点是唯一已按 PR 2 抽取接线的真实设置分区。

## 完成定义抽查：仍需手动微调的地方

用模板搭示例设置页（只填字段、数据和事件）后，以下仍需业务侧或下一轮手动处理：

- 保存失败的反馈区获焦、冲突后焦点回到被改字段：模板不内置，示例里用 `feedbackRef` / `addressRef` 自己处理。下一轮可考虑把“反馈获焦”收进 `SettingsSection`。
- 详情页长标题换行依赖 `content-ui.css` 里新增的两行全局规则（`.detail-page .topbar-page-title h1`），不是组件自带；换模板的详情页如不用 `.detail-page` 包裹会丢换行。
- 设置保存区的按钮仍需业务侧显式选用 PR 2 的 `SettingsActionBar`（`FormActions` 外观不同）；`UI_GUIDE.md` 已写明，但模板本身不强制。
- `/users` 的 `refreshing` 阶段需业务侧自己维护（`loadUsers` 里置 `refreshing`），模板只按状态渲染，不自动推断取数阶段。
- 示例路由仅 DEV 可见；真实新页面仍需自己加路由与 API 接线（模板不管）。

## 明确留给后续阶段的项

- PR 4 新功能接入：把模板入口写入仓库开发说明、启用针对改动的检查、以下一项真实新功能作验收。
- 设置模板的第二个真实调用：目前 `SettingsPage`（整页壳）只有示例页使用；下一个表单式设置整页接入时再验证 `SettingsPage` 的 `form` 宽度与页头。
- `SettingsSection` 的反馈获焦收进模板（见上一节）。
- `mobile-nav.spec.ts` 等基底测试债与本线无关，未动。
- 本线不改导航 API 或数据库、不改生产数据。

## 方案引用与代码不符的地方

- 方案称 PR 3 含“设置试点补全”，但 PR 2 已把试点迁移做完（按钮、布局、预览样式）；本线补全的是“试点接进 PR 3 模板入口”（patterns `SettingsSection` 组合 PR 2 抽取），不是重做迁移。
- `npm test` 默认只跑 worker 用例（`development/vitest.config.ts` 的 include 只有 `development/tests/worker/**`）；新增 UI 用例在 `vitest.controls.config.ts` 里，须单独跑。
- PR 1 README 的候选图流程须逐张生成立即复制：每次 Playwright 运行会清 `test-results/design-system-pr1/`，批量生成会丢前面的候选图（实测丢过一次，已逐张重生成并逐张核对哈希）。

## Rebase 到 4491650

- 新 HEAD：`f25f46818f82820be69bb562f772c52f2175bbbd`（单提交，落在 `4491650`“合并用户端四页 阶段 2”之上；原报告第 5 行的 `e149949` 是 rebase 前旧提交，已作废，以此为准）。
- 冲突：唯一一处，`src/features/plans/MyPlanDetailPage.tsx`（行 67–157）。HEAD 侧（阶段 2）是旧手工组合 `PageContainer` + `PageHeader` + `.upd-plan-detail-head` 卡片内状态徽标；PR 3 侧是 `DetailPage` 模板（状态进页头 `status` 插槽、`DetailAttributes`）。
- 解法：保留 PR 3 侧的 `DetailPage` 结构，只在 actions 的 `<div className="upd-plan-actions">` 里、复制按钮之前，补回 HEAD 侧的“查看节点”链接，条件与写法照 HEAD 侧原文（`plan.status === active` 时跳 `/nodes?view=subscriptions&instance=...`）。其余一律按 PR 3 侧；与 PR 3 原提交 `4ebbda7` 相比，该文件只多这一行（`diff` 核对为 `93a94` 单行新增）。文件顶部 import 与 `src/styles/pages-plans-me.css` 均自动合好，无需手动处理。
- 逐项交付记录：与 rebase 前一致，无变化（ListPage / DetailPage / SettingsPage 三模板、设置试点补全、列表页 `/users`、详情页 `/me/plans/:instanceId`、UI_GUIDE.md 与组件索引、8 项浏览器用例加 5 项 UI 单元用例均原样保留；唯一新增行为是详情页 active 套餐恢复“查看节点”入口）。
- 重验（rebase 后全套重跑，基底 4491650）：
  - `npm run check`：0 错误（78 warnings，均为基底既有；`MyPlanDetailPage.tsx:58` 的 `setError` effect 警告在 4ebbda7 与 4491650 两侧原文里都存在）。
  - vitest 全量 `npm test`：84 文件、695 通过、1 跳过（与阶段 2 合入后基数一致）。
  - vitest controls：9 文件、41 通过（含新增 `page-patterns.test.tsx` 5/5）。
  - Playwright `design-system-pr3.spec.ts`：8/8；`settings-controls.spec.ts`：4/4。
  - PR 1 基准复跑：初跑 8 通过（users ×4、user-navigation ×4 原样通过）、plan-detail ×4 因补回的链接有意变化；逐张审过后单独更新 4 张，复跑 12/12。
  - 本地 D1：清 `.wrangler/state` 后重应用迁移 0001–0048，并按 `development/test-e2e.mjs` 插 7 个就绪标志；Playwright 用临时 `.dev.vars`（三项 43 字符 base64url），验证完已删除，`git status` 确认无残留。
- plan-detail 4 张基准更新理由：rebase 把阶段 2 的“查看节点”链接（仅 `active` 套餐可见，跳节点页按订阅视图）补回详情页操作区，排在“复制此套餐链接”之前。逐张像素比对加肉眼审过：1440 浅/深差异 0.63%（8198 像素），差异带只在操作行 y 781–816；390 浅差异 2.68%（8807 像素）、深 3.11%（10241 像素），差异带只在底部操作区/底栏 y 687–835；其余区域（标题加状态徽标、详情卡、成员、节点组）与旧基准逐像素一致。1440 上三按钮同行排列无重叠、无裁切；390 上操作区纵向堆叠，主按钮滚动后中心点命中（layout.json `primaryAfterScroll.centerHit: true`，操作顺序均为查看节点、复制此套餐链接、查看此套餐订阅）。4 张候选均逐张生成、立即复制，并与已审过的实际截图逐一核对 sha256 一致；未做全量刷新。
