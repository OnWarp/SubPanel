# SubPanel 订阅页 UI · Codex loop4 交付报告

基底为 `76011dd`，本地提交为 `07b657c6c462748eeab8b9e3000e421e46570f56`。原工作树的 `.git` 挂载为只读，暂存时报 `fatal: Unable to create '/data/workspace/subpanel-subsc-ui-share-import/.git/index.lock': Read-only file system`。使用工作树内的本地克隆 `subsc-ui-verification/local-commit/` 在同名分支 `task/subsc-ui-share-import` 提交；原工作树保留对应修改。补丁已在基底上通过 `git apply --check`，也在原工作树上通过反向应用检查。未访问远端或推送。

## 管理员开关与实现

- 管理端在「系统设置 → 订阅分发」`/system/distribution` 已有「允许创建分享」和「分享功能」开关。`ShareSettingsSection.tsx` 保存时向 `PUT /api/admin/share-settings` 提交两项设置，`worker/shares/routes.ts` 经 `updateSettings` 持久化。未配置时，`DEFAULT_SHARE_SETTINGS` 的 `enabled` 和 `createAllowed` 均为 `true`，有效订阅可显示分享入口。统一订阅接口现有表达式 `shareSettings.enabled && shareSettings.createAllowed` 在任一项关闭时返回 `false`。现有 Worker 用例覆盖总开关，另扩展同一用例验证单独关闭创建权限。运行状态见下表。
- `src/features/delivery/MySubscriptionsPage.tsx` 将「分享」与「撤销全部分享」合并为「分享管理」，统一受 `shareEnabled` 控制。复用 `CreateShareForm`、复制操作和撤销确认框及成功提示。无可用节点时沿用原撤销权限，隐藏创建表单。取消撤销确认会回到分享管理。「重置链接」移入操作行，复用原重置行为。
- `src/features/delivery/LegacySubscriptionsPage.tsx` 移除旧版下载入口，统一页也移除该入口。`src/features/user/HomePage.tsx` 用 `QuickEntryCard` 在两种首页共用的快捷区显示「下载客户端」，指向 `/apps`，由 `useDownloadsEnabled()` 控制。
- `src/features/delivery/SubscriptionImports.tsx` 展开全部传入项。设备偏好项在前，每个平台可复制，支持客户端协议的项保留直达链接。统一页只使用汇总的 `importPlatforms`。服务端从管理员可见平台列表排除 `auto`，汇总加载中或出错时不渲染导入入口，未使用 `useEnabledPlatforms` 的旧版回退。旧版 `modal=true` 继续直接显示其调用方传入的全部条目。
- `src/styles/pages-delivery.css` 将高度调整限于统一页导入对话框。复用 `Dialog.tsx` 的 visual viewport 尺寸及定位；面板随内容伸缩，受可用视口高度约束，内容区溢出时可滚动。
- 测试文件为 `development/tests/browser/modal-p2.spec.ts`、`development/tests/browser/user-subscriptions.spec.ts`、`development/tests/ui/user-pages-style.test.tsx`、`development/tests/worker/shares-api.test.ts`、`development/tests/worker/d1-platforms.test.ts`。业务改动限于上述前端文件。分享后端、兑换与套餐逻辑及阶段 7 的保护文件均未改动。

## 实际验证

所有验证均在无 `.dev.vars` 的工作树中执行。为绕开共享依赖路径只读导致的缓存写入失败，验证期间使用本地可写的依赖目录外层和原依赖包链接。验证结束后已恢复原 `node_modules` 符号链接。日志均位于 `subsc-ui-verification/`。

| 验证 | 结果 | 日志 |
| --- | --- | --- |
| `npm run check` | 退出码 0，0 错误，78 条 lint 警告 | `check.log` |
| UI Vitest | 2 个文件，21 个测试通过 | `vitest-ui.log` |
| Worker Vitest，shares / subscription / platforms | 11 个 Worker 文件均在启动阶段受阻，未执行用例。原文 `Error: listen EPERM: operation not permitted 127.0.0.1` | `vitest.log` |
| 补充 Node Vitest，subscription | 1 个通过、4 个失败。独立检出的基底 `76011dd` 复现同样 4 个失败，三处 HTTP 500 及 `ShareError: 请选择可用的分享范围` | `vitest-node.log`、`vitest-node-baseline.log` |
| Playwright，`user-subscriptions.spec.ts` 与 `modal-p2.spec.ts` | 已发现 37 个用例。Vite 启动失败，原文 `SystemError [ERR_SYSTEM_ERROR]: A system error occurred: uv_interface_addresses returned Unknown system error 1 (Unknown system error 1)`，随后 `Error: Vite exited with 1`。单独启动 Chromium 也报 `setsockopt: Operation not permitted (1)` 并退出 | `playwright-list.log`、`playwright.log`、`chromium-probe.log` |

## 截图

本轮未生成新截图。Playwright 已包含 390、1024、1440 px 深浅主题的截图步骤，补跑后应在 `development/screenshots/sub-modal-p2/` 生成以下文件，其中 `{宽度}` 对应像素宽度，`{主题}` 为 `light` 或 `dark`。

- `subscription-share-on-{宽度}-{主题}.png`、`subscription-share-off-{宽度}-{主题}.png`
- `share-management-{宽度}-{主题}.png`
- `client-import-{宽度}-{主题}.png`，包含要求的 `client-import-390-dark.png`
- `home-download-{宽度}-{主题}.png`

## 补丁与交接

- `subsc-ui-patches/0001-Subsc-UI-manage-shares-move-client-downloads-home-un.patch`
- SHA-256 `3c48ad6e8499086a45836fd6608e7ba024bc1d15a531bfbfd71d998ba903a335`

无产品决策待确认。请协调员在 loop2 应用补丁后补跑 Worker 与这两个 Playwright spec，并确认 390 px 下导入项与复制按钮完整可见、截图齐全。

## 修复轮

- 两个参数化用例原先只准备了管理员和平台种子，统一订阅功能和调用者的订阅数据都未就绪，导致 `GET /api/user/subscription` 返回 404。
- 两个用例复用 `setupContractedPlansAdmin`，为普通测试用户创建目录分组并绑定订阅。平台 PUT 使用管理员 cookie，摘要 GET 使用订阅用户 cookie。保留原有断言，要求 `importPlatforms` 恰好匹配选定的 2 个或 5 个平台并排除 `auto`。
- `npm run check` 在使用可写依赖缓存后退出码为 0，0 错误，156 条 lint 警告。日志见 `subsc-ui-verification/loop4-check-final.log`。已恢复原 `node_modules` 符号链接。
- `d1-platforms` 原命令在使用可写依赖缓存后退出码为 1。Worker 启动受沙箱限制，所有用例均未执行。原文为 `Error: listen EPERM: operation not permitted 127.0.0.1`。日志见 `subsc-ui-verification/loop4-d1-platforms-retry.log`。
- 原提交 `07b657c` 已 amend 为 `5b7554371bdec7cf12a3e0498f85c8d16d85de66`，基底仍为 `76011dd`，共一个提交。当前环境未解析到提交者身份，因此只在 amend 命令中指定了简报中的身份，Git 配置保持原样。
- 补丁按原名覆盖并通过反向应用检查。新 SHA-256 为 `5128ba979c36ff65eff0b9cf6f0f6ca557c7672951b836d29bdf4ed4cc04575d`。

## 修复轮 2

- 污染来自 `bindFixtureTemplate()` 经 `mutateBinding()` 为订阅用户 `usr_2` 写入的两行数据。`user_binding_requests` 留下分配请求，`user_template_bindings` 留下用户与模板的绑定，两张表的 `user_id` 均以 `ON DELETE RESTRICT` 引用 `users.id`。`resetData()` 只清理 KV。下一次 `setupAdmin()` 走 D1，`persistAccountsSnapshot()` 保存仅含管理员的快照并删除 `usr_2` 时，两行中的任意一行都会单独触发 `FOREIGN KEY constraint failed`。同一次绑定还创建 `user_subscription_access` 行，其用户外键为 `ON DELETE CASCADE`。
- 本轮仅修改 `development/tests/worker/d1-platforms.test.ts`。保留统一订阅和套餐 schema 的准备步骤，改用摘要接口实际读取的 `plan_definitions` 与 `user_plans` 构造一个有效套餐。每个参数化用例结束时，按外键顺序清理该测试用户的审计记录、可能生成的订阅凭据、套餐实例、套餐定义及账号。两个用例仍用管理员 cookie 执行 PUT、订阅用户 cookie 执行 GET，并保留对恰好 2 或 5 个平台及排除 `auto` 的精确断言。
- 使用迁移中的表定义在内存 SQLite 中验证，两种旧残留分别复现同一外键错误。新套餐 fixture 连续两轮写入和清理后，`PRAGMA foreign_key_check` 均无结果。
- `npm run check` 退出码 0，0 错误，156 条 lint 警告。日志见 `subsc-ui-verification/loop4-round2-check.log`。验证使用现有的可写依赖缓存，结束后已恢复原 `node_modules` 符号链接。
- `npx vitest run --config development/vitest.config.ts development/tests/worker/d1-platforms.test.ts` 退出码 1。Worker 池启动受阻，用例均未执行。报错原文为 `Error: listen EPERM: operation not permitted 127.0.0.1`。日志见 `subsc-ui-verification/loop4-round2-d1-platforms.log`，待 loop2 补跑确认 9/9。
- 本地提交已 amend 为 `76fc2565a0426f80ae270e1c3cdcaeec55de16bf`，位于 `task/subsc-ui-share-import`，基底 `76011dd` 之上仍为一个提交。补丁已按原名覆盖并通过反向应用检查。SHA-256 为 `f6d81106fb476400e1333e2160a6fc56e032b58d910606bc9c9edb9d80c9efb9`。
