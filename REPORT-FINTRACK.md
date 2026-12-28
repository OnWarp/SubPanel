# SubPanel FinTrack 布局优化

分支 `task/fintrack-layout-20261228`，起点 `origin/main 9493088`。本报告留在工作树，不提交。未合并、部署或操作生产环境。测试只在回环地址使用临时 D1 和本地测试账号，未读取线上节点或订阅链接。

## 盘点与范围

- 应用壳由 AppShell、AdminNavigation、AdminAccount、UserCenter、UserMobileDock 组成。桌面侧栏、顶部导航、移动抽屉和移动底栏共用路由定义。用户侧栏是首页、订阅、节点、我的四个平级入口，保持平级。
- PageFrame 为 PageHeader、SearchInput 和工具栏提供插槽。PageContainer、ListPage、ListResults、SettingsPage、DetailPage 承载内容。SectionTabs 下已有 ModuleTabs、DetailTabs、SettingsTabs，另有 SegmentedControl 和页面选择器。
- 数据展示已有 SectionCard、SectionHeading、DataTable、StatCard、QuickEntryCard、StatusBadge、StatusPill、EmptyState、Skeleton。总览有专用 OverviewSummary，用户套餐有 PlanCard。表单、提示及操作继续用 FormField、Select、HintTip、Button、Dialog。
- 管理端覆盖路由清单包括概览，节点与来源，套餐列表与详情、兑换码，用户列表与详情、邀请、回收站，操作记录与详情，通知中心，工单与详情、公告、知识库、客户端下载、用户端设置、订阅分发，注册、邮件、站点、MCP、审计日志、账户安全。模板旧入口沿用跳转。
- 用户端包括首页、订阅、节点、我的、个人设置、我的套餐及详情、公告、知识库及文章、工单及详情、客户端下载。公共入口包括初始化、登录、注册、邀请。登录卡已有桌面圆角、移动全幅与胶囊按钮，保持原结构。
- 通知中心仍只展示通知，设置仍在右上抽屉。头像区和主题菜单、移动底栏、下拉与勾选、设置表单列、空态沿用原实现。盘点按路由和共享实现进行，截图仅覆盖下列六个代表页面。

## 变更文件

- `src/app/AppShell.tsx`、`navigation.ts`、`navigation-counts.ts` 复用分组，增加可键盘操作的标题、展开语义、localStorage 记忆和数字徽章。收成 68px 后全部入口仍可用，展开恢复先前选择。套餐使用层叠图标。
- `src/features/catalog/NodesPage.tsx`、`plans/PlansPage.tsx`、`accounts/UsersPage.tsx` 只从已成功返回的目录、无筛选套餐、无筛选非回收站用户结果取总数。零值可见。计数保存在当前壳内存中，首次读取前不显示，其他页面修改后可能要重新打开列表才更新。无新增 API 或数据写入。
- `src/ui/PageFrame.tsx`、`page-header-slots.ts`、`PageHeader.tsx`、`patterns/ListPage.tsx`、`SectionTabs.tsx` 和 `src/features/accounts/UserManagementPage.tsx` 增加桌面二级路径、同行短副标题和模块入口图标。面包屑独立于原顶栏，保留现有返回入口。小于 1280px 收起副标题，小于 768px 隐藏路径。
- `src/features/dashboard/DashboardPage.tsx`、`overview.css` 让加载占位与实际指标共用网格、图标、标签、主值位置。待处理项计数表示有待处理事项的类别数。原操作、跳转目标和可访问名称保留。
- `src/ui/StatCard.tsx`、`src/features/user/HomePage.tsx`、`src/styles/pages-user-d.css` 增加语义图标，服务摘要内部使用分隔线。复用首页统计布局。
- `src/features/plans/MyPlansPage.tsx`、`src/styles/pages-plans-me.css` 将用户套餐按类目、状态、名称、节点数、日期和详情入口分层。固定卡宽，窄屏让位给容器。
- `src/styles/app.css`、`admin-navigation.css`、`content-ui.css` 统一品牌、分组、竖线、42px 行高、胶囊、页面内边距和圆角。保留现有中性色、主题变量、无阴影和内容最大宽度。
- `development/tests/browser/shell-nowdex-shots.spec.ts` 新增跨节点、套餐、用户的标题、路径及正文坐标断言，检查分组刷新持久化、收起侧栏宽度、链接与计数。

## 对比截图

位于 `/data/workspace/subpanel-fintrack-shots/shots-before/` 和 `/data/workspace/subpanel-fintrack-shots/shots-after/`，不提交。每组为 1440×900 和 390×844，各含 dashboard、catalog-nodes、plans、users、system-registration、home。文件名前缀为视口宽度。测试数据环境中的空目录和空套餐为真实空态。
