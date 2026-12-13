# SubPanel · DESIGN.md（Cursor 风格：暖石底 · 白卡 · 零阴影）

> 本文件是给 AI 编码 Agent 的**执行规范**：把 SubPanel 现有 UI/UX（当前是 "Apple × Linear" 蓝/靛紫体系）换成 **Cursor 官网风格**（参考 awesome-design-md 的 `design-md/cursor/DESIGN.md`，第 9 张卡片）。
> 基底：`OnWarp/SubPanel` `main` @ `7d92cfc`（2026-12-02）。所有文件路径、类名、token 名均已对照该提交核实；改代码前请再 `git pull` 后复核一次。
> **一句话给 Agent：参考 Cursor DESIGN.md：暖石底 `#F7F7F4`，1px 细边白卡零阴影，常规字重大标题，主按钮 `#F54E00`。**

---

## 0. 一页纸摘要（先读这个）

| 项 | 规范 |
| --- | --- |
| 页面底 | `#F7F7F4` 暖石（`--color-canvas`） |
| 卡片/面板 | `#FFFFFF` + **1px** 暖色细边 `rgb(38 37 30 / 0.10)`，**零 box-shadow** |
| 正文/标题 | `#26251E` 暖黑，字重 **400**（标题也是 400），仅按钮/表头/徽章/激活导航用 500，**禁止 ≥600** |
| 主色 | `#F54E00` 信号橙，**只给主 CTA 和关键强调**；橙色文字/链接用 `#C43D00`（过 AA） |
| 圆角 | 统一 **10px**（卡片/按钮/输入/弹窗/底栏）；小元素 6px；`999px` 只留给头像、开关、进度条、状态点 |
| 字体 | 无 CursorGothic 授权 → **Geist（OFL）→ Inter → 系统 CJK**，400；代码/ID/URL/订阅链接 **JetBrains Mono** |
| 五色柔彩 | `#DB9B7F` `#94B7DF` `#99CDA7` `#BFA5E2` `#C7812B` **只用于流程/状态时间线的圆点**（拉取、同步、队列、工单进度、审计活动），不得用作按钮、背景、图表主色 |
| 暗色 | **保留但降级为可选「本征灰」变体**（Eigengrau #16161D 蓝紫色相阶梯），不再默认跟随系统；严禁 IDE 式纯黑底/绿字 |
| 字体加载 | CSP 是 `default-src 'self'`（`public/_headers`、`worker/platform/http.ts`），**不能用 Google Fonts CDN**，必须经 npm 自托管 |

三条红线：① 全仓 `box-shadow` 除 `none` 外为 0；② 页面里出现的橙色实心面积 ≤ 每屏 1 个主按钮；③ 任何 `#5e6ad2 / #0071e3 / #7170ff` 蓝紫残留都算漏改。

---

## 1. 现状盘点（Agent 必读，决定改哪里）

### 1.1 技术栈与入口
- React 19 + React Router 7 + Vite + TypeScript + `lucide-react`；入口 `src/main.tsx`，路由 `src/app/router.tsx`，壳 `src/app/AppShell.tsx`。
- **没有 Tailwind / CSS-in-JS / 组件库**：纯手写全局 CSS，`src/main.tsx` 按顺序 import：`tokens.css → app.css → admin-navigation.css → components.css → pages-*.css → user-shell.css → pages-user-d.css → pages-plans-me.css → controls.css → content-ui.css`。**顺序即层叠优先级，后者覆盖前者，不要调整 import 顺序。**
- 组件库是自建的 `src/ui/*`：`Button / Controls(Input…) / Select / Dialog / ConfirmDialog / DataTable / StatusBadge / StatusPill / StatCard / PlanCard / QuickEntryCard / EmptyState / ErrorState / LoadingState / Toast / SectionTabs / SegmentedControl / Switch / CopyButton / PageHeader / PageContainer / PageFrame / Section …`，以及 `src/ui/patterns/{ListPage,SettingsPage,DetailPage}.tsx` 三个页面模板（说明见仓库根 `UI_GUIDE.md`）。**新页面一律先选模板，样式只改 CSS，不改模板结构。**

### 1.2 样式体系（现状）
- **唯一的 token 源**：`src/styles/tokens.css`（173 行）。顶部注释写明 "Apple × Linear"：亮色 = 羊皮纸 `#f5f5f7` + 蓝 `#0071e3`；暗色 = 近黑 `#08090a` + 靛紫 `#5e6ad2/#7170ff`。
- 主题机制：`public/theme-init.js`（首屏同步写 `<html data-theme>`，偏好 `system|light|dark`，默认 `system`）+ `src/theme/ThemeProvider.tsx` + `ThemeMenu.tsx`；CSS 用 `:root[data-theme='dark']` 覆盖。
- 另一套并行 token：`src/styles/content-ui.css` 的 `.content-scope { --content-bg:#fafafa; --content-surface:#fff; --content-text-primary:#171717; --content-border:#e5e5e5; --content-success:#15803d; … }`（含 dark 覆盖），`.content-page/.content-dialog` 用 8px 圆角。**这是第二个来源，必须并入主 token。**
- 硬编码残留（已核实，全部要清）：`src/styles/pages-nav.css:57` `.nav-dock .dock-item.active { background:#5e6ad2; color:#fff }`；`content-ui.css` 约 10 个十六进制；`src/styles/app.css:456` 底栏阴影 `0 8px 24px rgb(0 0 0/.12), 0 2px 6px …` + `backdrop-filter: blur(18px)`。
- **`box-shadow` 现有约 42 处**，分布在 `app.css(14) components.css(9) admin-navigation.css(4) controls.css pages-admin-ops.css pages-admin.css pages-system.css pages-user-d.css pages-users.css(各2) pages-apps/pages-nav/user-shell(各1)`；大多经 `--shadow-float / --shadow-shell / --shadow-focus / --shadow-panel` 引用，另有若干 `inset` 阴影当边框/下划线用（`pages-users.css:37`、`pages-system.css:412`、`components.css:141`）。
- 字重现状：`--weight-medium:510 / --weight-semibold:590 / --weight-strong:600` 共约 120 处引用，另有 ~14 处写死 `600`、3 处 `500`、2 处 `590`、1 处 `510`。页面标题 `--weight-page-title: var(--weight-strong)`。
- 圆角现状：`--radius-ctl/field:6px`、`--radius-card:16px`、`--radius-card-lg:20px`、`--radius-inset:10px`、`--radius-dock/sheet:12px`、`--radius-shell:14px`、`--radius-pill:999px`（21 处使用，含徽章、分段控件、底栏、`.button.danger-fill`）。**已有 bug：`--radius-md`（pages-admin-ops.css:336、home-shortcuts.css:22/94）与 `--radius-sm`（home-shortcuts.css:64）在 tokens.css 中未定义**，本次顺手补定义。
- 字体现状：`--font-sans: -apple-system, "SF Pro Text", Inter, "PingFang SC"…`，`--font-mono: ui-monospace, "SF Mono"…`；**没有任何 `@font-face`，Inter 只是系统兜底**。有些地方直接写 `font-family: monospace`（`pages-admin-ops.css:298`）。
- 字号现状偏小：`--font-xs 11 / sm 12 / body 13 / md 14 / lg 15 / title 20 / display 28`。

### 1.3 壳层与导航（已合并的近期工作，别改坏）
- **管理端**（`role==='admin'`）：`adminDomains`（`src/app/navigation.ts`）7 个域：概览 `/dashboard`、节点管理 `/catalog/*`、套餐管理 `/plans /delivery/shares /delivery/redemptions`、用户管理 `/users /invites /users/recycle-bin`、操作记录 `/activity-events`、运营管理 `/delivery/tickets /operations/notices /kb/manage /catalog/apps`、系统设置 `/system/*` + `/audit-logs`。PC 有 **侧边栏 / 顶部导航** 两种布局（`admin-layout.tsx`，账号菜单里切换），移动端是抽屉 `.sp-dialog.admin-drawer`（`admin-drawer-toggle`），**没有底栏**。样式在 `app.css`（`.sidebar/.workspace/.workspace-topbar`）、`admin-navigation.css`（`.section-tabs`、`.admin-top-navigation`）。
- **用户端**（`role==='user'`）：PC 侧栏 4 项 `userSidebar` = 首页 `/home`、订阅 `/subscriptions`、节点 `/nodes`、我的 `/me`；移动端是底栏 `UserMobileDock`（`src/app/UserMobileDock.tsx`，类 `.dock.nav-dock / .dock-item`），目的地可由管理员在 `/system/user-navigation` 配置，候选来自 `src/app/user-destinations.ts`：首页/订阅/节点/公告/工单/知识库/下载/我的（`me` 固定末位）。底栏有**悬浮 `floating`（默认）/ 内嵌 `inset`** 两种样式（`mobile-bar.ts` + `MobileBarOptions.tsx`，`localStorage['subpanel:mobile-bar']`），根节点属性 `.app-layout[data-mobile-bar]`。
- 最近的合并（`git log`）：设计系统 PR1–4（tokens/控件/三模板/迁移）→ 用户端四页阶段 1–4（首页摘要、订阅、节点、个人中心 `ProfileHeader` 降级）→ 底栏入口不重复展示于个人中心 → "悬浮模式最底部大卡容器铺满"（`FLOATING-BOTTOM-CARD-FINDINGS.md`）→ stage4 视觉回归截图刷新。**所以用户端四页 + 底栏刚稳定，是本次换肤风险最高、测试最密的区域。**

### 1.4 受视觉断言约束的测试（改样式前先读）
- `development/tests/browser/user-perm-phase1.spec.ts`：悬浮模式下 `.workspace` 必须 `background transparent / border 0 / radius 0 / box-shadow none`；`inset` 模式下 `.workspace` 背景**不得**透明；列间距按 `columnGap` 计算。
- `development/tests/browser/admin-frontend.spec.ts`：顶栏高度 `48px`。
- `development/tests/browser/modal-p1.spec.ts`：弹窗宽度 S400/M520/L720/XL960，390px 下关闭按钮高 `44px`。
- `development/tests/ui/user-pages-style.test.tsx`、`development/tests/ui/navigation-structure.test.ts`、`user-destinations.test.ts`：用户端四项导航与文案。
- 视觉基准：`development/design-system-pr1/baselines/*.png`（12 张，`/users`、`/me/plans/:id`、`/system/user-navigation` × 390/1440 × 亮/暗）与各 stage 截图。**换肤会有意改变它们，需要整体重刷并在 PR 说明里写明，不要为了让旧截图通过而保留旧样式。**

---

## 2. 设计原则（Cursor 风格，翻译成 SubPanel 的约束）

1. **纸感而非屏感**：暖石底 + 白卡，像一张排好版的纸；不做玻璃、不做渐变、不做发光。
2. **边框即层级**：所有层级（卡片、浮层、菜单、底栏、弹窗）只用 1px 暖色细边 + 底色差表达；**elevation = none**。
3. **安静的字重**：大标题、数字、卡片标题统一 400；强调靠字号、颜色、留白，而不是加粗。
4. **橙色是稀缺资源**：每个视图最多一个实心橙 CTA；橙色其余只出现在焦点环、激活下划线、进度条填充、链接文字（深橙）、未读点。
5. **信息密度克制但不低效**：管理端保持表格/列表密度（行高 48、按钮高 32），用户端移动优先（触控 ≥ 44px）。
6. **代码是一等公民**：订阅链接、Token、节点 ID、URL、哈希、`trace_id` 一律 JetBrains Mono，放进"代码井"（canvas 色底 + 1px 边）。
7. **五彩只属于过程**：五种柔彩只表示"一个动作走到哪一步"，不表示业务类别、不表示严重程度（严重程度用语义色）。
8. **不改信息架构**：本次是**视觉与交互细节**换肤，不增删页面、不改路由、不改权限、不改文案语义（除非本文明确指出）。

---

## 3. 颜色 Token

### 3.1 落地方式
- 只改 `src/styles/tokens.css` 的**值**，**保留所有现有变量名**（调用点不用动）；新增的语义名为增量。
- 删除 tokens.css 里 "Apple × Linear" 说明，换成本风格说明。
- 所有派生色继续用 `color-mix`，但混合基底从 `--color-canvas` 改为 `--color-surface`（卡片内的软底更干净）。

### 3.2 亮色（默认）`:root, :root[data-theme='light']`

```css
:root,
:root[data-theme='light'] {
  color-scheme: light;

  /* 表面 */
  --color-canvas: #F7F7F4;             /* 页面底：暖石（卡片图 #F7F7F4） */
  --color-canvas-sunken: #EFEEE9;      /* 压下的底：按下态、分段控件轨道、骨架屏 */
  --color-surface: #FFFFFF;            /* 卡片/面板/弹窗/下拉/底栏 */
  --color-surface-1: var(--color-surface);
  --color-surface-raised: #FFFFFF;     /* 无阴影，"raised" 只靠边框区分，保留旧名 */
  --color-surface-2: var(--color-surface-raised);
  --color-surface-subtle: #F2F1EC;     /* hover 行、侧栏 hover、代码内联底 */
  --color-code-bg: var(--color-canvas);/* 代码井：卡片(白)内用 canvas 色 + 1px 边 */

  /* 文字（暖黑）*/
  --color-text: #26251E;               /* 15.4:1 on #FFF */
  --color-text-muted: #6B6A64;         /* ≥4.5:1 on #FFF 与 #F7F7F4（核算：5.43 / 5.05；on #F2F1EC 4.8） */
  --color-text-faint: #8A8984;         /* 仅占位符/禁用/装饰，3.5:1，不得承载必要信息 */

  /* 边框：纯 1px 暖色，不用阴影 */
  --color-border: rgb(38 37 30 / 0.10);        /* 卡片、分割线、表格行线 */
  --color-border-strong: rgb(38 37 30 / 0.20); /* 浮层、底栏、hover 边框 */
  --color-border-control: #8A8984;             /* 输入/下拉/复选框/开关(关) 边框：≥3:1（白 3.5 / 石 3.3），WCAG 1.4.11 */

  /* 品牌：信号橙（只给主 CTA 与关键强调）*/
  --color-primary: #F54E00;
  --color-accent: var(--color-primary);
  --color-primary-hover: #DE4700;               /* 悬停：略深 */
  --color-primary-active: #C43D00;              /* 按下 */
  --color-primary-contrast: #FFFFFF;
  --color-primary-soft: color-mix(in srgb, var(--color-primary) 8%, var(--color-surface));
  --color-accent-text: #C43D00;                 /* 橙色"文字/链接/小图标"专用：5.2:1 on #FFF，4.9:1 on #F7F7F4 */

  /* 语义（与暖色协调，均降饱和；文字色在软底上 ≥4.5:1）*/
  --color-info: #2F6DB5;     --color-info-text: #285C9C;
  --color-success: #1A7F5A;  --color-success-text: #17694B;
  --color-warning: #946200;  --color-warning-text: #7A5200;
  --color-danger: #C42A4F;   --color-danger-text: #A81F40;
  --color-info-soft:    color-mix(in srgb, var(--color-info) 10%, var(--color-surface));
  --color-success-soft: color-mix(in srgb, var(--color-success) 10%, var(--color-surface));
  --color-warning-soft: color-mix(in srgb, var(--color-warning) 11%, var(--color-surface));
  --color-danger-soft:  color-mix(in srgb, var(--color-danger) 9%, var(--color-surface));

  /* 焦点：用 outline，不用 box-shadow */
  --color-focus: #F54E00;
  --shadow-focus: none;             /* 兼容旧引用，见 §6.4 逐处替换 */

  /* 过程五彩：仅用于时间线圆点（§8）*/
  --tl-thinking: #DB9B7F;  /* 暖桃：排队/准备 */
  --tl-read:     #94B7DF;  /* 雾蓝：读取/拉取 */
  --tl-grep:     #99CDA7;  /* 草绿：解析/匹配 */
  --tl-edit:     #BFA5E2;  /* 淡紫：写入/变更 */
  --tl-done:     #C7812B;  /* 琥珀：完成（比另四色更深）*/

  /* 遮罩（唯一允许的半透明大面积）*/
  --color-dialog-overlay: rgb(38 37 30 / 0.40);

  /* 阴影：全部取消 */
  --shadow-float: none;
  --shadow-panel: none;
  --shadow-shell: none;
}
```

> 五彩 hex 是从卡片图 `09.jpg` 的时间线圆点取样（Thinking/Read/Grep/Edit/Done ≈ `#DB9B7F / #94B7DF / #99CDA7 / #BFA5E2 / #C7812B`），Cursor 官方色值可能有 ±5 的差别，视觉等价。它们在白底上对比度仅 1.8–3.2:1，**所以只能当"带文字标签的冗余装饰点"**，不能单独承载信息，见 §11。

### 3.3 状态色（交互态）速查

| 状态 | 背景 | 边框 | 文字 |
| --- | --- | --- | --- |
| 默认卡片 | `--color-surface` | `--color-border` | `--color-text` |
| 卡片/行 hover（仅可点击） | `--color-surface-subtle` | `--color-border-strong` | 不变 |
| 选中行 / 当前项 | `--color-primary-soft`（极淡橙） | `--color-border` | `--color-text` |
| 按下 | `--color-canvas-sunken` | 不变 | 不变 |
| 焦点 | 不变 | 不变 | `outline: 2px solid var(--color-focus); outline-offset: 2px` |
| 禁用 | `--color-canvas-sunken` | `--color-border` | `--color-text-faint`，`cursor:not-allowed`；**不再用 `opacity:.4`**（`app.css:17`），因为会让橙按钮变脏 |
| 只读 | `--color-canvas` | `--color-border` | `--color-text` |
| 错误输入 | 不变 | `--color-danger` | 错误文案 `--color-danger-text` |

### 3.4 旧 token → 新值映射（`tokens.css` 全量，亮色）

| 现有变量 | 现值（Apple 蓝） | 新值 |
| --- | --- | --- |
| `--color-canvas` | `#f5f5f7` | `#F7F7F4` |
| `--color-surface / -1 / --surface-raised / -2` | `#fff` | `#FFFFFF` |
| `--color-surface-subtle` | `#e9e9ee` | `#F2F1EC` |
| `--color-text` | `#1d1d1f` | `#26251E` |
| `--color-text-muted` | `#6e6e73` | `#6B6A64` |
| `--color-text-faint` | `#86868b` | `#8A8984` |
| `--color-border` | `rgb(0 0 0/.08)` | `rgb(38 37 30/.10)` |
| `--color-border-strong` | `rgb(0 0 0/.16)` | `rgb(38 37 30/.20)` |
| `--color-primary / --color-accent` | `#0071e3` | `#F54E00` |
| `--color-accent-text` | `= accent` | `#C43D00` **（不再等于 accent）** |
| `--color-primary-hover` | mix 88% | `#DE4700` |
| `--color-primary-soft` | mix 10% canvas | mix 8% surface |
| `--color-info/success/warning/danger` | `#0071e3/#008a2e/#b26a00/#d70015` | 见 §3.2 |
| `--shadow-float/-panel/-shell/-focus` | 有值 | 全部 `none` |
| `--color-dialog-overlay` | `rgb(12 12 14/40%)` | `rgb(38 37 30/.40)` |
| `--font-sans / --font-mono` | SF/系统 | 见 §5 |
| `--weight-*` | 510/590/600 | 见 §5.3 |
| `--radius-*` | 6/10/12/14/16/20 | 见 §6.3 |

**`content-ui.css` 的 `--content-*`**：全部改成引用主 token（`--content-bg: var(--color-canvas)`、`--content-surface: var(--color-surface)`、`--content-text-primary: var(--color-text)`、`--content-text-secondary: var(--color-text-muted)`、`--content-border: var(--color-border)`、`--content-border-strong: var(--color-border-strong)`、`--content-success/warning/danger: var(--color-*-text)`），并**删除** `:root[data-theme='dark'] .content-scope` 整块覆盖（因为已经自动跟随）；`--content-panel-radius: 8px` → `var(--radius-card)`。

### 3.5 不再使用的颜色
`#0071e3 #5e6ad2 #7170ff #f5f5f7 #1d1d1f #08090a #0f1011 #fafafa #171717 #e5e5e5 #15803d #a16207 #b91c1c`；任何绿底黑字/黑底绿字的"终端风"配色。

---

## 4. 暗色模式立场（决策）

**决策：保留，但改为"本征灰"（Eigengrau）可选变体；默认不跟随系统，默认亮色。**

理由：
1. Cursor 这张卡片的核心主张就是"不走暗黑 IDE 套路"，品牌识别来自暖石底；默认暗色会直接破坏识别。
2. 但**完全删除暗色代价高**：`ThemeProvider/ThemeMenu/theme-init.js`、按用户保存的主题偏好、`user-perm-phase1.spec.ts` 等大量 Playwright 用例跑 `colorScheme: dark`、基准截图含暗色。删除会引入一批与视觉无关的回归。
3. 机房/夜间使用管理面板是真实场景，保留一个**柔和的本征灰暗**成本低（只改 token）。

规则：
- 默认偏好从 `system` 改为 `light`（`public/theme-init.js` 的 `read()` 兜底值、`ThemeProvider.tsx` 初始值；`ThemeMenu` 仍提供 系统/浅色/深色 三项）。**这是行为变化，放在迁移 Phase 6，单独提交。**
- 暗色走**本征灰（Eigengrau）#16161D** 基底：同一蓝紫色相族的深灰阶梯，四级明暗逐级分明——页面背景 `#16161D` → 卡片 `#21212E`/侧栏 `#1C1C28` → 浮层（弹窗/菜单/下拉/toast）`#2B2B3D` → 悬浮态 `#33334C`；**不使用 `#000/#08090a`，不使用任何无色相纯灰平涂，不使用任何绿色文字作默认文字色**。
- 暗色同样**零阴影、1px 边框、字重 400、10px 圆角**；边框用带色相的 `rgb(234 234 246 / …)`，不用中性纯灰。
- 橙色填充不变（`#F54E00` + 白字），橙色文字用 `#FF6A2B`。

```css
:root[data-theme='dark'] {
  color-scheme: dark;
  --color-canvas: #16161D;              /* L1 页面背景（Eigengrau） */
  --color-canvas-sunken: var(--color-shell-sidebar);
  --color-shell-sidebar: #1C1C28;      /* 侧栏：背景与卡片之间 */
  --color-shell-sidebar-hover: #2E2E46;
  --color-surface: #21212E;             /* L2 卡片/顶栏 */
  --color-surface-1: var(--color-surface);
  --color-surface-raised: #2B2B3D;      /* L3 浮层：弹窗/菜单/下拉/toast */
  --color-surface-2: var(--color-surface-raised);
  --color-surface-subtle: #33334C;      /* L4 悬浮态：hover 行/表头/选中项 */
  --color-code-bg: var(--color-canvas);
  --color-site-preview-dark: #1C1C28;
  --color-text: #ECECF4;               /* 15.3:1 on canvas */
  --color-text-muted: #A9A9C2;         /* 6.9:1 on surface */
  --color-text-faint: #8A8AAA;        /* 5.4:1 on canvas */
  --color-border: rgb(234 234 246 / 0.10);
  --color-border-strong: rgb(234 234 246 / 0.20);
  --color-border-control: #8484A6;     /* 4.4:1 on surface */
  --color-primary: #F54E00;
  --color-primary-hover: #FF5F14;
  --color-primary-active: #DE4700;
  --color-primary-contrast: #FFFFFF;
  --color-accent-text: #FF6A2B;        /* 5.6:1 on surface */
  --color-info: #7CA9E0;    --color-info-text: #7CA9E0;
  --color-success: #4FBF93; --color-success-text: #4FBF93;
  --color-warning: #E0A84A; --color-warning-text: #E0A84A;
  --color-danger: #F26B8A;  --color-danger-text: #F26B8A;
  --color-info-soft:    color-mix(in srgb, var(--color-info) 16%, var(--color-surface));
  --color-success-soft: color-mix(in srgb, var(--color-success) 16%, var(--color-surface));
  --color-warning-soft: color-mix(in srgb, var(--color-warning) 16%, var(--color-surface));
  --color-danger-soft:  color-mix(in srgb, var(--color-danger) 16%, var(--color-surface));
  --color-focus: #FF6A2B;
  --color-dialog-overlay: rgb(10 10 17 / 0.62);
  /* 五彩在暗底沿用同一组 hex（亮度恰好够）；浮层组件（.sp-dialog-panel/.sp-select-menu/.menu/.batch-more-menu/.sp-toast）背景引用 --color-surface-raised，亮色下与 --color-surface 同值 */
}
```

---

## 5. 字体与排版

### 5.1 字体栈
CursorGothic 是专有字体，**不得假装可用**。替代方案（均 OFL，可自托管，字形为几何/中性无衬线，400 字重下与 CursorGothic 观感最接近）：

```css
:root {
  --font-sans: "Geist Variable", "Geist", "Inter Variable", Inter,
    -apple-system, BlinkMacSystemFont, "Segoe UI",
    "PingFang SC", "Hiragino Sans GB", "Microsoft YaHei UI", "Microsoft YaHei",
    "Noto Sans CJK SC", "Source Han Sans SC", sans-serif;
  --font-mono: "JetBrains Mono Variable", "JetBrains Mono",
    ui-monospace, "SF Mono", Menlo, Consolas, "Noto Sans Mono CJK SC", monospace;
}
```

- **自托管（必须）**：`npm i @fontsource-variable/geist @fontsource-variable/inter @fontsource-variable/jetbrains-mono`，在 `src/main.tsx` **最前面**（`tokens.css` 之前）`import '@fontsource-variable/geist/wght.css'` 等；Vite 会把字体文件打进 `/assets/*`，满足 CSP `default-src 'self'`。`wght.css` 内部按 `unicode-range` 分子集，浏览器只下载用到的子集，无需额外处理（已核实 `@fontsource-variable/geist@5.3.0` 提供 `wght.css`）；**不要引 CJK 网页字体**（体积），中文走系统字体回退。
- 若不想加依赖：可只保留 `Inter`（系统有则用）+ 系统栈，视觉仍成立，但在 Windows/Android 上与设计稿有差异——需在 PR 里说明。
- 代码样式统一 `font-family: var(--font-mono)`，清掉写死的 `monospace`（`pages-admin-ops.css:298`）。
- 数字（流量、计数、金额、日期）加 `font-variant-numeric: tabular-nums;`。

### 5.2 字号 / 行高 / 字重（替换 `--font-*`）
中文 11px 可读性差，抬高底线到 12px；正文 13 → 14。

| 角色 | token | 值 | 行高 | 字重 | 用法 |
| --- | --- | --- | --- | --- | --- |
| 展示 | `--font-display` | 32px（移动 28） | 1.15 | **400** | 登录页标题、用户首页大数字（流量/到期）、套餐价格 |
| 页面标题 | `--font-title` / `--font-page-title` | 24px（移动 22） | 1.25 | **400** | `PageHeader` h1、详情页标题 |
| 卡片/分区标题 | `--font-lg`（新语义 `--font-heading`） | 16px | 1.35 | **400** | `.section-header h2`、`.sp-card-heading h2`、弹窗标题、`sp-empty-title` |
| 正文 | `--font-md` | 14px | 1.6 | 400 | 表格、表单、列表默认 |
| 次级正文 | `--font-body` | 14px→**13px 仅限密集表格副行** | 1.5 | 400 | |
| 说明/元信息 | `--font-sm` | 12px | 1.5 | 400 | 提示、表头、时间戳 |
| 极小 | `--font-xs` | 12px（原 11px，**抬到 12**） | 1.4 | 400/500 | 徽章、`nav-label` 大写小标 |
| 代码 | — | 13px mono | 1.5 | 400 | 订阅链接、ID、`pre` |

> 说明：`--font-body` 与 `--font-md` 同为 14px 是有意的（避免一次性改所有调用点）；后续可合并。`--font-lg: 15px → 16px`。**这是影响面最大的改动**（表格行高、按钮宽度会变），放在 Phase 2，单独提交，截图一并刷新。

### 5.3 字重 token 重映射

```css
--weight-regular: 400;
--weight-heading: 400;      /* 新增：所有标题/大数字 */
--weight-medium: 500;       /* 原 510 */
--weight-semibold: 500;     /* 原 590 → 压到 500，保留名字以免改 66 处调用 */
--weight-strong: 500;       /* 原 600 → 500 */
--weight-page-title: var(--weight-heading); /* 原 var(--weight-strong) */
```

- **标题类选择器必须改用 `--weight-heading`**（`h1/h2/h3`、`.sidebar-brand strong`、`.nav-status-name`（pages-nav.css）、`.sp-empty-title`、`.sp-form-group-title`、`.sp-advanced > summary`、`.upd-mine-username`、对话框标题、StatCard 数值）。
- 500 只允许：按钮、表头 `th`、徽章、激活的 Tab/导航项、表单 label、`strong` 行内强调。
- 清掉写死字重：`rg "font-weight: *(6\d\d|5\d\d|7\d\d|bold)" src` 应无结果，全部改走 token（~20 处）。
- `letter-spacing`：展示/标题可 `-0.01em`（仅拉丁字符受益；中文不要负字距）；`nav-label` 保留 `0.08em` 大写小标但字号 12。

---

## 6. 间距、栅格、圆角、边框、层级

### 6.1 间距
保留 `--space-1…7 = 4/8/12/16/24/32/48`。页内左右留白 `--space-page-inline: clamp(24px,3vw,32px)`（移动 16px）保持不变；卡片内边距桌面 20–24px、移动 16–20px；卡片之间 `--space-page-module: 24px`（移动 12–16px，`.page-stack` 现为 10px，统一提到 12px）。

### 6.2 栅格与容器
- 容器上限沿用 `PageContainer`：列表页 1440px、设置页/表单 ≤ 960px、详情 1200px、用户端内容 `--size-content-max: 1080px`。
- 统计卡：`.user-stat-grid`（桌面 3 列 / 移动 1 列）、`.user-quick-grid`（`auto-fit minmax(200px,1fr)`）保持。
- 表单列宽 ≤ 460px（`.sp-form-stack` 现状）。

### 6.3 圆角（替换 `tokens.css` 全部 radius）

```css
--radius-card: 10px;      /* 卡片、面板、弹窗、下拉、底栏、输入、按钮 */
--radius-card-lg: 10px;   /* 取消 20px 大圆角 */
--radius-panel: 10px;
--radius-page-panel: 10px;
--radius-inset: 10px;
--radius-sheet: 10px;     /* 抽屉/弹窗（移动端底部 sheet 只圆上边） */
--radius-dock: 10px;
--radius-shell: 10px;
--radius-ctl: 10px;       /* 按钮、输入、下拉触发器 */
--radius-field: 10px;
--radius-control: var(--radius-ctl);
--radius-md: 10px;        /* 补定义：此前为未定义变量 */
--radius-sm: 6px;         /* 补定义；徽章、行内代码、侧栏项、菜单项、表格行 hover、≤28px 高控件 */
--radius-pill: 999px;     /* 仅：头像(.profile-avatar, .user-center summary img)、开关 .sp-switch-track、进度条、状态点 */
```

`--radius-pill` 现有 21 处引用逐一过：保留 → 头像、开关、`.sp-stat-progress-bar`、`.sp-badge-dot`；改为 `--radius-sm` → `.sp-badge`、`.sp-status-pill`、`.sp-plan-badge`、`.sp-segmented` 及其按钮、`.button.danger-fill`、`admin-navigation.css:52/336`、`pages-user-d.css:290/528`、`pages-plans-me.css:23/377`、`user-navigation.css:40`；`.nav-dock` 见 §7.8。

### 6.4 边框与层级（elevation = none）
- 所有容器：`border: 1px solid var(--color-border)`；浮层（下拉、菜单、弹窗、底栏、Toast）：`1px solid var(--color-border-strong)` + `background: var(--color-surface)`。
- **删除全部 `box-shadow`**：
  - `var(--shadow-float / -panel / -shell)` 的引用位置（`app.css:59,174,222,456,575`、`components.css:109,418,466,655,932`、`pages-admin-ops.css:95`、`pages-system.css:288`、`pages-users.css:94`、`pages-admin.css:27`、`admin-navigation.css:150`、`user-shell.css:18`）：直接删声明（token 已为 `none`，但声明本身也要清掉，便于 `rg` 验收）。
  - **焦点环**（`--shadow-focus`：`components.css:646,752`、`controls.css:18`、`pages-admin.css:73`、`app.css:49`）：改成 `outline: 2px solid var(--color-focus); outline-offset: 2px;`（输入类可 `outline-offset: 0` + `border-color: var(--color-focus)`）。
  - **inset 阴影当线用**：`pages-users.css:37` 的 Tab 下划线 `inset 0 -2px 0` → `border-bottom: 2px solid var(--color-primary)`；`pages-system.css:412` → `outline: 1px solid ...` 或 `border`；`components.css:141` 的 `inset 0 0 0 2px` 选中环 → `outline: 2px solid var(--color-primary); outline-offset: -2px`。
  - **`backdrop-filter` 全删**（`app.css:457,559`）。
  - 过渡里的 `box-shadow` 项（`admin-navigation.css:145`、`components.css:135`、`app.css:8`）同步删除。
- 允许存在的"非阴影"：遮罩层 `--color-dialog-overlay`、`::backdrop`。
- 分隔：同一卡片内分区用 `border-top: 1px solid var(--color-border)`，不用背景色块。
- 验收命令：`rg -n "box-shadow|backdrop-filter|filter: *drop-shadow" src | rg -v "none"` → 0 行。

### 6.5 外壳（`app.css:85–125` + `admin-navigation.css`）
当前：侧栏无框落在 canvas，`.workspace` 是带 14px 间距、14px 圆角、轻阴影的**内嵌白面板**（`--space-shell`/`--radius-shell`/`--shadow-shell`）。
新规：
- `.app-layout` 背景 `--color-canvas`；`.sidebar` 背景 `--color-canvas`，底部账号区 `border-top: 1px solid var(--color-border)`。
- `.workspace`（桌面/inset）：`background: var(--color-canvas); border: 1px solid var(--color-border); border-radius: var(--radius-shell); box-shadow: none;`——**背景必须是非透明色**（`user-perm-phase1.spec.ts` 对 inset 有断言）。
- `.workspace-topbar` 背景改为 `--color-canvas`（现为 `--color-surface`），下沿 `1px solid var(--color-border)`，高度保持 `--size-topbar: 48px`。
- 悬浮模式（`data-mobile-bar="floating"`）下 `.workspace` 仍保持 `transparent / 0 border / 0 radius / none`（测试断言），不要动这条。
- 内容区里的卡片（`.data-section / .content-section / .object-card`）统一白底。`.workspace-content:has(.content-page)` 的背景已走 `--content-bg`，随 §3.4 自动变为 `#F7F7F4`。

---

## 7. 组件规格

> 以下以现有类名/组件为准（核实自 `src/ui/*` 与 `src/styles/*`）。**不要新建并行组件**；只在 §8 新增一个 `Timeline`。

### 7.1 按钮 `src/ui/Button.tsx` + `.button`（`app.css:12–35`）
`variant: primary | secondary | ghost | danger`，`size="page"`（`--size-page-button: 36px`）。

| 变体 | 默认 | hover | active | disabled | 备注 |
| --- | --- | --- | --- | --- | --- |
| primary | 底 `--color-primary` / 字 `#FFF` / 无边框 | `--color-primary-hover` | `--color-primary-active`，**取消 `transform:scale(.98)`** | 底 `--color-canvas-sunken` 字 `--color-text-faint` | **每个视图区域 ≤1 个**；标签 14–15px/500 |
| secondary | 底 `--color-surface` / 边 `--color-border-strong` / 字 `--color-text` | 底 `--color-surface-subtle` | 底 `--color-canvas-sunken` | 同上 | 默认变体 |
| ghost | 透明 / 字 `--color-text-muted` | 底 `--color-surface-subtle`、字 `--color-text` | 同 secondary | 字 faint | 工具栏、表格行内、复制按钮 |
| danger | 底 `--color-surface` / 边 `--color-border-strong` / 字 `--color-danger-text` | 底 `--color-danger-soft`、边 `--color-danger` | — | — | 破坏性确认里的最终按钮可用实心：`.danger-fill`，底 `--color-danger` 字 `#FFF`，圆角 `--radius-ctl`（不再 pill） |

- 高度 32（默认）/36（`page`）/移动触控 44；圆角 `--radius-ctl`(10px)；图标 16px，与文字间距 8px；`.icon-button` 32×32（移动 44×44），圆角 `--radius-sm`→`--radius-ctl`。
- 加载：`.sp-spinner` 沿用，颜色 `currentColor`。
- **按钮 hover "遮罩"问题**见 `REPORT_BUTTON_HOVER_MASK_FIX.md`、`button-hover-mask.spec.ts`：hover 只改背景色，不叠加伪元素遮罩；改完需跑该用例。
- 橙色实心规则：同一屏有两个主操作时，第二个降级为 secondary。登录/注册/兑换 等单表单页的提交按钮是 primary。

### 7.2 输入、文本域、下拉、开关（`controls.css`、`components.css` `.sp-input / .sp-select-* / .sp-switch-*`、`app.css:48-49` 的 `.field input`）
- 高 36（移动 44），圆角 10px，背景 `--color-surface`，边 `1px solid var(--color-border-control)`（≥3:1，**这是全站唯一用深边框的地方**），字 14px/400，占位符 `--color-text-faint`。
- hover：边框 `--color-text-muted`；focus：`border-color: var(--color-focus)` + `outline: 2px solid var(--color-focus); outline-offset: 0`（取代 `--shadow-focus`）。
- 错误：边 `--color-danger`，下方 `.sp-select-validation / .form-message` 文案用 `--color-danger-text` 12px。
- 只读/代码输入（`.user-link-row input`、`.link-strip input`、`.token-strip input`）：`font-family: var(--font-mono)`、背景 `--color-code-bg`、边 `--color-border`。
- 下拉面板 `.sp-select-menu` / `.menu`：白底、`1px --color-border-strong`、圆角 10px、**无阴影**，选项 `min-height:32px`（移动 44）、hover `--color-surface-subtle`、选中项左侧不加色条，文字 500 + 勾选图标。
- 开关 `.sp-switch-track`：关 = 轨道 `--color-canvas-sunken` + 边 `--color-border-control`；开 = 轨道 `--color-text`（暖黑，**不用橙**，橙留给 CTA）+ 白色滑块；焦点用 outline。
- 复选/单选：选中填充 `--color-text`，对勾白色。

### 7.3 卡片与分区（`.data-section`、`.content-section`、`.object-card`、`StatCard`、`PlanCard`、`QuickEntryCard`、`Section`）
- 白底、`1px --color-border`、圆角 10px、内边距 20–24px、无阴影。
- 卡片标题 16px/400；说明 12–14px `--color-text-muted`。
- 可点击卡片（`QuickEntryCard`、`StatCard` 带 `to/onClick`）：hover 边框升到 `--color-border-strong` + 背景 `--color-surface-subtle`；右上箭头图标 16px、默认 `--color-text-faint`、hover `--color-text`。**不位移、不放大。**
- `StatCard`：数值 28–32px/400/tabular-nums；`tone` 的告警三角（`sp-stat-*`）颜色走 `--color-warning-text / --color-danger-text`，不为整张卡着色。
- 进度条 `.sp-stat-progress-bar`：轨道 `--color-canvas-sunken` 高 6px；填充 `--color-primary`（流量用量）；超 90% 用 `--color-warning`，耗尽 `--color-danger`。

### 7.4 表格（`src/ui/DataTable.tsx`、`.sp-table`，`components.css:338–400`；移动端卡片化 `:581–633`）
- 外层 `.sp-table-wrap`：白底 1px 边 10px 圆角，`overflow:hidden`。
- `th`：12px/500/`--color-text-muted`，背景 `--color-canvas`（比卡片底略暖），`border-bottom: 1px solid var(--color-border)`；行高 `--size-table-row: 48px`；`td` 底线 `1px --color-border`，末行无线。
- 行 hover（`@media (hover:hover)`）：`--color-surface-subtle`；整行可点击的行（`activity-row-link::after`）加 `cursor:pointer`。
- 选中行：`--color-primary-soft`。复选框列宽 40px。
- ID/哈希/URL 列：`font-family: var(--font-mono); font-size: 13px`。
- 状态列统一用 `StatusBadge`（§7.6）。数字列右对齐 + tabular-nums。
- 移动端（<768px）保持现有"每行变一张卡"的实现，卡片用 §7.3 的白卡 1px 边，行与行间距 8–12px。
- 分页 `Pagination`/`.sp-table-pagination`：按钮用 ghost/secondary，当前页 `--color-surface-subtle` + 500，不用橙。

### 7.5 页签 / 分段控件
- `SectionTabs`（`.section-tabs`，`admin-navigation.css:75–110`）：文字 14px/400，默认 `--color-text-muted`；激活 = `--color-text` + 500 + **底部 2px `--color-primary` 下划线**（这是橙色允许的"关键强调"位）；容器 `border-bottom: 1px solid var(--color-border)`；触控高 `--size-touch-target: 44px`。
- `SegmentedControl`（`.sp-segmented`）：轨道 `--color-canvas-sunken`、圆角 `--radius-sm`→10px，选中项 = 白底 + `1px --color-border-strong` + 文字 `--color-text`/500；未选中 `--color-text-muted`；**取消 pill**。

### 7.6 徽章与状态标签（`StatusBadge`、`StatusPill`，`.sp-badge-*`、`.sp-status-pill-*`）
- 形状：高 20px、圆角 `--radius-sm`(6px)、12px/500、左侧 6px 圆点（`.sp-badge-dot`）。
- 配色（亮色）：`success/warning/danger/info` = 底 `--color-*-soft`，字 `--color-*-text`，边框 `1px solid color-mix(in srgb, var(--color-*) 22%, transparent)`；`muted` = 底 `--color-surface-subtle`，字 `--color-text-muted`，边 `--color-border`。
- **`.sp-badge-*` 现用 `color-mix(semantic 55%, text)` 的文字色，改为直接用 `--color-*-text`**（已核算 ≥4.5:1）。
- 业务映射保持不变（不要改 tone 的业务含义）：如工单 `ticketState`（`src/features/tickets/types.ts`）待回复=info、已回复=success、已关闭=muted；套餐状态/实例状态 `statusTone/instanceTone`（`PlansPage.tsx`）。
- **徽章不使用橙色，也不使用五彩**。橙色徽章只允许"优先/置顶/新"这类强调标签：`color:var(--color-accent-text); background:var(--color-primary-soft)`，全站同时最多出现一种。

### 7.7 侧边栏 / 顶栏（管理端）
- 侧栏 `.sidebar`（宽 `--size-sidebar: 216px`，折叠 56px）：底 `--color-canvas`；品牌字 20px/**400**；分组标签 `.nav-label` 12px/500 大写 `--color-text-faint`；项高 32、圆角 `--radius-sm`、文字 14px `--color-text-muted`、图标 18px；hover `--color-surface-subtle`；**激活 = `--color-surface` 白底 + `1px --color-border` + 文字 `--color-text`/500**（用白卡"浮"出一点），**不用橙/蓝填充**；`pages-nav.css:25-29` 的 `.sidebar-nav.nav-sidebar a.active { background: var(--color-primary); color: contrast }` **改掉**（现在会变成大块橙色）。
- 顶部导航布局（`.admin-top-navigation`，PC "顶部导航" 选项）：同样激活 = 文字 `--color-text` + 2px 橙下划线，无填充。
- 顶栏 `.workspace-topbar`：高 48，底 canvas，下边线 1px；页面标题 16–18px/400；账号菜单 `.user-center nav`：白底 1px strong 边 10px 圆角，无阴影，项高 32（移动 44）。
- 移动端管理抽屉 `.sp-dialog.admin-drawer`：宽 `min(320px,86vw)`，白底，右侧 1px 边，只圆右侧两角（10px）；项高 44。

### 7.8 用户端底栏（`UserMobileDock`，`.dock.nav-dock` / `.dock-item`，`app.css:445–460`、`pages-nav.css:30–70`）
这是近期合并的重点，改法保守，**不动结构、不动目的地逻辑、不动悬浮/内嵌双模式**。
- 容器：`background: var(--color-surface)`（**去掉 `color-mix(... 92%, transparent)` 与 `backdrop-filter`**）；`border: 1px solid var(--color-border-strong)`；`border-radius: var(--radius-dock)`(10px，**不再 pill**)；**`box-shadow: none`**。`--mobile-bar-height: 68px`、左右 19px、`--mobile-bar-floating-offset` 的计算保持，避免打破 `data-mobile-bar` 的内容避让与 `FLOATING-BOTTOM-CARD-FINDINGS.md` 里的铺满修复。
- 悬浮模式无阴影后与内容的分界靠 1px strong 边 + 实色白底；内嵌 `inset` 模式同一套样式，只是位置贴底。
- `.dock-item`：图标 23px→22px、文字 12px/400、`--color-text-muted`；圆角 `--radius-sm`→8px（容器内 6px 内边距）。
- **激活态**：背景 `--color-surface-subtle`，图标+文字 `--color-text`，文字 500；并在项顶部加 2px 橙色短条（宽 20px、居中，`--color-primary`）。**不要整块橙/蓝填充**（现为硬编码 `#5e6ad2`）。
- 管理员配置页的预览（`.user-navigation-preview`、`src/features/system/user-navigation.css`）使用同一套类，自动继承。
- 触控目标 ≥44px 高（现 54px，保留）。

### 7.9 弹窗 / 抽屉 / 确认框（`src/ui/Dialog.tsx`、`ConfirmDialog.tsx`、`.sp-dialog*`，`components.css:454–580`）
- 尺寸档 S400/M520/L720/XL960（`--dialog-size-*`，**保持**，有测试）。
- 面板：白底、`1px --color-border-strong`、圆角 10px、**无阴影**；遮罩 `--color-dialog-overlay`；标题 16px/400；页脚按钮右对齐，主操作右、取消左。
- 移动端 <768px：底部 sheet，只圆上边 10px；关闭按钮 44px。
- 破坏性确认：最终按钮 `danger-fill`；文案需写清影响范围。

### 7.10 Toast 与行内消息（`Toast.tsx`、`.sp-toast*`、`InlineMessage/StatusMessage/.form-message`）
- Toast：白底 1px strong 边 10px 圆角、无阴影、左侧 3px 语义色竖条（success/warning/danger/info），文字 `--color-text`，14px；位置沿用（桌面右下，移动居中、底部避开底栏 `bottom: 88px`）。
- 行内消息：软底 `--color-*-soft` + 1px 同色 22% 边 + 文字 `--color-*-text`。不做整块实色。

### 7.11 空态 / 加载 / 错误（`EmptyState`、`LoadingState`、`ErrorState`、`GateEmptyState`）
- 空态：居中，图标 lucide 24px `--color-text-faint`，标题 16px/400，说明 14px `--color-text-muted`，主操作 ≤1 个（primary 或 secondary）。区分"全空"与"筛选无结果"文案（`UI_GUIDE.md` 已要求）。
- 加载：骨架块 `--color-canvas-sunken`，**不做 shimmer 渐变**（现有 `.sp-loading-bars` 保留，若含渐变改为纯色 + opacity 脉冲）。
- 错误：`ErrorState` 带重试按钮（secondary）；错误文案 `--color-danger-text`。

### 7.12 代码块 / 订阅链接块（含复制）
适用：`.user-link-code`（`user-shell.css`）、`.del-link-line / .del-link-text`（`pages-delivery.css:154+`）、`.link-strip / .token-strip`（`app.css:279`）、`.user-link-row`、`.template-preview-result pre`、分享链接（`pages-shares.css:69`）、`CopyButton`。
- "代码井"：`background: var(--color-code-bg)`（`#F7F7F4`，白卡内）+ `1px solid var(--color-border)` + 圆角 10px + 内边距 12–16px；`font: 400 13px/1.5 var(--font-mono)`；长链接 `overflow-wrap:anywhere`（保持）；**不做深色终端底、不做语法高亮配色**。
- 复制：`CopyButton`（ghost，`iconOnly` 用 `lucide Copy`/`Check` 16px），点击后文字变 `已复制` 1.5s，图标变 `Check`，颜色 `--color-success-text`；按钮在代码井右上角或行末，移动端整行满宽（`sp-copy-full-width` 保持）。
- 订阅链接**默认只显示掩码**的场景保持现有逻辑（不改行为）；缺失态 `.del-link-missing` 用 `--color-text-faint` 斜体不用。

### 7.13 节点列表（用户 `/nodes` → `MyNodesPage.tsx`；管理 `/catalog/nodes` → `NodesPage.tsx`）
- 桌面表格见 §7.4；协议/分组用 `StatusBadge tone="muted" size="xs"`；节点名 14px/400，副行（协议·地址）13px mono `--color-text-muted`。
- `upd-status`（`pages-user-d.css:489-505`）圆点状态：在线 `--color-success`、异常 `--color-danger`、未知 `--color-text-faint`，**文字同色走 `*-text`**，圆点保持 8px 圆。
- 筛选 `.upd-filters / .node-toolbar`：搜索框 + 2–3 个 select，"更多筛选" `ghost`；移动端折叠成单列。
- 分页 `.upd-pager`/`.upd-foot` 沿用，按钮用 ghost。

### 7.14 套餐卡 / 价格卡（`PlanCard`、`object-card-highlighted`、`MyPlansPage`、`PlansPage`）
- 白卡 1px 边；套餐名 16px/400；**价格/流量大数字 32px/400 tabular-nums**；权益列表 14px，每项前 lucide `Check` 16px `--color-text-muted`。
- 推荐/当前套餐（`object-card-highlighted`）：边框 `1px solid var(--color-text)`（暖黑边）+ 右上 `sp-plan-badge`（6px 圆角，橙软底深橙字）；**不要整卡橙底、不要加阴影**。
- 卡内唯一 primary 按钮（兑换/激活/续费），其余 secondary。
- 过期/暂停：卡内 `StatusBadge` + 文案，卡本身降为 `--color-canvas` 底。

### 7.15 工单线程（`TicketThread.tsx`，`pages-tickets.css`：`.tk-thread / .tk-message-user / .tk-message-admin / .tk-composer`）
- 外层 `content-section` 白卡；头部标题 16px/400，右侧 `StatusPill`(状态) + `StatusBadge`(优先级)。
- 消息：用户消息 = 白底 1px 边；管理员消息 = `--color-canvas` 底 + 1px 边（用底色差而不是彩色气泡）；作者名 14px/500、时间 12px `--color-text-muted`、正文 14px/1.6，`pre/code` 走 §7.12。
- 回复框 `.tk-composer`：白底 1px strong 边 10px 圆角，移动端 `bottom: max(12px, safe-area)` 保持；发送 = 唯一 primary。
- 工单进度条（可选，见 §8.3）放在头部下方。

### 7.16 管理端总览与状态卡（`DashboardPage.tsx`、`overview.css`）
- `.admin-overview-*`：白卡网格；"系统状态"四项（节点来源/调度任务/数据库/通知投递）用 `StatusBadge`，**不要做彩色大色块**；"待处理事项"为带数字的可点列表行。
- "当前拉取进度"（`.admin-overview-progress` + 原生 `<progress>`）：见 §8.3。

---

## 8. 过程时间线（五色柔彩的唯一用途）

### 8.1 规则
- 五色是 **Cursor "AI 动作时间线"** 的圆点配色：`Thinking / Read / Grep / Edit / Done`。在 SubPanel 中**只能**用来表示"一个**过程**走到哪一步"：订阅刷新、节点来源同步/拉取队列、批量任务、工单进度、审计/活动记录。
- **不得**用于：按钮、徽章、卡片背景、图表系列、节点协议分类、套餐分类、状态严重度（失败/警告用语义色 `--color-danger/warning`）。
- 圆点 8px（时间线主点 10px），实心，**旁边必须有文字标签**；点与点之间用 1px `--color-border` 竖线连接；最后一个"进行中"的点可加 2px 同色外环（outline，不是阴影）。
- 失败步骤：圆点改 `--color-danger`（不使用五彩），文字 `--color-danger-text`；跳过 = 空心圆 + `--color-text-faint`。
- **只渲染后端已有的状态**。没有对应数据的步骤不要渲染，更不要为了凑五色去伪造阶段。

### 8.2 语义映射（五色 ↔ SubPanel 动作含义）

| 色 | 变量 | 含义（SubPanel） | 对应已有状态/数据（已核实） |
| --- | --- | --- | --- |
| 暖桃 | `--tl-thinking` | 排队 / 准备 / 等待 | 拉取任务 `queued`「排队」（`DashboardPage.tsx` `jobLabels`）；批量任务 `queued`「待执行」（`SubscriptionBatchJobs.tsx`）；工单「已提交/待回复」 |
| 雾蓝 | `--tl-read` | 读取 / 拉取远程 | 拉取任务 `running`「运行中」；活动类别「订阅拉取」（`ActivityPage.tsx` `categories`） |
| 草绿 | `--tl-grep` | 解析 / 匹配 / 过滤 | 批量任务的"预览/核对"（`review.preview`）；节点诊断列表 `DiagnosticList`（匹配字段）；导入识别（`SubscriptionImports`） |
| 淡紫 | `--tl-edit` | 写入 / 变更 / 管理操作 | 数据结果 `updated`「节点已提交」；批量任务执行（分配/续期/暂停/撤销）；工单管理员回复；活动类别「管理操作」、`/audit-logs` 全部条目 |
| 琥珀 | `--tl-done` | 完成 | 任务 `success/partial/completed`；工单「已关闭」 |

### 8.3 落地位置（新增一个组件 `src/ui/Timeline.tsx` + `src/styles/timeline.css`，在 `main.tsx` 最后 import）

```tsx
type TimelineStep = { key: string; label: string; meta?: string
  kind: 'thinking' | 'read' | 'grep' | 'edit' | 'done' | 'danger' | 'skipped'
  state: 'done' | 'active' | 'pending' }
export function Timeline({ steps, 'aria-label': label }: { steps: TimelineStep[]; 'aria-label': string }) // <ol>，每项含 sr-only 状态文字
```
```css
.sp-timeline { display: grid; gap: 0; margin: 0; padding: 0; list-style: none; }
.sp-timeline li { position: relative; display: grid; grid-template-columns: 16px 1fr auto; gap: 12px; padding: 8px 0; }
.sp-timeline li::before { content: ''; width: 8px; height: 8px; margin: 6px 4px 0; border-radius: var(--radius-pill); background: var(--tl-color, var(--color-text-faint)); }
.sp-timeline li:not(:last-child)::after { content: ''; position: absolute; left: 7.5px; top: 22px; bottom: -6px; width: 1px; background: var(--color-border); }
.sp-timeline li[data-kind='thinking'] { --tl-color: var(--tl-thinking); }
/* read / grep / edit / done 同理；danger → var(--color-danger)；skipped → 空心 */
.sp-timeline li[data-state='active']::before { outline: 2px solid color-mix(in srgb, var(--tl-color) 35%, transparent); outline-offset: 2px; }
.sp-timeline .sp-timeline-label { font-size: var(--font-md); color: var(--color-text); }
.sp-timeline .sp-timeline-meta { font: 400 var(--font-sm) var(--font-mono); color: var(--color-text-muted); }
```

使用位置（**先做 1、2，其余视数据可得性**）：
1. `/dashboard` 的"当前拉取进度 / 上次全局节点拉取"（`DashboardPage.tsx` 已有 `current.completed/total`、`succeeded/failed/skipped`）：在 `<progress>` 下方追加 排队 → 拉取 → 提交 的时间线；`<progress>` 本体保留，填充用 `--color-primary`。
2. `SubscriptionBatchJobs.tsx` 批量任务面板：待执行 → 核对 → 执行中 → 已完成/有失败。
3. 工单详情头部（`TicketDetailPage`/`AdminTicketDetailPage`）：已提交 → 已回复 → 已关闭（只用 thinking/edit/done 三色，不强行五色）。
4. `/activity-events` 与 `/audit-logs` 的列表：行首 8px 圆点表示类别（订阅拉取=read，账号操作=thinking，管理操作=edit；审计日志全为 edit），**结果仍由 `StatusBadge` 表达**。
5. `/system/status` 的"来源刷新定时任务/已应用迁移"（`SystemPage.tsx`）如有步骤数据再加。

---

## 9. 页面级指南

> 路由均已在 `src/app/router.tsx` 核实存在。每页先说壳和模板，再说差异。

### 9.1 用户端（移动优先，优先级最高）
| 页面 | 路由 / 文件 | 要点 |
| --- | --- | --- |
| 首页 | `/home` · `features/user/HomePage.tsx`（`.upd-home`、`.user-stat-grid`、`.user-quick-grid`、`.home-notice-list`） | 四段：摘要卡、提醒、公告、快捷入口。大数字 32px/400；摘要卡白卡并排；"打开订阅"为全页**唯一** primary；提醒用 `InlineMessage` warning 软底；公告列表用 1px 分隔行。**不展示个人信息**（近期决策，勿恢复）。 |
| 订阅 | `/subscriptions` · `delivery/MySubscriptionsPage.tsx`（`.upd-subs`、`.subscription-link-section`、`.upd-sub-packages`） | 订阅链接用 §7.12 代码井 + 复制；"导入客户端"为 primary，其余 secondary/ghost；二维码容器白底 1px 边（`.user-qr`），不加阴影；套餐包列表 `.upd-sub-package-list` 为白卡堆叠。 |
| 节点 | `/nodes` · `user/MyNodesPage.tsx` | §7.13；移动端卡片化列表；筛选折叠。 |
| 我的 | `/me` · `user/MinePage.tsx`（`.upd-mine*`）、`/me/plans`、`/me/plans/:instanceId`、`/me/:section` | `ProfileHeader` 已降级（轻量头），保持；目录菜单为一组 1px 分隔的白卡列表行（图标 20px + 文案 + 右箭头）；移动端按 `resolveUserNavigation` 隐藏底栏已有入口（**保持**）；设置分区用 `SettingsPage` 模板；套餐详情用 `DetailPage`。 |
| 公告 | `/notices` · `notices/NoticesPage.tsx` | 列表行 + 未读橙点（6px，`--color-primary`，允许的关键强调）。 |
| 知识库 | `/kb`、`/kb/:id` · `kb/*`（`pages-kb.css`） | 文章正文 15–16px/1.7；标题 400；代码块走 §7.12；目录/分类用白卡行。 |
| 工单 | `/tickets`、`/tickets/:id` · `tickets/*` | 列表 `ListPage`；详情 §7.15。 |
| 下载 | `/apps` · `apps/AppsPage.tsx` | 客户端卡片网格，白卡 1px 边；下载按钮 secondary，推荐平台 primary 仅一个。 |
| 底栏 | 全局 | §7.8；悬浮/内嵌两种都要验。 |

### 9.2 管理端
| 页面 | 路由 / 文件 | 要点 |
| --- | --- | --- |
| 总览 | `/dashboard` · `dashboard/DashboardPage.tsx` | §7.16 + §8.3-1；"立即拉取节点"为唯一 primary。 |
| 节点管理 | `/catalog/nodes｜sources｜groups` · `catalog/*` | `ListPage` 模板；来源页的"拉取状态"用 §8；批量工具条 `BatchToolbar` 白底 1px 边。 |
| 套餐管理 | `/plans`、`/plans/:id`、`/delivery/shares`、`/delivery/redemptions`、`/redeem-codes` | 列表+详情；兑换码、分享链接走 §7.12；`PlanEditor` 抽屉按 §7.9。 |
| 订阅/模板 | `/delivery/subscriptions/*`、`/delivery/templates`、`/delivery/conversions`、`/delivery/migration` | 模板预览 `pre` 走代码井；批量任务 §8.3-2；迁移页保持信息密度。 |
| 用户 | `/users`、`/users/:id`、`/users/recycle-bin`、`/invites` | `ListPage`（已迁移的试点，改后基准图要重刷）；用户详情 `DetailPage` 风格。 |
| 运营 | `/delivery/tickets`、`/operations/notices`、`/kb/manage`、`/catalog/apps` | 工单线程 §7.15；公告/知识库编辑器用白卡 + 代码井；Markdown 预览代码块用 JetBrains Mono。 |
| 系统设置 | `/system/registration｜mail｜notifications｜distribution｜user-navigation｜status` | `SettingsPage` 模板；`SettingsActionBar` 固定在底部，白底 1px 上边线；用户导航页含底栏预览（§7.8）；运行状态页用 §8.3-5。 |
| 记录 | `/activity-events/:id?`、`/audit-logs` | §8.3-4；`trace_id/ip/资源 ID` 用 mono。 |
| 账号 | `/account` | `SettingsPage`。 |

### 9.3 公共页面
- `/login`、`/register`、`/setup`、`/invite/:token`（`accounts/AuthLayout.tsx`，`.auth-page / .auth-panel / .auth-topbar`）：canvas 底，居中白卡 ≤ 420px，标题 32px/400，提交 = primary；品牌 `brand-mark`（`public/logo.png`）保持。
- `/s/:token`（`shares/SharePage.tsx`，公开分享页）：同上，链接走代码井 + 复制。

---

## 10. 动效
- 时长：`--duration-ui: 160ms`（已有，`prefers-reduced-motion` 下为 0，**保持**）；缓动 `--ease-out: cubic-bezier(.2,.7,.3,1)`。
- 只做：颜色/背景/边框渐变、弹窗与 Toast 的淡入 + ≤8px 位移、折叠展开高度；Tab 下划线**不滑动**（切换即换）。
- 禁止：`transform: scale` 按下缩放、悬停位移/放大、弹簧、视差、骨架 shimmer、渐变流光、数字滚动。
- 过渡写法统一 `transition: color/background-color/border-color var(--duration-ui) var(--ease-out)`；**不要再过渡 `box-shadow`**。
- 全局 `html[data-theme-ready='true'] * { transition ... }`（`app.css:8`）保留，但去掉其中的 `box-shadow` 项。

---

## 11. 无障碍

### 11.1 橙色对比度核算（WCAG 2.2，相对亮度公式）

| 组合 | 对比度 | AA 正文 4.5 | AA 大字/UI 3.0 |
| --- | --- | --- | --- |
| `#F54E00` 文字 on `#FFFFFF` | **3.52** | ❌ | ✅ |
| `#F54E00` 文字 on `#F7F7F4` | **3.28** | ❌ | ✅ |
| `#FFFFFF` 文字 on `#F54E00`（主按钮） | **3.52** | ❌ | ✅ |
| `#26251E` 文字 on `#F54E00` | 4.37 | ❌（差 0.13） | ✅ |
| `#C43D00` on `#FFFFFF` / `#F7F7F4` | **5.23 / 4.87** | ✅ | ✅ |
| `#26251E` on `#FFFFFF` / `#F7F7F4` | 15.4 / 14.3 | ✅ | ✅ |
| `#F54E00` 非文字（焦点环/下划线/进度/图标）on 白 | 3.52 | n/a | ✅（≥3:1，满足 1.4.11） |

**结论与使用规则**
1. `#F54E00` **不得作为小号正文文字或链接色**（<18.66px 粗体 / <24px 常规）。橙色文字、可点击文本链接、小图标一律用 `--color-accent-text: #C43D00`。
2. **主按钮保留 `#F54E00` 底 + 白字**（品牌硬要求）：白字 3.52:1 对 14–15px/500 标签**不满足 AA 4.5**，只满足大字/组件 3:1。缓解措施，**必须同时落实**：① 主按钮标签 ≥15px、字重 500，高度 ≥36px；② hover/active 加深到 `#DE4700 / #C43D00`（后者 5.23:1，过 AA）；③ 禁止在小尺寸（<32px 高）、密集工具栏里使用橙色实心；④ 全站仅留一个出口变量：`--color-primary`（按钮底）与 `--color-primary-fill`（若新增，默认 = `--color-primary`）——**若产品方要求严格 AA，只改这一行为 `#D14300`（白字 4.65:1）即可全站合规，无需改其他代码**。该取舍需在 PR 描述中记录。
3. 橙色永不单独表达状态；失败/警告用语义色 + 图标/文字。
4. 语义色文字（`--color-*-text`）在对应软底上 ≥4.5:1；徽章/行内消息按此取值。
5. 输入/下拉/复选框/开关(关) 的边框用 `--color-border-control`（≥3:1，WCAG 1.4.11）；**卡片边框 `rgb(38 37 30/.10)` 属装饰分隔，不承担控件识别，允许低于 3:1**。
6. 五彩时间线圆点（白底 1.8–3.2:1）只作为**带文字标签的冗余编码**，不单独传达信息；屏幕阅读器通过 `<ol>` + 每项 sr-only 状态文字获得信息。
7. `--color-text-faint (#8A8984, 3.5:1)` 仅限占位符/禁用/装饰；必要说明文字用 `--color-text-muted`。

### 11.2 其它
- 焦点：所有可交互元素 `:focus-visible { outline: 2px solid var(--color-focus); outline-offset: 2px }`；`content-ui.css` 里的全局 `:focus-visible` 规则（`controls.css:58` 的注释提到加载顺序）以此为准，保持唯一一条全局规则。
- 触控：移动端可点击元素 ≥44×44（`--size-touch-target`）。
- 动效：`prefers-reduced-motion` 已处理。
- 语义：Timeline 用 `ol`，状态徽章保留文字；图标按钮必须有 `aria-label`；底栏 `aria-label="快捷导航"` 与 `aria-current="page"` 保持。
- 暗色同样做对比度核算（§4 已列）。

---

## 12. Do / Don't

**Do**
- 用 `#F7F7F4` 做页面底，白卡 + 1px 暖边做层级。
- 标题、大数字用 400；强调用字号/颜色/留白。
- 代码、ID、URL、订阅链接放进 JetBrains Mono 代码井。
- 每个视图一个橙色 primary；橙色文字用 `#C43D00`。
- 状态用语义色徽章 + 文字；过程用五彩时间线圆点 + 文字。
- 表单控件边框 ≥3:1；焦点环用 outline。
- 沿用现有模板（`ListPage/SettingsPage/DetailPage`）与类名，改 token 优先于改组件。

**Don't**
- ❌ 任何 `box-shadow`、`backdrop-filter`、渐变、发光、玻璃拟态。
- ❌ 黑底绿字/深色 IDE 终端风；纯黑 `#000/#08090a` 底；默认跟随系统暗色。
- ❌ 字重 ≥600、全大写加粗标题、pill 形按钮/徽章/底栏（头像/开关/进度除外）。
- ❌ 五彩用于按钮、徽章、卡片背景、图表、分类标签。
- ❌ 整块橙/蓝填充的导航激活态；多个实心橙按钮并列。
- ❌ `#F54E00` 作小号文字/链接色；`opacity:.4` 做禁用态。
- ❌ 在 `src/styles/*` 里再写十六进制色值（token 文件除外）。
- ❌ 用 Google Fonts / CDN 字体（CSP 会拦）。
- ❌ 趁机改路由、权限、文案语义、导航目的地、悬浮/内嵌双模式逻辑。

---

## 13. 迁移计划（对齐当前进度）

> 当前进度：设计系统 PR1–4 与用户端四页阶段 1–4、底栏/个人中心、悬浮铺满均已合入 `main`；下一步是视觉换肤。每个 Phase **独立分支/PR、独立截图、独立回滚**。每个 Phase 结束跑：`npm run check`、`npm run check:patterns`、`npm test`、对应 Playwright。

### Phase 0 · 基线与盘点（不改样式）
- 在干净 `main` 上跑 `development/design-system-pr1/baseline.spec.ts` 与 `user-four-pages-stage4.spec.ts` 存旧截图到 `development/screenshots/skin-before/`。
- `rg -n "#[0-9a-fA-F]{3,8}\b" src --glob '*.css' | rg -v tokens.css`、`rg -n box-shadow src`、`rg -n "font-weight" src` 存清单作对照。
- 加字体依赖并自托管（§5.1），`main.tsx` 最前 import；确认 CSP 下字体可加载（`npm run build` + `vite preview` 看 Network）。

### Phase 1 · Token 换色（只改值，零组件改动）
- 改 `src/styles/tokens.css` 亮色/暗色/radius/shadow/weight/font（§3–§6）；补定义 `--radius-md/--radius-sm`；新增 `--color-canvas-sunken / --color-code-bg / --color-border-control / --color-*-text / --color-primary-active / --tl-*`。
- `content-ui.css` 的 `--content-*` 并入主 token（§3.4）。
- 修 `pages-nav.css:57`、`app.css:456`、`pages-nav.css:25-29` 三处硬编码/整块填充。
- **验收**：全站变暖石白橙，无蓝紫残留；`rg "#5e6ad2|#0071e3|#7170ff"` 为 0；功能无变化。

### Phase 2 · 去阴影 / 圆角 / 字重 / 字号
- 按 §6.4 清 `box-shadow` 与 `backdrop-filter`（42 处）；焦点环改 outline；inset 阴影改 border/outline。
- 圆角：pill 逐处过（§6.3）；字重：标题改 `--weight-heading`，写死值改 token（§5.3）。
- 字号上调（§5.2）：单独提交，因影响表格/按钮尺寸。
- **验收**：`rg -n "box-shadow|backdrop-filter" src | rg -v none` = 0；`rg "font-weight: *(5|6|7)\d\d"` = 0；顶栏仍 48px、弹窗宽度档不变（跑 `modal-p1`、`admin-frontend`）。

### Phase 3 · 壳层与导航
- `AppShell` 相关 CSS：`.app-layout/.sidebar/.workspace/.workspace-topbar/.user-center nav/.admin-drawer`（§6.5、§7.7）。
- 底栏 `.dock/.nav-dock`（§7.8），**保留** `data-mobile-bar`、`--mobile-bar-height`、避让计算、`MobileBarOptions`。
- **验收**：`user-perm-phase1.spec.ts`（悬浮透明工作区/inset 非透明）、`mobile-nav.spec.ts`、`user-mobile-directory.spec.ts`、`admin-mobile-drawer.spec.ts`、`topbar-fill.spec.ts` 全绿；底栏在悬浮与内嵌、390/1440、亮/暗均无阴影无模糊。

### Phase 4 · 公共组件
- 按 §7.1–§7.12 逐个对照 `src/ui/*` 与 `components.css`：Button、Controls/Select/Switch、DataTable、Badge/Pill、Tabs/Segmented、Dialog、Toast、Empty/Error/Loading、CopyButton + 代码井。
- 新增 `src/ui/Timeline.tsx` + `src/styles/timeline.css`（§8.3），并在 `/dashboard` 接入（只接已有数据）。
- 更新 `UI_GUIDE.md`：补"视觉规范以 `DESIGN.md` 为准"一节与 Timeline 用法。
- **验收**：`controls.test.tsx`、`design-v2-p2.test.tsx`、`page-patterns.test.tsx`、`settings-controls.spec.ts`、`design-system-pr3/pr4.spec.ts`、`button-hover-mask.spec.ts` 通过。

### Phase 5 · 页面（先用户端，后管理端）
1. 用户端：`/home` → `/subscriptions` → `/nodes` → `/me*` → 公告/知识库/工单/下载（对照 §9.1；跑 `user-four-pages-stage1–4`、`user-subscriptions`、`me-polish`、`user-pages-style.test.tsx`）。
2. 管理端：`/dashboard` → 节点/套餐/订阅/用户 → 运营/系统 → 记录（§9.2；跑 `admin-frontend`、`plan-admin`、`plan-page-polish`、`review-pr1/pr3/pr4`、`phase4-business`）。
3. 公共页：登录/注册/初始化/邀请/分享页（`auth.spec.ts`）。
4. 在 `/activity-events`、`/audit-logs`、工单详情、批量任务接入 Timeline/圆点（§8.3）。
- 页面内局部 CSS（`pages-*.css`、`features/*/*.css`）里残余的颜色/圆角/字重/阴影随页清掉。

### Phase 6 · 暖暗变体与默认主题
- 落 §4 的暗色 token；`theme-init.js` / `ThemeProvider.tsx` 默认偏好 `system → light`（行为变更，单独提交并在说明里标注）。
- 检查所有页在暖暗下的对比度（脚本核算 §4 表）。

### Phase 7 · 回归与收口
- 重刷全部基准截图（`development/design-system-pr1/baselines/`、stage 截图），PR 中列"有意变更"清单。
- 全量：`npm run check && npm run check:patterns && npm test && npm run test:e2e`。
- 新增一条守护用例（建议 `development/tests/ui/design-tokens.test.ts`）：读取 `src/styles/*.css`（排除 `tokens.css`）断言无十六进制颜色、无 `box-shadow`（非 none）、无 `font-weight` ≥600 的字面量。

### 验收清单（逐条可勾）
- [ ] `src/styles/tokens.css` 亮色 `--color-canvas=#F7F7F4`、`--color-surface=#FFFFFF`、`--color-text=#26251E`、`--color-primary=#F54E00`，且头部注释更新。
- [ ] `rg -n "box-shadow|backdrop-filter" src | rg -v none` 无输出。
- [ ] `rg -n "#5e6ad2|#0071e3|#7170ff|#f5f5f7|#fafafa" src` 无输出（tokens.css 内不应再出现）。
- [ ] `rg -n "font-weight: *(5[1-9]\d|[6-9]\d\d|bold)" src` 无输出；标题均用 `--weight-heading`。
- [ ] `rg -n "border-radius: *(6|8|12|14|16|20)px" src` 仅出现在 `--radius-sm`(6) 语境；`--radius-pill` 仅用于头像/开关/进度/点。
- [ ] `--radius-md/--radius-sm` 已定义。
- [ ] 代码/ID/URL/订阅链接全部 `var(--font-mono)`（JetBrains Mono），无 `font-family: monospace`。
- [ ] 字体经 npm 自托管，`vite preview` 下无 CSP 违规。
- [ ] 每个页面 ≤1 个实心橙按钮；橙色文字全部 `--color-accent-text`。
- [ ] 底栏悬浮/内嵌 × 390/1440 × 亮/暗：无阴影、无模糊、激活态非整块填充。
- [ ] 五彩只出现在 `Timeline`/过程圆点；`rg "tl-(thinking|read|grep|edit|done)" src` 命中仅在 `timeline.css` 与 Timeline 使用处。
- [ ] 控件边框 `--color-border-control` ≥3:1；焦点环为 outline。
- [ ] 全部既有 Playwright/Vitest 通过；基准截图已重刷并列明变更。
- [ ] 暖暗变体可用，且无 `#000` 背景。

---

## 14. 给 Agent 的提示词（可直接复制）

```text
你在 OnWarp/SubPanel（React 19 + React Router 7 + Vite + TS，纯手写全局 CSS，组件在 src/ui，页面模板在 src/ui/patterns）里做 UI 换肤。
参考 Cursor DESIGN.md：暖石底 #F7F7F4，1px 细边白卡零阴影，常规字重大标题，主按钮 #F54E00。

先读：DESIGN.md（本文）、UI_GUIDE.md、src/styles/tokens.css、src/styles/content-ui.css、src/app/AppShell.tsx、src/app/UserMobileDock.tsx。
硬规则：
1. 优先只改 src/styles/tokens.css 的变量值，保留所有旧变量名；把 content-ui.css 的 --content-* 并入主 token。
2. 全仓不得有 box-shadow（除 none）、backdrop-filter、渐变；焦点环用 outline；层级只靠 1px 暖边（--color-border / --color-border-strong）。
3. 色：canvas #F7F7F4、surface #FFFFFF、text #26251E、primary #F54E00；橙色文字/链接用 #C43D00；每屏最多一个实心橙按钮。
4. 字：Geist→Inter→系统 CJK，标题与大数字字重 400，500 仅用于按钮/表头/徽章/激活导航，禁止 ≥600；代码/ID/URL/订阅链接用 JetBrains Mono；字体必须 npm 自托管（CSP 为 default-src 'self'）。
5. 圆角统一 10px（徽章/菜单项 6px），pill 仅限头像/开关/进度/状态点。
6. 五彩 #DB9B7F #94B7DF #99CDA7 #BFA5E2 #C7812B 只用于 src/ui/Timeline.tsx 的过程圆点（拉取/同步/队列/批量任务/工单进度/审计），必须带文字，不用于按钮、徽章、背景；只渲染后端已有状态。
7. 暗色保留为「本征灰」可选变体（Eigengrau：canvas #16161D / surface #21212E / 浮层 raised #2B2B3D / 悬浮 subtle #33334C，蓝紫色相四级阶梯），不用纯黑、不用绿字；默认主题改 light 放在最后一个单独提交。
8. 底栏（.dock/.nav-dock）：白底实色、1px strong 边、10px 圆角、无阴影无模糊，激活态用 subtle 底 + 顶部 2px 橙条；不改目的地逻辑、不改 floating/inset 双模式与 --mobile-bar-* 避让。
9. 不改路由、权限、导航目的地、文案语义。不要修改 README.md。
按 DESIGN.md §13 的 Phase 0→7 分 PR 实施；每个 Phase 后跑 npm run check、npm run check:patterns、npm test 与相关 Playwright（user-perm-phase1、mobile-nav、user-four-pages-stage1-4、admin-frontend、modal-p1、design-system-pr3/4、button-hover-mask）。
最后按 §13 验收清单逐条自检，并在 PR 说明里列出有意变更的截图。
```

---

## 附录 A · 主要会被改动的文件

- **Token / 全局**：`src/styles/tokens.css`、`src/styles/content-ui.css`、`src/main.tsx`（字体 import、Timeline 样式 import）、`public/theme-init.js` 与 `src/theme/ThemeProvider.tsx`（仅 Phase 6 默认主题）、`package.json`（字体依赖）。
- **壳与导航**：`src/styles/app.css`、`src/styles/admin-navigation.css`、`src/styles/pages-nav.css`、`src/styles/user-shell.css`、`src/features/system/user-navigation.css`（预览）。
- **公共组件样式**：`src/styles/components.css`、`src/styles/controls.css`；组件 TSX 基本不动（`src/ui/Button.tsx` 等仅在需要时调整类名）。
- **新增**：`src/ui/Timeline.tsx`、`src/styles/timeline.css`、（建议）`development/tests/ui/design-tokens.test.ts`。
- **页面样式**：`src/styles/pages-user-d.css`、`pages-plans-me.css`、`pages-delivery.css`、`pages-shares.css`、`pages-apps.css`、`pages-adminshares.css`、`pages-users.css`、`pages-admin.css`、`pages-admin-ops.css`、`pages-catalog.css`、`pages-system.css`、`pages-tickets.css`、`pages-kb.css`、`pages-expiry.css`、`src/features/{dashboard/overview.css, activity/activity.css, plans/plans.css, system/home-shortcuts.css, admin-resources/resource-card.css}`、`src/ui/settings-action-bar.css`。
- **接入 Timeline 的 TSX**：`src/features/dashboard/DashboardPage.tsx`、`src/features/delivery/SubscriptionBatchJobs.tsx`、`src/features/tickets/{TicketThread,TicketDetailPage,AdminTicketDetailPage}.tsx`、`src/features/activity/ActivityPage.tsx`、`src/features/admin/AuditLogsPage.tsx`。
- **文档与测试**：`UI_GUIDE.md`（加视觉规范指向）、`development/design-system-pr1/baselines/*`、各 stage 截图（重刷）；**不要碰 `README.md`**。

## 附录 B · 常用核查命令

```bash
rg -n "box-shadow|backdrop-filter" src | rg -v "none"
rg -n "#[0-9a-fA-F]{3,8}\b" src --glob '*.css' | rg -v "src/styles/tokens.css"
rg -n "font-weight" src --glob '*.css' | rg -v "var\(--weight"
rg -n "radius-pill" src --glob '*.css'
rg -n "monospace" src --glob '*.css' | rg -v "var\(--font-mono"
rg -n "5e6ad2|0071e3|7170ff" src public
```

## 附录 C · 对比度速查（可复算）
白 `#FFFFFF`、石 `#F7F7F4`、墨 `#26251E`：墨/白 15.4、墨/石 14.3；`#6B6A64`/白 ≈5.4；`#C43D00`/白 5.23、/石 4.87；`#F54E00`/白 3.52、/石 3.28；白/`#F54E00` 3.52；白/`#D14300` 4.65；`#8A8984`/白 3.50、/石 3.27；语义色（`*-text`）在 10% 软底上均 ≥4.5。暗色（本征灰阶梯）：`#ECECF4`/`#16161D` 15.3、`#ECECF4`/`#21212E` 13.5、`#ECECF4`/`#2B2B3D` 11.8、`#ECECF4`/`#33334C` 10.4；`#A9A9C2`/`#21212E` 6.9；`#8A8AAA`/`#16161D` 5.4、/`#21212E` 4.8；`#FF6A2B`/`#21212E` 5.6；语义色在四级表面上均 ≥4.2（正文使用面 ≥4.5）。
