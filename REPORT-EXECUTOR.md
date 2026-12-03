# SubPanel 测试债四期执行报告

基底 `fde1d20`（换肤 Phase 7 合入点）。测试提交 `d19d83345026a70a706b76690e0ad1ad431a87c9`。分支 `task/test-debt-phase4`。本报告是其后的单独提交，因为报告正文要引用测试提交的哈希。Phase 7 归档 `/data/tmp-phase7/e2e.log` 为 46 个 Playwright 文件中 34 通过、12 失败。本期只改测试，不改产品行为。

## 交接

Codex 改完 12 个规格文件后额度耗尽，改动未提交。全量 `/data/tmp-phase4/e2e-full.log` 在 `template-p3.spec.ts` 的本地 D1 迁移中断，已完成 33 个文件、0 失败。简报记录 loop1 免费档曾在 17:08 UTC 冷却后唤醒，全量因此没有一次跑完。Grok 接手后核对 diff、还原截图 churn、重跑三个疑点文件、补完剩余 13 个文件，再跑静态检查。

核对结果：接手时 `git diff` 里除截图外只有这 12 个规格文件（167 行插入、90 行删除）。无 `src/`、`worker/`、`development/*.css` 改动。约 240 个已跟踪截图改动已 `git restore`，24 个未跟踪截图已移到 `/data/tmp-phase4/generated-screenshots`，`test-results/` 已移出工作树。`BRIEF-CODEX.md` 与 `BRIEF-GROK.md` 已删除，未提交。

## 产品代码与部署

无产品代码改动，不跑生产部署。

## 十二个文件

改前证据取 Phase 7 归档和基底单跑 `/data/tmp-phase4/base-fast-*.log`（规格文件保存时间在这些日志之后）。改后证据取 `fixed-*.log`、全量已完成段，以及本轮 `rerun-grok-*.log` / `grok-rest-*.log`。

| 文件 | 改前 | 修法 | 改后 |
| --- | --- | --- | --- |
| `modal-p3.spec.ts` | 归档 16 失败。基底单跑在「添加 APP」超时。 | 按钮与对话框改为「添加客户端」/「保存客户端」。面板色、文字色、焦点色、遮罩改成当前主题 token。宽度 720 改为 840。窄于 768px 时按底部 sheet 对齐，圆角为 `10px 10px 0px 0px`，否则 `10px`。下载链接按文本框计数。主题偏好写成 `system`。 | Codex `rerun-modal-p3.log` 16 passed。全量 16 passed (51.7s)。本轮 `rerun-grok-modal-p3.log` 16 passed (50.0s)，exit 0。 |
| `plan-user.spec.ts` | 归档在精确按钮「兑换」超时，其后 2 个未跑。基底单跑同样失败。 | 成功路径先「预览兑换」再「确认兑换」。无效码在预览时断言「兑换码无效」。手机深色用例改为在「我的套餐」区域看到套餐名。 | Codex `rerun-plan-user.log` 6 passed。全量 6 passed (34.7s)。本轮 `rerun-grok-plan-user.log` 6 passed (34.3s)，exit 0。 |
| `auth.spec.ts` | 归档测 2 等不到「用户名」，其后 5 个未跑。基底单跑同样停在初始化界面。测 6 另见环境债。 | `beforeAll` 在全新 D1 上用本地 setup API 创建管理员，再走原来的浏览器登录。console / pageerror 断言保留。 | `fixed-auth.log` 7 passed (32.5s)，无 403。全量 7 passed (31.6s)。 |
| `user-subscriptions.spec.ts` | 归档与基底单跑都在 `login()` 等不到用户名框，快照停在初始化界面。 | 测试开始前用 setup API 初始化管理员。截图前把主题偏好设为 `system`。 | `fixed-user-subscriptions.log` 1 passed (39.3s)。本轮 `grok-rest-user-subscriptions.log` 1 passed (34.2s)，exit 0。 |
| `admin-frontend.spec.ts` | 归档筛选后 URL 停在 `?category=account`，期望含 `userId=usr_1`（1 failed，14 did not run，5 passed）。基底单跑 `base-fast-admin-frontend.log` 已是 20 passed (3.2m)，这次没有复现。 | 点「账号操作」后等该页签 `aria-current`，等「管理员登录」行出现，填完用户 ID 并确认值，再点筛选。 | `fixed-admin-frontend.log` 20 passed (4.5m)。全量 20 passed (2.1m)。 |
| `button-hover-mask.spec.ts` | 归档与基底单跑都找不到主导航里的「节点管理」。 | 该用例改为普通用户快捷导航，点击「节点」，URL 为 `/nodes`，并保留触屏高亮与粘滞 hover 校验。 | `fixed-button-hover-mask.log` 3 passed (1.1m)。全量 3 passed (1.1m)。 |
| `mine-edit-display-name.spec.ts` | 归档与基底单跑：390px 面板圆角实际是 `10px 10px 0px 0px`，期望 `10px`。 | 390px 断言上圆角，1440px 仍断言四角 `10px`。 | `fixed-mine-edit-display-name.log` 2 passed (8.6s)。全量 2 passed (10.0s)。 |
| `modal-p0.spec.ts` | 归档工单面板圆角不符，另有 390px 来源对话框滚轮停在 0。基底单跑圆角失败。`base-repeat-modal-p0.log` 把来源滚动重复 3 次，3 次都是 `scrollTop` 仍为 0。 | 按视口断言圆角。先等内容溢出，再在 5 秒内重试滚轮，直到 `scrollTop` 离开 0。 | `fixed-modal-p0.log` 7 passed (25.6s)。`fixed-repeat-modal-p0.log` 3 passed (45.9s)。全量 7 passed (24.3s)。 |
| `modal-p1.spec.ts` | 归档 7 失败：重置文案不可见、兑换请求体不等、390px 垂直位置与关闭按钮高度不符。基底单跑先在来源预览超时。 | 重置文案改为「该账号的聚合订阅旧链接立即失效。」。创建兑换码请求补上 `purpose: 'create'`。窄屏改查底边对齐，关闭按钮限定在标题栏。明文关闭后用 `toBeHidden`。三个宽度的超时设为 60 秒。 | `fixed-modal-p1.log` 9 passed (1.7m)。全量 9 passed (57.6s)。 |
| `modal-p2.spec.ts` | 归档 15 失败：分组 `data-size` 期望 `m` 实际 `l`，客户端按钮仍叫 APP，统一订阅导入不可见，旧模板路由已跳到套餐。 | 分组草稿按 L 档断言。客户端文案改为「添加客户端」。统一订阅补上 presentation fixture，下载入口改到「常用功能」里的「下载」，该用例超时 60 秒。权益模板用例改为当前套餐编辑器：节点组、7 天时长、`/delivery/templates` 跳到 `/plans`。 | 中间日志 `fixed-modal-p2.log` 仍是 3 failed / 33 passed，见下节。全量 36 passed (2.9m)。本轮 `rerun-grok-modal-p2.log` 36 passed (3.1m)，exit 0。 |
| `platform-manage-e2e.spec.ts` | 归档在 `/subscriptions` 等精确按钮「复制」超时，其后 2 个未跑。基底单跑同样失败。 | 点击「复制聚合链接」，剪贴板与聚合订阅的后续断言不变。 | `fixed-platform-manage-e2e.log` 3 passed (25.8s)。全量 3 passed (25.4s)。 |
| `system-settings-alignment.spec.ts` | 归档 390 与 1440 都把卡片 24px 内边距加 1px 边框量成 25px 偏移。基底单跑同样失败。未改 `pages-system.css`。 | 卡片自身对齐页面内容边，字段对齐所在卡片的内容边（边框 + 内边距之后）。1px 容差、字级和文字缩进校验保留。 | `fixed-system-settings-alignment.log` 2 passed (53.5s)。全量 2 passed (42.5s)。 |

## 三个疑点

这三份 `fixed-*.log` 是修法落地前的中间跑，不是最终断言的抖动。定性依据是失败信息对不上当前文件，以及全量和本轮单跑都全绿。

1. `fixed-modal-p2.log`：3 failed / 33 passed (10.2m)。失败用例是统一订阅的导入与分享，错误写明 `Test timeout of 30000ms`。当前文件该用例是 `test.setTimeout(60_000)`，规格文件在那次运行期间才保存。全量同一文件 36 passed (2.9m)。本轮单独重跑 36 passed (3.1m)，exit 0。定性：旧日志，当前修法已通过。
2. `fixed-modal-p3.log`：2 failed / 14 passed (2.2m)。失败是旋转用例里 `getByLabel('下载链接')` 的 `toHaveCount`。当前文件已改为 `getByRole('textbox', { name: '下载链接' })`。其后 Codex `rerun-modal-p3.log` 16 passed，全量 16 passed，本轮 16 passed (50.0s)，exit 0。定性：旧日志，当前修法已通过。
3. `fixed-plan-user.log`：1 failed / 5 passed (41.4s)。失败用例仍在找标题「套餐订阅」。当前文件改为区域「我的套餐」。规格文件修改时间晚于该日志。其后 `rerun-plan-user.log` 6 passed，全量 6 passed，本轮 6 passed (34.3s)，exit 0。定性：旧日志，当前修法已通过。

`modal-p0` 的 390px 来源滚动是已知抖动。修法前重复 3 次全失败，修法后重复 3 次全通过，全量里该文件 7 passed。没有把一次通过当成修复。

## Playwright 全量对照

Phase 7 基底：34/46 通过，12/46 失败（`/data/tmp-phase7/e2e.log` 末行 `[test-e2e] 34 passed, 12 failed, 46 files total`）。

本线没有为追一次完整全量而重跑前 33 个文件。对照由两段拼成，两段都是每个文件独立 D1 和 Vite（`development/test-e2e.mjs`）：

- 前段 `/data/tmp-phase4/e2e-full.log`：按文件名顺序从 `admin-frontend.spec.ts` 到 `system-settings-alignment.spec.ts`，33 个文件都有 `N passed` 且没有 failed。`template-p3.spec.ts` 在日志第 167600 行启动后，死在本地 D1 迁移，没有用例结果。日志里没有 `[test-e2e] PASS/FAIL` 汇总行，因为进程在汇总前退出。33 个结果是逐段数过的，不是沿用 Codex 的口头数字。
- 后段 `/data/tmp-phase4/grok-full-rest.log`，每文件另有 `grok-rest-<name>.log`，状态在 `grok-rest-status.log`。从 `template-p3.spec.ts` 到 `user-subscriptions.spec.ts` 共 13 个文件，全部 exit 0。

33 + 13 = 46，失败 0。对照结果是 34/46 → 46/46。

前段通过数：admin-frontend 20，admin-groups 1，admin-mobile-drawer 2，auth 7，button-hover-mask 3，design-system-pr3 8，design-system-pr4 14，home-top-notices-split-stats 7，loading-timing 2，me-polish 4，mine-edit-display-name 2，mobile-nav 18，modal-p0 7，modal-p1 9，modal-p2 36，modal-p3 16，notifications 1，phase4-business 1，plan-admin 5，plan-page-polish 3，plan-user 6，platform-manage-e2e 3，review-pr1 3，review-pr3 1，review-pr4 1，settings-controls 4，skin-phase2-shots 14，skin-phase3-shots 10，skin-phase4-shots 6，skin-phase5-shots 82，skin-phase6-shots 8，system-domains 15，system-settings-alignment 2。

后段通过数：template-p3 2 (7.3s)，topbar-fill 1 (16.4s)，ui-ux-hinttip-repro 2 (7.8s)，ui-ux-repo-optimization 19 (2.2m)，user-four-pages-stage1 1 (24.6s)，user-four-pages-stage2 1 (12.4s)，user-four-pages-stage3 4 (15.5s)，user-four-pages-stage4 6 (46.5s)，user-mobile-directory 10 (41.1s)，user-navigation-settings 3 (27.6s)，user-perm-phase1 5 (1.1m)，user-perm-phase2 1 (14.8s)，user-subscriptions 1 (34.2s)。

## 环境债：auth 字体 403

这是环境问题，不是断言写错，也不是登录流回归。

全新 D1 上 `/login` 会进初始化界面，所以测 2 等不到「用户名」。`auth.spec.ts` 和 `user-subscriptions.spec.ts` 先调用现有的 `POST /api/setup` 创建管理员。登录页面和 Vite 配置都没有改。

管理员补齐之后，字体 403 仍在。`/data/tmp-phase4/symlink-auth-console.log` 用原来的 `node_modules` 符号链接单跑 console 用例，失败 1 条。Vite 拒绝工作树外的字体：

- `/data/workspace/subpanel-user-perm-phase2/node_modules/@fontsource-variable/geist/files/geist-latin-wght-normal.woff2`
- `/data/workspace/subpanel-user-perm-phase2/node_modules/@fontsource-variable/inter/files/inter-latin-wght-normal.woff2`

两条都是 403，断言 `expect(errors).toEqual([])` 失败。当时测试里已经有 `document.fonts.ready`，它没有清掉这两条 console error。preview 构建的字体是同源 `/assets/*.woff2`，没有这条路径。

浏览器验证改用同一份依赖的实目录副本，约 907 MiB，现放在 `/data/tmp-phase4/node_modules-local`。`fixed-auth.log` 在该副本上 7 passed，日志里没有 403，也没有 Vite allow list 警告。没有改 Vite `server.fs.allow`，没有把 403 从断言里排除。

静态检查前已把工作树 `node_modules` 恢复为指向集成仓的符号链接。因此这条 console 用例在符号链接工作树上仍会因环境 403 失败；CI 或 preview 的同源字体不受影响。

## 静态检查

都在删除 `.dev.vars` 且已恢复符号链接的工作树上跑。跑完后 `.dev.vars` 仍不存在。

- `npm run check`（`wrangler types --check && tsc -b && oxlint`）退出码 0。oxlint：Found 75 warnings and 0 errors。日志 `/data/tmp-phase4/check.log`。警告在既有产品代码和测试辅助文件里，本线没有改它们。
- `npm run check:patterns` 默认对比当前 `origin/main`（`9bb8069`）。本分支比它落后 2 个提交（`e455078`、`9bb8069`，管理端列表操作进标题行）。默认命令退出码 1，5 项违规都在本线没改的文件：`AdminKbPage.tsx` 320 与 326 行，`AdminNoticesPage.tsx` 11 行，`NoticesSection.tsx` 168 与 169 行。这是 `git diff origin/main` 把落后提交里的旧行当成新增。相对本线基底的同一脚本通过：`--base fde1d20` 退出码 0，`--base HEAD` 退出码 0，输出均为「通过，未发现不符合模板的改动」。日志分别为 `check-patterns.log`、`check-patterns-base-fde.log`、`check-patterns-base-head.log`。没有把分支快进到 `origin/main`，避免全量对照的代码树和已测树不一致。合 main 由协调员做。
- `npm test`（`vitest run --config development/vitest.config.ts`）退出码 0。Test Files 92 passed (92)，Tests 732 passed、1 skipped (733)，耗时 546.27s。日志 `/data/tmp-phase4/vitest.log`。

`--color-text-faint` 暗色对比度未改。

## 提交范围

测试提交只含上述 12 个规格文件。本报告单独提交。截图、`.dev.vars`、`test-results/` 和 `/data/tmp-phase4` 日志都不在分支里。

PHASE4-DONE d19d83345026a70a706b76690e0ad1ad431a87c9
