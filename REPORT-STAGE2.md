# SubPanel 用户端设置整合 — 阶段②完工报告（第二任执行会话）

- 工作树：`/data/workspace/subpanel-user-settings-stage2`，分支 `task/user-settings-stage2`，基底 `5824297`
- 第一任会话 WIP：`0a1dda8`（24 文件，+401/−164，导航＋首页编辑器迁入统一页、旧入口跳转新分区），已推远端
- 本会话（续跑）：核对 WIP、跑完剩余全部验证、修复一处 spec 时序问题、补齐 after 截图、写本报告

## 一、盘点（动手前核实）

### 旧入口

- `/system/user-navigation`、`/system/home-shortcuts` 两个 SystemPage 分区已删除，别名跳转到 `/system/user-settings#user-settings-navigation` / `#user-settings-home`（`src/features/system/SystemPage.tsx` aliases）
- 管理导航 tab「用户导航」（`src/app/navigation.ts:53`）保留：点击后经旧 URL 跳转落到统一页导航分区，此时「用户端设置」tab 高亮（`aria-current="page"`，mobile-nav.spec.ts:136 实测）；「首页快捷」没有独立 tab，统一页「首页」分区可达

### 存储键（零新表、零迁移）

- `user_navigation_settings` 表单行 `key='user_mobile_navigation'`（迁移 0048）：schema_version、items_json、revision、updated_at/by
- `home_shortcuts_settings` 表单行 `key='home_shortcuts'`（迁移 0049）：同构
- 统一读层直接读这两行（`worker/system/user-settings.ts:102-145`），不新旧两份状态；两个编辑器保存仍走专用接口 `/api/admin/system/user-navigation`、`/api/admin/system/home-shortcuts`（expectedRevision CAS＋审计）

### 引用页面

- `UserSettingsSection.tsx`：五分区（导航/首页/订阅/节点/个人中心，anchor `user-settings-*`）；导航分区嵌 `UserNavigationEditor`、首页分区嵌 `HomeShortcutsEditor`（由旧 `*Section` 改造，不再独立成页）；hash → 选分区＋加载后 `scrollIntoView` 定位；React Router 单 blocker 由统一页持有，编辑器经 `onGuardChange` 上报 dirty，离开守卫文案区分草稿来源
- 标量行排除两个编辑器键（`editorKeys`：`user_mobile_navigation`、`home_shortcuts`）；registry 删掉两处旧页 `manageHref`，只读报错改为「请在用户端设置页对应分区的编辑器中修改」

### 服务端消费者

- `/api/user/navigation`（`worker/app.ts:79`，dock；存值无效回退默认）
- `/api/me/home-shortcuts`（`worker/app.ts:80`，首页快捷入口段；空列表时 `HomePage.tsx` `HomeShortcuts` 返回 null，整段收起）
- dock 侧回退开关保留：`publishedUserNavigationEnabled = true`（`src/app/user-navigation.ts:17`），拉取失败保留最近一次好配置

### 未配置/损坏时的实际行为

- 无行或表不存在（旧站升级）→ `readConfiguration` 回退默认：dock `['home','subscriptions','nodes','me']`、快捷入口默认集；存值无效 → `/api/user/navigation` 回退默认（`worker/system/user-navigation.ts` readConfiguration/isValidUserMobileNavigation，单测覆盖 invalid→default、no such table→default）
- 生产底栏保留已保存三项（首页、订阅、我的，无节点），不用空库默认覆盖：`user-settings.spec.ts:177` 实测 dock 文本 `['首页','订阅','我的']`

## 二、与简报不符处（以实际代码为准，如实记录）

1. **方案原文文件缺失**：`workspace/user/files/SubPanel-user-settings.md` 在工作树与整个文件系统均不存在（全盘 find 无结果）。本报告以两份简报内嵌的方案摘要＋实际代码为准。
2. **§6 场景「关闭节点页后直达给返回首页入口、接口拒绝读取」未实现**，属阶段③范围：`user_settings.nodes.page_enabled` 在 registry（`shared/user-settings-registry.ts:267`）description 明写「用户端拦截在后续阶段生效」，全仓 grep 无任何 worker/src 消费者。本阶段该键已可经统一 PUT 保存（含审计、停用保留子配置的 dependsOn 提示），用户端拦截待阶段③接线后验证。
3. **本会话修了一处 spec**（`admin-list-actions.spec.ts`，+18 行，测试适配非产品缺陷）：旧入口 hash 跳转后统一页把目标分区滚入视口，而应用滚动的是 `.workspace-content` 内层容器（`src/styles/app.css:154` `overflow-y:auto`），窗口级 `scrollTo` 无效；spec 原在加载位置量 sticky 标题与 in-flow tabs 的顺序导致误报。修法：等统一文档就绪（「当前版本」出现）＋分区入视口＋2 rAF 落定后，把目标分区所有滚动祖先 `scrollTop` 清零再量。
4. **skin-phase5 截图噪音**：跑 `skin-phase5-shots.spec.ts` 会重写整目录截图，其中约 50 张因动态内容（时间戳/图表）字节级变化，与阶段②无关，已 `git restore` 还原；仅保留新增的 `admin-system-user-settings-{390,1440}.png` 两张（spec 页面清单换入统一页的直接产物）。

## 三、验证记录（命令＋结果）

### Playwright（每条 = `node development/test-e2e.mjs <spec>`：干净重置 `.wrangler/state` → 重应用迁移 → 插 7 个就绪标志 → 补齐 `.dev.vars` 5 项密钥 → vite 4173 → 单 spec 跑）

| spec | 结果 |
|---|---|
| mobile-nav.spec.ts | **18 passed** (28.1s)，exit 0；含新增「旧 user-navigation 入口跳转统一页导航分区」 |
| user-settings.spec.ts | **7 passed** (12.5s)，exit 0；含新增 3 例：旧入口定位分区（hash＋分区标题入视口＋底栏预览/添加外部链接可见）、底栏编辑器统一页保存/恢复默认（API 值往返断言）、只隐藏节点底栏时首页快捷入口仍进节点＋全部停用后快捷入口段收起 |
| user-navigation-settings.spec.ts | **3 passed** (8.5s)，exit 0；发布、stale tab 版本保护、损坏配置恢复、离开草稿警告全部在统一页分区下 |
| admin-list-actions.spec.ts | 首跑 **2 failed**（`/system/user-navigation title above tabs` Expected <= -70 Received 33.09，390px 为 -180；根因见 二.3）；修 spec 后复跑 **2 passed** (23.9s)，exit 0 |
| skin-phase5-shots.spec.ts | **82 passed** (1.7m)，exit 0（页面清单已用 `/system/user-settings` 替换 `/system/user-navigation`） |
| user-settings-stage2-shots.spec.ts | **2 passed** (9.8s)，exit 0；产出 8 张 after 截图（user-settings/user-navigation/home-shortcuts/user-home × 390/1440）入仓 `development/screenshots/user-settings/`，与 WIP 内 8 张 before 成对 |
| settings-controls.spec.ts（复跑确认） | **4 passed** (5.0s)，exit 0（统一页 shell 挂载底栏编辑器后的控件健康度：保存禁用态、上移/下移边界、恢复默认、重试、冲突「保留草稿并采用最新版本」） |

### 单测（删 `.dev.vars` 后跑，`node_modules/.bin/vitest run --config development/vitest.config.ts …`）

- `user-settings.test.ts` + `user-navigation.test.ts` + `home-shortcuts.test.ts` → **21 passed** (21)，3 files，exit 0。含 WIP 新增「统一文档读到专用接口保存的值」（one storage：统一 GET 的 `user_mobile_navigation`/`home_shortcuts` 与专用 PUT 同批表，revision/schemaVersion 一致）与「lets only one of two concurrent saves commit」（版本 CAS：后一次收 409）
- `admin-permission-expansion.test.ts` + `d1-registration.test.ts`（路由清单/默认值相关）→ **21 passed** (21)，2 files，exit 0

### 静态检查（删 `.dev.vars` 后跑）

- `npm run check` → **0 errors**（oxlint 84 warnings 均存量），整链 exit 0：`wrangler types --check` + 3 个 admin 检查脚本 + `tsc -b` + oxlint
- `npm run check:patterns` → 「通过，未发现不符合模板的改动」

### 全量 vitest

- `npm test`（= `vitest run --config development/vitest.config.ts`）→ **109 files passed，842 passed + 1 skipped** (843)，Duration 182s，exit 0

## 四、§6 验收场景逐条（本阶段相关）

1. **只隐藏节点底栏、首页入口仍能进节点** — `user-settings.spec.ts:177` 实测：dock 存 `['home','subscriptions','me']`，用户端快捷入口段有「节点」卡，点击进 `/nodes`；随后该入口停用，回首页后快捷入口 region `count 0`（无有效快捷入口收起整段）。✅
2. **关闭节点页后直达给返回首页入口、接口拒绝读取** — 未实现，阶段③范围（证据见 二.2：registry description＋全仓无消费者）。本阶段该键可保存、停用保留子配置（`dependsOn` 提示），**待阶段③接线后验证**。
3. **两位管理员同版本先后保存、后一次收版本冲突** — 单测 `user-settings.test.ts`「lets only one of two concurrent saves commit」；浏览器级 `user-settings.spec.ts:104`「shows a revision conflict and reapplies the pending edit」、`user-navigation-settings.spec.ts` stale tab「保留草稿并采用最新版本」、`settings-controls.spec.ts` 冲突重试。✅
4. **带关闭项/空列表/自定义排序的旧站升级前后呈现一致、旧入口能定位到新分区** — 升级一致性：零新迁移，表结构未动；未配置/损坏回退默认有单测（invalid→default、no such table→default）。关闭项/自定义排序：`user-navigation-settings.spec.ts`（移除/上移/恢复默认、损坏恢复）＋ `user-settings.spec.ts:151`（移除节点→保存→API 往返→恢复默认）；空列表收起见 1。旧入口定位：`user-settings.spec.ts:136`（两个旧 URL → hash ＋分区标题入视口）＋ `mobile-nav.spec.ts:136` ＋ `admin-list-actions.spec.ts`（两个旧 URL 断言跳转目标）。✅

## 五、交付物

- 代码：WIP `0a1dda8` ＋ 本会话 `development/tests/browser/admin-list-actions.spec.ts` 时序修复
- 截图：`development/screenshots/user-settings/` 4 页 × 390/1440 × before/after 共 16 张＋既有 2 张基线（desktop-1440/mobile-390，本次复跑字节一致）；`development/screenshots/skin-phase5/admin-system-user-settings-{390,1440}.png` 新增 2 张
- 本报告：`REPORT-STAGE2.md`（工作树，随本提交入仓）

DONE-STAGE2
