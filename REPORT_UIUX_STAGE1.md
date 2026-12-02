# SubPanel UI/UX · 阶段一适配核对

依据工作树源码、锁文件和简报给出的 17 项公开用途说明。页面短板来自源码和样式，实际浏览器表现、第三方当前 API 与兼容性未核实。以 Apple、Linear 为美学参考，保留靛蓝 `#5e6ad2`、浅底 `#F5F5F7` 与深底 `#08090A`。保留功能、数据口径、接口、导航与权限。可省的文案删减，必要的长说明放入 ⓘ 气泡，面向用户的文案最后一句省略句号。

## 1. 现状速写

### 技术栈

- `package.json`、`package-lock.json`、`vite.config.ts` 显示 React 19、React Router 7、Vite 8、TypeScript 6，Cloudflare Vite 插件与 Wrangler 4 驱动 Workers，Hono 4 服务端；另有 qrcode、yaml、zod 和构建、类型、lint 工具。
- 样式为 `src/styles/tokens.css`、`components.css`、`controls.css` 与页面 CSS。主题通过既有变量传递；依赖清单中没有 Tailwind、shadcn 或 Radix。
- 图标主要为 lucide-react（声明 `^1.26.0`，锁定 `1.78.0`），见 `src/features/user/MinePage.tsx`、`src/ui/HintTip.tsx` 与 `src/features/delivery/SubscriptionImports.tsx`。五页操作图标以这套线性风格为主，`StatCard.tsx` 的内联 SVG 是进度环，`MyNodesPage.tsx:108` 的 CSS 圆点是状态标记；五页操作未见 emoji 图标。
- 动效是 CSS。 `src/styles/components.css:135,241,421,570,685` 有控件、加载、Toast 和弹窗动效。`tokens.css:101,171` 默认 160ms，减弱动效时将通用时长归零；弹窗只在允许动效时入场，Toast 和加载条在减弱模式停播，Spinner 在该模式放慢。
- `src/ui/Dialog.tsx` 用原生模态框、初始与恢复焦点，`ConfirmDialog.tsx` 包装确认操作；`Select.tsx`、`Controls.tsx`、`RowActions.tsx` 覆盖下拉、原生表单选择、行操作。 `HintTip.tsx` 用原生 Popover，`hint-placement.ts` 实现翻转、视口夹紧与滚动重定位。
- `src/app/App.tsx:19` 挂载 `ToastProvider`，`src/ui/Toast.tsx:16–73` 普通提示 2.5 秒、错误 5 秒；`InlineMessage`、`StatusMessage`、`ErrorState` 承担就地反馈。图表能力见 `StatCard.tsx` 的进度环及总览原生 `progress`；分组节点顺序用上移/下移，未见拖拽依赖。其他未列入依赖的候选包括 Motion、Floating UI、Sonner、dnd kit、Recharts、Storybook。
- `package.json` 提供 dev/build/preview、check/lint/check:patterns、test/test:watch、pretest:e2e/test:e2e、deploy/cf-typegen。Vitest 声明 `^4.1.12`、锁定 `4.1.12`；Playwright Test 声明 `^1.61.1`、锁定 `1.65.1`，`development/playwright.config.ts` 配置 Chromium 与失败截图。E2E 脚本会清理本地 Wrangler 状态。

### 设计系统沉淀

- 第一阶段留下 `development/design-system-pr1/baseline.spec.ts` 的视觉基准；`UI_GUIDE.md:165` 记录用户管理、用户底栏设置、套餐详情三页共 12 张图。
- 第二阶段抽取 `src/ui/SettingsActionBar.tsx` 的操作区、图标按钮和设置确认交互；用户底栏设置是实际试点，见 `UI_GUIDE.md:129–133`。
- 第三阶段的 `src/ui/patterns/` 提供 `ListPage/ListResults`、`SettingsPage/SettingsSection`、`DetailPage/DetailAttributes`；真实调用分别见 `/users`、`/system/user-navigation` 与 `/me/:section`、`/me/plans/:instanceId`。
- `src/app/router.tsx:43,127` 以 `import.meta.env.DEV` 守门并懒加载 `/__examples/patterns/:pattern`。`src/ui/patterns/__examples__/PatternExamples.tsx` 按模板分派；`?state=` 可看列表 loading/empty/error、设置 error/conflict/readonly、详情 expired。
- `UI_GUIDE.md:110–155` 规定单页主操作、就地反馈、320px 窄屏、767/768px 外壳切换及组件复用顺序。基础层已有 PageContainer、PageHeader、FilterBar、DataTable、Pagination、表单、状态和确认组件；`development/scripts/check-page-patterns.mjs` 与 `development/tests/ui/page-patterns.test.tsx` 提供检查。

## 2. 17 项逐项结论

「已在用」包含等价能力，表内区分第三方锁定版本与自建实现。优先级、工作量和风险用于适配项。

| # | 仓库 | 结论 | 原因 | 具体落点 | 优先级 | 工作量 | 风险 |
|---|---|---|---|---|---|---|---|
| 1 | UI UX Pro Max | 不适配 | 按行业生成整套视觉规范的主要产出与已定配色、主题令牌和页面规则重叠 | — | — | — | — |
| 2 | Taste Skill | 适配 | 可用作信息层级与间距评审，沿用现有字体、色板和控件 | `src/features/user/HomePage.tsx` 的服务摘要和提醒，及 `src/features/delivery/PackageSubscriptions.tsx` 的聚合区和套餐卡 | P1 | 小 | 低 |
| 3 | Impeccable | 适配 | 以简报所述 62 条规则为评审来源，规则清单和当前条数未核实；先聚焦密度、响应式、键盘和状态反馈 | 审 `HomePage.tsx`、`MySubscriptionsPage.tsx`/ `PackageSubscriptions.tsx`、`MyNodesPage.tsx`、`MinePage.tsx`、`DashboardPage.tsx`，对应下节逐页发现 | P0 | 中 | 低 |
| 4 | Emil Kowalski Skills | 适配 | 用微交互原则收敛已有 CSS 曲线和时长 | `src/styles/components.css` 的 Dialog 入场和遮罩、Toast 入场；订阅导入、编辑资料是主要验收点，沿用 `tokens.css` 并验证减弱动效 | P1 | 小 | 低 |
| 5 | Penpot | 不适配 | 当前交付已有真实组件预览、令牌与浏览器基线；另建原型和同步源文件的收益有限 | — | — | — | — |
| 6 | shadcn/ui | 不适配（后续选项） | 自有 Button、Dialog、Select、状态及模板已覆盖主要场景，全面复制源码会重做样式和交互验收 | — | — | — | — |
| 7 | Tailwind CSS | 不适配（后续选项） | 现行变量与 CSS 已覆盖布局、间距和断点，全量迁移涉及跨页样式级联和构建链 | — | — | — | — |
| 8 | Radix UI | 已在用（等价能力） | `src/ui/Dialog.tsx` 原生模态及焦点恢复，`Select.tsx` 自建选择控件，`RowActions.tsx` 原生 Popover；本地实现随 SubPanel `0.1.0` 源码交付 | 现有模态、下拉和行操作 | — | — | — |
| 9 | Lucide | 已在用 | `lucide-react` 声明 `^1.26.0`、锁定 `1.78.0` | `MinePage.tsx` 的设置和目录项、`HintTip.tsx` 的 Info、`SubscriptionImports.tsx` 的外跳图标 | — | — | — |
| 10 | Motion | 不适配 | 当前明确需求是短促的入场和反馈，已有 CSS 和减弱动效；未发现需要弹簧布局编排或滚动动效的交互 | — | — | — | — |
| 11 | Magic UI | 不适配 | 光效和展示动效适用于营销展示，轮询进度、表格和设置需要稳定的阅读层级 | — | — | — | — |
| 12 | Floating UI | 适配 | 现有 HintTip 只按窗口矩形判断锚点可见性；嵌套滚动区会裁切锚点的场景，定位逻辑未计算祖先裁切边界。短视口两侧均放不下时，现有垂直夹紧允许气泡与控件重叠；实际浏览器复现未核实 | 先在 `src/features/catalog/SourcesPage.tsx:495,549` 的来源弹窗 ⓘ 复现，再在 `src/ui/hint-placement.ts` 试点避让及隐藏裁切锚点，`HintTip.tsx` 保留原生开关和键盘行为；原生方案若已通过则结束试点 | P2 | 中 | 中 |
| 13 | Sonner | 已在用（等价能力） | 自建 `src/ui/Toast.tsx` 随 SubPanel `0.1.0` 源码交付，`src/app/App.tsx` 全局挂载，支持定时与播报；现有复制错误等继续用就地反馈 | `src/features/accounts/UsersPage.tsx`、`src/features/plans/PlansPage.tsx` 等已有 `useToast` | — | — | — |
| 14 | dnd kit | 适配 | 管理端分组已有手动节点排序，跨多行需逐次点击，拖动可以复用同一草稿顺序 | `src/features/catalog/GroupsPage.tsx:188–196,363` 编辑弹窗的 `nodeOrder`；保留上移/下移、提交和重开后的顺序，按节点 ID 重排同一数组 | P2 | 中 | 中 |
| 15 | Recharts | 适配 | 上次拉取的三个结果计数都是来源数，可以直接比较；现有总览展示任务快照，历史列表按需读取 | `src/features/dashboard/DashboardPage.tsx:365–379` 和 `overview.css` 给上次全局节点拉取做三行离散条形图，直接用 `succeeded/failed/skipped`，保留“跳过（含范围外）”和原始计数，不用 `total` 作比例分母；没有记录时沿用现状 | P2 | 中 | 中 |
| 16 | Storybook | 不适配（后续选项） | DEV patterns 已覆盖当前模板和主要边界态，另建故事、模拟上下文和 CI 会产生双份维护 | — | — | — | — |
| 17 | Playwright | 已在用 | `@playwright/test` 声明 `^1.61.1`、锁定 `1.65.1`，已有真实 Chromium 测试和截图能力 | `development/playwright.config.ts`、`development/test-e2e.mjs`、`development/design-system-pr1/baseline.spec.ts` | — | — | — |

## 3. 五页源码短板

### 用户首页 /home

- 页头已有“打开订阅”，摘要卡再用整行“点击查看订阅列表”，节点卡也用“点击查看全部节点”补充操作说明（`src/features/user/HomePage.tsx:116–122,166–171`）。覆盖 #2、#3，可用卡片自身的可操作样式表达入口。
- 到期和激活提醒逐条使用完整警示块，并重复“前往处理”；多条提醒会重复同等级按钮（`src/features/user/HomePage.tsx:139–147`）。覆盖 #2、#3，可将操作收敛为就近链接，保留各套餐原去向。
- 摘要、提醒、快捷入口读取失败只显示错误文字；首页没有就地重试按钮（`src/features/user/HomePage.tsx:100–109,121,142,151–162`）。超出本轮仓库适配范围，涉及新增读取触发入口，记录现状。

### 我的订阅 /subscriptions

- 自有实例分支的聚合区连续显示定义、两项计数、遮罩链接和状态说明；复制、导入与管理操作由不同组件分两组渲染（`src/features/delivery/MySubscriptionsPage.tsx:56–61,165–173`，`src/features/delivery/PackageSubscriptions.tsx:169–182`）。覆盖 #2、#3，保留醒目的阻断说明，聚合定义可进 ⓘ。
- 套餐卡外层已有“复制单独链接”，每份套餐的“导入客户端”要先打开“订阅详情”，且夹在流量与去往其他页面的操作之后（`src/features/delivery/PackageSubscriptions.tsx:115–127`）。覆盖 #2、#3，可通过同一卡片内的操作分组提高可发现性，保留原条件和目标。
- 复制成功文案是在操作行下方的 `StatusMessage`；连续查看多份套餐时各行都可留下成功文案，组件内没有自动清除计时（`src/features/delivery/PackageSubscriptions.tsx:53–87`）。覆盖 #3，评估成功态占位与可读性，错误及人工复制入口保持就地。

### 我的节点 /nodes

- 所属订阅仅显示第一份，其余使用表格内的“另 N 份”展开；展开会在表格单元格插入完整列表（`src/features/user/MyNodesPage.tsx:276–290`）。覆盖 #3，验收长名称、展开提示和多行扫读。
- 全部视图的游标分页只显示上/下一页，既有 `matched` 未在分页旁表达；有搜索和协议组合时，用户只能从翻页按钮判断还有没有数据（`src/features/user/MyNodesPage.tsx:250–257,287–294,329–360`）。覆盖 #3，可使用已有匹配数，保持游标与请求参数。
- 单订阅的无匹配态用普通段落，全局的无匹配态带清除筛选；同一筛选条件在两处的呈现密度和层级不同（`src/features/user/MyNodesPage.tsx:298–305,350–369`）。覆盖 #3，统一视觉层级，沿用原有操作能力。

### 个人中心 /me

- 资料区的“改名”置于用户名旁，“编辑”置于卡片右侧，打开后才由弹窗标题明确后者编辑显示名称（`src/features/user/MinePage.tsx:125–145`）。覆盖 #3，可用短而明确的按钮标签。
- 姓名、用户名和邮箱应用单行省略，完整文本依靠 `title`，触屏缺少同等的原位读取方式（`src/features/user/MinePage.tsx:130–137`，`src/styles/pages-plans-me.css:27–57`）。覆盖 #3，验证长内容与两个操作同屏时的换行策略。
- 无套餐时，上方显示“暂无套餐，去兑换套餐”，紧邻的我的套餐入口又同时显示“0 个套餐”和“暂无套餐”（`src/features/user/MinePage.tsx:164–186`）。覆盖 #3，可合并重复描述，保留入口及原路径。

### 管理员总览 /dashboard

- “上次全局节点拉取”把成功、失败、跳过、错误理由、耗时及来源结果入口放在一段内（`src/features/dashboard/DashboardPage.tsx:365–379`）。覆盖 #3 的信息层级与 #15 的三类结果数对照，错误原因与操作仍可读可达。
- 来源详情把结果、数据保留状态、耗时、新增/更新/移除和重试挤在单个列表项中，多数以间隔点串联（`src/features/dashboard/DashboardPage.tsx:157–177`）。覆盖 #3，先按状态、数量和操作拆层。
- 历史任务加载完成但没有已结束的任务时，分支只渲染空列表；用户看不到明确空态（`src/features/dashboard/DashboardPage.tsx:181–201`）。覆盖 #3，可复用现有空态展示。

## 4. 阶段二实施顺序

现有用例入口包括 `development/tests/browser/user-four-pages-stage2.spec.ts`、`user-subscriptions.spec.ts`、`admin-groups.spec.ts` 和 `review-pr4.spec.ts`；气泡定位另有 `development/tests/ui/hint-tip-position.test.ts`。

同一角色、同一 fixture、同一交互状态做改前改后截图；沿用 Playwright Chromium，普通和减弱动效、浅深主题分别验收，并以键盘断言补足截图无法判断的焦点行为。这里的顺序含条件试点。

1. **P0 · #3 Impeccable** — 先用简报所述评审范围核对五页，再在 `src/features/user/{HomePage,MyNodesPage,MinePage}.tsx`、`src/features/delivery/{MySubscriptionsPage,PackageSubscriptions}.tsx`、`src/features/dashboard/{DashboardPage.tsx,overview.css}` 和对应 `src/styles/{pages-nav,pages-plans-me,pages-user-d}.css` 修正表格多订阅、长资料、空态和信息层级；对照 `/home`、`/subscriptions`、`/nodes`、`/me`、`/dashboard` 的 320×800、767×900、768×900、1440×1000，覆盖长数据、空态和错误。
2. **P1 · #2 Taste Skill** — 在 `src/features/user/HomePage.tsx`、`src/features/delivery/PackageSubscriptions.tsx` 和 `src/styles/{pages-user-d,pages-nav}.css` 收敛摘要提示、提醒动作及套餐卡层级，聚合长说明复用 `HintTip.tsx`；对照 `/home`、`/subscriptions` 的 320×800、390×844、1440×1000，覆盖多提醒、同名套餐、可导入与阻断态。
3. **P1 · #4 Emil Kowalski Skills** — 在 `src/styles/components.css`、`src/styles/tokens.css` 收敛弹窗、遮罩与 Toast 入场曲线，验证 `/subscriptions` 导入、`/me` 编辑及 `/users` 通知在 390×844、1440×1000 的打开和稳定帧，另断言减弱动效、Esc、焦点恢复和播报。
4. **P2 · #12 Floating UI** — 在 `src/features/catalog/SourcesPage.tsx` 的来源编辑弹窗先用触屏和键盘复现裁切或遮挡，复现后才对 `src/ui/{HintTip.tsx,hint-placement.ts}` 做定位试点；对照 `/catalog/sources` 与复用气泡的 `/subscriptions` 在 320×568、390×844、1440×1000 的顶部、底部和嵌套滚动状态。
5. **P2 · #14 dnd kit** — 在 `src/features/catalog/GroupsPage.tsx` 及 `src/styles/app.css` 的 `.order-list` 给现有节点顺序添加拖动手柄并复用草稿，截图对照 `/catalog/groups` 编辑弹窗 390×844、1440×1000 的拖前与落下状态，验证滚动、键盘移动、取消与保存重开。
6. **P2 · #15 Recharts** — 在 `src/features/dashboard/{DashboardPage.tsx,overview.css}` 试作上次任务的三类计数条，对照 `/dashboard` 的 320×800、768×900、1440×1000，验证全零、部分失败、暂无历史和减弱动效，逐项比对图上计数与原文。

## 5. 后续选项

- **Tailwind 全量迁移**　成本是迁移主题变量、现有选择器、断点、跨页覆盖和构建配置，再补全浅深和移动截图；收益是布局与间距写法统一，新增页面可复用同一套工具类。
- **shadcn/ui 全量迁移**　成本是逐项移植本地表单与模态约定、样式令牌、焦点和桌面/移动差异，并回归现有模板及调用方；收益是获得可读的通用组件源码和较大的组件样例生态。
- **Storybook**　成本是维护构建、故事、路由和会话/主题/数据模拟，再接入 CI 并同步 DEV 示例；收益是跨功能浏览组件状态、分享单个场景以及按组件做视觉对照，组件消费者增加时价值更高。

基底提交 `7d92cfca9f145cbf210a50f0a4d8b3c0883d9ff1`  
结论统计 **已在用 4 项 / 适配 6 项 / 不适配 7 项**
