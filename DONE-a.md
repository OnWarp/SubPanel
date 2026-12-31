# DONE-A · 气泡与内嵌布局

分支 `task/bubble-cards-layout`，仅线 A，未合并或部署

## 右下角气泡盘点

全站使用 `src/ui/Toast.tsx` 和 `src/styles/components.css`，移除旧页级成功及警告消息的固定定位。表单校验、悬停说明、通知列表和浮层菜单留在原位置

| 类型 | 入口 |
| --- | --- |
| 刷新与检测 | 概览、节点来源预览、单个及批量刷新、上游同步、域名验证 |
| 保存与批处理 | 节点与地区、用户、邀请码、公告、操作记录、供应配置、套餐分配与兑换激活 |
| 通知与状态 | 通知中心配置、注册、测试发送、模板预览与恢复、排队、用户通知偏好 |
| 上传 | 站点品牌图片新增已完成数与总数，转入保存，原位显示成功或失败 |
| 成功与失败 | 登录注册、账户与邮箱、安全与找回、审计、客户端、知识库、工单、订阅导入与分发、复制、套餐、系统与域名设置 |

字号 14 → 16px，内边距上右下左 4/4/4/12 → 10/10/10/16px，状态图标 18 → 22px，关闭图标 16 → 18px，最小宽度由内容决定改为 320px，最大 420px，间距 8 → 12px。桌面距右下 20px，手机 12px 加安全区并避开底栏与弹窗页脚，窄屏缩至可用宽度

共用 10px 圆角、深浅色浮层阴影、1px 边框与 3px 状态色边、入场动画及减少动态效果设置。最多三条，成功 3 秒，普通失败 8 秒，鼠标悬停及聚焦暂停，重试和明确要求常驻的失败保留，进行中不超时且无关闭按钮

<details><summary>调用代码清单（相对 src）</summary>

- `app/App.tsx`
- `features/accounts/AccountPage.tsx`
- `features/accounts/EmailBindChangeForm.tsx`
- `features/accounts/LoginPage.tsx`
- `features/accounts/PasswordRecovery.tsx`
- `features/accounts/RegisterPage.tsx`
- `features/accounts/SetupPage.tsx`
- `features/accounts/UserProfileSettings.tsx`
- `features/accounts/UsersPage.tsx`
- `features/activity/ActivityPage.tsx`
- `features/admin/AuditLogsPage.tsx`
- `features/apps/AppsPage.tsx`
- `features/catalog/AppsPage.tsx`
- `features/catalog/NodesPage.tsx`
- `features/catalog/SourcesPage.tsx`
- `features/dashboard/DashboardPage.tsx`
- `features/delivery/MySubscriptionsPage.tsx`
- `features/delivery/PackageSubscriptions.tsx`
- `features/delivery/SubscriptionImports.tsx`
- `features/kb/AdminKbPage.tsx`
- `features/layout-feedback/toast-contract-c1.ts`
- `features/notifications/NotificationCenterPage.tsx`
- `features/plans/AssignPlanDialog.tsx`
- `features/plans/BatchAssignment.tsx`
- `features/plans/DistributionActions.tsx`
- `features/plans/MyPlanDetailPage.tsx`
- `features/plans/MyPlansPage.tsx`
- `features/plans/PlanActivation.tsx`
- `features/plans/PlanEditor.tsx`
- `features/plans/PlanMembers.tsx`
- `features/plans/PlanNodesPanel.tsx`
- `features/plans/PlansPage.tsx`
- `features/plans/RedeemCodesPage.tsx`
- `features/plans/RedeemPlanDialog.tsx`
- `features/plans/UserPlansPanel.tsx`
- `features/plans/use-plan-overview.ts`
- `features/providers/ProviderAccountsPage.tsx`
- `features/providers/SupplyPanel.tsx`
- `features/system/AdminMailSection.tsx`
- `features/system/AgentAccessSection.tsx`
- `features/system/HomeShortcutsSection.tsx`
- `features/system/InviteCodesSection.tsx`
- `features/system/NoticesSection.tsx`
- `features/system/SiteSettingsSection.tsx`
- `features/system/SystemPage.tsx`
- `features/system/UserSettingsSection.tsx`
- `features/system/domain-settings/DomainDetail.tsx`
- `features/system/domain-settings/DomainSettingsSection.tsx`
- `features/system/domain-settings/dialogs.tsx`
- `features/tickets/AdminTicketDetailPage.tsx`
- `features/tickets/AdminTicketsPage.tsx`
- `features/user/MinePage.tsx`
- `features/user/notification-preferences.tsx`
- `ui/Toast.tsx`

</details>

## 内嵌布局

移除列表、表单、详情、个人中心、套餐和订阅的居中限宽，套餐网格按可用宽度分列。工作区内的区块、表格、移动行和用户页面沿用工作区底色，使用标题、间隔和分隔线。保留独立弹窗、交互控件和警告状态

## 验收

- `npm run check` 通过，保留既有警告
- Chromium 17 项通过，包括 C1、C2、概览、刷新进度与失败、布局稳定性、弹窗气泡迁移，以及临时截图用例。新增刷新时字号、图标和最小宽度断言
- [shots-a](shots-a/) 共 48 张。390、768、1280、1920 各含概览、套餐、用户、上游、站点设置、用户首页、个人中心、我的套餐、我的订阅及进行中、成功、深色失败特写。使用本地测试数据，上游为空状态
- 36 组页面工作区均无横向溢出。概览内容实测宽度依次为 358、622、986、1610px，与父容器可用宽度一致
- `npm test` 全量 157 个文件通过，1499 项通过，1 项跳过
