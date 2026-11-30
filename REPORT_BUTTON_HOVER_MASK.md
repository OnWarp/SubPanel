# 按钮 hover／点按遮罩排查报告

基线为 `5946692180d8f47198e3db4b1b4cf591cf0ed17a`。原 worktree 的 Git 元数据只读，`git fetch origin main` 无法写入 FETCH_HEAD。改在 `/data/tmp/button-mask/checkout` 执行，直连 GitHub 时 DNS 解析失败。通过 GitHub 连接器读取远端 main，确认其指向同一提交，临时克隆快进检查结果为 `Already up to date.`。

## 复现和定位

Vite dev 和仓库的 Playwright 页面测试均在 Cloudflare 插件调用 `uv_interface_addresses` 时被沙箱拦截。去掉 Worker 插件的临时前端构建成功，但 Playwright 直接启动系统 Chromium 遇到 `setsockopt: Operation not permitted`，以禁用 crash reporter 等参数重试后仍因 `shutdown: Operation not permitted` 退出。

| 页面 | 静态排查线索 | 浏览器结果 |
| --- | --- | --- |
| 系统设置的注册、邮件、运行状态和审计日志 | 检查共享普通／图标按钮和弹窗 backdrop | 浏览器未启动，逐按钮结果未知 |
| 系统设置的订阅分发 | 检查共享按钮与 `src/styles/pages-delivery.css`。该文件的表格单元格 `::before` 用于移动端表格标签 | 浏览器未启动，逐按钮结果未知 |
| 概览 | `src/styles/pages-admin.css` 中 `.adm-stat:hover` 改边框颜色，共享按钮另有底色规则 | 浏览器未启动，逐按钮结果未知 |
| 列表页（节点、来源、分组、订阅、分享、计划、用户、邀请、回收站、工单、公告、知识库、客户端） | 检查共享按钮、分页、行 hover 和菜单 | 浏览器未启动，逐按钮结果未知 |

`src/styles/app.css:14` 的 `.button:active:not(:disabled)` 缩放按钮，后面的 `.button.*:hover:not(:disabled)` 和 `.icon-button:hover:not(:disabled)` 直接改底色。这些 hover 规则缺少输入能力判断，触屏粘滞是待实测的候选原因。另有 `src/styles/app.css:344` 的 `.admin-mobile-dock` 背景模糊，以及 `src/styles/components.css:359` 的 `.sp-dialog::backdrop`。现有证据无法将任一选择器确认为反馈中的遮罩根因。

按简报的复现门槛，本次只交付排查报告。hover 前／中／后、触屏点按后和禁用／选中／危险态均未能生成截图或完成视觉复验。

## 基线验收

临时克隆通过逐项符号链接复用现有依赖，构建缓存留在 `/data`。报告为本次唯一交付变更。

| 检查 | 59466921 实跑 |
| --- | --- |
| `npm run check` | 通过。按默认 Wrangler 环境检查类型声明 |
| `npm test` | Worker 测试在监听 `127.0.0.1` 时遇到 `EPERM`，无可报告计数 |
| `vitest run --config development/vitest-pages-node.config.ts` | 14 个文件，189 项通过 |
| `node development/test-pages-offline.mjs` | 3 项通过 |
| `npm run test:e2e` | Vite dev 启动失败，无页面测试计数 |
| `npm run build` | 通过，有前端 chunk 大小提示 |

日志见 `/data/tmp/button-mask/base-*.log` 和 `chrome*.log`。

## Bundle 交付

`/data/button-hover-mask.bundle` 的锁文件创建因只读文件系统失败。备用交付文件为 `/data/tmp/button-mask/button-hover-mask.bundle`，包含 `task/button-hover-mask`，前置提交为 `59466921`。

`git bundle verify --quiet` 输出如下。

```text
/data/tmp/button-mask/button-hover-mask.bundle is okay
```

CODEX_BUTTON_MASK_DONE
