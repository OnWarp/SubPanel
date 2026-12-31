# 管理员板块标签页

在 `task/section-tabs` 上从 `eee83fdd` 实现。桌面侧栏和移动抽屉按下表顺序显示八个主入口。顶部导航布局由顶栏承载概览、套餐、用户、上游、设置，旁侧承载节点、内容、记录，每个主入口只出现一次。

| 主入口 | 默认 URL | 页眉标签及目标 |
| --- | --- | --- |
| 概览 | `/admin` | 概览精确匹配 |
| 套餐 | `/admin/plans` | 直接入口 |
| 用户 | `/admin/users` | 用户 `/admin/users`、邀请 `/admin/users/invites`、回收站 `/admin/users/recycle-bin`、工单 `/admin/tickets`、兑换码 `/admin/redeem-codes` |
| 上游 | `/admin/upstream` | 原有 Mitce、远程订阅 |
| 节点 | `/admin/nodes` | 直接入口 |
| 内容 | `/admin/notices` | 公告 `/admin/notices`、知识库 `/admin/knowledge`、客户端下载 `/admin/downloads`、订阅分发 `/admin/distribution` |
| 记录 | `/admin/notifications` | 通知中心 `/admin/notifications`、操作记录 `/admin/activity`、审计日志 `/admin/audit` |
| 设置 | `/admin/settings/registration` | 原有注册设置、邮件设置、站点设置、用户端设置、MCP |

用户、内容和记录共用 `PageHeader` 的导航槽与 `SectionTabs` 的 `settings` variant，沿用胶囊高亮和移动端横向滚动行为。三组标签统一采用文字，设置图标和上游选择器沿用原有呈现。当前页标签使用 `aria-current="page"`，对应板块入口使用 `aria-current="location"`。最具体的子路径优先匹配，用户详情和工单详情归属用户板块，活动详情和通知设置归属记录板块。面包屑使用主入口或详情所属列表的名称和 URL。

操作记录原有的类别切换移到列表筛选上方，通知设置按钮移到页眉操作区。旧侧栏分组及其标题样式已移除。管理员路由、旧链接兼容和用户端导航继续沿用现有定义。

`navigation-counts` 只有套餐、用户、节点三个来源，三者都是保留的主入口。徽标继续挂在这些入口上，顶部导航布局中套餐和用户徽标显示在顶栏，节点徽标显示在侧栏。三个板块的页签均不重复显示徽标。

## 截图

`shots-section-tabs/` 共 12 张。390px 页面为 390 × 844，1280px 页面为 1280 × 900，桌面侧栏单独裁切。已目视核对主入口、胶囊位置和选中态，并与设置及上游页对照。

| 内容 | 390px | 1280px |
| --- | --- | --- |
| 导航 | [移动抽屉](shots-section-tabs/390-navigation.png) | [桌面侧栏](shots-section-tabs/1280-navigation.png) |
| 用户 | [用户](shots-section-tabs/390-users.png) | [用户](shots-section-tabs/1280-users.png) |
| 内容 | [客户端下载](shots-section-tabs/390-content.png) | [客户端下载](shots-section-tabs/1280-content.png) |
| 记录 | [审计日志](shots-section-tabs/390-records.png) | [审计日志](shots-section-tabs/1280-records.png) |
| 设置对照 | [注册设置](shots-section-tabs/390-settings.png) | [注册设置](shots-section-tabs/1280-settings.png) |
| 上游对照 | [上游](shots-section-tabs/390-upstream.png) | [上游](shots-section-tabs/1280-upstream.png) |

## 验证

- Chromium + 本地 D1 在 390px 和 1280px 实测 12 个目标页面的直达、刷新、标签顺序、URL 和唯一高亮。另在 390px 放大标签文字触发溢出，确认当前项自动滚入视野且胶囊轨道可以横滑。
- `admin-frontend`、`admin-mobile-drawer`、`mobile-nav`、`notification-center`、`user-navigation-settings` 的受影响集共 50 项通过。组合运行 49 项通过，工单详情用例因同名的一级和二级标题触发严格定位失败，限定到一级标题后单独重跑通过。首轮邀请码用例在保存仍进行时点击完成，补上等待后通过。滚动用例使用支持的 390px 视口验证。
- 补充运行 `admin-list-actions`、`simplify-b` 和 `auth` 的手机管理员导航用例，共 7 项通过。另实测用户详情、工单详情、客户端下载和审计日志的面包屑目标，以及桌面切换布局后套餐、用户、节点徽标各出现一次。
- 已知基线失败为 `admin-frontend` 的 “continues batch refresh after failure and timeout, keeping the previous nodes”。任务分支和原始 `eee83fdd` 分别实跑，均在 `Unavailable source` 行找不到节点数为 `1` 的单元格。上述 50 项的复验仅排除了这一个已复现的基线用例。
- Wrangler 用临时密钥和本地 D1 的迁移及就绪标志运行浏览器测试，任务工作树的临时 `.dev.vars` 已清除。

- `npm run check` 在清除临时密钥后通过。Wrangler 类型检查、TypeScript 和静态检查均返回成功，输出包含仓库原有的 lint 警告。
- `npm test` 全量在无 `.dev.vars` 的隔离工作树通过，共 157 个测试文件，1511 项通过、1 项跳过。首轮和浏览器测试并行时，`catalog-import` 的临时缺少加密材料用例失败。原始基线单跑该文件 27 项通过，隔离全量复验也通过。任务工作树单跑 `navigation-structure` 共 115 项通过。

## 遗留

远程订阅批量刷新基线用例的节点数断言仍失败，复现结果见上。交付范围为任务分支及随分支提交的截图。
