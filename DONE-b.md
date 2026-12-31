# B 线交付

分支 `task/url-sidebar`，基于 `502d9158`

## 导航

- 侧栏常驻展开五个板块。管理含概览、套餐、用户、上游、设置。用户管理含邀请、回收站、工单、兑换码。节点含节点目录。内容与分发含公告、知识库、客户端下载、订阅分发。记录与通知含通知中心、操作记录、审计日志
- 设置页的「更多」抽屉及相关页面上的重复设置导航已移除。用户管理菜单中的页面入口迁至侧栏，批量任务仍在用户页
- 管理员移动端复用桌面侧栏组件。抽屉覆盖全高，头像菜单固定在底部，长列表独立滚动。点击链接、遮罩、关闭按钮或按 Esc 可关闭抽屉。桌面顶部导航偏好下，五个主入口仍在顶部，其余板块常驻侧栏
- 全站排查了「更多」、折叠区和下拉入口。概览运行状态、站点高级表单字段、列表筛选、行操作和批量操作属于当前页面的内容或操作，继续留在原页面

## 管理员页面路径

| 功能 | 旧路径 | 新路径 |
| --- | --- | --- |
| 概览 | `/dashboard`、`/admin`、`/system/status` | `/admin` |
| 套餐列表、详情 | `/plans`、`/plans/:id`、`/delivery/templates` | `/admin/plans`、`/admin/plans/:id` |
| 兑换码 | `/delivery/redemptions`、`/users?panel=codes` | `/admin/redeem-codes` |
| 用户列表、详情 | `/users`、`/users/:id` | `/admin/users`、`/admin/users/:id` |
| 邀请、回收站 | `/invites`、`/users/recycle-bin` | `/admin/users/invites`、`/admin/users/recycle-bin` |
| 工单列表、详情 | `/delivery/tickets`、`/delivery/tickets/:id` | `/admin/tickets`、`/admin/tickets/:id` |
| 上游 | `/operations/providers`、`/operations` | `/admin/upstream` |
| 远程订阅 | `/catalog/sources`、`/operations/providers?view=sources` | `/admin/upstream?view=sources` |
| 节点目录 | `/catalog/nodes`、`/catalog` | `/admin/nodes` |
| 公告 | `/operations/notices`、`/system/notices` | `/admin/notices` |
| 知识库 | `/kb/manage` | `/admin/knowledge` |
| 客户端下载管理 | `/catalog/apps`、`/system/app-downloads` | `/admin/downloads` |
| 订阅分发 | `/operations/distribution`、`/system/distribution`、`/system/domain` | `/admin/distribution` |
| 面板域名 | `/system/distribution?domainKind=panel` | `/admin/settings/site?siteTab=domains` |
| 通知中心 | `/notifications`、`/notifications/deliveries`、`/system/notifications` | `/admin/notifications` |
| 通知设置 | `/notifications/{policies,channels,templates}` | `/admin/notifications/{policies,channels,templates}` |
| 操作记录、详情 | `/activity-events`、`/activity-events/:id` | `/admin/activity`、`/admin/activity/:id` |
| 审计日志 | `/audit-logs` | `/admin/audit` |
| 注册设置 | `/system`、`/system/registration` | `/admin/settings/registration` |
| 邮件设置 | `/system/mail`、`/system/admin-mail` | `/admin/settings/mail` |
| 站点设置 | `/system/site` | `/admin/settings/site` |
| 用户端设置 | `/system/user-settings`、`/system/user-navigation` | `/admin/settings/users` |
| 首页快捷入口配置 | `/system/home-shortcuts`、`/system/user-settings?tab=home-shortcuts` | `/admin/settings/users#user-settings-home` |
| MCP 管理及审批 | `/system/agent` | `/admin/settings/mcp` |
| 管理员账户安全 | `/account` | `/admin/account` |

`/system/templates` 跳至 `/admin/plans`。原有 `/system?section=…`、`/system?tab=…` 和 `/system#…` 也按上表分发。页面跳转使用替换历史记录，保留编码后的 ID、未消费的查询参数和锚点。已更新站内链接、MCP 审批页面链接、菜单高亮和详情面包屑

## 用户、公开和开发页面路径

| 功能 | 旧路径 | 新路径 |
| --- | --- | --- |
| 首页、订阅、节点、公告 | `/home`、`/subscriptions`、`/nodes`、`/notices` | 同左 |
| 工单列表、详情 | `/tickets`、`/tickets/:id` | 同左 |
| 知识库列表、详情 | `/kb`、`/kb/:id` | `/knowledge`、`/knowledge/:id` |
| 客户端下载 | `/apps` | `/downloads` |
| 个人中心、安全、通知偏好 | `/me`、`/me/security`、`/me/notifications` | 同左 |
| 个人中心旧入口 | `/account` | `/me` |
| 我的套餐列表、详情 | `/me/plans`、`/me/plans/:instanceId`、`/me/redemption` | `/me/plans`、`/me/plans/:instanceId` |
| 我的订阅旧入口 | `/me/subscription`、`/me/subscriptions` | `/subscriptions` |
| 按状态分发 | `/`及未匹配路径 | 管理员 `/admin`、用户 `/home`、未登录 `/login` 或 `/setup` |
| 登录、注册、初始化、邀请 | `/login`、`/register`、`/setup`、`/invite/:token` | 同左 |
| 开发模式组件示例 | `/__examples/patterns/:pattern` | 同左 |

订阅下载、API、Webhook、MCP 协议端点保留现有路径

## 验收

- `npm run check` 通过
- `npm test` 全量通过，157 个文件，1509 项通过，1 项跳过
- Playwright 共 38 个相关用例通过，覆盖移动抽屉、管理员桌面导航、通知中心、用户目录，以及 320／390／767px 下的抽屉滚动
- [390px 收起](shots-b/390-settings.png)、[展开](shots-b/390-drawer-open.png)、[滚动到审计日志并高亮](shots-b/390-drawer-audit.png)
- [768px](shots-b/768-settings.png)、[1280px](shots-b/1280-settings.png)、[1920px](shots-b/1920-settings.png) 的侧栏完整可见，四档均通过页面横向溢出检查
