# SubPanel 用户端设置整合 — 阶段③完工报告（订阅＋节点接线）

- 工作树：`/data/workspace/subpanel-user-settings-stage3`，分支 `task/user-settings-stage3`，基底 `9644391`
- 本会话为阶段③第一任也是唯一一任执行会话（`--max-turns 400` 内完工，未触达停机线）

## 一、实现内容

### 订阅分区接线

- 新增用户侧只读端点 `GET /api/user/settings`（`worker/app.ts`，requireAuth），返回 plan §4.3 的渲染所需字段：`{ revision, subscriptions: { pageEnabled, showAggregate, showPerPlan }, nodes: { pageEnabled, defaultView, allowViewSwitch } }`（`effectiveUserSettings`，`shared/user-settings-registry.ts`；读取走统一文档 `readUserSettingsDocument`，沿用已有 `system_settings` 存储，无新表无迁移）。`src/app/data-cache.ts` 把该路径列入 always-fresh 清单。
- 前端新增 `src/app/user-effective-settings.ts`（`useUserEffectiveSettings`，失败 fail-open 保持默认开启）。
- 订阅页（`MySubscriptionsPage` / `PackageSubscriptions`）：`show_aggregate=false` 隐藏聚合订阅段；`show_per_plan=false` 隐藏每个套餐的复制单独链接/导入入口（套餐详情、查看套餐、查看节点保留）。保存期校验（至少保留一种展示方式）阶段①已在 registry 落地，本阶段不变。客户端类型继续走 `listEnabledPlatforms`（`importPlatforms`），无需改动。

### 节点分区接线

- 节点页（`MyNodesPage`）：`default_view` 作为无 `?view=` 时的默认视图；`allow_view_switch=false` 时隐藏「节点视图」选择器且 URL 参数不生效（强制默认视图）。修正一处既有 URL 约定：`view=all` 显式写入 URL，否则默认「按订阅」时用户无法切回全部节点。

### §6「关闭节点页」拦截（阶段②遗留）

- `requireUserPageEnabled`（`worker/system/user-settings.ts`）：读取单个开关键（缺表/缺行/非法值均回退启用），关闭时抛 `403 USER_PAGE_DISABLED`。
- 关闭节点页后：`GET /api/user/nodes*`、`GET /api/user/subscription/node-browser`、`GET /api/user/subscription/nodes` 拒绝读取；直达 `/nodes` 由路由层 `UserPageGate`（`src/app/router.tsx`）渲染「该页面已被管理员关闭 + 返回首页」；底栏、桌面侧栏、我的目录（`resolveUserNavigation` 扩展 capabilities）与首页快捷入口（`getUserHomeShortcuts` 经扩展的 `filterVisibleShortcuts` 服务端过滤）同步消失；`/s/:token`、`/sub/:token` 公开订阅地址完全不受影响（单测实测关闭两页后 `/s/:token/clash` 仍 200）。
- 关闭订阅页同理：`GET /api/user/subscription`、`/presentation` 拒绝读取，直达 `/subscriptions` 走同一 `UserPageGate`，订阅客户端链接仍可用。
- 停用保留子配置：`/api/user/navigation` 仍返回已保存底栏（含 nodes），重新启用后恢复——单测与浏览器测试均覆盖。

### 管理端

- `user_settings.nodes.page_enabled` 的 description 从「用户端拦截在后续阶段生效」改为已生效说明。
- 导航/快捷入口编辑器的 `modules` 增加 `nodes`/`subscriptions` 页开关状态（`adminView`），预览与「用户暂不可见」提示同步反映页面关闭（`UserNavigationSection`、`HomeShortcutsSection`）；admin action 输出 schema 同步扩展，`admin-tools.json` 已用 `--write-tools` 重新生成（201 actions 校验通过）。

### MCP

- 全仓 `worker/mcp` 无 user-settings 消费者（阶段①即未接入），按简报「未接入则跳过，不阻塞」处理；管理员配置服务与版本 CAS/审计本阶段未新增字段定义，无需第二套清单。

## 二、验证记录

### 静态检查（删 `.dev.vars` 的工作树）

- `npm run check` → **0 errors**（84 warnings 均存量）：`wrangler types --check` + 3 个 admin 检查脚本 + `tsc -b` + oxlint
- `npm run check:patterns` → 「通过，未发现不符合模板的改动」（路由门禁一度手写 `button` 类名被规则拦下，已改用公共 `Button as="link"`）

### 单测

- 新增 `development/tests/worker/user-effective-settings.test.ts`（5 例）：匿名 401、默认文档字段、保存后反映、关闭节点页后四个节点接口 403 且订阅接口 200/导航保留/快捷入口过滤、关闭两页后 `/s/:token/clash` 仍 200、关闭订阅页后订阅接口 403 而节点接口不受影响
- 受影响既有文件 `user-settings` / `user-nodes` / `home-shortcuts` / `user-navigation` + `development/tests/ui` → **10 files, 59 passed**
- **全量 `npm test`** → **110 files passed，847 passed + 1 skipped (848)**，exit 0

### Playwright（`node development/test-e2e.mjs <spec>`，单端口 4173 串行）

| spec | 结果 |
|---|---|
| `user-settings-stage3.spec.ts`（新增，4 例） | **4 passed** (13.7s)：§6 关闭节点页全链路（底栏/快捷入口消失、直达返回首页、接口 403、重启恢复）、订阅链接两种展示方式切换、节点默认视图＋切换许可、管理页节点分区保存 |
| `user-settings-stage3-shots.spec.ts`（新增） | **2 passed** × 2 轮（before/after），产出 18 张截图入仓 `development/screenshots/user-settings/stage3-*` |
| 回归：`user-settings` + `user-subscriptions` + `mobile-nav` + `user-four-pages-stage3` + `user-navigation-settings` + `settings-controls` + `admin-list-actions` | **39 passed** (1.9m)，exit 0 |

截图：`stage3-admin-subscriptions` / `stage3-admin-nodes` / `stage3-user-subscriptions` / `stage3-user-nodes` 各 before+after × 390/1440 共 16 张，另 `stage3-user-nodes-gate-after-{390,1440}` 2 张（关闭页门禁，before 不存在该态）。回归跑动产生的无关截图噪音（`mobile-390.png`、`screenshots/home-fix/*`、`screenshots/subsc-720-pagination/*`）已 `git restore` 还原。

### §6 验收场景逐条

1. **关闭节点页后直达给返回首页入口、接口拒绝读取、订阅客户端仍可更新** — worker 单测（403 USER_PAGE_DISABLED ×4 + `/s/` 200）+ 浏览器测试（门禁页＋返回首页＋ dock 三项）。✅
2. **隐藏独立链接只留聚合** — 浏览器测试：`复制单独链接` 清零、聚合保留；反向隐藏聚合后独立链接承担页面；原独立地址有效期/授权规则未动（公开 `/s/` 路由未改）。✅
3. **订阅页至少保留一种链接展示方式** — registry 保存期校验（阶段①单测）+ 两种展示方式切换的浏览器测试。✅
4. **两位管理员同版本先后保存、后一次收版本冲突** — 阶段①/②既有单测与 `user-settings.spec.ts` 冲突用例，本阶段回归 39 passed 未破坏。✅
5. **带关闭项/空列表/自定义排序的旧站升级前后一致、旧入口定位新分区** — 零新迁移、沿用已有 `system_settings` 键；缺省/损坏回退默认既有单测覆盖；旧入口跳转阶段②已验，回归通过。✅

## 三、与阶段②（GLM 5.3）表现差异（如实记录）

- 阶段②共两任会话，第一任 WIP 在半完成状态提交（简报预警的丢 WIP 模式），第二任续跑收尾；本阶段③一任会话完成，未触达 20 回合停机线。
- 阶段②返工点：`admin-list-actions.spec.ts` 时序问题修 spec、skin-phase5 截图噪音还原；本阶段③返工点：3 处测试自身问题（注册串改管理员会话、`page.evaluate` 未传参、加载态断言过早、自定义 combobox 用错 selectOption）＋ 1 处产品级 URL 约定修正（`view=all` 显式化），均为测试/小修，无 worker 逻辑返工。
- 验证通过率：阶段②全量 842 passed；阶段③全量 847 passed（+5 新单测），check 0 错误、patterns 通过、Playwright 新增 4＋2×2、回归 39 全绿。

## 四、未做事项

- 个人中心＋公共功能（阶段④）、旧入口迁移与回滚快照（阶段⑤）——按简报不在本阶段。
- MCP 未接入 user-settings，按简报跳过。

## 五、阶段③补丁：订阅页关闭时拦截 reset-token（BRIEF-STAGE3-FIX）

- 改动：`worker/delivery/unified-routes.ts` 的 `unifiedUserRoutes.post('/reset-token', ...)` 处理函数首行增加 `await requireUserPageEnabled(c.env.DB, 'user_settings.subscriptions.page_enabled')`，与同文件 `GET /`、`GET /presentation` 的挂法一致；关闭时抛 `403 USER_PAGE_DISABLED`。
- 依据（方案原文 `SubPanel-user-settings.md`）：§4.3 用户端操作接口复用同一策略判断——reset-token 是订阅页操作（入口在 `MySubscriptionsPage.tsx` 重置订阅确认框），须受 `user_settings.subscriptions.page_enabled` 门禁；§1 保留「订阅地址的正常使用」——页面关闭后直接调接口轮换 token 会让旧订阅地址失效，门禁必须在服务端做。不动 `/api/shares/*`、公开 `/s/:token`、`/sub/:token`。
- 单测：`development/tests/worker/user-effective-settings.test.ts` 新增 3 例——关闭订阅页后 POST reset-token 返回 403 USER_PAGE_DISABLED；订阅页开启时行为不变（已分配套餐下 200 `{ok:true}`）；关闭节点页不影响 reset-token（200）。
- 验证数字：`npm run check` 0 errors（84 warnings 存量）；`npm run check:patterns` 通过；受影响单测文件 8 passed（5 存量 + 3 新增）；全量 `npm test` **110 files passed，850 passed + 1 skipped (851)**（847 + 3 新增，与执行会话基数一致）；Playwright `user-settings-stage3.spec.ts` 重跑 **4 passed (13.8s)**（手动起 vite dev，`SUBPANEL_EXTERNAL_SERVER=1`，端口 4180，避开 4173）。check 与 vitest 均在无 `.dev.vars` 的工作树跑，验证后 `.dev.vars` 已删除。

DONE-STAGE3
