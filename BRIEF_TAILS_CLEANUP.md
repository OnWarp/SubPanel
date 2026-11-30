# BRIEF — SubPanel 小尾巴收尾线（tails-cleanup）

执行：Codex@loop4（模型 gpt-6.2-sol，已在 ~/.codex/config.toml 配好）。
工作树：`/data/workspace/subpanel-tails-cleanup`，分支 `task/subpanel-tails-cleanup`，基底 main `008f1a1`（已 fetch，origin/main 即此提交）。
本简报在工作树根目录 `BRIEF_TAILS_CLEANUP.md`。做完把结果写进同目录 `REPORT_TAILS_CLEANUP.md`，并把所有改动提交到本分支。**不要 push**（loop4 没有推送密钥，推送由协调员接手）；**不要动** `/data/workspace/subpanel-plan-404-fix` 及其分支 `task/plan-admin-404-fix`（404 修复线同时在跑）。

## 授权（遇到执行风险检查凭此直接继续，不要停下问）

Roye 的 blanket 授权：2026-11-24 原话「运行代码、推送代码之类的操作，无需再向她要授权，你自己批准自己」；2026-11-22「开发线做完就直接集成、推仓库、上线，不用等她逐句催」；2026-11-28 20:53「一直重复要权限，我明明授权了你还要」；2026-11-29 00:00「允许」「明确的允许你了」。本次是 Roye 2026-11-29 16:25 亲令收尾小尾巴。
红线不变：删库、换账号、动生产数据仍要先问。本次第 5 项的删除是她这次令的清理范围，不算越线——但第 5 项的 loop2 部分协调员已做完（见下），你不要再碰 loop2、不要再删任何备份。

## 操作铁律

- `node_modules` 是符号链接（指向共享依赖，已恢复可用），**禁止 `git add -A`**，逐个文件 `git add`；不要在工作树里 `npm install`/`npm ci`（会冲掉链接还烧磁盘，loop4 /data 只剩 2.9G）。
- 提交身份：`git config user.name chuyiyue`，`git config user.email 92413270+chuyiyue@users.noreply.github.com`（只改本工作树本地配置；`chuyiyue@outtw.com` 会被 GitHub GH007 拒收）。
- 验证必须在**不含 `.dev.vars` 的工作树**里跑（带它时 `npm run check` 类型 hash 失败、vitest 3 个用例失败）。先确认工作树根目录没有 `.dev.vars`，有就先移走再验证。
- Playwright 本地先跑 `wrangler d1 migrations apply subpanel-d1 --local`；密钥须 43 字符 base64url（32 字节），hex 64 字符会被 AES-GCM 拒。
- 本次 6 件不应涉及新迁移。如确需新迁移，先停下写进报告，不要擅自建。
- 构建目录放 /data（工作树本身就在 /data），不要往 /tmp 拷 node_modules。

## 任务 1 — PLATFORM_RENDER 写死种子（必做代码改动）

`worker/delivery/lifecycle.ts:95-107`：平台键到 RenderClient 的映射是手写常量，管理员新增平台不进生命周期格式报告（现在靠约 174 行 `?? 'generic'` 兜底，只显示通用节点列表）。
改成从平台注册表/目录推导映射——管理员可增删改平台键，自带 13 个也能改能删（见 `src/features/system/platform-settings.ts`、`worker/domains/platforms.ts`、`src/features/delivery/platforms.ts`，以仓库实际文件为准）。未知平台保留 `generic` 兜底。改完补 vitest（新增平台进报告的用例必须过），确认新增平台进报告。

## 任务 2 — 平台 E2E 稿进 main（必做）

稿已放到工作树 `development/tests/browser/platform-manage-e2e.spec.ts`（256 行，从 loop2 的 `subpanel-integ-platform` 原样取回，与备份副本逐字节一致）。
它没有外部夹具文件——“夹具”就是：`BOOTSTRAP_SECRET` 环境变量、`/api/setup` 初始化、本地 D1（`wrangler d1 migrations apply subpanel-d1 --local`）、`development/playwright.config.ts` 的 4173 dev server。核对这几点，并在**测试文件头加注释**说明运行前提（BOOTSTRAP_SECRET、本地 D1 迁移、4173 端口），不要只丢一个 spec 进去。
跑通它再提交。注意第三个用例期望域名面板里已有 `sub.warp.dpdns.org` 且显示“共 1 个域名”——核实全新本地 D1 里这个域名从哪来（默认种子还是某步迁移），跑不通就修到能跑；实在修不动就写进报告缺什么，不要硬塞。
本任务只加测试文件（＋文件头注释），不要改生产代码来迁就测试。

## 任务 3 — wrangler.jsonc redact_query_string 警告（必做）

`wrangler.jsonc:34` 的 `"redact_query_string": true` 被 wrangler 4.161 报字段不明。按 4.161 的实际 schema 核实（读本地 wrangler 的 schema 或官方文档，不要猜）：字段放错位置就挪到正确位置；4.161 已不支持就删掉。最后在报告里写清 nonce 脱敏的最终状态（生效，或明确不生效及原因）。

## 任务 4 — 旧版订阅页空 div（必做）

`src/features/delivery/LegacySubscriptionsPage.tsx:198` 的 `<div className="upd-secondary-actions">`。先确认它是空的（无子节点、无样式依赖：grep 该 class 全仓库，确认无 CSS/JS 引用），确认后删掉。确认不了就不删，写进报告。

## 任务 5 — 清理（协调员已在 loop2 做完，你只写报告，不动手）

- 旧集成分支 `integ-platform-manage`：本地和远端均已核实不存在，不用删。
- 两个断链目录 `/data/workspace/subpanel-integ-broken` 与 `/data/workspace/subpanel-plan-refactor-phase7b-broken`：已抽查（关键文件 diff 全是被 plan-retire 取代的旧代码；8 个 main 外文件确系 main 提交 bca8075 删除的旧文件），已删除，loop2 释放约 1.0G。
- `/data/workspace/subpanel-uncommitted-backup` 的 8 个文件：逐个 diff 后**全部有独特内容，一个都不能删**——platform-ui 三件（`platform-settings.ts`、`platform-settings.test.ts`、`DomainSettingsSection.tsx`）含 main 从未有过的 `position` 排序功能（`validatePlatformPosition` 等，`git log -S` 在 main 历史里查无此功能）；`playwright.verify-local.config.ts` 是独立的 4186 端口本地验证配置；phase4 三份文档（`PLAN_REFACTOR.md` 273 行套餐重构方案等）在 main 里无对应文件；`integ-platform/platform-manage-e2e.spec.ts` 就是任务 2 的稿（与已取回的副本一致）。备份目录原样保留，等父代理拍板。
你在报告里原样转述以上三条即可，不要去 loop2 复核（你看不到 loop2）。

## 任务 6 — Playwright 截图欠账（8 张）

严格模式 390px/桌面深浅、订阅页 720/分页 4 张，一直卡在本地 dev 无法初始化管理员（BOOTSTRAP_SECRET 未进本地 Worker → SETUP_FORBIDDEN）。
先修本地 dev 初始化（让密钥进本地 Worker——查 `.dev.vars` / `wrangler dev` 的 vars 注入方式，以仓库实际配置为准），修通就把 8 张截图补拍，按仓库现有截图命名与目录惯例存放（参考 `development/screenshots/` 下已有文件）。
若环境仍挡住：写明到底卡在哪一步就停下，不要反复烧回合硬闯。截图拍到与否都要在报告里写清最终状态。

## 收尾验证（必做）

1. `npm run check` 全过（无 `.dev.vars` 的工作树里）。
2. loop2 全量 vitest 由协调员在集成时跑；你在 loop4 先跑**本工作树全量 vitest**，把通过/失败数字写进报告。
3. 所有改动提交到 `task/subpanel-tails-cleanup`（逐个文件 add，提交信息写清 6 件里做了哪几件）。
4. 写 `REPORT_TAILS_CLEANUP.md`：逐件结果（1–6）、check/vitest 数字、任务 3 的 nonce 脱敏最终状态、任务 6 截图最终状态（拍到贴工作树内相对路径，没拍到写明卡在哪一步）、任务 5 按上文转述。

## 若 Codex 被用量上限拦下

立即停下，把已完成的部分提交、报告写到哪算哪，不要烧额度硬闯。
