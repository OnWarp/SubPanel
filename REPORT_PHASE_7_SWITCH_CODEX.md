# SubPanel 第 7 阶段切换交付

执行者 Codex@loop4。基底为 `86091d6e1`。已完成本地提交和补丁交付，运行时验证待 loop2 补跑。

## 1. 分支与 rebase

| 分支 | 原尖端 | 本地尖端 | 结果 |
|---|---|---|---|
| `task/plan-refactor-phase7` | `fed886924` | `a6ed9a6624fbd7923edf5b6f6cea0aaf614f4bd5` | 两个提交，无冲突 |
| `task/plan-refactor-phase7-regression` | `a7eaec0e5` | `5bb550a87c09cae017693d06841eb8258e405930` | 两个提交，无冲突 |
| `task/plan-refactor-phase7-switch` | rebase 后的 B | `958c612216f0e4ac70f5ba4af98eb6f3ee92744c` | 切换与测试单独提交 |

原克隆的 `.git` 在本会话实际返回 `error: could not create temporary .git/rebase-merge: Read-only file system`。我在工作树内创建了 `.p7switch-meta/`，使用 Git alternates 复用原克隆的本地对象，沿用既有身份。上表引用位于新元数据目录，原引用仍指向原位置。可用 `git --git-dir=.p7switch-meta --work-tree=. branch -v` 查看。日志 `rebase-a.log`、`rebase-b.log` 显示两条线的原有补丁逐项等价，main 上个人中心等改动随基底保留。

## 2. 切换文件

- `worker/delivery/unified-routes.ts` 将用户订阅摘要、节点列表和管理端摘要及预览统一到套餐权益解析。公开 `/s` 使用套餐令牌解析并渲染，移除了旧权益投递兜底。客户端选择、限流、条件请求、输出限制、分享页面分流和拉取统计继续工作于现有路径。
- `worker/plans/subscription-summary.ts` 让摘要和解析器使用同一评估时刻。零实例账户显示空套餐视图，摘要避免为它新签发现有用户重置入口无法轮换的套餐链接。
- 旧聚合 `/s` 凭据由既有 `0033` 回填到 `subscription_tokens`。旧 `/sub` 保留 `legacy_subscription_routes` 精确映射。未迁入套餐存储的旧聚合凭据停止兜底下发。
- 旧写路径、旧表、迁移文件、开关、旧投递文件和未挂载代码均未编辑。未执行网络 Git 操作、推送、部署或生产操作。

## 3. 测试文件

| 文件 | 更新 |
|---|---|
| `modal-p0.spec.ts` | 两种宽度验证兑换码列表及套餐链接，保留删除确认框的焦点、安全操作、背景及尺寸断言 |
| `modal-p1.spec.ts` | 行菜单「套餐」进入套餐面板，分配永久实例并确认聚合链接轮换。单条及批量兑换码继续检查明文一次性展示、复制和导出 |
| `phase4-business.spec.ts` | 旧模板 URL 跳转到「套餐管理」。串联步骤使用套餐定义、分配、摘要和预览、到期时间修改、暂停及恢复、批量分配、下载、轮换、撤销和兑换 |
| `template-p3.spec.ts` | 套餐定义须显式分配才成为用户实例，旧转换 URL 跳到 `/plans` |
| `button-hover-mask.spec.ts` | 断言折叠状态和折叠色，点空白处后验证无悬停，再次展开后恢复原背景 |
| `user-subscriptions.spec.ts` | 改用套餐分配夹具，验证用户复制、导入、轮换前后下载结果及窄屏页面 |
| `helpers.ts`、`unified-subscription.test.ts`、`subscription-lifecycle.test.ts`、`subscription-v2-p1.test.ts` | 套餐夹具覆盖切换端点、管理端摘要和预览、迁入的 16 位聚合链接、无旧兜底、ETag、生命周期和访问控制。保留对旧写入及旧模块的直接测试 |

## 4. 实际验证

工作树无 `.dev.vars`。日志在 `p7switch-patches/logs/`。

| 验证 | 实际结果 | 日志 |
|---|---|---|
| A `npm run check` | 退出 0，0 错误，77 条 lint warning | `check-a-final.log` |
| B `npm run check` | 退出 0，0 错误，77 条 lint warning | `check-b.log` |
| switch `npm run check` | 退出 0，0 错误，77 条 lint warning | `check-switch-final.log` |
| Vitest `plan*.test.ts`、`unified-subscription.test.ts`、`subscription*.test.ts` | 退出 1。13 个测试文件的 Worker 启动失败，执行 0 条测试 | `vitest.log` |
| Playwright 指定范围 | 退出 1，从无本地 D1 持久状态启动，Vite 启动失败，未初始化 D1，执行 0 条测试 | `playwright.log` |
| Playwright 指定范围 `--list` | 退出 0，发现 9 个 Chromium spec、33 条用例 | `playwright-list.log` |
| 补丁完整性 | 7 个 SHA-256 校验通过。三组从基底分别试应用，产出的 Git tree 与分支 tree 一致 | `patch-verification.log`、`../SHA256SUMS` |

Vitest 原文：

```text
Error: [vitest-pool]: Failed to start cloudflare-pool worker for test files /data/workspace/subpanel-integ-codex/p7switch-work/development/tests/worker/unified-subscription.test.ts.
Caused by: Error: listen EPERM: operation not permitted 127.0.0.1
```

Playwright 原文：

```text
error when starting dev server:
SystemError [ERR_SYSTEM_ERROR]: A system error occurred: uv_interface_addresses returned Unknown system error 1 (Unknown system error 1)
Error: Vite exited with 1
```

首次 A 静态检查还遇到 Wrangler 日志目录与共享依赖中的 TypeScript 缓存只读，见 `check-a.log`。重试将 Wrangler 配置目录放入工作树，并临时用本地目录链接现有依赖，使编译缓存可写。没有安装依赖。

## 5. 补丁及 SHA-256

`switch/` 从 `86091d6e1` 整组应用时已包含 B。已应用 B 时，只从 B 尖端应用 `switch/0003-*.patch`。

```text
d27b8a5f573e5130291db796551589185d3d65f7279959fe0a43347c5236034f  p7switch-patches/A/0001-Add-offline-plan-migration-rehearsal.patch
6fa0bb98b9612949f865367f976ea120130f7d692ba9da2464d24519d487515c  p7switch-patches/A/0002-Record-phase-7-line-A-rehearsal-results.patch
c9c77238258f67cdde69754d08a28454ac241631959687f42e7d5eb94e126287  p7switch-patches/B/0001-Phase-7-B-classify-the-regression-failures-and-audit.patch
43d1cb5982f1e02d8d6d047ad4d5de8c92651eaef21aa05020ba99d336dde295  p7switch-patches/B/0002-Record-the-Phase-7-B-push-result-in-the-report.patch
8367bf71686879673d95086b82f4df49b7c55dfcb84dfafa24e5cca66006d830  p7switch-patches/switch/0001-Phase-7-B-classify-the-regression-failures-and-audit.patch
8378cd8c93daea43e0b0aadd5ff5fa5d9a6d0fe8c4625003811a5c8a6c643f53  p7switch-patches/switch/0002-Record-the-Phase-7-B-push-result-in-the-report.patch
849baec935791f4d3eabd4ac8c3f573797ba534c5a5fa46cf3f1a1a61676b46f  p7switch-patches/switch/0003-Phase-7-switch-drop-legacy-fallback-reads-update-ret.patch
```

## 6. 协调员接续

没有新增待 Roye 拍板事项。协调员在 loop2 补跑上述 Vitest 和 Playwright，浏览器使用完成迁移并启用模块就绪标志的干净本地 D1。既有 `development/test-e2e.mjs` 会清理默认状态目录，已迁移的验证库应搭配单独启动的本地服务和 `SUBPANEL_EXTERNAL_SERVER=1` 使用。通过后交由协调员推送。部署前确认旧聚合凭据已进入 `subscription_tokens`，再验证已迁入的聚合链接及旧 `/sub` 链接。

验证后恢复了原有的 `node_modules` 符号链接。
