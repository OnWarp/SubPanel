# 管理员工作区铺满核查

## 容器和边界

`src/app/router.tsx` 将管理员页面交给 `AppShell`。`src/app/AppShell.tsx` 根据账号角色给外层添加 `.admin-layout`，`src/ui/PageFrame.tsx` 渲染直属的 `.workspace`，其中包含页头和独立滚动区 `.workspace-content`。

| 共用容器的页面 | 路由 |
| --- | --- |
| 总览 | `/dashboard` |
| 节点管理 | `/catalog/{nodes,sources,groups,apps}` |
| 套餐与用户 | `/plans`、`/plans/:id`、`/users`、`/users/:id`、`/users/recycle-bin`、`/invites` |
| 记录 | `/activity-events/:id?`、`/audit-logs` |
| 运营 | `/delivery/redemptions`、`/delivery/shares`、`/delivery/tickets`、`/delivery/tickets/:id`、`/operations/notices`、`/kb/manage` |
| 系统和账号 | `/system`、`/system/:section`、`/account` |
| 管理员可访问的共用路由 | `/apps`，以及启用时的开发示例路由 |

桌面侧栏默认宽 216px，折叠后宽 56px，工作区从其后的 14px 网格列间距结束处开始。桌面顶部导航占据独立网格行，工作区使用下一行。移动端（小于 768px）使用页头内的抽屉按钮，管理员不渲染用户端底栏，也不设置 `data-mobile-bar`。移动工作区滚动内容底部已有 `16px + safe-area-inset-bottom` 内边距及安全区滚动留白，移除的是容器外边距。用户端用于计算悬浮底栏覆盖量的 `--workspace-bottom-gap` 在管理员移动端不参与计算。

## 几何与阴影

以下是依据 CSS 层叠和令牌推导的预期值，单位 px，坐标顺序为 `(x, y, width, height)`。适用于总览和节点页及浅深主题，仍需浏览器实测。顶部导航数字使用其 48px 最小高度，实际应以导航的底边为准。

| 视口和模式 | 基线推导 | 修改后预期 | 外边距变化 |
| --- | --- | --- | --- |
| 390 × 844 移动抽屉 | (8, 8, 374, 828) | (0, 0, 390, 844) | 四边 8 → 0 |
| 1440 × 900 桌面展开侧栏 | (230, 0, 1210, 900) | (230, 0, 1210, 900) | 0 |
| 1440 × 900 桌面折叠侧栏 | (70, 0, 1370, 900) | (70, 0, 1370, 900) | 0 |
| 1440 × 900 桌面顶部导航，浮动偏好 | (0, 62, 1440, 838) | (0, 48, 1440, 852) | 上 14 → 0 |
| 1440 × 900 桌面顶部导航，浮动偏好且记忆了侧栏折叠 | 折叠列选择器优先，两个直接子元素可落在同一网格行 | 与普通顶部导航对齐 | 上 14 → 0 |
| 1440 × 900 桌面顶部导航，inset 偏好 | (0, 62, 1440, 838) | (0, 62, 1440, 838) | 上 14 |

移动端基线下通用 `.workspace` 规则是 `margin: 8px` 与 `height: calc(100svh - 16px)`；管理员移动规则已声明 `box-shadow: none`。桌面管理员规则声明 `height: auto`、`align-self: stretch`、`margin: 0` 和 `box-shadow: none`，顶部导航原先再加 14px 上边距。工作区没有 CSS `max-width` 声明，滚动容器的 `max-width` 为 `none`。以上为静态核查。浏览器无法启动，尚未记录 computed `box-shadow`，所以无法给出截图中「阴影感」来源的实测结论。

## 候选例外

- `REPORT_TOPBAR_FILL.md` 及原有 `topbar-fill.spec.ts` 表明顶部导航下方 14px 间距曾是设计选择。按本次默认铺满要求，浮动偏好取消该间距，明确排除在改动范围外的 inset 偏好保留它。
- `src/styles/content-ui.css` 为内层 `.content-page` 的列表、详情和表单分别设定 1440px、1200px、840px 最大宽度。它们位于滚动区内部，外层 `.workspace` 仍可铺满，故未改内层宽度。没有按页面豁免工作区。
- 已核对两条并行线的分支差异及工作树改动。当前修改文件与它们没有重叠。


## 浏览器实测结果（执行代理补记，2026-12-02）

采集脚本 `shots/capture-admin-workspace.spec.ts`（600 秒超时、逐张落盘）在基线 `2e60702`
与本分支各跑通 1 次，各 24 张截图，`measurements.jsonl` 共 48 行。以下为实测值，
单位 px，坐标顺序为 `(x, y, width, height)`，两主题、两页面（总览 `/dashboard`、节点
`/catalog/nodes`）结果一致；全部 `box-shadow` 实测皆为 `none`。

| 视口和模式 | 改前实测 | 改后实测 | 结论 |
| --- | --- | --- | --- |
| 390 × 844 移动抽屉 | (8, 8, 374, 828)，margin 8px | (0, 0, 390, 844)，margin 0px | 铺满 |
| 1440 × 900 桌面展开侧栏 | (230, 0, 1210, 900)，margin 0px | (230, 0, 1210, 900)，margin 0px | 本已铺满，未变 |
| 1440 × 900 桌面折叠侧栏 | (70, 0, 1370, 900)，margin 0px | (70, 0, 1370, 900)，margin 0px | 本已铺满，未变 |
| 1440 × 900 桌面顶部导航，浮动偏好 | (0, 62, 1440, 838)，margin-top 14px | (0, 48, 1440, 852)，margin 0px | 铺满（上沿贴住导航底边） |
| 1440 × 900 桌面顶部导航，浮动偏好且记忆了侧栏折叠 | (70, 14, 1370, 500.77)（总览）/(70, 14, 1370, 335)（节点） | (0, 48, 1440, 852)，margin 0px | 改前为布局缺陷（工作区与折叠侧栏列挤在同一网格行，高度被压扁，截图可见顶部导航叠在内容中间）；改后与普通顶部导航一致 |
| 1440 × 900 桌面顶部导航，inset 偏好 | (0, 62, 1440, 838)，margin-top 14px | (0, 62, 1440, 838)，margin-top 14px | 有意保留（见下例外），未变 |

## 例外（仅一项，有依据）

- 顶部导航 inset 偏好保留 14px 上边距：`REPORT_TOPBAR_FILL.md` 及原有 `topbar-fill.spec.ts`
  表明该间距曾是设计选择；本次只取消浮动偏好的间距，inset 保留原样。改后实测 inset 仍为
  (0, 62, 1440, 838)，与改前一致。
- 内层 `.content-page` 的最大宽度（列表 1440px、详情 1200px、表单 840px）位于滚动区内部，
  外层 `.workspace` 仍可铺满，未改。没有按页面豁免工作区。
- 「阴影感」：容器 `box-shadow` 改前改后实测皆为 `none`，无容器投影；改前移动端与浮动
  顶部导航的边缘感来自外边距露出的画布色差边线，改后随外边距消失。改后截图已肉眼确认铺满。

## 浏览器证据状态

基线与修改后 Playwright 都在本地 Worker 初始化时遇到 `listen EPERM 127.0.0.1`，执行了 0 个用例。直接启动系统 Chromium 和 Playwright Chromium 时，沙箱也分别拒绝了套接字系统调用。前后 PNG 各 24 张、`measurements.jsonl`（48 行）已由执行代理补采，改后截图已肉眼确认铺满。

[采集脚本](shots/capture-admin-workspace.spec.ts) 可在允许启动本地浏览器和 Worker 的环境补采。将脚本临时复制到对应工作树的 `development/tests/browser/admin-workspace-capture.spec.ts`。先在独立的 `2e60702` 基线工作树运行，再在当前改动工作树运行，两次将 `ADMIN_CAPTURE_OUTPUT` 指向本交付工作树的绝对 `shots` 路径。

```sh
ADMIN_CAPTURE_STAGE=before ADMIN_CAPTURE_OUTPUT=/data/workspace/subpanel-admin-large-card-fill/shots \
  node development/test-e2e.mjs admin-workspace-capture.spec.ts

ADMIN_CAPTURE_STAGE=after ADMIN_CAPTURE_OUTPUT=/data/workspace/subpanel-admin-large-card-fill/shots \
  node development/test-e2e.mjs admin-workspace-capture.spec.ts
```

采集会按阶段保存 24 张截图，并按阶段更新根目录的 `measurements.jsonl`。运行结束后移除临时 spec 和本地 `.dev.vars`。补采后需直接检查 `shots/after/` 图片及 computed 阴影数据，再完成视觉验收。
