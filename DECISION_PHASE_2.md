# SubPanel 用户与权限重构 · 阶段 2 决策稿

工作树基底为 `f22291e`，分支为 `task/user-perm-phase2`。以阶段 0 的 243 条路由矩阵、阶段 1 完成报告和当前代码为依据。工作量以单人开发及回归的人日估算，生产数据未经本稿核验。

## 问题 1 · 分享语义

### 当前代码与入口

| 入口 | 现有检查与数据 |
| --- | --- |
| `GET /api/shares/:token/meta`、`POST /api/shares/:token/verify`、`GET /api/shares/:token/export` | `worker/shares/routes.ts` 按方法识别公开请求，其中 verify 实际为 POST。三条路径进入 `worker/shares/service.ts` 的 `guard`，检查全局 `enabled`、有效 token、active 状态、有效期、登录要求、密码或分享会话、访问次数及可用范围。verify 另有限流，export 在返回前再核对范围版本、全局 enabled 并占用一次访问。 |
| 所有者停用 | `resolveShareScope` 调用 `resolveUserSubscription`，由 `worker/delivery/user-access.ts` 的 `accountAvailable` 检查账号启用且未软删；同时检查分享范围、订阅访问状态、可用节点及 P5 授权路径中的用户状态。停用会使原本可用的链接无法读取或导出，恢复后重新按原条件判定。历史记录还需通过现有 scope 和 rollout 检查。 |
| `GET /s/:token` | `worker/delivery/unified-routes.ts` 先识别 `subscription_tokens` 并按订阅规则处理，再对符合条件的分享浏览器导航返回 SPA 外壳。`src/app/router.tsx` 挂载 `src/features/shares/SharePage.tsx`，通过 `api.ts` 和 `share-link.ts` 使用分享 API。外壳仍可能加载，分享内容此时可因 guard 失败而不可用。 |
| 全局设置和持久化 | `GET/PUT /api/admin/share-settings` 对应 `src/features/system/ShareSettingsSection.tsx`。`worker/shares/repository.ts` 按 D1 ready 读取 `system_settings` 的 `share_settings` 或既有 KV 设置；分享涉及 `user_subscription_shares` 及既有 `shares` 记录和兼容存储。全局 `enabled=false` 阻断分享公开访问，重新开启后按原条件恢复。`createAllowed=false` 只阻断新建，对已发链接无影响。 |
| 自助创建和管理 | `POST /api/shares` 用当前会话 ID 创建，校验全局设置、D1 ready、scope、有效期和容量。自助表单在 `src/features/shares/ShareDialog.tsx`，由 `MySubscriptionsPage.tsx` 等订阅页面使用。列表、编辑、启用、停用、撤销、轮换、查看原链接和删除沿用各自的归属及业务检查。 |
| 管理员操作 | `GET /api/admin/shares` 和 `POST /api/admin/shares/:id/disable`、`/revoke` 使用 `worker/app.ts` 的认证与管理员角色门槛，管理页为 `src/features/delivery/AdminSharesPage.tsx`。`POST /api/admin/shares` 以 `userId + scope` 解析目标，兼容的 `subscriptionId` 输入通过 `redemptions → redeem_codes → plan_definitions` 唯一匹配。两条分支均把目标用户存为 owner（`owner_user_id` 或统一分享记录的 `user_id`）。调用者是管理员，业务范围按目标用户解析。管理员角色可绕过创建时的 `enabled` 检查，但仍受 `createAllowed`、有效 owner/scope、容量、有效期和 D1 ready 约束。后台请求审计以实际操作者为主体。 |

### 可选政策

| 选项 | 历史链接和全局开关 | 管理与代建 | 改动量 |
| --- | --- | --- | --- |
| **1A · 创建权限仅管自助新建（推荐）** | 所有者停用时内容不可用；撤销 `share.create` 后历史链接继续按既有条件访问。`enabled=false` 暂停公开访问；`createAllowed=false` 仅关闭新建。 | 管理员自身 deny 后仍可列表、停用、撤销及代建。owner 始终为目标用户。代建只按现有管理员角色和业务条件放行，管理员和目标的 `share.create` 均不参与。 | 只需已定的自助门槛。涉及 `worker/shares/routes.ts`、`worker/accounts/permissions.ts` 和共用审计接入。管理页与公开页保持原契约。无迁移，含历史和角色回归约 1–2 人日。 |
| **1B · 所有者权限同时控制发布与代建** | 停用仍中断；owner 有效 `share.create=deny` 时，meta/verify/export 一致拒绝，恢复 allow 后按原条件恢复。保留两个全局开关的当前语义。 | 管理员自身 deny 后仍能管理和代建；代建只查目标的 `share.create`，owner 仍为目标用户。 | 在 1A 基础上改 `worker/shares/{routes,service}.ts`、`worker/accounts/permissions.ts`；在公开 guard 和 export 返回前复核 owner 权限，沿用分享不可用响应，并核对 `SharePage.tsx` 的错误展示、管理页与设置页说明。SPA 外壳继续照常分发。无迁移，追加约 2–4 人日。 |
| **1C · 管理员权限控制代建操作** | 与 1A 相同，停用和两个全局开关沿现状，owner 的创建 deny 不影响历史访问。 | 列表、停用、撤销继续按管理员角色；代建要求执行请求的管理员具有 `share.create`。owner 和范围仍为目标用户，目标的创建 deny 可以由获准的管理员代建。最后一名管理员须保留代建管理入口。 | 在 1A 基础上改 `worker/shares/routes.ts` 和权限解析，复用或抽取 `worker/accounts/admin-routes.ts` 的最后管理员判定；核对 `src/features/shares/api.ts` 的后台创建调用及拒绝反馈。无迁移，追加约 2–3 人日，含管理员人数变化与双主体测试。 |

推荐 **1A**。既有单链停用或撤销、账户停用、全局公开开关已覆盖三种处置粒度。保留自助创建和后台代建的边界，可以在撤销创建能力时继续处理用户已发链接，也避免将新规则带入共享的 `/s` 订阅路径。1B 和 1C 均会超出第二步已定范围，供后续单独拍板。

## 问题 2 · KB 与 APP 范围

### 当前代码与入口

- **KB**。`worker/app.ts` 为 `GET /api/kb`、`GET /api/kb/articles/:id`、`GET /api/kb/search` 要求会话。`worker/kb/{routes,service,repository}.ts` 从 `kb_categories` 与 `kb_articles` 读取数据，列表只返回含已发布文章的分类，详情和搜索同样按 published 过滤。分类用于组织文章，当前没有文章 ACL、匿名分类或独立附件路由。`src/features/kb/KbPage.tsx` 提供列表与搜索，`KbArticlePage.tsx` 渲染正文和 Markdown 资源，入口在 `src/features/user/MinePage.tsx`，路由在 `src/app/router.tsx`。后台 `/kb/manage`、`AdminKbPage.tsx` 与 `/api/admin/kb/*` 独立管理分类、文章和草稿。
- **APP**。`worker/apps/routes.ts` 的 `GET /api/apps`、`GET /api/apps/:id` 已要求会话，检查 `system_settings.show_app_downloads`、应用启用状态及平台下载 URL 的 HTTPS 格式。全局关闭时列表返回 `{ downloadsEnabled: false, apps: [] }`，详情返回 `404 APP_NOT_FOUND`。目录使用 `apps`、`app_platforms` 及现有兼容快照。用户侧 `AppsPage.tsx` 展示外部 HTTPS 下载链接，`downloads-visibility.ts` 为 `HomePage.tsx` 和 `MinePage.tsx` 提供入口显隐。外站处理下载，当前没有面板文件代理。后台 `/catalog/apps` 和 `/api/admin/apps/*` 独立管理目录。

### 可选范围

| 选项 | KB | APP | 改动量 |
| --- | --- | --- | --- |
| **2A · 对现有入口加权（推荐）** | 三条 API 统一按 `knowledge.read` 放行；隐藏 KB 入口，直接访问列表或详情也受 API 门槛约束。所有已发布分类沿用同一权限，分类仍是组织结构，现有 Markdown 外链仍由源站控制。 | 按 `app.download` 限制目录和详情返回外链，隐藏下载入口；已获得的 HTTPS 地址仍由源站控制。 | 涉及 `worker/{kb,apps}/routes.ts`、`worker/accounts/permissions.ts`、`worker/accounts/account-routes.ts` 及 `src/app` 的会话与路由接入、上述用户页和下载显隐代码。无迁移，约 2–4 人日。 |
| **2B · 加私有分类，沿用外链交付** | 在 `knowledge.read` 外再按分类授权。分类从组织结构扩展为授权边界，文章从所属分类继承访问权，列表、详情、搜索统一过滤。现有分类迁移为所有具备 KB 读权限的用户可见；附件仍是外链，隐藏 Markdown 地址无法控制外站访问。 | 沿用 2A。HTTPS 下载继续由外站服务，因没有文件代理，面板仍只控制目录入口。 | 在 2A 基础上改 `worker/kb/{routes,service,repository,schema}.ts`、后台分类表单 `AdminKbPage.tsx`、KB 类型及列表/详情。需迁移分类可见性及分类授权关系表（按稳定用户 ID 关联），含兼容数据回归追加约 4–7 人日。 |
| **2C · 私有分类、托管附件及私有 APP 文件** | 在 2B 基础上新增附件元数据、存储和鉴权下载路由。每次读取按文章和分类关系授权；后台增加上传、关联和删除。现有外链保留来源站交付，导入托管须显式迁移。 | 为 APP 平台新增可选私有文件引用，新增鉴权交付路由和私有对象存储；下载时复核 `app.download`、全局开关及 APP 状态。现有 HTTPS 条目继续按外链交付。 | 在 2B 基础上改 `worker/{kb,apps}` 路由与数据层、`worker/app.ts`、存储绑定、KB 与 APP 管理页和用户页。需附件关系、文件元数据和 APP 平台引用迁移，追加约 8–15 人日，含上传失败清理、缓存及下载回归。 |

推荐 **2A**。本阶段限制用户从面板获得已发布文章和下载链接的能力，保留旧数据和外链交付。2B、2C 需要单独决定授权模型与内容运营流程。

## 已定范围 · 拍板后的第二步

- **分享**。仅给普通用户的 `POST /api/shares` 增加 `share.create` 校验，deny 返回 403。管理员代建 `POST /api/admin/shares`、既有分享管理和历史链接有效性沿用当前实现，含 owner、全局开关和公开渲染检查。
- **KB**。`GET /api/kb`、`GET /api/kb/articles/:id`、`GET /api/kb/search` 校验 `knowledge.read`，deny 返回 403。按有效权限隐藏 `/kb` 入口，并核对列表、搜索和详情的用户端直接访问及缓存展示。
- **APP**。`GET /api/apps`、`GET /api/apps/:id` 校验 `app.download`。建议列表对 deny 沿用全局关闭的空列表响应，使现有显隐 hook 能直接消费；详情对权限 deny 返回 403，原有全局关闭仍用 404。按权限隐藏首页与「我的」下载入口，拒绝后页面不继续展示已缓存的外链。后台预览和管理走原有管理员边界。
- **权限判定和响应**。认证成功后按稳定 `users.id` 复用 `worker/accounts/permissions.ts`，`user_permission_overrides` 覆盖 `permission_defaults`，继承无覆盖时使用表中的默认值。0036 已为这三个 key 初始化 allow；缺失权限行沿用阶段 1 的拒绝语义。显隐可从本人会话数据取得有效值，实际 API 独立校验。403 使用现有 `apiError` 响应形态及通用 `FORBIDDEN`，APP 列表空响应为上述兼容例外。
- **审计**。对新增门槛的拒绝（含 APP 空响应）显式复用 `worker/admin/audit.ts` 的 `logAudit` 写入 `audit_logs`，记录会话用户 ID、权限 key、方法、路由模板及拒绝结果；省略 token、URL 参数、搜索词与正文。现有后台 mutation 中间件只审计成功的指定后台写请求，权限配置变更继续由阶段 1 的版本化批次审计。
- **数据与管理员保护**。第二步无需迁移。保留 0035/0036、覆盖和版本记录、分享记录、`user_plans`、`subscription_tokens` 及当前新模型数据。登录及管理员路径不接入这些功能 deny，保留 `worker/accounts/admin-routes.ts` 的最后管理员保护，验收仅剩一名管理员且有 deny 时仍可登录、操作管理入口和管理权限。继续使用当前新模型读取路径，禁止补回旧表查询。私有分类、附件、文件代理、订阅权限 enforcement 均在阶段 2 范围之外。

DECISION_DRAFT_DONE
