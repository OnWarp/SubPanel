# SubPanel UI/UX 阶段二

五页精修、信息层级与间距、动效收敛、总览计数条形图、分组顺序拖拽已实现。条形图和拖拽使用原生方案。来源气泡完成了源码核对与复现用例，试点待执行代理的真实浏览器结果

## 逐项交付

### #3 Impeccable · 五页精修

- `src/features/user/HomePage.tsx`、`src/styles/pages-user-d.css` 移除服务摘要的两条操作说明，摘要卡用箭头体现可操作性。到期、激活提醒将套餐名作为就近链接，每条链接仍指向原套餐详情
- `src/features/delivery/PackageSubscriptions.tsx`、`src/features/delivery/MySubscriptionsPage.tsx`、`src/styles/pages-plans-me.css` 将聚合定义放入 ⓘ，阻断原因使用现有警示样式。聚合操作同组呈现，单份套餐的复制、导入和订阅详情放在同一操作区。复制成功只显示最近成功的一条，2.5 秒后清除，复制错误和手动复制入口仍在原操作处
- `src/features/user/MyNodesPage.tsx`、`src/styles/pages-nav.css` 在游标分页区显示已有的 `matched`，在单页结果也可读取匹配数。全局和单订阅无匹配都使用 `EmptyState`，全局继续提供清除筛选。“另 N 份”内的长名字可换行，展开列表有独立行距
- `src/features/user/MinePage.tsx`、`src/styles/pages-plans-me.css` 区分“改名”和“编辑显示名称”，长姓名、用户名、邮箱在卡片内换行。零套餐只显示一次“暂无套餐”，保留兑换和我的套餐两个入口
- `src/features/dashboard/DashboardPage.tsx`、`src/features/dashboard/overview.css` 将上次任务与来源详情按状态、计数、耗时、原因和操作分层。历史列表加载成功而没有已结束任务时复用 `EmptyState`
- 保留链接目的地、请求参数、接口、权限、筛选、分页、重试及保存逻辑。复制成功的显示周期和导入按钮的位置属于本轮 UI 调整
- `development/tests/browser/ui-ux-repo-optimization.spec.ts` 新增独立用例，断言提醒各自的目的地、气泡开关、成功态替换及清除、匹配数、长订阅名展开、两处空态、资料换行、零套餐文案与入口、历史空态。已有 `user-four-pages-stage1.spec.ts`、`user-four-pages-stage3.spec.ts`、`user-four-pages-stage4.spec.ts`、`user-perm-phase1.spec.ts`、`review-pr3.spec.ts`、`user-subscriptions.spec.ts` 更新受文案或操作位置影响的选择器

### #2 Taste Skill · 信息层级与间距

- `src/features/user/HomePage.tsx`、`src/styles/pages-user-d.css` 收紧摘要标题、数据卡和提醒列表的节奏
- `src/features/delivery/PackageSubscriptions.tsx`、`src/styles/pages-plans-me.css` 让聚合标题、计数、状态与操作各自成组，套餐卡把操作集中到摘要下，沿用现有控件、变量和 `src/ui/HintTip.tsx`
- 保留字体、主题、接口、导航和权限。通过 `ui-ux-repo-optimization.spec.ts` 的摘要文案、提醒链接、聚合气泡和导入可见性断言验收，沿用原截图用例、截图路径和基线 mock

### #4 Emil Kowalski Skills · 入场动效

- `src/styles/tokens.css`、`src/styles/components.css` 将 Dialog 面板、遮罩及 Toast 入场统一为现有 160ms 与 `cubic-bezier(.2, .7, .3, 1)`
- 保留 `prefers-reduced-motion` 下 Dialog 和遮罩不播放、Toast 停播、Spinner 1.6s 的处理，Dialog 焦点、Esc、Toast 播报及页面接口、导航和权限沿用现有逻辑
- `ui-ux-repo-optimization.spec.ts` 断言减弱动效下订阅导入、个人中心编辑和用户管理编辑的 Dialog 面板及遮罩无动画，Esc 关闭后恢复焦点。用户管理通过修改邮箱触发 Toast，检查 `status` 播报角色及动画停播。在个人中心保存资料的等待期间检查 Spinner 动画时长 1.6s

### #15 Recharts · 总览计数条形图

- `src/features/dashboard/DashboardPage.tsx`、`src/features/dashboard/overview.css` 用语义化计数列表和 CSS 实现三行离散条形图。直接显示 `succeeded / failed / skipped`，包括“跳过（含范围外）”。以三类最大计数为共同比较尺度，全零时保留三个 0 和三条空轨，无记录时沿用“尚未执行”，图形静态呈现
- 保留应拉取来源数、任务状态、数据口径、来源结果入口、接口、导航和权限
- `ui-ux-repo-optimization.spec.ts` 路由 mock 覆盖三类均非零且跳过多于应拉取来源数、全零、无记录，检查原始计数、条宽比例、减弱动效下无动画及历史空态
- npm registry DNS 请求失败，采用局限在总览的原生绘制。图形交付已落地，Recharts 包未接入

### #14 dnd kit · 分组节点排序

- `src/features/catalog/GroupsPage.tsx` 和 `src/styles/app.css` 的 `.order-list` 规则增加可聚焦拖动手柄。Pointer Events 处理鼠标及触屏拖动、落点提示、列表边缘滚动和取消。松开时按节点 ID 移动，沿用同一 `nodeOrder` 草稿。原上移、下移仍支持键盘
- 保留请求载荷、保存和取消、规则预览、导航及权限
- `ui-ux-repo-optimization.spec.ts` 断言手柄可聚焦、Enter/Space 上下移、放弃草稿、拖动状态、拖过边缘滚动、落下重排、保存载荷和重开顺序
- dnd kit 离线缓存缺失，采用局限在节点顺序列表的 Pointer Events 实现。拖拽交付已落地，dnd kit 包未接入

### #12 Floating UI · 条件试点

- 阅读 `src/ui/hint-placement.ts`、`src/ui/HintTip.tsx` 和 `src/features/catalog/SourcesPage.tsx` 的来源编辑高级设置与同步差异预览。原生 top layer 可越出普通滚动容器，定位会响应嵌套滚动，但目前只用窗口矩形判断锚点可见性。两侧都放不下时，垂直钳位也可能让气泡覆盖控件。这两点是源码观察，真实浏览器结果待定
- 新增 `development/tests/browser/ui-ux-hinttip-repro.spec.ts`。在 320×568 触屏视口使用 mock 远程来源，打开真实来源弹窗，检查气泡边界、四角命中、与控件是否重叠、Esc 和焦点。将编辑弹窗的真实高级设置限制为内层滚动区，滚动至锚点完全离开内层可视区但仍处于窗口内，断言气泡隐藏
- 依简报由外部执行代理跑 Chromium。当前未引入 Floating UI，也没有改定位、原生开关、键盘行为、接口、导航或权限。若执行代理确认裁切、遮挡或用例跑不通，记录现场后再按简报决定最小试点

## 17 项最终状态

| # | 项目 | 阶段一 | 阶段二实际结果 |
|---|---|---|---|
| 1 | UI UX Pro Max | 不适配 | 未采纳 |
| 2 | Taste Skill | 适配 | 已落地层级和间距 |
| 3 | Impeccable | 适配 | 已落地五页精修 |
| 4 | Emil Kowalski Skills | 适配 | 已落地共享入场动效 |
| 5 | Penpot | 不适配 | 未采纳 |
| 6 | shadcn/ui | 不适配，后续选项 | 未采纳 |
| 7 | Tailwind CSS | 不适配，后续选项 | 未采纳 |
| 8 | Radix UI | 已在用等价能力 | 沿用本地实现 |
| 9 | Lucide | 已在用 | 沿用现有依赖与线性图标 |
| 10 | Motion | 不适配 | 未采纳 |
| 11 | Magic UI | 不适配 | 未采纳 |
| 12 | Floating UI | 适配，条件试点 | 已交复现 spec，浏览器结果待定，当前未引入 |
| 13 | Sonner | 已在用等价能力 | 沿用本地 Toast |
| 14 | dnd kit | 适配 | 拖拽已用 Pointer Events 落地，第三方包未接入 |
| 15 | Recharts | 适配 | 条形图已用 CSS 落地，第三方包未接入 |
| 16 | Storybook | 不适配，后续选项 | 未采纳 |
| 17 | Playwright | 已在用 | 在现有截图 spec 中增加独立断言，新增气泡复现 spec |

## 新依赖

无新增包及版本，`package.json` 和 `package-lock.json` 保持原样。Recharts 安装遇到 `EAI_AGAIN`，dnd kit 离线安装遇到 `ENOTCACHED`。本轮使用两种更轻的方案，CSS 仅用于总览三条计数，Pointer Events 仅用于分组排序手柄。Floating UI 等待真实浏览器复现结果

## 验证与已知遗留

- `npm run check` 执行到 Wrangler 4.166.0 的类型检查，因 `worker-configuration.d.ts` 被判为过期而停止。前端 TypeScript 和两个交付 spec 的独立类型检查均通过。 `npm run lint` 退出码 0，现有 lint 警告仍在
- `npm run check:patterns` 因 Node 子进程启动 git 被拒绝（`EPERM`）。把 shell 取得的差异直接交给同一纯规则模块，报告了六个已存在的模板迁移缺口，涉及分组、总览、订阅两处、首页和节点页。本阶段按简报保留这些页面壳
- Playwright 交给执行代理。需补跑 `ui-ux-repo-optimization.spec.ts` 的独立断言和同角色、同数据的浅深主题前后截图，并单独跑 `ui-ux-hinttip-repro.spec.ts` 记录失败断言和现场。当前没有真实浏览器结果，也没有已确认的裁切或遮挡结论
- `wrangler.jsonc` 与 `.dev.vars` 未改动，工作树未提交

分支 `task/ui-ux-repo-optimization`  
基底提交 `7d92cfca9f145cbf210a50f0a4d8b3c0883d9ff1`
