# 套餐管理清理线报告

工作分支 `task/plan-cleanup`，基底 `origin/main` 的 `67dd8fe`。执行授权依据 Roye 2026-11-24 指令，运行代码无需再次确认。本次工作限于工作树与测试，未提交、推送、合并、部署或操作生产 D1

## 文件与简报对应项

| 文件 | 改动 |
| --- | --- |
| `src/features/plans/plans.css` | 任务一。保留桌面搜索框 360px 上限，小于 640px 时搜索和状态筛选纵向排列。移动端规则待浏览器实测确认 |
| `src/features/plans/PlanEditor.tsx` | 第 1、3 条。移除启用开关，新建明确提交 `enabled: true`，编辑 PATCH 不提交 `enabled` |
| `src/features/plans/PlansPage.tsx` | 第 1–4、6 条。移除启用、停用入口及停用确认，保留停用状态筛选和实例状态显示。保留归档请求与确认语义。已归档行显示删除，计数拦截使用提醒弹窗，符合条件的走硬删除确认，后端 409 消息原样显示在错误提示中 |
| `src/features/plans/model.ts` | 第 3、4 条。保留遗留状态类型与显示，集中判断可否显示删除及当前用户、实例或历史实例的拦截文案 |
| `worker/plans/service.ts` | 第 5 条。修改三条关联记录 409 文案，原守卫条件保留 |
| `development/tests/ui/my-plans.test.tsx` | 第 4 条。覆盖归档状态门控、两个当前计数各自独立拦截和仅历史实例的提醒 |
| `development/tests/worker/plan-admin.test.ts` | 第 2、5 条。新增归档后保留启用值、实例及到期时间并拒绝新分配的回归测试，更新实例和兑换码 409 断言 |
| `development/tests/browser/plan-admin.spec.ts` | 第 1、4 条。更新桌面与移动端删除流程，覆盖未归档无删除入口、已归档无实例可删除、已归档有用户提示人数和实例数 |
| `development/tests/browser/plan-page-polish.spec.ts` | 任务一。为 1280px 和 390px 实测创建本地种子数据，记录筛选栏与搜索框尺寸，检查移动端换行、焦点环和桌面折叠按钮 32×32，并按指定路径截图 |
| `REPORT-plan-cleanup.md` | 交付记录、验证结果与协调员待办 |

只有已撤销实例的套餐仍由历史实例守卫拦截。已停用套餐的现有状态继续参与筛选，仍可归档。未做数据迁移

## 验证（Codex 沙箱内）

| 命令或套件 | 通过 | 跳过 | 失败 | 说明 |
| --- | --- | ---: | ---: | --- |
| `npm run check` | — | — | 0 | 退出码 0，类型生成校验、TypeScript 和 lint 通过，有 lint warning |
| `npm test` | 0 | 0 | 0 | 退出码 1，79 个 Worker 池启动错误，`listen EPERM 127.0.0.1`，实际执行 0 项。简报基底的 657 通过、1 跳过需在沙箱外重验 |
| `vitest-pages-node` | 274 | 0 | 3 | 包含 3 项新增删除门控测试。基底为 271 通过、3 失败，失败用例一致 |
| `vitest-subscriptions-node` | 8 | 0 | 7 | 基底计数和失败用例一致 |
| `vitest.templates` | 91 | 0 | 2 | 基底计数和失败用例一致 |
| `vitest.controls` | 36 | 0 | 0 | 全通过 |

`git diff --check` 通过。四个 Node 配置为补充验证，部分配置覆盖同一用例，计数不相加

## 沙箱外验证（协调员在 loop1 沙箱外实测，2026-11-30）

### npm run check / vitest

- `npm run check`：退出码 0，0 错误（77 条 warning）。
- `npm test`（全量 vitest）：79 个文件全部通过，658 通过、1 跳过、0 失败，退出码 0。基底 657 通过 1 跳过，+1 为新增的归档行为用例（plan-admin.test.ts 由 7 项增至 8 项）。
- `vitest-pages-node`（含新增删除门控用例的 UI 套件）：274 通过、3 失败；3 项失败与基底逐项相同（见下），0 回归。`my-plans.test.tsx` 14 项全过（含 3 项新增删除门控用例）。
- 基底对照（67dd8fe worktree 同配置实测）：`vitest-pages-node` 271 通过、3 失败，失败用例与改后完全一致——`data-cache.test.ts` 的前端缓存失效、`navigation-structure.test.ts` 的导航链接归属、`user-pages-style.test.tsx` 的账号安全文案，三项均与套餐无关，是基底已有测试债。
- 其余 Node 配置（沙箱外重跑，计数与 Codex 沙箱内的基底对照一致；失败用例均在订阅/模板/用户资料，不涉及套餐）：`vitest-subscriptions-node` 8 通过 7 失败、`vitest.templates` 91 通过 2 失败、`vitest.controls` 36 通过 0 失败。
- 沙箱内 Node 单配置出现的失败（vitest-pages-node 3 项等）是沙箱监听受限的假象，沙箱外全量一次通过。

### Playwright（本地 dev + 种子数据，vite 4173，SUBPANEL_EXTERNAL_SERVER=1，CHROMIUM_PATH=/usr/bin/chromium）

本地库准备：`wrangler d1 migrations apply subpanel-d1 --local` 首次在 0043 报 `no such table: legacy_subscriptions_archive`（与简报一致），按简报在本地 `.wrangler/state` 建空 stub 表后重跑通过（0043 ✅）；另须补 `development/reset-local-p7b.sh` 的模块就绪标志（含 `catalog_d1_ready`），否则目录组只写 KV、套餐创建会报 GROUP_NOT_FOUND。第一次运行因此 6/8 失败，补标志后重跑 8/8 通过。

- 8 项全部通过：plan-admin 删除流程 5 项（390px light/dark、1280px light/dark 的已归档无实例可删 + 手机宽适配 1 项）、plan-page-polish 3 项（桌面 1280、宽屏 1600 折叠侧栏、手机 390）。
- 实测尺寸（桌面 1280）：搜索框宽 360px，筛选栏宽 986px，搜索明显窄于整行；焦点后 `boxShadow` 含 inset、input outline 0px，焦点环内嵌不溢出，无横向溢出；侧边栏折叠按钮 32×32。
- 实测尺寸（手机 390）：搜索框宽 342px（内容列宽 342px）独占一行，状态筛选在其下一行（y=305，大于搜索框底边 297），堆叠清晰，无横向溢出。
- 截图（已提交进分支，人工看过）：`screenshots/plans-search-desktop-1280.png`（84 KB）、`screenshots/plans-search-mobile-390.png`（46 KB）。桌面图搜索框明显窄于整行、焦点环在框内；手机图搜索独占一行、状态筛选另起一行。

### 任务一根因（基底对照实测，非猜测）

另建 67dd8fe 基底 worktree，用新版 plan-page-polish.spec.ts 的 `SUBPANEL_PLAN_SEARCH_BASELINE=1` 测量模式跑同一套测量，3 项通过，尺寸与改后逐项相同：桌面 1280 搜索框同样 360px，手机 390 同样 342px 且状态筛选同样已在下一行（基底 `.sp-filter-bar` 本身 `flex-wrap: wrap`，窄屏下状态筛选自然换行）。

结论：360px 规则在线上与本地一直是生效的，不是选择器或层叠失效；Roye 截图里看着宽，最可能的解释是旧 bundle 缓存未刷新，或手机上 342px 占内容列 100% 本来就显满宽。本次新增的 <640px 纵向堆叠规则把换行从依赖 flex-wrap 换成显式纵向结构，在 390px 实测几何与基底相同（无可见差），在 480–639px 区间搜索框改为 100% 宽、状态筛选固定另起一行。此为与简报预期的偏差，如实记录：堆叠按简报要求做了且验收通过，但 390px 的可见变化为零。

### 待集成方知悉

- 只有已撤销实例的「迁移专属模板」归档后仍删不掉（后端按全部实例行挡），若 Roye 想让已撤销不挡删除，另定。
- 本地验证用的密钥与 BOOTSTRAP_SECRET 均为本次现生成的临时值，未进仓库；`.wrangler/state` 与 `test-results/` 均已忽略，未提交。
