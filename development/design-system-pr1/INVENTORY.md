# 组件使用与 CSS 对照

源码基底为 46f650d4e9765638fd7d486f88867fb80976ad7d。以下数值来自 CSS 声明。视口约束、换行和表格行高需用浏览器生成的 layout.json 确认。

| 页面 | 公共组件 | 源元素与布局 | 操作顺序和窄屏布局 |
| --- | --- | --- | --- |
| /users，UserManagementPage 与 UsersPage | PageContainer(list)、工作区 PageHeader、ModuleTabs、Button、FilterBar、SearchInput、FormSelect、DataTable、BatchToolbar、StatusBadge；首节为原生 section | .content-page 上限 1440px；.workspace-topbar h1 到 .content-stack 跨标签；表格声明行高 48px；窄屏 tr 为块布局，内边距 --space-3，行高随内容变；.usr-person 次要文字间距 2px | 批量任务 → 邀请用户，标签下方右对齐可换行。条目菜单用 Button as="summary"，菜单项、到期清除及部分弹窗按钮直接组合 |
| /system/user-navigation，SystemPage 与 UserNavigationSection | PageContainer(list)、工作区 PageHeader、ModuleTabs；编辑区 Section、离开确认 Dialog | .content-page 上限 1440px；.workspace-topbar h1 到 .content-section 跨标签；.user-navigation-editor 桌面双列、窄屏单列，gap 为 --space-5。li 最小 48px，名称与同行 small 用 --space-2 的 flex gap，末项提示另有 auto margin | 上移 → 下移 → 移除；“我的”固定末位。添加在列表下，预览在右列或窄屏下一行；保存 → 恢复默认在编辑器后。编辑和冲突操作直接组合按钮 |
| /me/plans/:instanceId，MyPlanDetailPage | PageContainer(detail)、内联 PageHeader、DetailList、LoadingState、ErrorState，成员／激活／流量为业务部件 | .content-page 上限 1200px；.upd-plans.page-stack 桌面 760px，窄屏取消内层上限。标题与 .upd-plan-detail 之间有 --space-4 栈间距，窄屏标题后另有独占行的兑换操作。期间与说明使用 --space-2 | 返回我的套餐 → 兑换套餐；业务区块后为复制此套餐链接 → 查看此套餐订阅。页尾动作组可换行，位置取决于可用宽度 |

测量选择器记录标题、首节、行、主操作、次要文字和操作顺序。三个样本分别测用户名与次要信息、同行“固定末位”提示、套餐期间与描述。常规表单帮助文字由 src/ui/FormField.tsx 与共享样式维护，用户导航样本没有普通输入框。

src/app/AppShell.tsx 创建一份 PageFrame。PageFrame 提供工作区和标题／动作插槽。PageHeader 经 page-header-slots 传送到工作区，套餐详情显式选用 inline。UserNavigationSection 调用 resolveUserNavigation 和 UserMobileDock；预览为无交互 span，正式底栏为链接。版本、草稿、排序、数量限制、能力过滤、恢复和离开确认归业务代码。

## 直接 JSX 使用分布

- **Button**　Accounts 的 AccountPage、EmailBindChangeForm、UserManagementPage、UserProfileSettings、UsersPage；Catalog 的 NodesPage；Delivery 的 EntitlementTemplatesPanel、LegacySubscriptionsPage、MySubscriptionsPage、UserSubscriptionPlan；Plans 的 MyPlansPage；Shares 的 SharePage；System 的 InviteCodesSection；User 的 MinePage。Button 支持 primary、secondary、ghost、danger、loading、链接和 summary；加载态禁用原生按钮并标记 busy。
- **直接组合按钮类名的页面**　LoginPage、RegisterPage、SetupPage、UsersPage、ActivityPage、两个 AppsPage、GroupsPage、NodesPage、SourcesPage、DashboardPage、AdminSharesPage、LegacySubscriptionsPage、MySubscriptionsPage、AdminKbPage、MyPlanDetailPage、MyPlansPage、PlansPage、RedeemCodesPage、AdminRedemptionsPage、SharePage、SystemPage、AdminTicketDetailPage、AdminTicketsPage、TicketDetailPage、TicketsPage、HomePage、MinePage、MyNodesPage。UserNavigationSection 也直接组合。混用页面列在两处。
- **PageContainer 和 PageHeader**　AccountPage、UserDetailPage、UserManagementPage、ActivityPage、AuditLogsPage、Catalog 的 AppsPage、GroupsPage、NodesPage、SourcesPage、DashboardPage、AdminSharesPage、EntitlementTemplatesPanel、MySubscriptionsPage、AdminKbPage、KbArticlePage、KbPage、NoticesPage、MyPlanDetailPage、MyPlansPage、PlansPage、RedeemCodesPage、AdminRedemptionsPage、AdminNoticesPage、SystemPage、AdminTicketDetailPage、AdminTicketsPage、TicketDetailPage、TicketsPage、HomePage、MinePage、MyNodesPage。TemplatesSection 另外直接调用 PageHeader。
- **Section**　AccountPage、UserSubscriptionPlan、AdminKbPage、PersonalRedemptions、AdminMailSection、DomainSettingsSection、InviteCodesSection、NotificationSection、ShareSettingsSection、SystemPage、UserNavigationSection。

## CSS 与 src/styles/tokens.css 差项

| 当前声明 | 对照 |
| --- | --- |
| content-ui.css 的 list/detail/form 1440/1200/840px 及 pages-plans-me.css 的内层 760px | --size-content-max 为 1080px，用于旧工作区边距公式。以上各宽度缺少对应角色 |
| content-ui.css 的容器 gap 24px、Section gap 12px、DetailList gap 8px、工作区 clamp 16–32px | 24/12/8px 已有 --space-page-module、--space-3、--space-2。--space-page-inline 桌面下限是 24px，工作区公式下限为 16px |
| content-ui.css 的 --sp-table-row-height: 48px，user-navigation.css 的行最小高度 48px | 已有 --size-table-row: 48px。两处分别用于表格和设置列表 |
| pages-users.css 的主次文字间距 2px；content-ui.css 的内联 H1 24/32px 与 H2 16/24px | 缺少对应微间距和标题尺寸语义。字重 600 已有 --weight-strong，工作区标题另用 --font-page-title |
| content-ui.css 浅色 --content-bg #fafafa、文字 #171717/#666、分隔线 #e5e5e5；主按钮再混 10% 黑色 | 暗色作用域映射到全局表面、文字及边框。浅色全局角色已有 --color-canvas、--color-text、--color-text-muted、--color-border，数值不同。主按钮背景公式与 --color-primary-hover 不同 |
| pages-plans-me.css 套餐卡桌面内边距 18px 20px，窄屏 16px | 桌面值无直接对应。窄屏已有 --space-4 |
| user-navigation.css 的预览宽 400px、内边距 6px 10px、项目高 54px、gap 5px、字号 13px | 预览尺寸属专用结构，正式底栏在 app.css 重复 54px 和 5px；13px 已有 --font-body |

## 评审标记

工具栏、单标题、分区层次及详情摘要供 Roye 首批确认。用户行菜单、底栏预览及套餐成员／节点组属于业务区块。窄屏主操作遮挡是方案举例，仍需浏览器确认。编辑器和正式底栏分别维护外观尺寸，是源码已确认的漂移风险。
