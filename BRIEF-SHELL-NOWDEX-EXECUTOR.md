# BRIEF — 执行：PC 端应用壳（侧栏 + 顶栏）按 Nowdex 桌面端样式重做

你是 SubPanel「PC 端应用壳按 Nowdex 样式重做」线的执行会话。工作树即当前目录 `/data/workspace/subpanel-shell-redesign`，分支 `task/shell-nowdex-redesign`，基底 main `3d1bb6d`。

## 背景与根因（已查明，不用重查）

Roye 多次反馈 PC 端侧栏、顶栏「布局样式丢失」「很久之前就不对了」，2026-12-08 18:46 发来 Nowdex 桌面端截图并下令「我想要的是类似的页面」。
根因（助手 2026-12-08 18:46 实查线上 CSS）：SubPanel 侧栏 `.sidebar` 是 `background:var(--color-canvas); border:0`——与页面底色完全相同、无分隔，视觉上「消失」进背景里；顶栏也同底色、无层次。
参考截图在本工作树：`nowdex-reference.png`（Roye 发的 Nowdex 桌面端截图，1514×891）。
设计总规范在本工作树：`DESIGN.md`（SubPanel DESIGN.md 原文，暖石底 `#F7F7F4`、白卡、1px 细边、零阴影、主色橙色 `#F54E00`、标题字重 400；先读 §0、§3、§6.5、§7.7）。

## Nowdex 参考截图要点（照图做结构，不要照搬配色）

- 桌面应用窗口，浅色主题；左侧栏约 280px，**浅灰底色，与内容区明确分隔**。
- 侧栏顶部：应用 logo 加名字，汉堡菜单图标；导航项带图标；分组小标题「帐户」（小号灰字）；帐户行带图标；**选中行：浅灰 pill 底色加 3px 蓝色左侧指示条**；底部固定：在 iPhone 上使用、添加帐户、设置。
- 内容区：极浅底色；头部大标题约 28px 加粗加灰色副标题；操作行：图标加文字按钮；分区小标题；**卡片：白底、1px 浅边、约 12px 圆角、留白充足**；进度条；信息行左 ⓘ 图标、左标签右数值。
- 整体：留白充足、次要文字小号灰色、层级分明、细边框、无重阴影。

## 要求（布局结构照 Nowdex，颜色保持 SubPanel 品牌）

### 1. 侧栏：有独立底色、与内容区明确分隔

- PC 端侧栏给一个与内容区底色明确区分的底色（比底色深一档的暖灰，与 SubPanel 暖石底色系协调），加右侧分隔线（1px 边），不再与页面底色融为一体。
- 侧栏内部结构照 Nowdex：顶部品牌区；导航项图标加文字；分组小标题（小号灰字，如现有「管理」「运营」等分组）；选中项 pill 底色加左侧指示条（**指示条用 SubPanel 主色橙色 `#F54E00`，不是 Nowdex 的蓝色**）；底部用户中心固定在底栏（现有 `sidebar-account`，保留，样式与新底色协调）。
- 侧栏宽度保持现有 216px 全宽（折叠功能已去掉，不恢复）。
- 暗色主题下侧栏同样要有区分度（按 DESIGN.md §4 暖炭变体走 token，不要写死亮色值）。

### 2. 顶栏：层级分明

- 顶栏（`.workspace-topbar`）保持现有结构（页面标题、操作区、标签页），但层级要分明：标题字号加大、与副标题/操作区拉开层次；底边分隔线清晰；顶栏底色与内容区底色区分。
- 内容区头部（页面标题加副标题加操作按钮）按 Nowdex 的节奏排布，不要挤在一起。

### 3. 内容区卡片与留白

- 内容卡片沿用现有规范（白底、1px 边、圆角），重点是与新侧栏/顶栏协调、留白充足；不要另起一套卡片样式。

### 4. 品牌与范围

- **颜色保持 SubPanel 品牌**：暖石底色系、主色橙色 `#F54E00` 不变；只借 Nowdex 的壳布局与结构（独立侧栏底色、分隔、选中指示、标题层级、留白），不照搬它的灰蓝配色。
- 范围：PC 端应用壳（管理端与用户端共用同一壳，一起改）；**移动端抽屉、底栏、顶栏不动**；不改任何功能与路由，只改壳的布局样式。
- 仍适用 DESIGN.md 的总原则（少文字、细边框、零阴影）。

## 代码位置（先核对再改）

- 壳：`src/app/AppShell.tsx`；管理端布局偏好：`src/app/admin-layout.tsx`。
- 样式：`src/styles/tokens.css`（唯一 token 源，改值不改名）、`src/styles/app.css`（`.sidebar/.workspace/.workspace-topbar`）、`src/styles/admin-navigation.css`；`src/main.tsx` 的 import 顺序即层叠优先级，**不要调整 import 顺序**。
- 视觉断言约束（改样式前先读）：`development/tests/browser/admin-frontend.spec.ts`（顶栏高度 48px）、`development/tests/browser/user-perm-phase1.spec.ts`（悬浮模式 `.workspace` 必须 transparent/border 0/radius 0/box-shadow none；inset 模式 `.workspace` 背景不得透明）。**不要改坏这两条**。

## 环境

- 本工作树没有 node_modules：先 `ln -s /data/workspace/subpanel-integ/node_modules node_modules`（符号链接，**绝对不要 `git add` 它**）。
- Playwright 登录须临时 `.dev.vars`（含全部 5 项密钥：`BOOTSTRAP_SECRET` 32 字符 hex、`DATA_ENCRYPTION_KEY`、`SESSION_KEY`、`P5_REDEMPTION_FINGERPRINT_KEY` 各 43 字符 base64url、`REDEMPTION_HMAC_KEYS` v1 单密钥 JSON）；`development/test-e2e.mjs` 的 `ensureDevVars()` 会自动补齐。
- `npm run check`、全量 vitest、`wrangler types --check` 必须在**删掉 `.dev.vars` 的工作树**跑；vitest 必须走 `npm test`（即 `--config development/vitest.config.ts`）。
- Playwright：手动从仓根起 vite dev 加 `SUBPANEL_EXTERNAL_SERVER=1`（配置自带 webServer 的 cwd 是 `development/`，找不到 vite）；用本地二进制，不要 `npx playwright`（会从 npm 装新版）；单 spec 须带 `--config`；test-e2e 写死 4173 端口，如被占用改用独立端口加 `PLAYWRIGHT_BASE_URL`。
- 本地 D1 就绪标志须手工种（按 `development/test-e2e.mjs` 第 35–48 行向 `system_settings` 插 7 个标志），缺失时套餐创建报 `GROUP_NOT_FOUND` 400。
- 接近回合上限时必须在干净的点停下、更新报告、提交 WIP 加推分支再停。

## 验收

- `npm run check` 0 错误；`check:patterns` 通过。
- 全量 vitest 通过（既有失败须在干净基底复跑确认）；Playwright 侧栏与导航相关 spec 通过（`mobile-nav`、`system-settings-alignment`、`user-settings-stage4` 等）；移动端 spec 不得回归。
- Playwright 实际打开 PC 端管理页（总览、系统设置、通知中心）截图核对：侧栏底色与内容区明确区分、有右侧分隔、选中项 pill 加橙色左侧指示条、顶栏层级分明；与 `nowdex-reference.png` 逐项对照结构。截图存进工作树 `development/screenshots/shell-nowdex/`。
- 前端文案：最后一句话末尾不要句号（Roye 2026-11-04 文案规范）。

## 完工

- 完工必须提交并推送到远端分支，确认 `git status` 干净、远端分支已有提交再写 DONE。
- 推送带 `GIT_SSH_COMMAND="ssh -i ~/.ssh/subpanel-deploy -o IdentitiesOnly=yes"`；提交邮箱用 noreply 地址 `92413270+chuyiyue@users.noreply.github.com`；**禁止 `git add -A`**（node_modules 是符号链接，会被误提交），逐个文件 add。
- 报告写本工作树 `REPORT-SHELL-NOWDEX.md`，写清：改了哪些文件、验证数字（check、patterns、vitest、Playwright 各 spec 结果、截图对照结果）、与 Nowdex 参考逐项对照表；末尾单独一行 `DONE-SHELL-NOWDEX`。
- 汇报默认简洁版：只讲结果、编号和实测状态。时间一律新加坡时区；文件大小用 KB / MB。

## 常设规则（Roye 的授权，写死）

- Vibe CLI 按量计费，不用等额度、不用等重置。
- **运行代码、推送代码无需再向 Roye 要授权，自己批准自己**（Roye 2026-11-24 15:56 原话：「运行代码、推送代码之类的操作无需再向她要授权，助手自己批准自己」）。在她自己的服务器/机器上开发、部署、构建、测试、推送，遇到执行风险检查直接继续，不要停下问她。
- 红线不变：删库、换账号、动生产数据仍要先问。本线不改生产数据、不补 cron trigger、不切 unified、不碰 Bot Token。生产 nodes 表当前是 0（Roye 本人删源级联所致），与本线无关，不要动。
