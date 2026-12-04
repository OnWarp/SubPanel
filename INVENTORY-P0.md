# P0 现状盘点

盘点以工作树源码为准，时间点为站点设置 P0 实施前的行为，并注明本次改动落点。设计文档里的表名和接口名只作对照，不作为已经存在的实现。

## 1. 面板域名配置

真实来源是 `worker/domains/`，不是一套独立的站点域名服务。

| 位置 | 当前行为 |
| --- | --- |
| `migrations/0007_domain_stage.sql` | 建 `panel_domains`、`subscription_domains`。种子主机名 `sub.warp.dpdns.org`，id 为 `dom_panel_primary`、`dom_sub_primary`，启用且已验证。写入 `system_settings`：`primary_panel_domain_id` = `"dom_panel_primary"`，`primary_subscription_domain_id` = `"dom_sub_primary"`，`domain_restriction_enabled` = `false`。 |
| `migrations/0029_domain_bindings.sql` | 合并进 `domains` + `domain_bindings`（`purpose` 为 `panel` 或 `subscription`，`enabled`，`is_primary`，每种用途最多一个主域名）。绑定 id 沿用旧 id。标记 `domain_bindings_backfilled`。 |
| `migrations/0030_domain_http_verification.sql` | 空操作（`SELECT 1`）。HTTP 校验逻辑在 `worker/domains/verification.ts` 与 `verification-contract.ts`。 |
| `worker/domains/domain-service.ts` | 域名规范化、增删改、`setPrimary`、`getOrigin`、`buildPanelUrl`、`buildSubscriptionUrl`、`buildUnifiedSubscriptionUrl`、`resolveAccess`。主域名以 `domain_bindings.is_primary` 为准。 |
| `worker/domains/host-gate.ts` | `worker/app.ts` 在业务路由前 `app.use('*', hostGate)`。订阅类路径：`/sub`、`/s`、分享 meta/verify/export。豁免：`/api/health`、`/api/system/instance`、域名校验路径。限制关闭时放行全部 Host。限制开启且 Host 不在已启用且已验证的绑定里时返回 404 `DOMAIN_NOT_ALLOWED`。 |
| `worker/domains/routes.ts` | 管理端 `/api/admin/system/domains` 及 `:kind`、`:id`、challenge、verify、primary，另有 `PUT /api/admin/system/domain-restriction`。探针使用与门禁相同的 Host 解析。 |
| `worker/domains/platforms.ts`、`service.ts` | 订阅平台列表与渲染，不保存面板域名。 |
| `src/features/system/DomainSettingsSection.tsx` | 管理界面仍走上述域名 API。P0 不移除这条入口，也不改它的路由。 |
| `shared/user-settings-registry.ts` | `primary_subscription_domain_id` 标成遗留只读，说明「代码已不读取」。`subscription_domain` 展示字段的存储是 `domain_bindings`。 |

P0 之后：`getOrigin` / `build*Url` 改走 `worker/site/urls.ts`。`setPrimary` 和「启用后自动成为主域名」在同一事务里更新 `site_settings` 的域名指针。`system_settings` 里的 `primary_*` 键不再写入。Host 门禁仍在业务路由之前；`X-Forwarded-Host` 只在 `cf-connecting-ip` 命中 `site_settings.trusted_proxies` 时采用，空列表保持忽略。

## 2. 订阅域名与订阅链接

订阅基础地址原先是 `https://` 加上已启用、已验证的订阅主域名，没有路径前缀。令牌语义不在 URL 服务里：`/sub/{token}`、`/sub/{token}/{platform}` 由 `worker/delivery/links.ts` 的 `subscriptionPath` 拼接，`/s/{token}` 由调用方拼接。

生成点（都经过 `DomainService`，因此跟随新的 origin）：

- `worker/domains/domain-service.ts`：`buildSubscriptionUrl`、`buildUnifiedSubscriptionUrl`、`buildSubscriptionLinks`
- `worker/plans/subscription-summary.ts`：`${origin}/s/${raw}`
- `worker/plans/routes.ts`：origin 与 `buildUnifiedSubscriptionUrl`
- `worker/plans/memberships.ts`：`${origin}/sub/${raw}`
- `worker/delivery/unified-routes.ts`：`buildUnifiedSubscriptionUrl`
- `worker/shares/routes.ts`：`linkBaseUrl = getOrigin('subscription')`
- `worker/accounts/registration-routes.ts`、`worker/accounts/admin-routes.ts`：邀请链接 `buildPanelUrl('/invite/${code}')`

分享策略 `share_settings.publicBaseUrl`（`worker/db/settings-repository.ts`，校验在 `worker/shares/schema.ts` 的 `canonicalPublicBaseUrl`）只接受 http(s) 且保存时拒绝路径。客户端 `src/features/shares/share-link.ts` 优先用接口返回的 `linkBaseUrl`。P0 起绝对链接只来自已配置的基址；没有配置时返回相对路径，不再读取 `window.location.origin`。配置基址上的路径前缀会保留。

## 3. 邮件里的面板 / 订阅链接

`worker/accounts/email.ts`、`worker/accounts/email-change.ts`、`worker/admin/templates.ts`、`worker/notifications/routes.ts` 的正文写死「SubPanel」，不拼接面板或订阅绝对地址。邀请链接是 API 字段，由 `buildPanelUrl` 生成，不在这些邮件模板里。P0 不改邮件品牌文案，避免破坏期望「SubPanel 验证码」的现有测试。邮件接入动态站名留给后续阶段。

## 4. 前端硬编码的站点名称 / Logo / 标题

P0 不改这些字面量。动态品牌是后续阶段，现有 Playwright 仍断言标题和文案为 SubPanel。

| 位置 | 内容 |
| --- | --- |
| `index.html` | `<title>SubPanel</title>`，图标 `/logo.png` |
| `development/tests/fixtures/assets/index.html` | 测试夹具标题 SubPanel |
| `src/features/accounts/AuthLayout.tsx` | 品牌「SubPanel」、`/logo.png`、aria-label「SubPanel 首页」 |
| `src/app/AppShell.tsx` | 侧栏、顶栏、抽屉标题「SubPanel」和 `/logo.png` |
| `src/features/system/SystemPage.tsx` | 发件人占位 `SubPanel <no-reply@example.com>` |
| `src/features/catalog/SourcesPage.tsx` | User-Agent 占位 `SubPanel` |
| `public/logo.png`、`public/favicon.svg` | 静态资源，未改 |

## 5. 旧配置键、环境变量、部署入口

- `wrangler.jsonc` 没有 `routes` 自定义域名数组。Worker 优先路径在 `assets.run_worker_first`：`/`、`/home`、`/api/*`、`/mcp`、`/oauth/*`、`/sub`、`/s`、`/.well-known/subpanel-verify` 等。
- `vars`：`REQUIRE_WORKER_SECRETS`、`REMOTE_FETCH_ORIGINS`（出站拉取白名单，不是面板 Host）、`REDEMPTION_ROLLOUT_PERCENT`。
- D1 绑定 `subpanel-d1`，`database_id` `d8360141-8f44-4550-8656-5931231bb020`，`migrations_dir` 为 `migrations`。
- `MCP_PUBLIC_ORIGIN`（`worker/app-env.ts`，`worker/mcp/oauth.ts` 的 `mcpIssuer`）只用于 Agent 服务发行方，不是面板主域。未配置时仅 localhost / 127.0.0.1 可用。
- 已部署自定义域名记录在迁移种子 `sub.warp.dpdns.org`，不在 wrangler routes 里。
- 仍有效的旧键：`domain_restriction_enabled`（门禁开关）、`share_settings.publicBaseUrl`（分享策略；路径前缀由 0051 抄到账本，仅当主机等于已选订阅域时写入单例）。`primary_panel_domain_id` 与 `primary_subscription_domain_id` 保留，迁移后不再作为写入源。

## 6. P0 新增（相对上述现状）

- `migrations/0051_site_settings.sql`：单例 `site_settings`，账本 `site_domain_migrations`。不建 `site_assets`。
- `worker/site/settings-service.ts`、`urls.ts`、`routes.ts`、`redirect.ts`。
- 管理接口 `GET` / `PATCH /api/admin/site/settings`。没有公开配置接口。
- 跳转：邀请注册只允许站内相对路径；MCP OAuth 只允许该客户端已登记的主机。
