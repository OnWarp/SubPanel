# SubPanel 首页交付报告

代码以 `76011dd` 为基底。类型检查、生产构建、部署 dry-run 和直接调用 Worker 的路由验证通过。全量 Worker 测试、真实 dev/preview 浏览器验收及四张截图受沙箱限制，验收仍有缺项。

## 根因与证据

简报记录生产 `/`、`/home` 返回 Worker 的 JSON `NOT_FOUND`，而 `/api/bootstrap` 返回 200。代码中 React Router 已定义 `/` 和 `/home`，根路径按会话角色跳转。基底构建和 Wrangler dry-run 也确认生成的部署配置绑定了 `dist/client`，其中有 `index.html`。

故障点在 Hono 的 SPA fallback。它通过 `ASSETS.fetch('/index.html')` 取应用壳。Cloudflare Assets 默认的 HTML 规范化把该请求重定向到 `/`，而 fallback 仅接受 `shell.ok`，随即返回 JSON 404。用仓库安装的 Miniflare 资源解析逻辑、构建产物和本地 D1 接口桩，对比了基底和修复后的 Worker。资源请求 `/index.html` 得到 307。基底 Worker 对 `/`、`/home`、`/home/` 的 HTML GET 返回 404，修复后均返回 200 HTML，HEAD 均返回 200 空响应体。未知 API 和裸 `/s` 两项仍返回非 HTML 404。该复现直接调用 Worker，生产自定义域名的入口和已部署版本的配置仍待部署环境验证。[Cloudflare HTML 资源路由](https://developers.cloudflare.com/workers/static-assets/routing/advanced/html-handling/) · [Assets 绑定响应契约](https://developers.cloudflare.com/workers/static-assets/binding/)

## 修改清单

| 文件 | 修改 |
| --- | --- |
| `worker/app.ts` | SPA fallback 从规范化后的 `/` 取壳。首页路径的通用 GET/HEAD 探测也返回壳 |
| `wrangler.jsonc` | 显式将 `/`、`/home`、`/home/` 交给 Worker，统一使用首页 fallback |
| `src/features/user/HomePage.tsx` | 首页标题下展示公告轮播。新增快捷订阅，统一模式读取订阅页同一接口返回的 `subscriptionUrl`，沿用脱敏显示、复制、格式 URL 生成和现有客户端导入弹窗。兼容模式复用现有主链接与平台顺序逻辑 |
| `src/styles/pages-user-d.css` | 使用现有主题变量为快捷订阅排版，沿用移动端触控尺寸 |
| `development/tests/worker/spa-fallback.test.ts` | 增加首页和通用探测的路由回归用例 |
| `development/tests/browser/user-subscriptions.spec.ts` | 扩展原订阅流程，新增首页四种视口及主题、复制结果、导入 URL、公告详情和空公告断言 |
| `REPORT_HOME_FIX.md` | 根因、验证结果、截图目标和交付状态 |

## 公告结论

**已有，直接复用。** 管理员在 `/operations/notices` 发布和管理公告，使用 `/api/admin/notices`。首页从 `/api/notices` 读取可见公告，沿用 `NoticeCarousel`，点击标题进入相应公告详情。空列表时该组件返回 `null`，首页标题直接接后续内容，没有公告占位或空状态卡。本次无数据库迁移、无新增依赖，订阅页 UI 文件未改动。

## 验证结果

所有检查均在无 `.dev.vars` 的目录运行。依赖复用现有版本，从只读链接目标临时复制到可写目录供工具生成缓存，原依赖链接交付时恢复。

| 检查 | 结果 |
| --- | --- |
| `npm run check` | 退出码 0，类型和 lint 均为 0 错误，lint 报仓库已有警告 |
| `npm run build` 与 `wrangler deploy --dry-run` | 均通过，生成的部署配置包含客户端资源目录和首页路径规则 |
| 全量 `npm test` | 基底和当前均为 0 通过、0 跳过、77 个 Worker 池启动错误，实际用例未执行。沙箱拒绝监听 `127.0.0.1`，报 `listen EPERM` |
| 无套接字前端与路由子集 | 19 个文件，274 通过、0 失败、0 跳过 |
| 无套接字订阅子集 | 基底与当前均为 8 通过、5 失败、0 跳过。失败用例与断言一致，见下方 |
| Playwright | 1 个测试可发现，含 4 个首页截图步骤。0 通过、0 个用例执行失败、1 个前置服务启动失败，4 个截图步骤均未执行。Chromium 独立启动探测同时遇到 `setsockopt: Operation not permitted` 和 `SIGTRAP` |
| 本地 dev / preview | Cloudflare Vite 插件在枚举本地网络接口时均报 `uv_interface_addresses` 权限错误。应用壳有直接 Worker 对比证据，快捷订阅、公告展示和空态的真实浏览器联调仍待执行 |

订阅子集的 5 项基底失败为池订阅通用输出（500 对比预期 200）、到期停用和续期（500 对比 404）、只读的公开过期判定（500 对比 410）、现有分享存储用例（分享范围不可用）、模板草稿客户端规则提供者用例（缺少预期的规则 URL）。

### Playwright 截图

目标路径为 `screenshots/home-fix/mobile-light.png`、`screenshots/home-fix/mobile-dark.png`、`screenshots/home-fix/desktop-light.png`、`screenshots/home-fix/desktop-dark.png`。本次实际生成 0 张。浏览器测试覆盖 390 × 844 和默认桌面大小，以及各自的浅色和深色主题。

## 提交与遗留

原工作树链接的 Git 元数据在工作区外，`git add` 创建 `index.lock` 时收到只读文件系统错误。交付提交落在工作树内可写副本 `.worktrees/home-fix-delivery` 的本地 `task/home-fix` 分支，父提交为 `76011dd`。协调员可用 `git -C .worktrees/home-fix-delivery format-patch -1 HEAD` 取回该提交。原目录保留同样的代码和报告修改。未推送、未部署、未接触生产数据。

验收缺项为全量 Worker 测试、dev/preview 端到端验证和四张截图。真实客户端应用的唤起也尚未验证。

HOME-FIX-DONE
