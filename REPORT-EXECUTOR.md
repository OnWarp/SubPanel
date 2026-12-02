# SubPanel UI/UX 仓库优化线 — 执行报告（最终版）

> 状态：实现已全部完成；全量验证、Playwright、截图比对、清理、推分支已全部做完。**分支已推，待协调员复验与 rebase 后合 main。** 合 main 前须定夺两项（见末尾“需协调员定夺”）：①加载动画浅色断言修正（spec 一行）② #12 Floating UI 最小试点是否另派。另：origin/main 在本线验证期间由 7d92cfc 推进到 63c5495（换肤 Phase 1＋加载提速合并），合 main 前须 rebase，预期冲突见“合 main 前注意”。

- 分支：`task/ui-ux-repo-optimization`（loop1 工作树 `/data/workspace/subpanel-ui-ux-repo-optimization`）
- 基底：`origin/main` `7d92cfc`；推送时远端 `origin/main` 已为 `63c5495`（2026-12-02 fetch 核实，见下）
- 执行：Codex@loop1（模型 gpt-6.2-sol），阶段一＋阶段二＋阶段二追加（加载动画）三轮；Motion 安装与接通、验证、基线对照、全量验证、Playwright、截图比对由执行代理在沙箱外完成
- 报告文件（分支内）：`REPORT_UIUX_STAGE1.md`（17 项核对）、`REPORT_UIUX_STAGE2.md`（6 项实现）、`REPORT_UIUX_STAGE2B.md`（加载动画选型与实现）

## 17 项逐项适配结论表

| # | 仓库 | 结论 | 原因 / 落点 |
|---|---|---|---|
| 1 | UI UX Pro Max | 不适配 | 生成整套视觉规范的产出与已定配色、主题令牌、页面规则重叠 |
| 2 | Taste Skill | 适配，已落地 | 信息层级与间距评审；落到 HomePage 服务摘要/提醒、PackageSubscriptions 聚合区/套餐卡 |
| 3 | Impeccable | 适配，已落地 | 62 条规则评审五页；落到 HomePage、MySubscriptionsPage/PackageSubscriptions、MyNodesPage、MinePage、DashboardPage |
| 4 | Emil Kowalski Skills | 适配，已落地 | 微交互曲线收敛；Dialog/遮罩/Toast 入场统一 160ms + cubic-bezier(.2,.7,.3,1)，保留 prefers-reduced-motion |
| 5 | Penpot | 不适配 | 设计工具不是代码；已有真实组件预览、令牌与浏览器基线，另建原型收益有限 |
| 6 | shadcn/ui | 不适配（后续选项） | 自有 Button/Dialog/Select/状态/模板已覆盖；全量复制属重构，成本见阶段一报告 §5 |
| 7 | Tailwind CSS | 不适配（后续选项） | 现行变量与 CSS 已覆盖布局/间距/断点；全量迁移涉跨页样式级联与构建链，成本见阶段一报告 §5 |
| 8 | Radix UI | 已在用（等价能力） | 原生模态 + 焦点恢复（Dialog.tsx）、自建 Select、RowActions 原生 Popover |
| 9 | Lucide | 已在用 | lucide-react ^1.26.0（锁定 1.78.0） |
| 10 | Motion | 适配（加载动画），已落地 | 见下节“优先交付：加载动画” |
| 11 | Magic UI | 不适配 | 营销光效与面板气质不合；轮询进度、表格、设置需要稳定阅读层级 |
| 12 | Floating UI | 适配，复现成立，最小试点待定（未引入） | 见下节“#12 判定结论”：复现 spec :53 在真实浏览器复现了原生 HintTip 短板，按既定规则应做最小试点；试点未在本分支实现，待协调员定夺是否另派 |
| 13 | Sonner | 已在用（等价能力） | 自建 Toast（App.tsx 全局挂载，普通 2.5s / 错误 5s） |
| 14 | dnd kit | 适配，已落地（原生实现） | GroupsPage 编辑弹窗 nodeOrder 加拖动手柄；npm 沙箱内装不上（ENOTCACHED），改用 Pointer Events 实现，保留上移/下移；第三方包未接入 |
| 15 | Recharts | 适配，已落地（原生实现） | DashboardPage 上次拉取三类计数（succeeded/failed/skipped）离散条形图；npm 沙箱内装不上（EAI_AGAIN），改用 CSS 实现；第三方包未接入 |
| 16 | Storybook | 不适配（后续选项） | DEV patterns 预览路由已覆盖模板与边界态；另建故事 + CI 属双份维护，成本见阶段一报告 §5 |
| 17 | Playwright | 已在用 | @playwright/test ^1.61.1（锁定 1.65.1）；本线新增截图 spec 与气泡复现 spec |

统计：已在用 4 项（#8、#9、#13、#17）/ 适配 7 项（#2、#3、#4、#10、#12、#14、#15）/ 不适配 6 项（#1、#5、#6、#7、#11、#16）。#12 的试点尚未实施，只完成复现判定。

## 逐项交付记录

### #3 Impeccable（P0，五页精修）

- HomePage：删摘要卡两条操作说明（箭头体现可操作），到期/激活提醒的套餐名改为就近链接（去向不变）
- PackageSubscriptions/MySubscriptionsPage：聚合定义进 ⓘ 气泡，阻断原因保留警示样式；复制/导入/详情集中到同一操作区；复制成功只留最近一条，2.5s 后清除
- MyNodesPage：游标分页旁显示已有 `matched`；两处无匹配态统一用 EmptyState；“另 N 份”长名可换行
- MinePage：“改名”与“编辑显示名称”标签区分；长姓名/用户名/邮箱卡片内换行；零套餐只显示一次“暂无套餐”
- DashboardPage：上次任务与来源详情按状态/计数/耗时/原因/操作拆层；历史任务无已结束任务时复用 EmptyState
- 相关 spec 选择器同步更新：user-four-pages-stage1/3/4、user-perm-phase1、review-pr3、user-subscriptions（仅断言文案/位置跟随，无行为放宽）

### #2 Taste Skill（P1，层级与间距）

- HomePage 摘要标题/数据卡/提醒列表节奏收紧；PackageSubscriptions 聚合标题/计数/状态/操作分组；沿用现有字体、色板、控件与 HintTip

### #4 Emil Kowalski Skills（P1，动效收敛）

- tokens.css / components.css：Dialog 面板、遮罩、Toast 入场统一为 160ms + cubic-bezier(.2,.7,.3,1)；保留 prefers-reduced-motion（Dialog/遮罩不播放、Toast 停播、Spinner 1.6s）

### #15 Recharts（P2，总览计数条形图，原生 CSS 实现）

- DashboardPage + overview.css：三行离散条形图，直接用 succeeded/failed/skipped，保留“跳过（含范围外）”与原始计数，不用 total 作比例分母；全零保留三个 0 与空轨；无记录沿用“尚未执行”；减弱动效下无动画

### #14 dnd kit（P2，分组节点拖拽，原生 Pointer Events 实现）

- GroupsPage + app.css `.order-list`：编辑弹窗 nodeOrder 加可聚焦拖动手柄（鼠标/触屏拖动、落点提示、边缘滚动、取消）；松开按节点 ID 重排同一草稿数组；上移/下移保留（键盘可达）

### #12 Floating UI（P2，条件试点，未引入）

- 已读 hint-placement.ts / HintTip.tsx / SourcesPage 来源弹窗 ⓘ；源码观察到两处短板（只按窗口矩形判锚点可见性；两侧放不下时垂直钳位可能覆盖控件）
- 复现 spec `development/tests/browser/ui-ux-hinttip-repro.spec.ts`（320×568 触屏视口，mock 远程来源，断言气泡边界/四角命中/不重叠/Esc/焦点/滚动隐藏）

### #10 Motion（优先交付：加载动画）

- 选型：Motion，主包 `motion` 的 `motion/mini` 入口。兼容性：motion 14.14.0 的 React/React DOM 可选 peer 为 ^18.0.0 || ^19.0.0，项目 React 19、Vite 8、TS 6、Wrangler 4 无冲突（构建实测通过，见验证）；体积：官方文档 Mini 3.2 kB，实测整包客户端 JS 增量见下；Workers：Mini 走浏览器 Web Animations API，无 Node 服务端依赖、无额外 Vite 插件
- 未选：Sonner（通知不是加载动画）、Magic UI（营销光效，长期等待需低干扰）、Emil Kowalski Skills（动效原则，阶段二已用其思路收敛入场动效）
- 落点：共享 `src/ui/LoadingState.tsx`（LoadingState + LoadingScreen）——会话首屏、admin 外壳首屏、用户首页/节点/套餐/账户、订阅/分享/兑换、工单/知识库/公告/客户端、管理各设置页的加载态全部复用同一指示器
- 非落点（有意保留）：DataTable 首载/刷新（状态标签 + aria-busy + 占位行）、局部骨架（个人中心、管理总览、域名设置）、实际进度与计数（总览拉取、批处理）、按钮内等待（唯一 `.sp-spinner`，减弱动效 1.6s，避免与页面加载混淆）、文本等待/静默等待
- 新动画：三枚 6px 圆点（`background: var(--color-primary)`），间距 5px，纵向缩放 1→1.55→1，逐段 cubic-bezier(.2,.7,.3,1)，循环 1.2s，相邻错开 120ms，亮度恒定；减弱动效（prefers-reduced-motion）下立即停播显示静态圆点，运行中设置变化也响应；无 WAAPI 时同样静态
- 安装：Codex 沙箱内 `npm install motion` 报 EAI_AGAIN 未装上；执行代理在沙箱外重试成功，`motion ^14.14.0` 已写入 package.json / package-lock.json；`LoadingState.tsx` 内本地 `animate` 垫片已删除，改为 `import { animate } from 'motion/mini'`（调用形状与 Mini API 一致：duration 秒、ease 四元数组、repeat Infinity、delay 秒；返回值的 cancel() 沿用）
- 产物影响（本线 build vs 7d92cfc 基底 build，同一环境实测）：客户端 JS 916.99 kB（gzip 265.46 kB）vs 903.85 kB（gzip 260.97 kB），+13.14 kB / gzip +4.49 kB（含 Motion Mini 与全部阶段二代码）；客户端 CSS 187.95 kB（gzip 30.18 kB）vs 186.59 kB（gzip 29.91 kB），+1.36 kB；Worker JS 1,323.35 kB vs 1,326.65 kB（−3.30 kB，属压缩波动，基本不变）；首屏为静态导入，Mini 进入首屏模块图，未做动态导入（增量小，无需拆分）

## 全量验证（2026-12-02 收尾轮，顺序跑，无 .dev.vars）

- `npm run check`：0 错误；74 条 lint 警告（与中期一致，抽查为既有模式，如 MinePage Date.now()、setState-in-effect，与本线改动行无关）
- `npm test` 全量（`--config development/vitest.config.ts`）：**687 通过 / 14 失败 / 1 跳过（共 702），Test Files 3 failed / 82 passed（85），耗时 2827.10s**。14 项失败全部在 3 个文件：plan-entitlements.test.ts 6 项、plan-me.test.ts 3 项、spa-fallback.test.ts 5 项（均为 `Test timed out in 20000ms`）。本线零 worker 代码改动，定性如下（证据在后）：
  - spa-fallback 5 项：超时抖动，基底同败——干净基底工作树（7d92cfc）同 3 文件复跑：9 失败 / 55 通过，9 项全是 spa-fallback（比本线还多 4 项，次数随负载波动）
  - plan-entitlements 6 项＋plan-me 3 项：全量跑（负载 22+、多线并行 vitest）下失败；同一工作树单独重跑该 2 文件：**29/29 通过**；干净基底同 2 文件也通过。结论：全量并发/负载下的顺序与时间敏感抖动（plan-me 含过期边界断言，如 `takes the latest active expiry` 期望 active 3 实得 2、D1 CHECK 约束 `expires_at > starts_at` 报错），不是本线回归
  - 另：范围单测既有 1 项基底同败不变（`user-pages-style > keeps every subscription action...`，期望 '正在加载摘要' 实得 '正在加载订阅'，基底同败，stale 测试，`npm test` 只含 worker 用例，该 UI 用例不在主门禁内）
- `npm run check:patterns`：6 项违规，与中期一致，全部是 `use-template`（GroupsPage:381、DashboardPage:374、MySubscriptionsPage:103、PackageSubscriptions:187、HomePage:171、MyNodesPage:44），均为改动前就存在的 `<PageContainer width="list">`，不在本线 diff 内——属既有模板迁移缺口，非本线引入
- `npm run build`（中期）：EXIT 0（Worker + 客户端均构建成功，含 motion 导入）

## Playwright（4180 端口，`/tmp/test-e2e-uiux.mjs`，与并行线错开 4173）

跑法说明：`/tmp/test-e2e-uiux.mjs` 引用 `development/playwright.config.uiux.ts`，该临时配置在基线跑后已被删，本轮按原配置 4173→4180 重建后跑，跑完已删除（不入仓）。共三轮：

### 第一轮：9 个 spec，40 项，21.2 分钟——23 通过 / 17 失败

失败清单（按 spec）：

| spec | 通过 | 失败 | 失败原因 |
|---|---|---|---|
| ui-ux-repo-optimization.spec.ts | 10/19 | 9 | 截图 7 项 `page.goto: Test timeout of 30000ms`（负载高）；:214 同超时；:456 light 见下 |
| ui-ux-hinttip-repro.spec.ts | 1/2 | 1 | :53 复现成立（见 #12 判定）；:92 通过 |
| user-four-pages-stage1.spec.ts | 1/1 | 0 | — |
| user-four-pages-stage2.spec.ts | 1/1 | 0 | — |
| user-four-pages-stage3.spec.ts | 4/4 | 0 | — |
| user-four-pages-stage4.spec.ts | 1/6 | 5 | 截图 4 项 goto 超时；:156 Tab 循环 30s 超时 |
| user-perm-phase1.spec.ts | 5/5 | 0 | — |
| review-pr3.spec.ts | 0/1 | 1 | `apiRequestContext.fetch: connect ECONNREFUSED 127.0.0.1:4173`——spec 第 14 行写死 `origin = 'http://127.0.0.1:4173'`，4180 跑法下无服务可连；spec 端口写死问题，非产品回归 |
| user-subscriptions.spec.ts | 0/1 | 1 | 60s 超时，`/subscriptions?subscription=pagination-21` 后 `.upd-sub-package` 计数 0（期望 3）；已知抖动 spec（中期：盒子空闲时曾跑出 12/12） |

### 第二轮：单跑 ui-ux-repo-optimization.spec.ts，19 项，2.1 分钟（负载已降至 0.28）——18 通过 / 1 失败

- 8/8 截图全部通过，after 截图补齐 28/28；:214 通过；:456 dark 通过
- 唯一失败 :456 light（两次确定性复现，见下“加载动画浅色断言”）

### 第三轮：单跑 stage4 + user-subscriptions，7 项，1.9 分钟——6 通过 / 1 失败

- stage4：6/6 通过（截图 4 项＋:156＋:193），第一轮的 5 项失败均为负载超时抖动
- user-subscriptions：0/1 再次失败，但换了一种超时模式——登录页 `getByLabel('用户名')` 60s 未出现（第一轮是订阅包计数 0）。两次不同超时模式、无针对本线改动的断言失败，定性为环境抖动，留协调员定夺（空闲盒子重跑或合 main 复验时再看）

### 失败逐项定性（除 :456 light 与 #12 外均为超时/环境问题）

- **加载动画浅色断言（:456 light，确定性 spec 问题，未修）**：`ui-ux-repo-optimization.spec.ts:486` 对浅/深两主题都断言圆点 `background-color` 为 `rgb(94, 106, 210)`（#5e6ad2）。实测浅色为 `rgb(0, 113, 227)`（#0071e3）。核实：浅色主题 `--color-primary` 在基底就是 #0071e3（`tokens.css:28`，`git show HEAD` 一致，本线 diff 未动该行），深色才是 #5e6ad2（`tokens.css:127`）；圆点样式为 `background: var(--color-primary)`（`components.css:242`），实现按令牌渲染是正确的，**错的是 spec 的期望值**（写 spec 的 Codex 误把靛蓝当成两主题通用值）。修复为 spec 一行：按主题分别期望（浅 #0071e3 / 深 #5e6ad2）。按任务纪律未自行改代码，留协调员定夺。注意：rebase 到 63c5495（换肤 Phase 1 重着色）后须按新令牌重新取值，不可直接套用本轮数值
- **#12 判定结论（复现成立）**：`ui-ux-hinttip-repro.spec.ts:53`（`editor hint clears controls and closes when nested scroll clips its anchor`）失败即复现。320×568 视口，“编辑来源”弹窗内：锚点被内层滚动裁掉的断言已通过（spec:88），随后气泡应隐藏却仍可见——`expect(bubble).toBeHidden()` 失败，气泡 `<span role="note" class="sp-hint-bubble">同步失败时保留上次成功导入的节点</span>` 仍浮在“留空保持当前 URL”输入框上（失败截图已目视确认）。:92（短视口内气泡不越界）通过。结论：**原生 HintTip 短板真实存在，按既定规则 #12 应引入 Floating UI 最小试点；试点未在本分支实现，待协调员定夺是否另派一线**（只改 HintTip 锚点可见性/裁剪关闭逻辑，不动其他气泡行为）
- 其余失败：11 项截图 goto 超时＋:214＋stage4 :156 均为 30s 超时，低负载重跑全部通过；review-pr3 为 spec 写死 4173；user-subscriptions 两次不同超时模式。均无针对本线改动的断言失败

## 截图比对（像素比对 pngjs，阈值 30/765；差异图逐张目视确认）

### ui-ux 28 对（before vs after，全齐）

- 完全一致 12 对（0.00%）：dashboard ×4、groups ×4、sources ×4
- 有意差异 16 对，无意外差异：
  - home ×4（1440：0.34%；390：1.17–1.18%，区域 y129–289 / y157–434）：摘要卡“点击查看订阅列表 / 点击查看全部节点”两条操作说明删除，标签旁加 “>” 箭头——Impeccable #3，目视确认
  - me ×4（1440：0.07%；390：0.26%，区域 y107–123）：“编辑”改为“编辑显示名称”——Impeccable #3，目视确认
  - nodes-1440 ×2（1.98–2.01%，区域 y304–483）：分页旁新增“匹配 3 个节点”——Impeccable #3，目视确认（stage4 同页对照亦然）
  - nodes-390 ×2（0.24%，区域 y557–843）：视口内无可见变化，同为分页 matched 行（在折叠线下）
  - subscriptions ×4（1440：5.34–5.46%；390：20.29–20.76%，区域 y76–688 / y68–834）：聚合定义移入 ⓘ 气泡，删一行定义文字后下方内容整体上移——大百分比是垂直位移而非布局损坏，目视确认（390 浅色逐行核对：标题旁 ⓘ、第二张卡片按钮与“订阅详情”完整露出）
- 截图伪影（非产品变化）：第一轮 dashboard-390-dark 有 0.25% 差异（右上角管理员头像未加载出，空白圆圈）；重跑后 0.00%，确认是截图时机抖动
- 缺失说明：第一轮 11 张 after 因 goto 超时未产出（groups-390-dark、me ×4、nodes-1440 ×2、sources ×3、subscriptions-1440-dark）；第二轮单跑补齐，现 28/28 全齐

### stage4 16 张（HEAD 已入仓版 vs 本轮重绘）

- 10 张字节一致；6 张变化全是有意差异，与 ui-ux 对照一致：home ×4（同上）、nodes-1440-dark（“匹配 3 个节点”）、nodes-390-light（0.24%）
- 另：stage4 的 me-390 两张差异 7.49%（区域 y82–686）：个人中心头部换行重排——用户名独占一行、“改名”下移、“编辑显示名称”在右；即 MinePage 长姓名卡片内换行＋标签区分的落点，目视确认是有意差异（ui-ux spec 的 me 夹具用户名较短，只触发布签变化，未触发换行）

### home-fix 4 张（user-subscriptions spec 产物，HEAD 版 vs 本轮重绘）

- 全部是有意差异：首页摘要卡同 home 的箭头变化（desktop 2.82–2.84%，mobile 5.47–5.50%），目视确认 mobile-light 一张；其余三张像素区域与之对应
- 说明：stage4 16 张与 home-fix 4 张的改动是本轮 Playwright 运行重绘其他 spec 截图的副作用；内容全是有意差异，与本线 UI 改动一一对应，故随分支一起提交（保持入仓截图与新渲染同步，沿用 stage4 线“截图随渲染刷新”的惯例）

### 加载动画等待态截图（2B 方法）

- 临时 spec（跑完已删，不入仓）挂起 `/api/bootstrap` 与 `/api/me/overview`，1440×900 截取 4 张，存 `development/screenshots/ui-ux-repo-optimization/`：`loading-bootstrap-light.png`、`loading-bootstrap-dark.png`、`loading-summary-light.png`、`loading-summary-dark.png`；临时 spec 2/2 通过
- 目视确认（浅色两张）：会话首屏三枚蓝点＋“正在加载”居中；服务摘要卡内三枚蓝点＋“正在加载摘要”。浅色圆点为 #0071e3（浅色主题 `--color-primary`），深色为 #5e6ad2——与 :456 断言问题同一根因，见上
- 深色等待态另有 :456 dark 测试断言背书（3 圆点可见、动画数 3→减弱模式 0→恢复 3、无旧 `.sp-spinner` / `.sp-loading-bars`、aria-hidden、文案“正在加载”/“正在加载摘要”）

## 清理（已完成）

- 临时基线工作树 `/data/workspace/subpanel-uiux-baseline` 已删（`git worktree remove --force`）
- `.dev.vars` 已删（Playwright 每轮由 test-e2e.mjs 建出，跑完删除；提交前核实不存在）
- 临时 Playwright 配置 `development/playwright.config.uiux.ts` 已删（不入仓）；临时等待态截图 spec `ui-ux-loading-shot.spec.ts` 已删（不入仓）
- `git status` 无 `dist/`、`test-results/`；`node_modules` 为符号链接且已 gitignore，提交未用 `git add -A`
- stash 未动：共享 stash 栈顶 `stash@{0}`（b3b12559）按协调员指令未 pop / apply / drop（已核实是换肤 Phase 1 线的改动，与本线无关）

## 撞车 / 遗留

- **origin/main 已推进（rebase 必须）**：推送时 fetch 核实 `origin/main` 为 `63c5495`（基底 7d92cfc 已落后）。期间合入：换肤 Phase 1（`5c1e62a` / `8449352`，Token 换色）与加载提速（`63c5495`，首页数据 SWR 跨加载持久化＋bootstrap 不再读全量账号快照）。远端尚无 `task/ui-ux-repo-optimization` 分支，推送无冲突。合 main 前须 rebase 到最新 main；预期冲突点：`tokens.css`（换肤全量换色 vs 本线动效令牌）、`HomePage.tsx`（SWR 数据层 vs 摘要/箭头改动）、可能波及 `pages-user-d.css` / `LoadingState.tsx`；rebase 后须重跑 :456（按新令牌取值）与相关 Playwright spec
- **新依赖与部署**：本线新增 `motion ^14.14.0`（package.json / package-lock.json）。hwsg 部署脚本 `redeploy_subpanel.py` 不跑 `npm ci`（2026-12-02 换肤 Phase 1 线实测教训），部署前须把 `npm ci` 写进部署脚本，否则构建会因找不到 motion 失败；另注意 `npm ci` 后 `@cloudflare/workerd-linux-64` 可选依赖可能丢失须补装
- 并行线：home-top-notices 线与本线在 HomePage.tsx / pages-user-d.css 上重叠，本线改动已尽量局部，rebase 冲突时双方保留
- 阶段二安装受限说明：Recharts、dnd kit 在 Codex 沙箱内因 npm registry 不可达未装上，改用原生实现交付（CSS 条形图、Pointer Events 拖拽），功能与验收点不变；如后续仍想引包，需在沙箱外安装并回归（Motion 已证明沙箱外可装）
- 基线测试债（与本线无关，不追）：`user-pages-style` 1 项基底同败；spa-fallback 超时基底同败；user-subscriptions 抖动（两次不同超时模式，见上）

## 需协调员定夺（合 main 前）

1. **:456 浅色断言修正**：`ui-ux-repo-optimization.spec.ts:486` 把 `rgb(94, 106, 210)` 改为按主题期望（本基底：浅 `rgb(0, 113, 227)` / 深 `rgb(94, 106, 210)`；rebase 到 63c5495 后按新令牌重取）。一行 spec 改动，未在本分支做
2. **#12 Floating UI 最小试点**：复现成立，是否另派一线做最小试点（只改 HintTip 锚点可见性/裁剪关闭逻辑），或随合 main 一并处理
3. **rebase 与复验**：rebase 到最新 main（预期冲突见上）后重跑 `npm run check`、`npm test`（或至少 plan-entitlements / plan-me / spa-fallback 三文件）、`:456` 与相关 Playwright spec；user-subscriptions 建议空闲盒子重跑一次
4. 部署时记得 `npm ci`（motion 新依赖，见上）

分支 `task/ui-ux-repo-optimization`
基底提交 `7d92cfca9f145cbf210a50f0a4d8b3c0883d9ff1`
推送时远端 main `63c5495d3b26479d981cfbd5daccbb0e52f5f8ec`
是否可合 main：**分支已推，待协调员复验＋rebase；上述 3 项定夺与复验通过后可合 main**
