# 执行报告：用户端移动端顶栏调整（task/mobile-topbar）

执行人：Vibe（executor），基底 main aaba780，分支 task/mobile-topbar。依据 BRIEF-MOBILE-TOPBAR-EXECUTOR.md（23:18 修正规则版）。

## 改了什么

1. **「打开订阅」header action 只在桌面端渲染**（`src/features/user/HomePage.tsx`）
   - `HomePage` 内用 `useMobileViewport()`（与 `AppShell`/`ActivityPage` 同一 hook，768px 断点）判定：移动端 `header.actions` 传 `undefined`（不渲染、不进 portal），桌面端保持原样。
   - 首页订阅摘要大卡（`ServiceSummary` 的有效订阅 StatCard）仍是移动端订阅入口。

2. **移动端顶栏品牌规则**（`src/app/AppShell.tsx` + `src/styles/app.css`）
   - `AppShell` 计算 `isUserHome = matchPath('/home', location.pathname)`（复用原有 `UserCenter showIdentity` 的判定，行为不变），当 `!isAdmin && isMobile && isUserHome` 时在根节点加 `mobile-home-topbar` class。
   - 品牌节点（`.site-mobile-brand`）保持原有渲染位置（`PageFrame` 的 tools），显示规则由 CSS 在 `width < 768px` 媒体块内控制：
     - `.workspace-topbar:has(.topbar-page-title) .site-mobile-brand { display: none }`：顶栏有标题（PageHeader workspace portal）→ 只显示标题、不显示品牌；
     - `.site-mobile-brand { order: -1; margin-right: auto }`：无标题页面品牌落到标题位置（左侧），主题菜单保持在右侧；
     - `.app-layout.mobile-home-topbar` 覆盖：首页强制显示品牌、隐藏 `.topbar-context`（不显示标题）。
   - 选题依据（已实查各用户端页面标题来源）：有顶栏标题的页面 = `/home`、`/nodes`、`/subscriptions`、`/notices`、`/kb`、`/tickets`、`/me`（含 `:section`、`/me/plans`）——经 `ListPage`/`SettingsPage`/`PageHeader`（workspace placement）；无顶栏标题的页面 = `/apps`（`PageHero`）、`/me/plans/:instanceId`、`/tickets/:id`、`/kb/:id`（`DetailPage`/inline `PageHeader`）。规则用 CSS `:has` 基于标题 slot 实际内容判定，不依赖页面清单。

3. **不动的部分**：桌面端侧边栏品牌（`sidebar-brand`）、管理端顶栏品牌（`admin-topbar-brand`）、管理端侧边栏、移动端底部 dock、`UserMobileDock`、`HomeNotices` 相关代码（另一条线 task/home-notices-top 的工作）均未改动；`PageFrame`/`PageHeader` 未改动。

## 测试改动

- `development/tests/ui/navigation-structure.test.ts`：新增用例「keeps the home CTA desktop-only and marks the mobile home topbar」——移动端首页无「打开订阅」、根节点带 `mobile-home-topbar`、品牌节点仍在；其他移动端页面（`/subscriptions`）不带该 class。
- `development/tests/browser/loading-timing.spec.ts`：390px 分支改断言 `.site-mobile-brand` 可见（原断言顶栏 h1「首页」+「打开订阅」试点击），桌面端 1440px 分支保持原断言。
- `development/tests/browser/user-settings.spec.ts`：390px 首页断言由「h1 首页可见」改为「品牌可见 + h1 隐藏」。
- `development/tests/browser/mobile-topbar.spec.ts`（新增）：mock API 后覆盖四条验收——移动端首页（品牌 logo+名字在左侧、无 CTA、标题隐藏）、移动端有标题页（`/notices`：标题可见、品牌隐藏）、移动端无标题页（`/apps`：品牌落在标题位置）、桌面端首页（侧边栏品牌 + 「打开订阅」在、无移动端品牌）；并产出四张截图。

## 验证数字

- `npm run check`（无 `.dev.vars`）：0 错误（oxlint 84 条 warning 为基线存量，非本线引入）。
- `npm run check:patterns`：通过（无模板违规）。
- 受影响单测（`development/vitest-pages-node.config.ts` 下 `navigation-structure.test.ts` + `user-pages-style.test.tsx`）：102 例中 100 通过；2 例失败为**基线既有失败**（stash 后在 aaba780 基底复跑同样 2 例失败：①管理端「系统设置导航」期望 8 项、实际含 `/system/site` 与 `/system/agent` 共 10 项——994d93c/d4fb135 引入；②`/subscriptions`「正在加载订阅」文案断言），与本线改动无关，本线未触碰相关文件。
- 全量 vitest `npm test`（`--config development/vitest.config.ts`，删 `.dev.vars` 后跑）：112 个测试文件、868 通过 / 1 跳过 / 0 失败。
- Playwright（本地 vite dev，127.0.0.1:4271，`SUBPANEL_EXTERNAL_SERVER=1` + `PLAYWRIGHT_BASE_URL`，本地 D1 手工种 7 个就绪标志，`BOOTSTRAP_SECRET` 32 字符 hex，`./node_modules/.bin/playwright`）：
  - `mobile-topbar.spec.ts`（新增）：4/4 通过。
  - `loading-timing.spec.ts` + `user-settings.spec.ts` + `site-settings-p2.spec.ts` + `mobile-nav.spec.ts`：29/29 通过。
  - `user-four-pages-stage3.spec.ts` + `user-subscriptions.spec.ts`（390px 访问 /home 的回归）：5/5 通过。

## 截图（入仓）

- `development/screenshots/mobile-topbar/mobile-home-390.png`（移动端首页：品牌 logo+名字在左，无「打开订阅」，无标题）
- `development/screenshots/mobile-topbar/mobile-titled-390.png`（移动端 `/notices`：只显示标题「公告」）
- `development/screenshots/mobile-topbar/mobile-untitled-390.png`（移动端 `/apps`：品牌落在标题位置）
- `development/screenshots/mobile-topbar/desktop-home-1440.png`（桌面端首页：侧边栏品牌 + 「打开订阅」按钮）

## 未做事项

- 未合 main、未部署、未动生产 D1。
- 基线既有的 2 例 navigation-structure 失败（见上）未修——属于其他已合并阶段（站点设置/Agent 接入）遗留，超出本线范围。
- 验证中其他 Playwright 用例重跑产生的截图噪声已全部还原，未入仓；仅新增 `development/screenshots/mobile-topbar/` 四张。
- 临时文件（`.dev.vars`、vite 隔离 cacheDir 配置、test-results）已清理，未入仓。

DONE-MOBILE-TOPBAR
