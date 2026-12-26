# 通知中心与用户端默认功能截图验收

在 task/notification-inapp-always-on 的 `416218c` 上使用独立工作树、npm ci、Node 22.23.3、Vite（127.0.0.1 端口 4618）、本地 Worker 和 D1。应用 78 项迁移，使用本地管理员和通过邀请注册的无套餐普通用户。Playwright Core 1.65.1 驱动 Debian Chromium 154.0.8037.57。

桌面与移动视口分别为 1440 × 900 和 390 × 844。等待关键文案出现，检查 DOM 文案、标题、控件标签及链接。横向溢出取文档和工作区内容宽度超出可视宽度的最大值。完成测量后，对内部滚动页保持宽度并扩展高度，截取完整内容。

## 断言与截图

| 角色及路径 | 两种宽度下的 DOM 结果 | 桌面截图与横向溢出 | 移动截图与横向溢出 |
|---|---|---|---|
| 管理员 `/notifications/policies` | 通过。矩阵表头为事件、Telegram、邮件，9 个事件共 18 个优先级控件，无站内列或站内优先级。 | [1440 × 900](shots-notification-inapp/desktop/policies.png) · 0 px | [390 × 844](shots-notification-inapp/mobile/policies.png) · 0 px |
| 管理员 `/notifications/channels` | 通过。仅邮件和 Telegram 两张渠道卡，各有一个启用开关，无站内卡。 | [1440 × 900](shots-notification-inapp/desktop/channels.png) · 0 px | [390 × 1104](shots-notification-inapp/mobile/channels.png) · 0 px |
| 管理员 `/system/user-settings` | 通过。节点默认视图为全部节点，允许用户接收通知邮件开关在。无订阅摘要、兑换入口或页面开关，无空订阅分区。首页快捷入口的两个启用控件仍在。 | [1440 × 2230](shots-notification-inapp/desktop/settings.png) · 0 px | [390 × 2693](shots-notification-inapp/mobile/settings.png) · 0 px |
| 普通用户 `/me` | 通过。套餐概览显示订阅状态、暂无套餐和我的套餐。「去兑换套餐」链接指向 /subscriptions。 | [1440 × 1038](shots-notification-inapp/desktop/me.png) · 0 px | [390 × 948](shots-notification-inapp/mobile/me.png) · 0 px |
| 普通用户 `/me/notifications` | 通过。邮件和 Telegram 各 6 行偏好，无站内偏好开关。站内通知收件箱显示暂无站内通知，另有本地到期提醒。 | [1440 × 1203](shots-notification-inapp/desktop/preferences.png) · 0 px | [390 × 1546](shots-notification-inapp/mobile/preferences.png) · 0 px |

## 完成情况

5 页共 10 张截图，清单内无未完成项。本地未配置邮件服务或 Telegram 凭据，渠道页保留实际配置提示。本次只验收界面，未发送外部通知。
