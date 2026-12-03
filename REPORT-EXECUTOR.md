# Phase 7 执行报告（回归与收口）

## 分支与提交

- 分支：`task/skin-phase7`
- 基底：`main` `f7cc496b090ea11d63c7bd0c411ca70020b8d403`（`origin/main` 已核实）
- 身份：`chuyiyue` / `92413270+chuyiyue@users.noreply.github.com`
- 远程：`origin/task/skin-phase7`
- 主提交：`5b8d782a3d3142177217eb07449c866f86b5cf4f`（守护用例、截图、字体内联修复、本报告正文）
- 哈希补记：本文件末尾「提交哈希」一节的后续提交只写入该哈希，不再改产品代码

本线未改路由、权限、文案语义、导航目的地、悬浮/内嵌双模式，未改 `README.md`，未改 import 顺序。未删库、未换账号、未动生产数据。`.dev.vars` 未提交。`node_modules` 仍是指向 `/data/workspace/subpanel-user-perm-phase2/node_modules` 的符号链接，该 checkout 未改。

## 本线改动

| 路径 | 作用 |
| --- | --- |
| `development/tests/ui/design-tokens.test.ts` | 新增样式守护 |
| `development/vitest.config.ts` | 把守护用例加入 `npm test` 的 ui allowlist |
| `development/design-system-pr1/baseline.spec.ts` | 暗色基准在跳转前写入 `subpanel.theme` 与 `subpanel:layout:guest:theme`。Phase 6 默认偏好是 light，只靠 `emulateMedia` 时 `data-theme` 仍是 light |
| `development/design-system-pr1/baselines/*.png` | 12 张基准重刷 |
| `development/screenshots/stage4/*-after.png` | 16 张 stage4 重刷 |
| `vite.config.ts` | `.woff` / `.woff2` 不再走 Vite 4 kB 内联。见验收第 8 项 |
| `REPORT-EXECUTOR.md` | 本报告 |

守护扫描 `src/styles/*.css`（排除 `tokens.css`）结果为空，没有需要回改的样式残留。产品 CSS 未改。

## 守护用例

文件：`development/tests/ui/design-tokens.test.ts`。

口径（写在用例注释里，断言前执行）：

- 只读 `src/styles/*.css`，排除 `tokens.css`。
- 块注释 `/* ... */` 整段挖掉并保留换行，行号与源文件对齐。注释里的示例色值不计。不剥 `//`，避免误伤 `url()` 与 `content`。
- 十六进制：`#[0-9a-fA-F]{3,8}` 且后接词边界。
- `box-shadow`：去掉首尾空白后只允许 `none` 或 `none !important`。
- `font-weight`：只禁数值字面量 ≥ 600。`var(--weight-...)`、400、500 允许。`bold` / `bolder` 不是数值字面量，本用例不判，验收清单另查。

结果：全量 `npm test` 中 `✓ |ui| development/tests/ui/design-tokens.test.ts (2 tests)`。违规列表为空。

## 全量验证

工作树在跑 `npm run check` 与 `npm test` 时没有 `.dev.vars`。e2e 由 `development/test-e2e.mjs` 自己写入 5 项本地密钥；跑完已删除，删除后再跑 check / patterns / vitest。

| 命令 | 结果 |
| --- | --- |
| `npm run check` | 退出码 0。`wrangler types --check` 类型已是最新；`tsc -b` 通过；oxlint `Found 75 warnings and 0 errors`（既有 `react(set-state-in-effect)`，本线未改这些组件）。`vite.config.ts` 改完后又跑了一次，仍是 0 error / 75 warnings |
| `npm run check:patterns` | 退出码 0。`check-page-patterns: 通过，未发现不符合模板的改动` |
| `npm test` | 退出码 0。`Test Files 92 passed (92)`，`Tests 732 passed \| 1 skipped (733)`，耗时 508.85s。日志 `/data/tmp-phase7/vitest2.log` |
| `npm run test:e2e` | 进程打印 `E2E_EXIT:1`。46 个 spec 逐个跑完，失败继续，产物在 `test-results/<spec>/`（gitignore）。**34 passed，12 failed**。日志 `/data/tmp-phase7/e2e.log` |

e2e 环境：从仓库根起的 Vite，`SUBPANEL_EXTERNAL_SERVER=1`，端口 4173 由 `test-e2e.mjs` 占用并在每个 spec 前清空 `.wrangler/state`、重放迁移、插入 7 个 D1 ready 标志。第一次全量跑到一半时 `/tmp` tmpfs 写满（`No space left on device`），清掉与本线无关的临时目录后，以 `TMPDIR=/data/tmp-phase7` 重跑并得到上面的 File summary。没有杀其它线的进程。

Playwright 通过的 34 个文件：`admin-groups`、`admin-mobile-drawer`、`design-system-pr3`、`design-system-pr4`、`home-top-notices-split-stats`、`loading-timing`、`me-polish`、`mobile-nav`、`notifications`、`phase4-business`、`plan-admin`、`plan-page-polish`、`review-pr1`、`review-pr3`、`review-pr4`、`settings-controls`、`skin-phase2-shots`、`skin-phase3-shots`、`skin-phase4-shots`、`skin-phase5-shots`、`skin-phase6-shots`、`system-domains`、`template-p3`、`topbar-fill`、`ui-ux-hinttip-repro`、`ui-ux-repo-optimization`、`user-four-pages-stage1`、`user-four-pages-stage2`、`user-four-pages-stage3`、`user-four-pages-stage4`、`user-mobile-directory`、`user-navigation-settings`、`user-perm-phase1`、`user-perm-phase2`。

失败的 12 个文件见 triage。定性都是基底或环境债，本线没有为了放绿去改产品代码或改这些 spec。

## §13 验收清单

| # | 条款 | 结果 | 证据 |
| --- | --- | --- | --- |
| 1 | 亮色 canvas `#F7F7F4`、surface `#FFFFFF`、text `#26251E`、primary `#F54E00`，头部注释已更新 | 通过 | `src/styles/tokens.css` 第 2–3 行注释写明暖石与 `#F54E00`；第 9、11、18、25 行即这四个值 |
| 2 | `box-shadow` / `backdrop-filter` 除 none 外无命中 | 通过 | `rg -n "box-shadow\|backdrop-filter" src` 再排除 none：无输出。焦点环是 `outline`（`src/styles/app.css` 第 10 行等） |
| 3 | 旧蓝紫与旧灰底色值为 0 | 通过 | `rg -n "#5e6ad2\|#0071e3\|#7170ff\|#f5f5f7\|#fafafa" src` 无输出 |
| 4 | 无 `font-weight` ≥ 510 的字面量，无 `bold`；标题用 `--weight-heading` | 通过 | `rg -n "font-weight: *(5[1-9]\d\|[6-9]\d\d\|bold)" src` 无输出。`h1–h6` 为 `var(--weight-heading)`（`app.css` 第 8 行）。`src` 下 CSS 的 `font-weight` 全部是 `var(--weight-*)` |
| 5 | `border-radius: 6/8/12/14/16/20px` 只应落在 `--radius-sm`(6) 语境；pill 只用于头像/开关/进度/点 | 通过 | 该正则唯一命中是 `src/styles/pages-nav.css:43` `.dock-item { border-radius: 8px }`。DESIGN §7.8 规定底栏项圆角由 `--radius-sm` 改为 8px，这是设计值。`--radius-sm: 6px`、`--radius-md: 10px` 在 `tokens.css` 第 94–95 行。`--radius-pill` 用于头像（`user-shell.css:16`、`app.css:523`）、开关（`components.css:716`）、进度条（`components.css:787`）。另：`.sp-hint-tip-button` 有基底既有的 `border-radius: 999px`（`components.css:85`，22px 圆形提示按钮），不匹配本条正则，本线未改 |
| 6 | `--radius-md` / `--radius-sm` 已定义 | 通过 | `tokens.css` 第 94–95 行：6px / 10px |
| 7 | 代码、ID、URL、订阅链接用 `var(--font-mono)`，无 `font-family: monospace` | 通过 | `rg -n "font-family: *monospace" src` 无输出。`tokens.css:62` 的 `--font-mono` 栈末尾保留通用族名 `monospace`。代码/链接样式使用 `var(--font-mono)`（`app.css`、`pages-delivery.css`、`pages-shares.css`、`user-shell.css` 等） |
| 8 | 字体经 npm 自托管，`vite preview` 下无 CSP 违规 | 通过 | `@fontsource-variable/geist`、`inter`、`jetbrains-mono` 在 `package.json`；`src/main.tsx` 前三行 import `wght.css`。`npx vite build` 后 CSS 里 18 个 `url()` 都是 `/assets/*.woff2`，无外链、无 `data:`。修正前 JetBrains Mono cyrillic-ext（2028 字节）被 Vite 默认 4 kB 阈值内联成 `data:font/woff2`，Chromium 在 preview 上报 CSP 拦截。`vite.config.ts` 对 `.woff`/`.woff2` 关闭内联后重建：`data:font` 消失。`vite preview` `http://127.0.0.1:4178/` 返回 200，响应带 CSP；控制台 CSP 违规 0 条；`Geist Variable`、`Inter Variable`、`JetBrains Mono Variable` 的 latin woff2 均为 200，`document.fonts.check` 均为 true。文档 CSP 由 Worker preview 发出（`script-src` 含 `'unsafe-inline'`，并多两条 `connect-src`）；字体文件响应使用 `public/_headers` 的 `default-src 'self'` |
| 9 | 每页至多一个实心橙按钮；橙色文字用 `--color-accent-text` | 通过 | 抽查本线重刷的 28 张图：用户管理只有「邀请用户」实心橙；套餐详情只有「查看此套餐订阅」；首页只有「打开订阅」；订阅页「复制聚合链接」在浅井里、不是实心主按钮，「复制单独链接」是橙色文字；个人中心与节点页没有第二个实心橙。未对全部路由做自动计数 |
| 10 | 底栏悬浮/内嵌 × 390/1440 × 亮/暗：无阴影、无模糊、激活态非整块填充 | 通过 | `.nav-dock .dock-item.active` 是 `--color-surface-subtle` 加顶部 2px `--color-primary`（`pages-nav.css` 第 58–73 行），无 `box-shadow` / `backdrop-filter`。截图里底栏与预览都是浅底色加橙色短条。`user-perm-phase1`、`mobile-nav`、`user-mobile-directory`、`admin-mobile-drawer`、`topbar-fill` 在全量 e2e 中通过。双模式逻辑未改 |
| 11 | 五彩只在 Timeline / 过程圆点 | 通过 | `rg "tl-(thinking\|read\|grep\|edit\|done)" src` 只命中 `tokens.css` 第 49–53 行的变量定义，以及 `timeline.css` 第 36–40 行按 `data-kind` 的映射。`src/ui` 无 `tl-` 字符串。无按钮、徽章用法 |
| 12 | 控件边框对比度 ≥ 3:1；焦点环为 outline | 通过 | `node development/scripts/skin-phase6-contrast.mjs` 退出码 0。暗色 `--color-border-control` `#7D7C77` / surface `#22211C` = 3.9:1（门槛 ≥ 3）。焦点环为 `outline: 2px solid var(--color-focus)` |
| 13 | 全部既有 Playwright / Vitest 通过，且基准截图已重刷并列明变更 | 失败 | Vitest 92 文件 / 732 通过 / 1 跳过。基准 12 张与 stage4 16 张已重刷，有意变更见下节。重刷后 baseline compare 模式 12/12 通过。Playwright 34 通过 / 12 失败，失败项是基底债，见 triage，本线未扩大范围去修 |
| 14 | 暖暗可用，且无 `#000` 背景 | 通过 | 暗色 canvas `#1A1915`、surface `#22211C`、text `#EDECE6`（`tokens.css` 第 130–142 行）。`rg "#000000\|#000\\b" src` 无输出。暗色基准与 stage4 暗色图已按显式 dark 偏好重刷，画面是暖炭 |

对比度脚本对其它必测对的结论（退出码 0，text-faint 只报告不失败）：text/canvas 14.9:1，muted/surface 6.6:1，accent-text/surface 5.6:1，白/primary 3.5:1。`--color-text-faint` `#7D7C77` / `#1A1915` = 4.2:1，低于 4.5，按任务要求未改值。

## Triage

口径：换肤回归才修。下表全部定为基底债或环境债，本线没有改对应产品代码、文案或 spec。对照基底是 `f7cc496`。本线 diff 只有守护用例、vitest allowlist、暗色基准的 localStorage 种子、字体不内联、截图和本报告。

| 项 | 本次观察 | 定性 | 处置 |
| --- | --- | --- | --- |
| (a) `modal-p3.spec.ts` | 16 failed，0 passed。全部在 `openAppEditor` 超时，等不到按钮「添加 APP」（`modal-p3.spec.ts:29`）。对话框没打开，所以第 82–90 行的旧调色板断言（亮底 `rgb(255,255,255)` / 暗底 `rgb(25,26,27)`、文字 `rgb(29,29,31)` / `rgb(247,248,248)`、圆角 16px/12px、遮罩 `rgba(12,12,14,0.4)`、outline `rgb(0,113,227)` / `rgb(113,112,255)`）这次没有跑到。这些断言仍在文件里，对的是换肤前的值 | 基底债 | 不改按钮文案，不改 spec |
| (b) `plan-user.spec.ts` | 1 failed，2 did not run，3 passed。失败在 `:154`，对话框「兑换套餐」里等精确按钮名「兑换」超时 30s。第二个兑换用例（`:191` 无效码）因同文件中断未跑。自 P5 起按钮是「预览兑换」/「确认兑换」 | 基底债 | 不改兑换文案，不改 spec |
| (c) `auth.spec.ts` 测 2 与测 6 | 1 passed，1 failed，5 did not run。测 1（主题）通过。测 2（`:34`）`goto /login` 后 30s 等不到 `getByLabel('用户名')`。测 3–7 未跑，其中测 6（`:157` 已登录壳无浏览器错误，会把字体 403 当成 console error）没有执行到断言。全量日志里 Vite allow list 警告 1175 条：请求 `/data/workspace/subpanel-user-perm-phase2/node_modules/@fontsource-variable/...woff2` 在服务允许列表之外，原因是本工作树 `node_modules` 符号链接。preview 构建产物是同源 `/assets/*.woff2`，无此 403 | 环境债（符号链接 + dev allow list）叠加测 2 的登录框基底债 | 不改 Vite allow list，不改登录流 |
| (d) `user-subscriptions.spec.ts` 测 1 | 该文件只有 1 个测试，失败。`login()`（`:11`）在全新 D1 上 `goto /login` 后 60s 等不到用户名框 | 基底债 | 不改登录流，不改 spec |
| (e) `--color-text-faint` 暗色对比度 | `#7D7C77` / `#1A1915` = 4.2:1。脚本标记 report-only，退出码仍为 0 | 已知设计缺口，改值需用户另定 | 未改 token |
| `admin-frontend.spec.ts` | 1 failed，14 did not run，5 passed。`:178` 筛选后 URL 停在 `/activity-events?category=account`，期望 `/userId=usr_1/` | 基底债（URL/筛选断言） | 不改 |
| `button-hover-mask.spec.ts` | 1 failed，2 passed。`:154` 主导航里精确链接「节点管理」找不到 | 基底债（可访问名称） | 不改导航文案 |
| `mine-edit-display-name.spec.ts` | 1 failed，1 passed。`:90` 面板圆角期望 `10px`，实际 `10px 10px 0px 0px`（390 底部 sheet 只圆上角，DESIGN §7 移动端 sheet） | 基底债（断言仍要四角相同） | 不改 sheet 圆角 |
| `modal-p0.spec.ts` | 2 failed，5 passed。工单对话框 `.sp-dialog-panel` 圆角同样是 `10px 10px 0px 0px`，期望 `10px` | 基底债 | 不改 |
| `modal-p1.spec.ts` | 7 failed，2 passed。例如「重置链接」对话框内文案「重置后旧链接立即失效」不可见，1440/1024/390 重复 | 基底债（文案或对话框结构） | 不改文案 |
| `modal-p2.spec.ts` | 15 failed，21 passed。例如「添加分组」`data-size` 期望 `m`、实际 `l`；统一订阅亮/暗不可见；权益模板 URL 不符 | 基底债 | 不改对话框尺寸档 |
| `platform-manage-e2e.spec.ts` | 1 failed，2 did not run。`:97` 在 `/subscriptions` 等精确按钮名「复制」超时。页面按钮是「复制聚合链接」等更长文案 | 基底债 | 不改文案 |
| `system-settings-alignment.spec.ts` | 2 failed（390 与 1440），0 passed。左边缘偏移期望 ≤ 1，实际 25（`:49`） | 基底债（更早的页边距；本线未改 `pages-system.css`） | 不改布局 |

## 有意变更（截图）

差异是相对 `HEAD`（`f7cc496`）的采样像素差：重叠区域内每 4 像素取一点。换肤改样式是预期，没有为了迁就旧图像素而保留旧样式。

基准 12 张停在设计系统 PR3、换肤之前：冷灰画布、蓝主按钮、蓝页签、激活导航是色块。现在是暖石 `#F7F7F4` / 暖炭 `#1A1915`、白卡片、1px 边、无阴影、橙色主按钮与页签下划线、激活导航是白卡片。用户行、文案、信息架构保持原样（用户管理仍是 admin / sample-member / paused-member）。

stage4 在更早阶段已经带上一部分暖色，所以差异更小，主要是后续壳层和页面卡片：分割线改成带边的统计卡、底栏改成圆角浅激活加橙色短条、订阅页改成带边卡片后整页变高。

| 文件 | 差异 | 变了什么 |
| --- | --- | --- |
| `baselines/users-390-light.png` | 56.4%，390×844 | 移动用户管理：暖石底、橙色页签下划线、唯一实心橙「邀请用户」，「批量任务」为线框。卡片中部仍是白 |
| `baselines/users-390-dark.png` | 99.3%，390×844 | 近黑冷底改为暖炭。页签与「邀请用户」为橙，状态胶囊为语义绿 |
| `baselines/users-1440-light.png` | 80.8%，1440×900 | 侧栏与画布从冷灰改为暖石；激活项是白卡片；页签下划线与「邀请用户」为橙。表格仍是白底，三名用户与「共 3 位用户」仍在 |
| `baselines/users-1440-dark.png` | 100%，1440×900 | 冷近黑/海军蓝改为暖炭画布与暖表面卡片 |
| `baselines/user-navigation-390-light.png` | 95.2%，390×844 | 系统设置「用户导航」：橙色页签下划线；底栏预览是浅激活加橙色短条；「保存」为线框 |
| `baselines/user-navigation-390-dark.png` | 100%，390×844 | 同上结构的暖暗 |
| `baselines/user-navigation-1440-light.png` | 98.3%，1440×900 | 桌面用户导航设置换成暖石壳与白卡片，激活导航不再是色块填充 |
| `baselines/user-navigation-1440-dark.png` | 100%，1440×900 | 桌面暖暗 |
| `baselines/plan-detail-390-light.png` | 78.1%，390×844 | 套餐详情移动：暖石底、白详情卡、一个实心橙主按钮 |
| `baselines/plan-detail-390-dark.png` | 99.8%，390×844 | 套餐详情移动暖暗，近黑改为 `#1A1915` 一带 |
| `baselines/plan-detail-1440-light.png` | 88.1%，1440×900 | 「标准月度套餐」详情：白卡、激活导航白卡片；「查看节点」「复制此套餐链接」「兑换套餐」为线框，唯一实心橙是「查看此套餐订阅」。日期与「此套餐版本未开放共享。」仍在 |
| `baselines/plan-detail-1440-dark.png` | 100%，1440×900 | 套餐详情桌面暖暗 |
| `stage4/home-1440-light-after.png` | 4.6%，1440×1000 | 首页「服务摘要」里的两个数字从一条分割改成两张带边统计卡。画布中部仍是暖石。唯一实心橙「打开订阅」 |
| `stage4/home-1440-dark-after.png` | 4.6%，1440×1000 | 同上，暖暗 |
| `stage4/home-390-light-after.png` | 7.5%，390×844 | 移动首页卡片边与底栏激活态 |
| `stage4/home-390-dark-after.png` | 7.5%，390×844 | 同上，暖暗 |
| `stage4/me-1440-light-after.png` | 6.2%，1440×1000 | 个人中心桌面卡片边与壳层 |
| `stage4/me-1440-dark-after.png` | 6.1%，1440×1000 | 同上，暖暗 |
| `stage4/me-390-light-after.png` | 23.3%，390×844 | 摘要卡与目录行带 1px 边；底栏圆角，激活是浅底加顶部橙色短条，不是整块填充 |
| `stage4/me-390-dark-after.png` | 24.9%，390×844 | 同上，暖暗 |
| `stage4/nodes-1440-light-after.png` | 14.2%，1440×1000 | 节点表是暖石上的白卡片，协议徽章，激活导航白卡片 |
| `stage4/nodes-1440-dark-after.png` | 14.2%，1440×1000 | 同上，暖暗 |
| `stage4/nodes-390-light-after.png` | 18.8%，390×844 | 移动节点列表卡片与底栏 |
| `stage4/nodes-390-dark-after.png` | 18.8%，390×844 | 同上，暖暗 |
| `stage4/subscriptions-1440-light-after.png` | 37.5%，1440×1000 | 订阅桌面改为带边卡片；聚合链接在浅井中 |
| `stage4/subscriptions-1440-dark-after.png` | 37.5%，1440×1000 | 同上，暖暗 |
| `stage4/subscriptions-390-light-after.png` | 78.4%，尺寸 390×844 → 390×944 | `fullPage` 变高，因为卡片内边距增加。聚合链接在浅井，「复制聚合链接」不是实心橙，「复制单独链接」是橙色文字。底栏圆角并压住下一张卡片标题，激活态是浅底加橙色短条 |
| `stage4/subscriptions-390-dark-after.png` | 78.2%，尺寸 390×844 → 390×944 | 同上，暖暗 |

这些差异都来自 Phase 1–6 已合入 `main` 的换肤，本次只是把活基准重新拍下来。

## 截图位置

纳入本提交的活基准：

- `development/design-system-pr1/baselines/` 12 张（`users`、`user-navigation`、`plan-detail` × 390/1440 × light/dark）
- `development/screenshots/stage4/` 16 张（`home`、`me`、`nodes`、`subscriptions` × 390/1440 × light/dark，文件名 `*-after.png`）

生成方式：

- 基准：`development/design-system-pr1/playwright.config.ts` 把 `updateSnapshots` 固定为 `none`。更新时设 `SUBPANEL_BASELINE_CANDIDATE=<文件名>`，按该文件名 grep，从 `test-results/design-system-pr1/` 拷回 `baselines/`。暗色在 `page.goto` 前用 `addInitScript` 写入主题偏好。拷回后 compare 模式 12/12 通过。
- stage4：`development/tests/browser/user-four-pages-stage4.spec.ts` 写到 `development/screenshots/stage4/`。单独跑 6 passed；全量 e2e 里该文件再次通过，磁盘上的图是这次 e2e 的结果。

全量 e2e 还会写 `development/screenshots/skin-phase2` 至 `skin-phase6`、各 `*-before` 以及其它 spec 的截图。那些是阶段档案或附带产物，跑完后已 `git checkout` 还原，不在本提交里。`skin-phase1` 没有对应重刷 spec，未覆盖。`test-results/` 被 gitignore。

## 未完成项

- Playwright 12 个失败文件按 triage 保留，不在本线修复。验收第 13 项因此为失败。
- `--color-text-faint` 暗色 4.2:1 未改值。
- 历史阶段截图目录不作为本线交付。活基准只有上表两处。
- `auth.spec.ts` 测 6 的字体 403 断言本次没有执行到（测 2 超时后同文件后续未跑）。allow list 警告仍在 e2e 日志中；preview 下的同源字体无 CSP 违规。

## 提交哈希

- 主提交：`5b8d782a3d3142177217eb07449c866f86b5cf4f`
- 说明：`test(phase7): 守护设计令牌并重刷换肤基准截图`
- 该提交包含守护用例、vitest allowlist、暗色基准主题种子、`vite.config.ts` 字体内联修复、12 张 baseline、16 张 stage4、本报告正文
- 本段哈希是在主提交生成之后补写的。推送目标：`origin/task/skin-phase7`
