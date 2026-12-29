# Mitce User API 契约覆盖矩阵

规格来源为仓库外的 `mitce-user-api-v1.json`，API 版本 1.0.0，OpenAPI 3.1.0。生成日期为 2026-12-29（UTC）。所有请求均使用注入的 mock fetcher，真实上游调用次数为 0。

| 规格路径 | 规格操作 | 已用操作 | 未用操作 | 已用覆盖率 |
| ---: | ---: | ---: | ---: | ---: |
| 136 | 157 | 38 | 119 | 38/38（100%） |

## 测试覆盖

- **请求/JSON**覆盖完整 URL、HTTP 方法、Bearer 认证、Accept、完整请求头集合、凭证省略、手动处理重定向、适用的路径及查询序列化，以及对应成功状态和 JSON 原样返回。
- **路径**另测保留字符和 Unicode 的单段编码，以及空字符串、`.` 和 `..` 在发请求前被拒绝。编码用例采用模拟标识符，以独立验证传输行为。
- **写入头**覆盖有无显式 `Idempotency-Key`，以及 JSON body 原样透传。有 body 的请求发送 `Content-Type: application/json`。规格有 12 个必填 JSON body，其中 5 个要求幂等字段。创建工作空间、部署网络和更新网络规格使用 `requestId`，购买流量方案和生成升级报价使用 `requestKey`。更新网络规格的 `requestId` 是 UUID，其余四个使用 `RequestId`。规格未声明 `Idempotency-Key`，测试中的可选头来自客户端接口。
- **条件读取**覆盖 `If-None-Match`、200 的数据及可空 ETag、304 的新 ETag 和缺失响应 ETag 时回退到请求值、无请求 ETag 时拒绝 304。规格描述了 ETag 条件读取及 304。
- **共享错误处理**覆盖 400/401/403/404/409/413/415/422/429/500/502/503、一次请求、`Retry-After` 秒数及 HTTP-date、零秒、非法或缺失值、请求和读体超时、网络错误、非法 JSON 和无效 API key。已用操作的规格错误体均基于 `ApiError`，必填 `error`，429 另要求 body 的 `retryAfter` 和整数 `Retry-After` 头；401 声明 `WWW-Authenticate`，503 可选 `Retry-After`。客户端按状态码和响应头映射错误，422 和 502 作为共享错误处理的额外状态测试。错误测试针对共享传输逻辑抽样。

## 操作矩阵

请求字段列中，路径占位符均为必填，`?` 标出可选 query 或 body 字段。已用操作继承全局 Bearer 认证。状态列列出已用操作的成功及条件状态，错误状态见共享错误处理。

| Method | Path | operationId | 使用 | Client 方法 | 请求字段 | 状态 | 测试覆盖 |
| --- | --- | --- | --- | --- | --- | --- | --- |
| `GET` | `/api/v1/account/activity` | `account.activity.list` | 未用 | — | — | — | — |
| `GET` | `/api/v1/account/budget` | `budgets.account.get` | 已用 | `getAccountBudget` | — | 200 | 请求/JSON |
| `PATCH` | `/api/v1/account/budget` | `budgets.account.update` | 已用 | `updateAccountBudget` | body `amount`, `pauseAtLimit`, `version` | 200 | 请求/JSON、写入头 |
| `GET` | `/api/v1/account/budgets/progress` | `budgets.progress.get` | 未用 | — | — | — | — |
| `POST` | `/api/v1/account/guide/complete` | `account.guide.complete` | 未用 | — | — | — | — |
| `POST` | `/api/v1/account/guide/defer` | `account.guide.defer` | 未用 | — | — | — | — |
| `PATCH` | `/api/v1/account/language` | `account.language.update` | 未用 | — | — | — | — |
| `GET` | `/api/v1/account/notification-preferences` | `account.notification-preferences.get` | 未用 | — | — | — | — |
| `PATCH` | `/api/v1/account/notification-preferences` | `account.notification-preferences.update` | 未用 | — | — | — | — |
| `DELETE` | `/api/v1/account/notifications` | `account.notifications.clear` | 未用 | — | — | — | — |
| `GET` | `/api/v1/account/notifications` | `account.notifications.list` | 未用 | — | — | — | — |
| `POST` | `/api/v1/account/notifications/read-all` | `account.notifications.read-all` | 未用 | — | — | — | — |
| `GET` | `/api/v1/account/notifications/summary` | `account.notifications.summary.get` | 未用 | — | — | — | — |
| `POST` | `/api/v1/account/notifications/{id}/read` | `account.notifications.read` | 未用 | — | — | — | — |
| `GET` | `/api/v1/account/onboarding` | `account.onboarding.get` | 未用 | — | — | — | — |
| `POST` | `/api/v1/account/onboarding/complete` | `account.onboarding.complete` | 未用 | — | — | — | — |
| `POST` | `/api/v1/account/onboarding/defer` | `account.onboarding.defer` | 未用 | — | — | — | — |
| `POST` | `/api/v1/account/onboarding/discovery` | `account.onboarding.discovery.save` | 未用 | — | — | — | — |
| `PATCH` | `/api/v1/account/onboarding/guardrail` | `account.onboarding.guardrail.save` | 未用 | — | — | — | — |
| `PATCH` | `/api/v1/account/onboarding/locale` | `account.onboarding.locale.save` | 未用 | — | — | — | — |
| `PATCH` | `/api/v1/account/onboarding/workspace` | `account.onboarding.workspace.save` | 未用 | — | — | — | — |
| `GET` | `/api/v1/account/preferences` | `account.preferences.get` | 未用 | — | — | — | — |
| `PATCH` | `/api/v1/account/preferences` | `account.preferences.update` | 未用 | — | — | — | — |
| `POST` | `/api/v1/account/privacy-export` | `account.privacy-export` | 未用 | — | — | — | — |
| `GET` | `/api/v1/account/profile` | `account.profile.get` | 未用 | — | — | — | — |
| `PATCH` | `/api/v1/account/profile` | `account.profile.update` | 未用 | — | — | — | — |
| `GET` | `/api/v1/account/support-contact` | `account.support-contact.get` | 未用 | — | — | — | — |
| `GET` | `/api/v1/address-geography/{country}` | `catalog.address-geography.get` | 未用 | — | — | — | — |
| `GET` | `/api/v1/affiliate` | `affiliate.overview.get` | 未用 | — | — | — | — |
| `GET` | `/api/v1/affiliate/commissions` | `affiliate.commissions.list` | 未用 | — | — | — | — |
| `GET` | `/api/v1/affiliate/commissions/export` | `affiliate.commissions.export.csv` | 未用 | — | — | — | — |
| `GET` | `/api/v1/affiliate/methods` | `affiliate.methods.list` | 未用 | — | — | — | — |
| `DELETE` | `/api/v1/affiliate/methods/{kind}` | `affiliate.methods.delete` | 未用 | — | — | — | — |
| `PUT` | `/api/v1/affiliate/methods/{kind}` | `affiliate.methods.upsert` | 未用 | — | — | — | — |
| `GET` | `/api/v1/affiliate/payouts` | `affiliate.payouts.list` | 未用 | — | — | — | — |
| `POST` | `/api/v1/affiliate/payouts` | `affiliate.payouts.create` | 未用 | — | — | — | — |
| `GET` | `/api/v1/affiliate/payouts/export` | `affiliate.payouts.export.csv` | 未用 | — | — | — | — |
| `GET` | `/api/v1/affiliate/payouts/{number}` | `affiliate.payouts.get` | 未用 | — | — | — | — |
| `POST` | `/api/v1/affiliate/payouts/{number}/cancel` | `affiliate.payouts.cancel` | 未用 | — | — | — | — |
| `GET` | `/api/v1/affiliate/referrals` | `affiliate.referrals.list` | 未用 | — | — | — | — |
| `GET` | `/api/v1/affiliate/transfers` | `affiliate.transfers.list` | 未用 | — | — | — | — |
| `POST` | `/api/v1/affiliate/transfers` | `affiliate.transfers.create` | 未用 | — | — | — | — |
| `GET` | `/api/v1/announcements` | `announcements.list` | 已用 | `getAnnouncements` | — | 200 | 请求/JSON |
| `GET` | `/api/v1/billing/center` | `billing.center.get` | 未用 | — | — | — | — |
| `GET` | `/api/v1/billing/cost-analysis` | `billing.cost-analysis.get` | 未用 | — | — | — | — |
| `POST` | `/api/v1/billing/coupons/redeem` | `coupons.redeem` | 未用 | — | — | — | — |
| `GET` | `/api/v1/billing/daily` | `billing.daily.account.get` | 已用 | `getDailyBilling` | — | 200 | 请求/JSON |
| `GET` | `/api/v1/billing/documents` | `billing.documents.list` | 未用 | — | — | — | — |
| `GET` | `/api/v1/billing/invoices/{number}` | `billing.invoices.get` | 未用 | — | — | — | — |
| `POST` | `/api/v1/billing/invoices/{number}/cancel` | `billing.invoices.cancel` | 未用 | — | — | — | — |
| `POST` | `/api/v1/billing/invoices/{number}/checkout` | `billing.invoices.checkout.create` | 未用 | — | — | — | — |
| `POST` | `/api/v1/billing/invoices/{number}/checkout/status` | `billing.invoices.checkout.status` | 未用 | — | — | — | — |
| `POST` | `/api/v1/billing/invoices/{number}/pay` | `billing.invoices.pay` | 未用 | — | — | — | — |
| `GET` | `/api/v1/billing/invoices/{number}/pdf` | `billing.invoices.pdf.download` | 未用 | — | — | — | — |
| `GET` | `/api/v1/billing/overview` | `billing.overview.get` | 已用 | `getBillingOverview` | — | 200 | 请求/JSON |
| `GET` | `/api/v1/billing/statements` | `billing.statements.list` | 未用 | — | — | — | — |
| `GET` | `/api/v1/billing/statements/{number}` | `billing.statements.get` | 未用 | — | — | — | — |
| `GET` | `/api/v1/billing/statements/{number}/days/{day}` | `billing.statements.days.list` | 未用 | — | — | — | — |
| `GET` | `/api/v1/billing/statements/{number}/export` | `billing.statements.export.csv` | 未用 | — | — | — | — |
| `GET` | `/api/v1/billing/traffic-plans/payg-rate` | `traffic.payg-rate.get` | 已用 | `getPaygRate` | — | 200 | 请求/JSON |
| `GET` | `/api/v1/billing/transactions` | `billing.transactions.list` | 未用 | — | — | — | — |
| `GET` | `/api/v1/billing/transactions/export/csv` | `billing.transactions.export.csv` | 未用 | — | — | — | — |
| `GET` | `/api/v1/billing/transactions/export/json` | `billing.transactions.export.json` | 未用 | — | — | — | — |
| `GET` | `/api/v1/billing/transactions/{number}` | `billing.transactions.get` | 未用 | — | — | — | — |
| `GET` | `/api/v1/billing/transactions/{number}/receipt` | `billing.transactions.receipt.download` | 未用 | — | — | — | — |
| `GET` | `/api/v1/catalog` | `catalog.get` | 已用 | `getCatalog` | — | 200, 304 | 请求/JSON、条件读取 |
| `GET` | `/api/v1/catalog/countries/{code}` | `catalog.countries.get` | 已用 | `getCountryRegions` | — | 200, 304 | 请求/JSON、路径、条件读取 |
| `GET` | `/api/v1/catalog/protocols` | `catalog.protocols.list` | 已用 | `getProtocols` | query `regionId ×N` | 200 | 请求/JSON |
| `GET` | `/api/v1/catalog/speed-options` | `catalog.speed-options.list` | 已用 | `getSpeedOptions` | query `regionId ×N` | 200, 304 | 请求/JSON、条件读取 |
| `GET` | `/api/v1/dashboard` | `dashboard.get` | 已用 | `getDashboard` | — | 200, 304 | 请求/JSON、条件读取 |
| `POST` | `/api/v1/feedback` | `feedback.create` | 未用 | — | — | — | — |
| `GET` | `/api/v1/feedback/settings` | `feedback.settings.get` | 未用 | — | — | — | — |
| `GET` | `/api/v1/networks` | `networks.list` | 未用 | — | — | — | — |
| `POST` | `/api/v1/networks` | `networks.create` | 已用 | `deployNetworks` | body `ipOptionId`, `ipOptionVersion`, `items`, `namePrefix`, `protocolId`, `protocolRevision`, `requestId`, `workspaceNumber` | 201 | 请求/JSON、写入头 |
| `POST` | `/api/v1/networks/bulk/delete` | `networks.bulk.delete` | 未用 | — | — | — | — |
| `POST` | `/api/v1/networks/bulk/pause` | `networks.bulk.pause` | 未用 | — | — | — | — |
| `POST` | `/api/v1/networks/bulk/resume` | `networks.bulk.resume` | 未用 | — | — | — | — |
| `DELETE` | `/api/v1/networks/{networkNumber}` | `networks.delete` | 已用 | `deleteNetwork` | — | 200 | 请求/JSON、路径、写入头 |
| `GET` | `/api/v1/networks/{networkNumber}` | `networks.get` | 未用 | — | — | — | — |
| `GET` | `/api/v1/networks/{networkNumber}/activity` | `networks.activity.list` | 未用 | — | — | — | — |
| `POST` | `/api/v1/networks/{networkNumber}/changes/protocol` | `networks.changes.protocol` | 未用 | — | — | — | — |
| `POST` | `/api/v1/networks/{networkNumber}/changes/resume` | `networks.changes.resume` | 未用 | — | — | — | — |
| `POST` | `/api/v1/networks/{networkNumber}/changes/rotate` | `networks.changes.rotate` | 未用 | — | — | — | — |
| `GET` | `/api/v1/networks/{networkNumber}/configuration` | `networks.configuration.get` | 未用 | — | — | — | — |
| `GET` | `/api/v1/networks/{networkNumber}/connection` | `networks.connection.export` | 未用 | — | — | — | — |
| `GET` | `/api/v1/networks/{networkNumber}/dns` | `networks.dns.get` | 未用 | — | — | — | — |
| `POST` | `/api/v1/networks/{networkNumber}/dns/replace` | `networks.dns.replace` | 未用 | — | — | — | — |
| `GET` | `/api/v1/networks/{networkNumber}/insights` | `networks.insights.get` | 未用 | — | — | — | — |
| `GET` | `/api/v1/networks/{networkNumber}/metadata` | `networks.metadata.get` | 未用 | — | — | — | — |
| `PATCH` | `/api/v1/networks/{networkNumber}/metadata` | `networks.metadata.update` | 未用 | — | — | — | — |
| `PATCH` | `/api/v1/networks/{networkNumber}/name` | `networks.rename` | 未用 | — | — | — | — |
| `GET` | `/api/v1/networks/{networkNumber}/observations` | `networks.observations.list` | 未用 | — | — | — | — |
| `POST` | `/api/v1/networks/{networkNumber}/pause` | `networks.pause` | 已用 | `pauseNetwork` | — | 200 | 请求/JSON、路径、写入头 |
| `POST` | `/api/v1/networks/{networkNumber}/resume` | `networks.resume` | 已用 | `resumeNetwork` | — | 200 | 请求/JSON、路径、写入头 |
| `GET` | `/api/v1/networks/{networkNumber}/service-availability` | `networks.service-availability.get` | 未用 | — | — | — | — |
| `GET` | `/api/v1/networks/{networkNumber}/specifications` | `networks.specifications.get` | 已用 | `getNetworkSpecifications` | — | 200 | 请求/JSON、路径 |
| `PATCH` | `/api/v1/networks/{networkNumber}/specifications` | `networks.specifications.update` | 已用 | `updateNetworkSpecifications` | body `billingMode`, `ip`, `rate`, `requestId`, `revision`, `speed` | 200 | 请求/JSON、路径、写入头 |
| `GET` | `/api/v1/networks/{networkNumber}/tags` | `networks.tags.list` | 未用 | — | — | — | — |
| `GET` | `/api/v1/networks/{networkNumber}/traffic` | `networks.traffic.get` | 已用 | `getNetworkTraffic` | query `resolution` | 200 | 请求/JSON、路径 |
| `PATCH` | `/api/v1/networks/{networkNumber}/traffic-limit` | `networks.traffic-limit.update` | 已用 | `setNetworkTrafficLimit` | body `expectedLimitGb`, `limitGb` | 200 | 请求/JSON、路径、写入头 |
| `GET` | `/api/v1/payments/orders` | `payments.orders.list` | 未用 | — | — | — | — |
| `GET` | `/api/v1/payments/orders/{id}` | `payments.orders.get` | 未用 | — | — | — | — |
| `POST` | `/api/v1/payments/topups` | `payments.topups.create` | 未用 | — | — | — | — |
| `GET` | `/api/v1/payments/topups/limits` | `payments.topups.limits.get` | 未用 | — | — | — | — |
| `GET` | `/api/v1/payments/usdt-trc20/{invoiceNumber}` | `payments.usdt-trc20.get` | 未用 | — | — | — | — |
| `GET` | `/api/v1/search` | `search.query` | 未用 | — | — | — | — |
| `POST` | `/api/v1/support/attachments` | `support.attachments.upload` | 未用 | — | — | — | — |
| `GET` | `/api/v1/support/attachments/policy` | `support.attachments.policy.get` | 未用 | — | — | — | — |
| `GET` | `/api/v1/support/attachments/{id}/content` | `support.attachments.content.get` | 未用 | — | — | — | — |
| `GET` | `/api/v1/tickets` | `tickets.list` | 未用 | — | — | — | — |
| `POST` | `/api/v1/tickets` | `tickets.create` | 未用 | — | — | — | — |
| `GET` | `/api/v1/tickets/{number}` | `tickets.get` | 未用 | — | — | — | — |
| `POST` | `/api/v1/tickets/{number}/close` | `tickets.close` | 未用 | — | — | — | — |
| `GET` | `/api/v1/tickets/{number}/export` | `tickets.export` | 未用 | — | — | — | — |
| `POST` | `/api/v1/tickets/{number}/messages` | `tickets.messages.create` | 未用 | — | — | — | — |
| `POST` | `/api/v1/tickets/{number}/reopen` | `tickets.reopen` | 未用 | — | — | — | — |
| `GET` | `/api/v1/workspaces` | `workspaces.list` | 已用 | `listWorkspaces` | — | 200 | 请求/JSON |
| `POST` | `/api/v1/workspaces` | `workspaces.create` | 已用 | `createWorkspace` | body `color`, `connectionAddress`, `monthlyBudget`, `name`, `requestId` | 200 | 请求/JSON、写入头 |
| `DELETE` | `/api/v1/workspaces/{workspaceNumber}` | `workspaces.delete` | 已用 | `deleteWorkspace` | — | 200 | 请求/JSON、路径、写入头 |
| `GET` | `/api/v1/workspaces/{workspaceNumber}` | `workspaces.get` | 已用 | `getWorkspace` | — | 200 | 请求/JSON、路径 |
| `PATCH` | `/api/v1/workspaces/{workspaceNumber}` | `workspaces.update` | 已用 | `updateWorkspace` | body `color`, `connectionAddress`, `expectedColor`, `expectedConnectionAddress`, `expectedName`, `name` | 200 | 请求/JSON、路径、写入头 |
| `GET` | `/api/v1/workspaces/{workspaceNumber}/billing/daily` | `billing.daily.workspace.get` | 已用 | `getWorkspaceDailyBilling` | — | 200 | 请求/JSON、路径 |
| `GET` | `/api/v1/workspaces/{workspaceNumber}/budget` | `budgets.workspace.get` | 已用 | `getWorkspaceBudget` | — | 200 | 请求/JSON、路径 |
| `PATCH` | `/api/v1/workspaces/{workspaceNumber}/budget` | `budgets.workspace.update` | 已用 | `updateWorkspaceBudget` | body `amount`, `pauseAtLimit`, `version` | 200 | 请求/JSON、路径、写入头 |
| `GET` | `/api/v1/workspaces/{workspaceNumber}/network-options` | `networks.options.list` | 未用 | — | — | — | — |
| `GET` | `/api/v1/workspaces/{workspaceNumber}/network-progress` | `networks.progress.get` | 未用 | — | — | — | — |
| `GET` | `/api/v1/workspaces/{workspaceNumber}/shares` | `workspaces.shares.list` | 未用 | — | — | — | — |
| `POST` | `/api/v1/workspaces/{workspaceNumber}/shares` | `workspaces.shares.create` | 未用 | — | — | — | — |
| `DELETE` | `/api/v1/workspaces/{workspaceNumber}/shares/{shareId}` | `workspaces.shares.delete` | 未用 | — | — | — | — |
| `PATCH` | `/api/v1/workspaces/{workspaceNumber}/shares/{shareId}` | `workspaces.shares.update` | 未用 | — | — | — | — |
| `POST` | `/api/v1/workspaces/{workspaceNumber}/shares/{shareId}/revoke` | `workspaces.shares.revoke` | 未用 | — | — | — | — |
| `GET` | `/api/v1/workspaces/{workspaceNumber}/subscription` | `workspaces.subscription.get` | 已用 | `getSubscriptionStatus` | — | 200 | 请求/JSON、路径 |
| `POST` | `/api/v1/workspaces/{workspaceNumber}/subscription/disable` | `workspaces.subscription.disable` | 已用 | `disableSubscription` | body `revision` | 200 | 请求/JSON、路径、写入头 |
| `POST` | `/api/v1/workspaces/{workspaceNumber}/subscription/enable` | `workspaces.subscription.enable` | 已用 | `enableSubscription` | body `revision` | 200 | 请求/JSON、路径、写入头 |
| `POST` | `/api/v1/workspaces/{workspaceNumber}/subscription/rotate` | `workspaces.subscription.rotate` | 已用 | `rotateSubscription` | body `revision` | 200 | 请求/JSON、路径、写入头 |
| `GET` | `/api/v1/workspaces/{workspaceNumber}/subscription/templates` | `workspaces.subscription.templates.list` | 未用 | — | — | — | — |
| `GET` | `/api/v1/workspaces/{workspaceNumber}/subscription/templates/export` | `workspaces.subscription.templates.export` | 未用 | — | — | — | — |
| `POST` | `/api/v1/workspaces/{workspaceNumber}/subscription/templates/import` | `workspaces.subscription.templates.import` | 未用 | — | — | — | — |
| `POST` | `/api/v1/workspaces/{workspaceNumber}/subscription/templates/reset-all` | `workspaces.subscription.templates.reset-all` | 未用 | — | — | — | — |
| `GET` | `/api/v1/workspaces/{workspaceNumber}/subscription/templates/{format}` | `workspaces.subscription.templates.get` | 未用 | — | — | — | — |
| `PUT` | `/api/v1/workspaces/{workspaceNumber}/subscription/templates/{format}/draft` | `workspaces.subscription.templates.draft.save` | 未用 | — | — | — | — |
| `POST` | `/api/v1/workspaces/{workspaceNumber}/subscription/templates/{format}/preview` | `workspaces.subscription.templates.preview` | 未用 | — | — | — | — |
| `POST` | `/api/v1/workspaces/{workspaceNumber}/subscription/templates/{format}/publish` | `workspaces.subscription.templates.publish` | 未用 | — | — | — | — |
| `POST` | `/api/v1/workspaces/{workspaceNumber}/subscription/templates/{format}/reset` | `workspaces.subscription.templates.reset` | 未用 | — | — | — | — |
| `GET` | `/api/v1/workspaces/{workspaceNumber}/subscription/url` | `workspaces.subscription.url.read` | 已用 | `getSubscriptionUrl` | — | 200 | 请求/JSON、路径 |
| `GET` | `/api/v1/workspaces/{workspaceNumber}/traffic-plan` | `traffic.workspace.get` | 已用 | `getTrafficPlan` | — | 200 | 请求/JSON、路径 |
| `PATCH` | `/api/v1/workspaces/{workspaceNumber}/traffic-plan` | `traffic.workspace.update` | 未用 | — | — | — | — |
| `POST` | `/api/v1/workspaces/{workspaceNumber}/traffic-plan` | `traffic.workspace.purchase` | 已用 | `purchaseTrafficPlan` | body `discount?`, `payFromBalance`, `planNumber`, `planVersion`, `price`, `replaceInvoice?`, `requestKey`, `termMonths` | 200 | 请求/JSON、路径、写入头 |
| `POST` | `/api/v1/workspaces/{workspaceNumber}/traffic-plan/continue-payg` | `traffic.workspace.continue-payg` | 未用 | — | — | — | — |
| `POST` | `/api/v1/workspaces/{workspaceNumber}/traffic-plan/discount-quote` | `traffic.workspace.discount-quote` | 未用 | — | — | — | — |
| `POST` | `/api/v1/workspaces/{workspaceNumber}/traffic-plan/reset` | `traffic.workspace.reset` | 未用 | — | — | — | — |
| `GET` | `/api/v1/workspaces/{workspaceNumber}/traffic-plan/status` | `traffic.workspace.status.get` | 已用 | `getTrafficPlanStatus` | — | 200 | 请求/JSON、路径 |
| `POST` | `/api/v1/workspaces/{workspaceNumber}/traffic-plan/switch-to-payg` | `traffic.workspace.switch-to-payg` | 未用 | — | — | — | — |
| `POST` | `/api/v1/workspaces/{workspaceNumber}/traffic-plan/upgrade` | `traffic.workspace.upgrade.execute` | 未用 | — | — | — | — |
| `POST` | `/api/v1/workspaces/{workspaceNumber}/traffic-plan/upgrade/quote` | `traffic.workspace.upgrade.quote` | 已用 | `quoteTrafficPlanUpgrade` | body `discountCode?`, `planNumber`, `planVersion`, `requestKey`, `subscriptionVersion`, `termMonths` | 200 | 请求/JSON、路径、写入头 |
| `GET` | `/api/v1/workspaces/{workspaceNumber}/usage/networks` | `usage.networks.list` | 已用 | `listNetworkUsage` | query `locale?`, `page?`, `q?` | 200 | 请求/JSON、路径 |
| `GET` | `/api/v1/workspaces/{workspaceNumber}/usage/overview` | `usage.summary.get` | 已用 | `getUsageOverview` | — | 200 | 请求/JSON、路径 |

## 待确认

- `getCatalog` 的操作说明提到了城市地区、基础费率和目录修订版本，200 schema 只定义 `countries` 与 `ipOptions`。测试以结构化 schema 为准。城市地区和基础费率另由 `getCountryRegions` 提供，目录修订版本的响应位置需要上游确认。
- 四个 304 操作的结构化定义未列出请求 `If-None-Match` 或响应 `ETag` 头，304 的响应 ETag 保证及其缺失时的处理需要上游确认。测试覆盖当前客户端的回退行为。
- 规格的 429 同时要求整数响应头和 JSON 字段。HTTP-date、零秒及缺失或非法头值属于客户端兼容性用例，规格未定义这些情况下的优先级或回退规则。客户端读取头值。
- 可选 `Idempotency-Key` 的服务端支持和语义未在规格定义，测试验证客户端显式透传行为。规格中的必填 body 字段各自独立断言。
- `getProtocols` 和 `getSpeedOptions` 的 `regionId` 要求 1–20 个元素。值域由上游校验，现有网关在调用客户端前也校验；客户端仅负责请求序列化。
