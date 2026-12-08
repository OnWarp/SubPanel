# REPORT — PC 端应用壳按 Nowdex 桌面端样式重做（task/shell-nowdex-redesign）

执行会话报告。基底 main `3d1bb6d`，分支 `task/shell-nowdex-redesign`。时间：2026-12-08（新加坡时区）。

## 结论

PC 端应用壳（管理端 + 用户端共用同一壳）已按 Nowdex 桌面端参考结构重做，颜色保持 SubPanel 品牌（暖石底、白卡、信号橙 `#F54E00`）。侧栏不再与页面底色融为一体：独立暖灰底 + 右侧 1px 分隔线 + 分组小标题 + 选中项白 pill 加 3px 橙色左侧指示条；顶栏白色表面底与内容区分层、标题 16px 加大到 18px、与副标题/操作区拉开间距。移动端抽屉、底栏、顶栏 DOM 与样式未动（全部新规则以 `.sidebar` 选择器或 `width >= 768px` 媒体查询限定）。未改任何功能与路由。

## 改动文件

| 文件 | 改动 |
| --- | --- |
| `src/styles/tokens.css` | 新增 shell token（唯一 token 源，只增语义名）：亮色 `--color-shell-sidebar: #EFEEE9`（比 canvas `#F7F7F4` 深一档的暖灰）、`--color-shell-sidebar-hover: #E7E5DC`；暗色（暖炭）`#141310` / `#201F18`，暗色侧栏同样与内容区（`#1A1915`）有区分度 |
| `src/styles/app.css` | `.sidebar` 加 `border-right: 1px` + 独立底色（原 `border:0` + canvas 底即 Roye 反馈的「消失」根因）；`.sidebar .sidebar-nav a:hover` 用侧栏悬停色；`.sidebar-nav a.active` 加 `position:relative`，`.sidebar .sidebar-nav a.active::before` 3px 圆角橙指示条（`--color-primary`）；`@media (width >= 768px)` 顶栏白色表面底（`--color-surface`）、gap 8→12px、`.topbar-page-title h1` 16→18px、操作区左距 8→12px。移动端（<768px）顶栏规则原样保留 |
| `src/styles/admin-navigation.css` | `.admin-sidebar-nav .nav-section` 分组容器 flex 列 + 4px 项距，组间距 12px |
| `src/app/navigation.ts` | `AdminDomain` 增可选 `group` 字段（纯展示分组，路由不动）：节点管理/套餐管理/用户管理→「管理」，操作记录/通知中心/运营管理→「运营」，系统设置→「系统」；概览不分组（Nowdex 式顶部主项） |
| `src/app/AppShell.tsx` | `AdminNavigation` 支持 `grouped` 渲染：PC 侧栏（aside）按 group 出 `.nav-section` + `.nav-label` 小号灰字小标题；移动端抽屉与「顶部导航」布局渲染分支与 DOM 完全不变 |
| `development/tests/browser/admin-frontend.spec.ts` `admin-mobile-drawer.spec.ts` `auth.spec.ts` | 测试同步（test-only）：三处 7 项侧栏链接列表补「通知中心」成 8 项，对齐 `297e20a`（通知中心 P2）之后的 `adminDomains`；此为干净基底上已存在的失败（见下） |
| `development/tests/browser/shell-nowdex-shots.spec.ts` | 新增：PC 1440×900 亮/暗打开 /dashboard、/system/registration、/notifications/policies，截图入 `development/screenshots/shell-nowdex/`，并断言壳契约（侧栏底色/分隔线、顶栏底色/48px 高/18px 标题、3px 橙指示条、分组标签） |
| `development/screenshots/shell-nowdex/`（6 张，新） | dashboard / system-settings / notification-center × light / dark |
| `development/screenshots/system-settings-alignment/`（10 张）、`mobile-topbar/`（2 张） | spec 运行自动重刷的既有基准截图（PC 图含新壳属预期；390px 图与基底的差异为字体渲染噪声级，spec 断言全过） |
| `DESIGN.md` | 工作树自带 1 行：§4 暗 `--color-text-faint` `#83827D`→`#7D7C77`（与 tokens.css 现值对齐），一并提交 |
| `BRIEF-SHELL-NOWDEX-EXECUTOR.md`、`nowdex-reference.png` | 本线任务输入（参考截图），随线入仓 |

## 验证（实测）

| 项 | 结果 |
| --- | --- |
| `npm run check`（含 wrangler types、tsc -b、oxlint） | 0 错误，91 警告（与干净基底完全相同，全部为既有 react-hooks 警告）；跑时无 `.dev.vars` |
| `npm run check:patterns` | 通过 |
| 全量 `npm test`（vitest，`--config development/vitest.config.ts`） | 118 个测试文件 915 passed + 1 skipped，0 失败（与基底相同）；跑时无 `.dev.vars` |
| Playwright `admin-frontend.spec.ts` | 20 passed（含顶栏高度 48px 断言；基底上首用例因 7/8 链接陈旧列表失败、19 项未跑，已由测试同步修复） |
| Playwright `user-perm-phase1.spec.ts` | 5 passed（悬浮模式 `.workspace` transparent/边 0/圆角 0/零阴影断言未破坏；inset 模式背景非透明未破坏） |
| Playwright `mobile-nav.spec.ts` | 19 passed |
| Playwright `system-settings-alignment.spec.ts` | 2 passed |
| Playwright `user-settings-stage4.spec.ts` | 5 passed |
| Playwright `topbar-fill.spec.ts` | 1 passed（顶栏 1px 底边线断言） |
| Playwright `admin-mobile-drawer.spec.ts` | 2 passed（抽屉 DOM 未动，链接列表含通知中心） |
| Playwright `auth.spec.ts` | 7 passed |
| Playwright `mobile-topbar.spec.ts` | 4 passed |
| Playwright `shell-nowdex-shots.spec.ts` | 2 passed（亮/暗壳契约断言 + 6 张截图） |

环境注记：本工作树无 `subpanel-integ/node_modules`，借用同仓锁文件一致的工作树依赖。首跑时符号链接使 Vite 拒绝服务 `@fontsource` 字体（realpath 越出 dev server allow list，每页 2 个 403），`auth.spec` 的「无浏览器错误」用例因此挂；已改为硬链接副本后该用例通过，7/7。此失败与代码无关（干净基底同环境同挂）。

## 与 Nowdex 参考逐项对照（`nowdex-reference.png`，1514×891）

| Nowdex 结构 | 本线实现 | 截图核对 |
| --- | --- | --- |
| 侧栏浅灰底，与内容区明确分隔 | `.sidebar` 暖灰 `#EFEEE9`（暗 `#141310`）+ 右侧 1px 分隔线，内容区仍 `#F7F7F4` | dashboard-light.png 侧栏与内容区色带清晰可辨；契约断言两色不等 |
| 顶部 logo + 名字品牌区 | 沿用 `.sidebar-brand`（图标 + 20px/400 品牌名），未另起结构 | 一致 |
| 导航项图标 + 文字 | 沿用（18px 图标 + 14px 文字） | 一致 |
| 分组小标题（小号灰字「帐户」） | `.nav-label` 12px 灰：管理 / 运营 / 系统；概览不分组 | 断言 `groups == ['管理','运营','系统']`，截图可见 |
| 选中行 pill 底色 + 3px 左侧指示条（蓝） | 白 pill（surface + 1px 边）+ 3px 圆角指示条，颜色用 SubPanel 主色橙 `#F54E00`，非 Nowdex 蓝 | 断言指示条 3px、`rgb(245,78,0)`；截图可见 |
| 底部固定项（在 iPhone 上使用、添加帐户、设置） | 现有 `admin-account` / `user-center` 固定底栏，保留 | 一致 |
| 内容区头部大标题 + 灰副标题 + 操作行节奏 | 顶栏白色表面底与内容区分层；标题 18px、副标题 12px 灰、标题↔副标题与操作区间距加大（48px 顶栏高度约束内） | 断言顶栏高 48px、标题 18px、底色不等于内容区 |
| 卡片白底 1px 边约 12px 圆角留白充足 | 沿用现有卡片规范（白底、1px、10px 圆角），未另起一套 | 一致 |
| 细边框、无重阴影、留白充足、层级分明 | 全部走 token 与 1px 边，零 box-shadow；新样式无 hex 写入非 token 表（design-tokens 守护用例通过） | 一致 |

截图：`development/screenshots/shell-nowdex/` 6 张（1440×900，亮/暗 × 总览 / 系统设置 / 通知中心），由 `shell-nowdex-shots.spec.ts` 生成并含上述契约断言。

DONE-SHELL-NOWDEX
