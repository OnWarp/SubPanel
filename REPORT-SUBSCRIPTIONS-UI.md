# 订阅页 UI 统一：导入客户端与复制链接

分支 `task/subscriptions-ui`，基底 `main` 的 `ac442a3`。工作树 `/data/workspace/subpanel-subscriptions-ui`。

## 任务

按 Roye 2026-12-06 23:19 截图投诉统一「我的订阅」页视觉：聚合订阅与单个套餐订阅的「导入客户端」按钮同级不同款（一个实心橙色 primary、一个描边 secondary），复制链接一处灰字一处橙字且样式不一致，两张卡的布局散乱。只统一视觉，不改功能、不改订阅链接与导入流程。

## 根因（实查）

- `src/features/delivery/PackageSubscriptions.tsx` 的 `LinkActions` 用 `variant={instanceId === null ? 'primary' : 'secondary'}` 渲染「导入客户端」：聚合卡实心橙、套餐卡描边。
- `src/styles/pages-plans-me.css` 的 `.upd-sub-package .button` 把套餐卡内**所有**按钮（含「复制单独链接」ghost 与「导入客户端」secondary）强制改为 `color: var(--color-accent-text)`（浅色 `#C43D00`、深色 `#FF6A2B`）、`padding-inline: 0`、`min-height: 36px`。该规则本意是给「查看套餐」类文字链接用的，结果把套餐卡的真实按钮也染成橙字无内边距，与聚合卡的标准按钮呈现不一致——即截图里「一个灰字、一个橙字」的来源。`.button.secondary` 未声明 color，因此连描边的「导入客户端」文字也被染橙。
- 两卡节奏不一致：聚合卡是 `.content-section`（内距 24px、行距 12px），套餐卡 `.upd-sub-package` 内距 12px、行距 4px，操作区另有 4px 额外上边距。

## 改动

- `src/features/delivery/PackageSubscriptions.tsx`：「导入客户端」统一为 `variant="secondary"`，聚合卡与套餐卡同级同款。选择 secondary 而非 primary：与同排的「分享管理 / 重置链接」（secondary）、`SubscriptionImports` 弹层触发器（`button secondary`）一致，并沿用 `REPORT_SUB_BUTTON_UNIFY.md` 确立的「每页仅一个 primary」规范，避免 20 行套餐各出一个橙色实心按钮。按钮文案与行为不变。
- `src/features/delivery/MySubscriptionsPage.tsx`：`UnifiedDetails`（旧版统一订阅视图）的「导入客户端」由 primary 改为 secondary，订阅页两个渲染路径的同级按钮一致。
- `src/styles/pages-plans-me.css`：
  - `.upd-sub-package .button` 收窄为 `.upd-sub-package a.button`：橙色零内边距文字链接样式只保留给路由链接（查看套餐 / 查看节点），真实按钮（复制链接、导入客户端）回落到共享 `Button` 样式，与聚合卡完全一致。
  - `.upd-sub-package` 行距 `--space-1`→`--space-2`、内距 `--space-3`→`--space-4`，向 `.content-section` 的节奏靠拢；`.stage2-package-actions` 移除多余的 `margin-block-start`，由网格行距统一控制。
- 复制链接按钮两张卡本来就是同一 `LinkActions` 组件（ghost、文案按聚合/单个区分，多个 Playwright 规格依赖按钮名），根因在 CSS 覆盖，收窄后自动一致，文案未动。

## 验证

`.dev.vars` 在 `npm run check` 与 `npm test` 时均不存在。

- `npm run check`：0 错误（84 条与基底相同的既有警告）。
- `npm run check:patterns`：通过。
- 受影响单测随全量验证：`npm test`（`--config development/vitest.config.ts`，含 `user-pages-style.test.tsx` 等 UI 用例）114 个文件、878 通过、1 跳过、0 失败。
- Playwright 按单 spec + `SUBPANEL_EXTERNAL_SERVER=1` 手动 Vite 运行。为保证与 `test-e2e.mjs` 相同的隔离语义，每个 spec 前重置 `.wrangler/state`、重放 60 个迁移、写入 7 个 `*_d1_ready` 固定件再起新服务：
  - `user-subscriptions.spec.ts` 1 通过（复制聚合链接、导入弹层、重置链接轮换）。
  - `review-pr4.spec.ts` 1 通过（390/768/1440 × 深浅主题的订阅页布局）。
  - `ui-ux-repo-optimization.spec.ts` 19 通过（含导入弹层焦点回传、「链接已复制」反馈）。
  - `user-settings-stage3.spec.ts` 4 通过（聚合/单独链接显示开关）。
  - `user-four-pages-stage2.spec.ts` 1 通过（逐卡复制链接并浏览节点）。
  - `user-four-pages-stage4.spec.ts` 6 通过。
  - `platform-manage-e2e.spec.ts` 3 通过。该 spec 的 setup 硬编码 `origin: http://127.0.0.1:4173`，在 4180 端口会因 `ORIGIN_REQUIRED` 失败，改在 4173 复跑通过（本线为唯一使用方，无并行冲突）。
- 计算样式核对（Chromium 实测，写入前后对照）：两张卡的「复制链接」均为 `button ghost`、浅色 `rgb(107,106,100)` / 深色 `rgb(167,166,160)`、内边距 4/12、高 32；两张卡的「导入客户端」均为 `button secondary`、与「分享管理」逐属性一致（浅色白底描边 `rgba(38,37,30,.2)`，深色 `rgb(34,33,28)` 底）。聚合与套餐两级按钮完全同款。
- 截图四张（`screenshots/subscriptions-ui/`，390 与 1440 视口、深浅主题，均为整页）：`mobile-light.png`、`mobile-dark.png`、`desktop-light.png`、`desktop-dark.png`。

## 备注

- 临时 `.dev.vars`（5 项密钥）只在 Playwright 运行期间存在，验证后已删除；`.wrangler/state` 与 `test-results` 一并清理。
- 运行 spec 期间再生的 `development/screenshots/stage4/`、`development/screenshots/ui-ux-repo-optimization/`、`screenshots/home-fix/`、`screenshots/subsc-720-pagination/` 基线图与仓内版本有字节差异，属运行副产物，已 `git restore` 还原，不入本次提交。
- 本线只改前端展示，未动订阅链接、导入流程与生产 D1 数据。

DONE-SUBSCRIPTIONS-UI
