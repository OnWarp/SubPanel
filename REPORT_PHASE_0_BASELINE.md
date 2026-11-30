# SubPanel 用户与权限重构 · 阶段 0 基线

## 1. 结论摘要

调查基底 `76011dd`（Phase 7 cleanup），前序 `7238fec`、`d25e706`。GitHub HTTPS 克隆因 DNS 不可用失败；从同一仓库的本地 `subpanel-cleanup` 缓存取其 `origin/main`，在指定目录建立独立 checkout。远端实时 main 未确认。两份方案均按建议契约对照实际代码。全文涉及部署和数据库的结论均为**仅代码侧，未经 live 库验证**。未登录 Cloudflare、未运行远程命令、未改代码、未提交或推送。

现有账户资料、邮箱证明、角色、停用、回收站、审计、用户套餐与公开订阅均有实现。功能权限注册表、全局策略及用户覆盖均待实现。阶段 0 文档可交付；进入阶段 1 前仍需取得完整 Worker 测试基线、生产只读复核以及产品裁决。尤其要保护历史分享链接、两类订阅 token、既有恢复邮箱和回收站身份引用。

## 2. 用户数据、认证与权限

- `wrangler.jsonc` 将 `DB` 绑定到 `subpanel-d1`，迁移目录为 `migrations`，另有 `DATA` KV、`ASSETS`。`0001_init.sql` 的 `users` 包含 TEXT 主键 `id`（应用使用 `usr_<数字>`），唯一 `username`，`role`（admin/user），`enabled`（0/1），`password_algorithm/iterations/salt/hash`，`session_version`，可空 `email/email_normalized/email_verified_at` 以及 `created_at/updated_at`。非空 `email_normalized` 部分唯一；`0004_user_soft_delete.sql` 加 `deleted_at` 与索引，并移除单管理员索引。角色、停用与软删除是不同状态。主键继续稳定。
- `worker/accounts/repository.ts` 和 `worker/db/module-switch.ts` 以 `system_settings.accounts_d1_ready` 决定 D1 或兼容 KV `state:accounts`；D1 版账户有邮箱，KV 版邮箱返回空值。`worker/db/ensure-users.ts` 会从旧账户建立 D1 关联锚点，因此 D1 中有用户行并不足以证明认证已切换。用户名创建与查询采用 trim + lowercase，原有 schema 正则约束；邮箱同样 trim + lowercase，保留加号及点。D1 登录先以用户名查找，再按标准化邮箱；KV 只按用户名。`POST /api/login` 接受 `identifier` 和旧 `username` 字段，按标识及来源限流，认证失败同类响应。已删除和禁用账号无法登录。密码为 PBKDF2-SHA-256，默认 100,000 轮，16 字节随机盐，256 位输出，校验按记录轮数并常数时间比较。
- `worker/accounts/session.ts` 的 `subpanel_session` 是 24 小时 host-only cookie（HttpOnly、SameSite=Lax、Path=/、HTTPS 时 Secure）。值为 Base64URL JSON 加 HMAC 签名，载荷包含格式版本、用户 ID、角色、会话版本及签发/到期时间。每次受保护请求重新读取当前用户，校验 enabled、deleted_at、角色及 sessionVersion；后台使用同一会话并要求 admin。登出清当前 cookie，登出全部、密码或角色/状态变更使既发会话失效。密钥由 Worker 配置或现有 KV 机制提供，备份中须保留可恢复的原密钥材料。
- `worker/platform/http.ts` 对 `/api/*` 的非 GET/HEAD/OPTIONS 强制 Origin 等于请求 URL origin，缺失或不等均 403。应用没有通用凭据 CORS。两个域名探测端点仅成功响应显式提供 `Access-Control-Allow-Origin: *`。订阅机器客户端使用 URL token，跨域无需浏览器会话。域名限制独立于账户权限。
- 没有按用户的功能 ACL。现有门槛是角色、账号状态、资源归属、业务状态、`system_settings` 与 KV 兼容配置。开关涉及注册模式、分享 enabled/createAllowed、APP 下载显示、模块 D1 ready、统一订阅 ready/public ready、域名限制、兑换 rollout 等。`worker/accounts/admin-routes.ts` 有最后可用管理员检查，但属于读后写，尚无数据库原子守卫或并发证明。后台邮箱 PATCH 当前写入已验证时间并清理未消费验证码及变更请求，恢复端使用已验证邮箱，须把行为变化视为兼容和安全决策。
- 账号用户名/邮箱持久引用由全仓字段检索与迁移串行重放交叉核对。除 users 外，`invitations.username` 是历史用户名保留，`email_verifications.email/email_normalized` 与 `email_change_requests.current_email_normalized/new_email/new_email_normalized` 是工作流数据，`allowed_email_domains` 保存域名政策，`rate_limits` 使用登录标识/邮箱等作为限流维度。代码上的生产调用集中在 `worker/accounts/{schema,public-routes,registration,registration-routes,repository,d1-repository,email-binding,email-change,email-verification,avatar,admin-routes}.ts`、`worker/{db/ensure-users,migration/accounts,admin/service,plans/me,plans/redeem,plans/routes,tickets/repository}.ts`，以及 `src/app/{api,session,AppShell}`、`src/features/{accounts,plans,user,delivery,tickets,system}` 中的表单、展示、筛选与通知。导入器、渲染器和远端源中的 username 是代理或源凭据。新套餐和公开订阅按 ID/token 关联，未发现用户名作为已挂载订阅 URL 路径参数；登录名、历史邀请、显示名与限流统计仍需回归。

### 最终 schema 中的用户引用

| 删除策略 | 表与列 |
| --- | --- |
| RESTRICT | `invitation_redemptions.user_id`、`invite_code_redemptions.user_id`、`subscriptions.user_id`（0014 起可空）、`shares.owner_user_id`、`tickets.user_id`、`ticket_replies.author_id`、`private_entitlement_templates.owner_user_id`、`user_template_bindings.user_id`、`user_binding_requests.user_id`、`user_subscription_shares.user_id`、`unified_subscription_mappings.user_id`、`unified_subscription_checkpoints.user_id/actor_user_id`、`plan_definitions.owner_user_id`、`user_plans.user_id`、`subscription_tokens.user_id`、`redemptions.user_id` |
| CASCADE | `email_verifications.user_id`（0002 起可空）、`email_change_requests.user_id`、`user_entitlements_legacy.user_id`（0031 重命名）、`user_subscription_access.user_id`、`user_subscription_reminders.user_id` |
| 间接 FK | `binding_redemption_records(user_id,template_id)` → `user_template_bindings`；`subscription_tokens/redemptions(user_plan_id,user_id)` → `user_plans`；旧订阅关系及 `legacy_subscription_routes` 可经订阅或 token 间接关联。 |
| 无直接用户 FK | `invitations.user_id`、`redemption_records.user_id`、`audit_logs.actor_user_id`（0010 重建去除旧 SET NULL FK）、`compile_jobs.actor_user_id`、`user_binding_requests.actor`、`tickets.last_reply_by`（角色枚举），以及 `invite_codes/mail_broadcasts/subscription_template_versions/entitlement_templates/entitlement_template_versions/redemption_batches.created_by`。审计 `entity_type/entity_id` 和 JSON detail、旧 KV 账户/分享/订阅/邀请也承载逻辑引用。 |

迁移核对以最终 schema 为准，串行执行 0001–0034 的 33 个上行 SQL（编号无 0013）。临时换表版及 `migrations/down` 不算有效状态。重点变动为 0002 验证用途、0003 分享 FK、0004 软删除、0005/0012 注册与邀请、0006 APP 表重构、0007 多域名与平台、0008 旧权益、0009/0010 工单与审计、0011 知识库、0014 订阅池、0022–0025 模板/兑换/编译、0026–0028 统一订阅及映射、0029/0030 域名绑定及 HTTP 验证、0031–0034 新套餐、分组元数据、回填及渲染。

## 3. 两份方案与真实实现的差异

| 方案假设或建议 | 真实实现与接入边界 |
| --- | --- |
| users 增加用户名规范化、邮箱状态、角色、账户状态 | 已有规范化写入的 `username`、`email_normalized/email_verified_at`、`role`、`enabled/deleted_at`。缺 `display_name/avatar_key/admin_note/last_login_at/version`。session_version 已存在，语义是会话撤销；勿拿它充当资料乐观锁。头像保持现状。`worker/accounts/avatar.ts` 即时计算外部头像 URL，头像文件和引用均无面板存储。普通用户使用以用户 ID 为种子的 DiceBear；管理员有绑定邮箱时使用按规范化邮箱计算的 Gravatar，否则使用 DiceBear。资料接口返回 URL 供前端展示。 |
| `permission_definitions`、`permission_defaults`、`user_permission_overrides` | 三者均不存在；已有 `user_entitlements_legacy`、`user_template_bindings`、`user_plans` 属套餐/节点权益。权限 key 由代码注册，避免重复建定义表。 |
| `audit_events`、`pending_email_changes` | 无这两个建议表；审计复用 `audit_logs`（admin mutation 与业务 audit）；现有邮箱流程使用 `email_change_requests`/`email_verifications`。普通用户邮箱更改的发起及确认均要求当前密码，确认还需新邮箱验证码；当前代码通过 email_verifications 的 change_email 用途处理。 |
| `GET /api/me`、`PATCH /api/me/profile`、`POST /api/me/avatar` | 均未注册。已有 `GET /api/account`、`GET /api/account/profile`、`GET /api/me/overview`，后者组合个人与套餐摘要。未注册上传头像或自行修改用户名的 API。 |
| `POST /api/me/email-change` 及 `/confirm` | 均未注册。实际使用 `POST /api/account/email/change` 及 `/confirm`，另有 email/bind 两条。 |
| `GET /api/admin/users`、`GET /api/admin/users/:id` | 已有分页、搜索、删除状态、角色、启用及到期筛选；详情返回用户、旧权益兼容字段及邀请兑换，新套餐另走 `/users/:id/plans`。无权限筛选；保留 `subscriptionCount` 字段，并核实列表/详情计数口径。 |
| 管理员 profile/status/role 独立 PATCH | 均未注册；`PATCH /api/admin/users/:id` 同时支持 email/enabled/role（含已验证邮箱旧语义）；另有密码、软删除、恢复、清除邮箱资料等动作。 |
| 用户权限 GET/PATCH、默认权限 GET/PATCH、权限 batch POST | `/api/admin/users/:id/permissions`、`/api/admin/permissions/defaults`、`/api/admin/users/permissions/batch` 均未注册；先确认版本、权限来源、审计和批量原子边界。 |
| 知识库公开/私有分类及附件授权 | 现有全部用户 API 要会话，以 published 过滤；分类是组织结构。无匿名类别、文章 ACL 或单独附件 HTTP 路由；外链 Markdown 资源是另一边界。 |
| APP 公开下载/私有下载签发 | 目录和详情要登录；全局开关和 APP 启用状态筛选；返回外部 HTTPS 地址，无面板文件代理、私有存储或签名 URL API。外部地址的权限由目标站决定。 |
| 历史分享链接语义继续保留 | 已有匿名 token 路径及可选登录/密码，历史与新计划 scope 并存于实现层；当前创建明确要求 scope、D1 ready、有效业务资源。后台旧创建入口还要求已分配 subscriptionId，需契约回归。既发链接还依赖全局开关、owner/权益状态、过期、撤销与次数。 |
| 一个用户多个套餐及原 token | 真实有新模型及旧 `plans_legacy/user_entitlements_legacy/subscriptions` 等兼容路径；`/api/admin/plans` 共享入口按输入分发。`/s` 同时承担新订阅与历史分享页面，`/sub` 解析旧 token 到新套餐映射。旧 router 文件的存在不能证明路由挂载。 |
| 方案遗漏的兼容接口 | Bootstrap/setup、公开注册模式和邀请兼容、恢复密码、登出全部、回收站、试用、旧兑换批次、模板绑定/编译、系统域名探测、工单和公告均仍存在。新权限应对这些现有路由保持原有边界。 |

## 4. 已挂载路由矩阵

以 `worker/app.ts` 实际挂载后的 Hono 注册表为准。用仓库 esbuild 对入口做只读取证，Cloudflare 模块替换为固定空实现，仅枚举注册记录，未调用处理器。包含常量、动态模板、循环生成路由。排除 middleware 记录，保留显式兜底路由。Hono 自动对 GET 提供 HEAD 分发；验证探针明确只收原始 GET，分享公开分支也按实际 method 判定。SPA fallback 仅非 API 且非订阅的 GET/HEAD HTML 导航，Worker 静态资源与 SPA 由 ASSETS 配置共同处理。

身份与权限列中，会话表示有效且当前用户状态仍允许；管理员表示同一会话附加 admin 角色；所有路由还遵循域名门控（探针/实例/健康例外），API 写操作需同源 Origin。机器列指无浏览器会话的既有客户端或协议用法，管理 API 仍为会话型。

合计 **243** 条，其中 **238** 条 API 注册。

| 方法与路径 | 身份 | 权限与门槛 | 资源归属 | 可匿名 | 机器 | 现有行为 |
| --- | --- | --- | --- | --- | --- | --- |
| `GET /.well-known/subpanel-verify` | 无面板会话 | 挑战、结构、限流 | 目标主机 | 是 | 是 | 返回域名验证证明；公开 CORS |
| `GET /api/account` | 会话 | 现有归属/业务规则 | 本人 | 否 | 否 | 会话主体摘要 |
| `POST /api/account/email/bind` | 会话 | 现有归属/业务规则 | 本人及邮箱 | 否 | 否 | 发绑定码 |
| `POST /api/account/email/bind/confirm` | 会话 | 现有归属/业务规则 | 本人及邮箱 | 否 | 否 | 消费绑定码并绑定邮箱 |
| `POST /api/account/email/change` | 会话 | 现有归属/业务规则 | 本人及新邮箱 | 否 | 否 | 现有验证流程发变更码 |
| `POST /api/account/email/change/confirm` | 会话 | 现有归属/业务规则 | 本人及新邮箱 | 否 | 否 | 验证码确认并提交邮箱变更 |
| `GET /api/account/entitlement` | 会话 | 现有归属/业务规则 | 本人 | 否 | 否 | 旧权益与流量摘要 |
| `POST /api/account/logout` | 会话 | 现有归属/业务规则 | 本人 | 否 | 否 | 清 Cookie |
| `POST /api/account/logout-all` | 会话 | 现有归属/业务规则 | 本人 | 否 | 否 | 提升会话版本并清 Cookie |
| `POST /api/account/password` | 会话 | 现有归属/业务规则 | 本人 | 否 | 否 | 验证当前密码，更新及替换会话 |
| `GET /api/account/plans` | 会话 | 现有归属/业务规则 | 启用的旧计划目录 | 否 | 否 | 登录后可查看旧公开计划 |
| `GET /api/account/profile` | 会话 | 现有归属/业务规则 | 本人 | 否 | 否 | 资料及头像 URL |
| `GET /api/account/subscription-platforms` | 会话 | 现有归属/业务规则 | 全局平台 | 否 | 否 | 返回启用平台 |
| `GET /api/admin/apps` | 管理员会话 | admin | APP 目录 | 否 | 否 | 读取 |
| `POST /api/admin/apps` | 管理员会话 | admin | APP 目录 | 否 | 否 | 创建或执行 |
| `DELETE /api/admin/apps/:id` | 管理员会话 | admin | APP 目录 | 否 | 否 | 删除 |
| `PUT /api/admin/apps/:id` | 管理员会话 | admin | APP 目录 | 否 | 否 | 写入 |
| `POST /api/admin/apps/:id/enabled` | 管理员会话 | admin | APP 目录 | 否 | 否 | 切换启用状态 |
| `GET /api/admin/audit-logs` | 管理员会话 | admin | 系统审计 | 否 | 否 | 分页/筛选审计记录 |
| `GET /api/admin/catalog` | 管理员会话 | admin | 节点/来源/分组目录及导入 | 否 | 否 | 读取 |
| `POST /api/admin/catalog/groups` | 管理员会话 | admin | 节点分组及套餐关系 | 否 | 否 | 创建或执行 |
| `DELETE /api/admin/catalog/groups/:groupId` | 管理员会话 | admin | 节点分组及套餐关系 | 否 | 否 | 删除 |
| `GET /api/admin/catalog/groups/:groupId` | 管理员会话 | admin | 节点分组及套餐关系 | 否 | 否 | 读取 |
| `PUT /api/admin/catalog/groups/:groupId` | 管理员会话 | admin | 节点分组及套餐关系 | 否 | 否 | 写入 |
| `GET /api/admin/catalog/groups/:groupId/plans` | 管理员会话 | admin | 套餐目录或新套餐定义 | 否 | 否 | 读取 |
| `POST /api/admin/catalog/groups/preview` | 管理员会话 | admin | 节点分组及套餐关系 | 否 | 否 | 预览 |
| `POST /api/admin/catalog/nodes` | 管理员会话 | admin | 节点目录 | 否 | 否 | 创建或执行 |
| `PATCH /api/admin/catalog/nodes/:nodeId` | 管理员会话 | admin | 节点目录 | 否 | 否 | 部分更新 |
| `POST /api/admin/catalog/nodes/:nodeId/details` | 管理员会话 | admin | 节点目录 | 否 | 否 | 查看详情 |
| `POST /api/admin/catalog/nodes/:nodeId/test-output` | 管理员会话 | admin | 节点目录 | 否 | 否 | 测试渲染 |
| `POST /api/admin/catalog/preview` | 管理员会话 | admin | 节点/来源/分组目录及导入 | 否 | 否 | 预览 |
| `POST /api/admin/catalog/sources` | 管理员会话 | admin | 订阅来源或同步记录 | 否 | 否 | 创建或执行 |
| `DELETE /api/admin/catalog/sources/:sourceId` | 管理员会话 | admin | 订阅来源或同步记录 | 否 | 否 | 删除 |
| `PUT /api/admin/catalog/sources/:sourceId` | 管理员会话 | admin | 订阅来源或同步记录 | 否 | 否 | 写入 |
| `POST /api/admin/catalog/sources/:sourceId/cancel-sync` | 管理员会话 | admin | 订阅来源或同步记录 | 否 | 否 | 取消同步 |
| `POST /api/admin/catalog/sources/:sourceId/confirm-sync` | 管理员会话 | admin | 订阅来源或同步记录 | 否 | 否 | 确认同步 |
| `POST /api/admin/catalog/sources/:sourceId/preview-diff` | 管理员会话 | admin | 订阅来源或同步记录 | 否 | 否 | 预览差异 |
| `POST /api/admin/catalog/sources/:sourceId/refresh` | 管理员会话 | admin | 订阅来源或同步记录 | 否 | 否 | 刷新 |
| `GET /api/admin/catalog/sources/:sourceId/sync-runs` | 管理员会话 | admin | 订阅来源或同步记录 | 否 | 否 | 同步历史 |
| `GET /api/admin/compile-jobs` | 管理员会话 | admin | 编译任务或批次 | 否 | 否 | 读取 |
| `GET /api/admin/compile-jobs/:id` | 管理员会话 | admin | 编译任务或批次 | 否 | 否 | 读取 |
| `POST /api/admin/compile-jobs/:id/cancel` | 管理员会话 | admin | 编译任务或批次 | 否 | 否 | 取消 |
| `GET /api/admin/compile-jobs/:id/items` | 管理员会话 | admin | 编译任务或批次 | 否 | 否 | 读取任务项 |
| `POST /api/admin/compile-jobs/:id/retry` | 管理员会话 | admin | 编译任务或批次 | 否 | 否 | 重试 |
| `POST /api/admin/compile-jobs/:id/run` | 管理员会话 | admin | 编译任务或批次 | 否 | 否 | 运行 |
| `POST /api/admin/compile-jobs/batch` | 管理员会话 | admin | 编译任务或批次 | 否 | 否 | 创建或执行 |
| `GET /api/admin/compile-jobs/batch/capabilities` | 管理员会话 | admin | 编译任务或批次 | 否 | 否 | 读取批量能力 |
| `POST /api/admin/compile-jobs/batch/preview` | 管理员会话 | admin | 编译任务或批次 | 否 | 否 | 预览 |
| `GET /api/admin/email-domains` | 管理员会话 | admin | 注册域名政策 | 否 | 否 | 读取 |
| `POST /api/admin/email-domains` | 管理员会话 | admin | 注册域名政策 | 否 | 否 | 创建或执行 |
| `DELETE /api/admin/email-domains/:domain` | 管理员会话 | admin | 注册域名政策 | 否 | 否 | 删除 |
| `GET /api/admin/entitlements/trial` | 管理员会话 | admin | 试用全局配置 | 否 | 否 | 读取 |
| `PUT /api/admin/entitlements/trial` | 管理员会话 | admin | 试用全局配置 | 否 | 否 | 写入 |
| `GET /api/admin/invitations` | 管理员会话 | admin | 邀请或邀请码 | 否 | 否 | 读取 |
| `POST /api/admin/invitations` | 管理员会话 | admin | 邀请或邀请码 | 否 | 否 | 创建或执行 |
| `DELETE /api/admin/invitations/:id` | 管理员会话 | admin | 邀请或邀请码 | 否 | 否 | 删除 |
| `POST /api/admin/invitations/:id/delete` | 管理员会话 | admin | 邀请或邀请码 | 否 | 否 | 创建或执行 |
| `GET /api/admin/invites` | 管理员会话 | admin | 邀请或邀请码 | 否 | 否 | 读取 |
| `POST /api/admin/invites` | 管理员会话 | admin | 邀请或邀请码 | 否 | 否 | 创建或执行 |
| `DELETE /api/admin/invites/:id` | 管理员会话 | admin | 邀请或邀请码 | 否 | 否 | 删除 |
| `POST /api/admin/jobs/expiry-reminders` | 管理员会话 | admin | 符合条件的用户 | 否 | 否 | 执行到期邮件任务 |
| `GET /api/admin/kb/articles` | 管理员会话 | admin | 知识库文章（含草稿） | 否 | 否 | 读取 |
| `POST /api/admin/kb/articles` | 管理员会话 | admin | 知识库文章（含草稿） | 否 | 否 | 创建或执行 |
| `DELETE /api/admin/kb/articles/:id` | 管理员会话 | admin | 知识库文章（含草稿） | 否 | 否 | 删除 |
| `GET /api/admin/kb/articles/:id` | 管理员会话 | admin | 知识库文章（含草稿） | 否 | 否 | 读取 |
| `PUT /api/admin/kb/articles/:id` | 管理员会话 | admin | 知识库文章（含草稿） | 否 | 否 | 写入 |
| `GET /api/admin/kb/categories` | 管理员会话 | admin | 知识库分类 | 否 | 否 | 读取 |
| `POST /api/admin/kb/categories` | 管理员会话 | admin | 知识库分类 | 否 | 否 | 创建或执行 |
| `DELETE /api/admin/kb/categories/:id` | 管理员会话 | admin | 知识库分类 | 否 | 否 | 删除 |
| `PUT /api/admin/kb/categories/:id` | 管理员会话 | admin | 知识库分类 | 否 | 否 | 写入 |
| `GET /api/admin/mail-broadcasts` | 管理员会话 | admin | 邮件广播 | 否 | 否 | 读取 |
| `POST /api/admin/mail-broadcasts` | 管理员会话 | admin | 邮件广播 | 否 | 否 | 创建或执行 |
| `GET /api/admin/mail-templates` | 管理员会话 | admin | 邮件模板 | 否 | 否 | 读取 |
| `DELETE /api/admin/mail-templates/:key` | 管理员会话 | admin | 邮件模板 | 否 | 否 | 删除 |
| `PUT /api/admin/mail-templates/:key` | 管理员会话 | admin | 邮件模板 | 否 | 否 | 写入 |
| `POST /api/admin/mail/test` | 管理员会话 | admin | 指定收件地址 | 否 | 否 | 测试邮件 |
| `POST /api/admin/migration/run` | 管理员会话 | admin | 模块数据 | 否 | 否 | 执行管理员指定的数据迁移 |
| `GET /api/admin/notices` | 管理员会话 | admin | 公告 | 否 | 否 | 读取 |
| `POST /api/admin/notices` | 管理员会话 | admin | 公告 | 否 | 否 | 创建或执行 |
| `DELETE /api/admin/notices/:id` | 管理员会话 | admin | 公告 | 否 | 否 | 删除 |
| `PUT /api/admin/notices/:id` | 管理员会话 | admin | 公告 | 否 | 否 | 写入 |
| `GET /api/admin/operations/status` | 管理员会话 | admin | 部署 | 否 | 否 | 读取 KV cron 最近状态 |
| `GET /api/admin/plan-definitions` | 管理员会话 | admin | 新套餐定义 | 否 | 否 | 读取 |
| `POST /api/admin/plan-definitions` | 管理员会话 | admin | 新套餐定义 | 否 | 否 | 创建或执行 |
| `DELETE /api/admin/plan-definitions/:id` | 管理员会话 | admin | 新套餐定义 | 否 | 否 | 删除 |
| `GET /api/admin/plan-definitions/:id` | 管理员会话 | admin | 新套餐定义 | 否 | 否 | 读取 |
| `PATCH /api/admin/plan-definitions/:id` | 管理员会话 | admin | 新套餐定义 | 否 | 否 | 部分更新 |
| `POST /api/admin/plan-definitions/:id/duplicate` | 管理员会话 | admin | 新套餐定义 | 否 | 否 | 复制 |
| `GET /api/admin/plan-definitions/:id/preview` | 管理员会话 | admin | 新套餐定义 | 否 | 否 | 预览 |
| `GET /api/admin/plan-definitions/:id/users` | 管理员会话 | admin | 新套餐定义 | 否 | 否 | 读取 |
| `POST /api/admin/plan-definitions/preview` | 管理员会话 | admin | 新套餐定义 | 否 | 否 | 预览 |
| `GET /api/admin/plans` | 管理员会话 | admin | 套餐目录或新套餐定义 | 否 | 否 | 读取 |
| `POST /api/admin/plans` | 管理员会话 | admin | 套餐目录或新套餐定义 | 否 | 否 | 创建或执行 |
| `DELETE /api/admin/plans/:id` | 管理员会话 | admin | 套餐目录或新套餐定义 | 否 | 否 | 删除 |
| `GET /api/admin/plans/:id` | 管理员会话 | admin | 套餐目录或新套餐定义 | 否 | 否 | 读取 |
| `PATCH /api/admin/plans/:id` | 管理员会话 | admin | 套餐目录或新套餐定义 | 否 | 否 | 部分更新 |
| `PUT /api/admin/plans/:id` | 管理员会话 | admin | 套餐目录或新套餐定义 | 否 | 否 | 写入 |
| `POST /api/admin/plans/:id/duplicate` | 管理员会话 | admin | 套餐目录或新套餐定义 | 否 | 否 | 复制 |
| `PUT /api/admin/plans/:id/entitlement-template` | 管理员会话 | admin | 套餐目录或新套餐定义 | 否 | 否 | 写入 |
| `GET /api/admin/plans/:id/preview` | 管理员会话 | admin | 套餐目录或新套餐定义 | 否 | 否 | 预览 |
| `GET /api/admin/plans/:id/users` | 管理员会话 | admin | 套餐目录或新套餐定义 | 否 | 否 | 读取 |
| `POST /api/admin/plans/preview` | 管理员会话 | admin | 套餐目录或新套餐定义 | 否 | 否 | 预览 |
| `GET /api/admin/redeem-codes` | 管理员会话 | admin | 新兑换码或指定码记录 | 否 | 否 | 读取 |
| `POST /api/admin/redeem-codes` | 管理员会话 | admin | 新兑换码或指定码记录 | 否 | 否 | 创建或执行 |
| `DELETE /api/admin/redeem-codes/:id` | 管理员会话 | admin | 新兑换码或指定码记录 | 否 | 否 | 删除 |
| `PATCH /api/admin/redeem-codes/:id` | 管理员会话 | admin | 新兑换码或指定码记录 | 否 | 否 | 部分更新 |
| `GET /api/admin/redeem-codes/:id/redemptions` | 管理员会话 | admin | 新兑换码或指定码记录 | 否 | 否 | 查询兑换记录 |
| `GET /api/admin/redemption-batches` | 管理员会话 | admin | 旧兑换批次、兑换码或记录 | 否 | 否 | 读取 |
| `POST /api/admin/redemption-batches` | 管理员会话 | admin | 旧兑换批次、兑换码或记录 | 否 | 否 | 创建或执行 |
| `GET /api/admin/redemption-batches/:id` | 管理员会话 | admin | 旧兑换批次、兑换码或记录 | 否 | 否 | 读取 |
| `GET /api/admin/redemption-batches/:id/audit` | 管理员会话 | admin | 旧兑换批次、兑换码或记录 | 否 | 否 | 查询审计 |
| `GET /api/admin/redemption-batches/:id/codes` | 管理员会话 | admin | 旧兑换批次、兑换码或记录 | 否 | 否 | 查询兑换码 |
| `POST /api/admin/redemption-batches/:id/disable` | 管理员会话 | admin | 旧兑换批次、兑换码或记录 | 否 | 否 | 停用 |
| `POST /api/admin/redemption-codes/:id/revoke` | 管理员会话 | admin | 旧兑换批次、兑换码或记录 | 否 | 否 | 撤销 |
| `GET /api/admin/redemption-records` | 管理员会话 | admin | 旧兑换批次、兑换码或记录 | 否 | 否 | 读取 |
| `GET /api/admin/share-settings` | 管理员会话 | admin | 全局分享设置 | 否 | 否 | 读取 |
| `PUT /api/admin/share-settings` | 管理员会话 | admin | 全局分享设置 | 否 | 否 | 写入 |
| `GET /api/admin/shares` | 管理员会话 | admin | 跨用户分享 | 否 | 否 | 按用户、订阅、状态查询 |
| `POST /api/admin/shares` | 管理员会话 | admin | 受管理的已分配旧订阅及指定 scope | 否 | 否 | 代用户创建；保留 createAllowed 等条件 |
| `POST /api/admin/shares/:id/disable` | 管理员会话 | admin | 指定用户或全局分享 | 否 | 否 | 停用 |
| `POST /api/admin/shares/:id/revoke` | 管理员会话 | admin | 指定用户或全局分享 | 否 | 否 | 撤销 |
| `GET /api/admin/stats` | 管理员会话 | admin | 部署 | 否 | 否 | 后台汇总 |
| `GET /api/admin/subscription-templates` | 管理员会话 | admin | 授权模板及版本 | 否 | 否 | 读取 |
| `POST /api/admin/subscription-templates` | 管理员会话 | admin | 授权模板及版本 | 否 | 否 | 创建或执行 |
| `DELETE /api/admin/subscription-templates/:id` | 管理员会话 | admin | 授权模板及版本 | 否 | 否 | 删除 |
| `GET /api/admin/subscription-templates/:id` | 管理员会话 | admin | 授权模板及版本 | 否 | 否 | 读取 |
| `PATCH /api/admin/subscription-templates/:id` | 管理员会话 | admin | 授权模板及版本 | 否 | 否 | 部分更新 |
| `POST /api/admin/subscription-templates/:id/copy` | 管理员会话 | admin | 授权模板及版本 | 否 | 否 | 复制或复制链接 |
| `GET /api/admin/subscription-templates/:id/versions` | 管理员会话 | admin | 授权模板及版本 | 否 | 否 | 历史版本 |
| `GET /api/admin/subscriptions/trial` | 管理员会话 | admin | 试用全局配置 | 否 | 否 | 读取 |
| `PUT /api/admin/subscriptions/trial` | 管理员会话 | admin | 试用全局配置 | 否 | 否 | 写入 |
| `GET /api/admin/system/app-downloads` | 管理员会话 | admin | 下载全局开关 | 否 | 否 | 读取 |
| `PUT /api/admin/system/app-downloads` | 管理员会话 | admin | 下载全局开关 | 否 | 否 | 写入 |
| `PUT /api/admin/system/domain-restriction` | 管理员会话 | admin | 域名门控配置 | 否 | 否 | 写入 |
| `GET /api/admin/system/domains` | 管理员会话 | admin | 域名绑定与验证 | 否 | 否 | 读取 |
| `POST /api/admin/system/domains/:kind` | 管理员会话 | admin | 域名绑定与验证 | 否 | 否 | 创建或执行 |
| `DELETE /api/admin/system/domains/:kind/:id` | 管理员会话 | admin | 域名绑定与验证 | 否 | 否 | 删除 |
| `PATCH /api/admin/system/domains/:kind/:id` | 管理员会话 | admin | 域名绑定与验证 | 否 | 否 | 部分更新 |
| `POST /api/admin/system/domains/:kind/:id/challenge` | 管理员会话 | admin | 域名绑定与验证 | 否 | 否 | 生成挑战 |
| `POST /api/admin/system/domains/:kind/:id/primary` | 管理员会话 | admin | 域名绑定与验证 | 否 | 否 | 设为主域名 |
| `POST /api/admin/system/domains/:kind/:id/verify` | 管理员会话 | admin | 域名绑定与验证 | 否 | 否 | 验证 |
| `GET /api/admin/system/mail` | 管理员会话 | admin | 邮件配置 | 否 | 否 | 读取 |
| `PUT /api/admin/system/mail` | 管理员会话 | admin | 邮件配置 | 否 | 否 | 写入 |
| `GET /api/admin/system/registration` | 管理员会话 | admin | 注册模式 | 否 | 否 | 读取 |
| `PUT /api/admin/system/registration` | 管理员会话 | admin | 注册模式 | 否 | 否 | 写入 |
| `GET /api/admin/system/reminders` | 管理员会话 | admin | 邮件提醒配置 | 否 | 否 | 读取 |
| `PUT /api/admin/system/reminders` | 管理员会话 | admin | 邮件提醒配置 | 否 | 否 | 写入 |
| `GET /api/admin/system/status` | 管理员会话 | admin | 部署 | 否 | 否 | 读取系统状态 |
| `GET /api/admin/system/subscription-platforms` | 管理员会话 | admin | 订阅平台配置 | 否 | 否 | 读取 |
| `PUT /api/admin/system/subscription-platforms` | 管理员会话 | admin | 订阅平台配置 | 否 | 否 | 写入 |
| `GET /api/admin/tickets` | 管理员会话 | admin | 跨用户工单 | 否 | 否 | 读取 |
| `GET /api/admin/tickets/:id` | 管理员会话 | admin | 跨用户工单 | 否 | 否 | 读取 |
| `POST /api/admin/tickets/:id/close` | 管理员会话 | admin | 跨用户工单 | 否 | 否 | 关闭 |
| `POST /api/admin/tickets/:id/reopen` | 管理员会话 | admin | 跨用户工单 | 否 | 否 | 重开 |
| `POST /api/admin/tickets/:id/replies` | 管理员会话 | admin | 跨用户工单 | 否 | 否 | 回复 |
| `DELETE /api/admin/user-plans/:id` | 管理员会话 | admin | 指定套餐实例 | 否 | 否 | 删除 |
| `PATCH /api/admin/user-plans/:id` | 管理员会话 | admin | 指定套餐实例 | 否 | 否 | 部分更新 |
| `POST /api/admin/user-plans/:id/pause` | 管理员会话 | admin | 指定套餐实例 | 否 | 否 | 暂停 |
| `GET /api/admin/user-plans/:id/preview` | 管理员会话 | admin | 指定套餐实例 | 否 | 否 | 预览 |
| `POST /api/admin/user-plans/:id/renew` | 管理员会话 | admin | 指定套餐实例 | 否 | 否 | 续期 |
| `POST /api/admin/user-plans/:id/reset-token` | 管理员会话 | admin | 指定套餐实例 | 否 | 否 | 轮换凭据 |
| `POST /api/admin/user-plans/:id/resume` | 管理员会话 | admin | 指定套餐实例 | 否 | 否 | 恢复 |
| `POST /api/admin/user-plans/:id/subscription-link` | 管理员会话 | admin | 指定套餐实例 | 否 | 否 | 读取或签发链接 |
| `GET /api/admin/users` | 管理员会话 | admin | 跨用户 | 否 | 否 | 账户分页、筛选、套餐计数 |
| `DELETE /api/admin/users/:id` | 管理员会话 | admin | 指定用户 | 否 | 否 | 软删除并撤销会话 |
| `GET /api/admin/users/:id` | 管理员会话 | admin | 指定用户 | 否 | 否 | 用户详情、账户计数与邀请历史 |
| `PATCH /api/admin/users/:id` | 管理员会话 | admin | 指定用户 | 否 | 否 | 改邮箱、启用状态、角色；最后管理员保护 |
| `POST /api/admin/users/:id/aggregate-subscription-link` | 管理员会话 | admin | 指定用户及其权益/凭据 | 否 | 否 | 读取或签发聚合链接 |
| `GET /api/admin/users/:id/entitlement` | 管理员会话 | admin | 指定用户及其权益/凭据 | 否 | 否 | 读取 |
| `POST /api/admin/users/:id/entitlement` | 管理员会话 | admin | 指定用户及其权益/凭据 | 否 | 否 | 创建或执行 |
| `POST /api/admin/users/:id/password` | 管理员会话 | admin | 指定用户及其权益/凭据 | 否 | 否 | 设密码 |
| `GET /api/admin/users/:id/plans` | 管理员会话 | admin | 指定用户的套餐实例 | 否 | 否 | 读取 |
| `POST /api/admin/users/:id/plans` | 管理员会话 | admin | 指定用户的套餐实例 | 否 | 否 | 创建或执行 |
| `POST /api/admin/users/:id/purge` | 管理员会话 | admin | 已软删除的用户 | 否 | 否 | 有需保留历史时 409；否则清理 D1/KV 并移除账户 |
| `POST /api/admin/users/:id/reset-aggregate-token` | 管理员会话 | admin | 指定用户及其权益/凭据 | 否 | 否 | 轮换聚合凭据 |
| `POST /api/admin/users/:id/reset-password` | 管理员会话 | admin | 指定用户及其权益/凭据 | 否 | 否 | 邮件重置 |
| `POST /api/admin/users/:id/restore` | 管理员会话 | admin | 已软删除的用户 | 否 | 否 | 恢复账号 |
| `GET /api/admin/users/:id/subscription-plan` | 管理员会话 | admin | 指定用户及其权益/凭据 | 否 | 否 | 读取 |
| `POST /api/admin/users/:id/subscription-plan` | 管理员会话 | admin | 指定用户及其权益/凭据 | 否 | 否 | 创建或执行 |
| `GET /api/admin/users/:id/subscription/fetch-stats` | 管理员会话 | admin＋统一订阅 ready | 指定用户的统一订阅 | 否 | 否 | 读取拉取统计 |
| `GET /api/admin/users/:id/subscription/preview` | 管理员会话 | admin＋统一订阅 ready | 指定用户的统一订阅 | 否 | 否 | 预览 |
| `POST /api/admin/users/:id/subscription/reset-token` | 管理员会话 | admin＋统一订阅 ready | 指定用户的统一订阅 | 否 | 否 | 轮换凭据 |
| `GET /api/admin/users/:id/subscription/summary` | 管理员会话 | admin＋统一订阅 ready | 指定用户的统一订阅 | 否 | 否 | 读取摘要 |
| `GET /api/admin/users/:id/template-bindings` | 管理员会话 | admin＋统一订阅 ready | 指定用户的模板绑定 | 否 | 否 | 读取 |
| `DELETE /api/admin/users/:id/template-bindings/:templateId` | 管理员会话 | admin＋统一订阅 ready | 指定用户的模板绑定 | 否 | 否 | 删除 |
| `PUT /api/admin/users/:id/template-bindings/:templateId` | 管理员会话 | admin＋统一订阅 ready | 指定用户的模板绑定 | 否 | 否 | 写入 |
| `GET /api/admin/users/:id/template-bindings/:templateId/preview` | 管理员会话 | admin＋统一订阅 ready | 指定用户的模板绑定 | 否 | 否 | 预览 |
| `POST /api/admin/users/:id/template-bindings/private-template` | 管理员会话 | admin＋统一订阅 ready | 指定用户的模板绑定 | 否 | 否 | 建私有模板 |
| `POST /api/admin/users/:id/template-bindings/replace` | 管理员会话 | admin＋统一订阅 ready | 指定用户的模板绑定 | 否 | 否 | 替换绑定 |
| `GET /api/apps` | 会话 | 现有归属/业务规则＋模块规则 §5 | 启用 APP | 否 | 否 | 目录；全局关闭返回空数组 |
| `GET /api/apps/:id` | 会话 | 现有归属/业务规则＋模块规则 §5 | 指定启用 APP | 否 | 否 | 外部 HTTPS 平台链接；关闭或缺失 404 |
| `GET /api/bootstrap` | 条件会话 | 会话可选 | 部署/当前用户 | 是 | 否 | 初始化状态及有会话时的用户摘要 |
| `GET /api/health` | 无面板会话 | 无 | 部署 | 是 | 是 | 健康状态 |
| `GET /api/invites/:token` | 无面板会话 | 无 | 邀请链接 | 是 | 否 | 302 至注册页 |
| `POST /api/invites/:token` | 无面板会话 | 无 | 旧邀请链接 | 是 | 否 | 410，提示用注册 |
| `GET /api/kb` | 会话 | 现有归属/业务规则＋模块规则 §5 | 已发布分类内容 | 否 | 否 | 知识库目录 |
| `GET /api/kb/articles/:id` | 会话 | 现有归属/业务规则＋模块规则 §5 | 指定已发布文章 | 否 | 否 | 详情；未发布或不存在 404 |
| `GET /api/kb/search` | 会话 | 现有归属/业务规则＋模块规则 §5 | 已发布文章 | 否 | 否 | 关键词搜索 |
| `POST /api/login` | 无面板会话 | 凭据 | 登录标识 | 是 | 否 | 校验凭据并签发会话 |
| `GET /api/me/overview` | 会话 | 现有归属/业务规则 | 本人 | 否 | 否 | 组合资料及套餐摘要 |
| `GET /api/me/plans` | 会话 | 现有归属/业务规则 | 本人套餐 | 否 | 否 | 分页、状态和搜索 |
| `GET /api/me/plans/:instanceId` | 会话 | 现有归属/业务规则 | 本人指定套餐 | 否 | 否 | 读取套餐详情 |
| `POST /api/me/plans/redeem` | 会话 | 现有归属/业务规则 | 本人 | 否 | 否 | 同 /api/me/redeem |
| `POST /api/me/redeem` | 会话 | 现有归属/业务规则 | 本人 | 否 | 否 | 原子兑换，幂等重放 |
| `GET /api/me/redemptions` | 会话 | 现有归属/业务规则 | 本人旧兑换记录 | 否 | 否 | 分页历史 |
| `POST /api/me/redemptions` | 会话 | 现有归属/业务规则 | 本人、旧兑换码 | 否 | 否 | 确认旧版兑换，受 rollout/账号检查 |
| `POST /api/me/redemptions/preview` | 会话 | 现有归属/业务规则 | 本人、旧兑换码 | 否 | 否 | 预览旧版兑换 |
| `GET /api/me/subscriptions` | 会话 | 现有归属/业务规则 | 本人套餐及聚合 | 否 | 否 | 订阅状态及脱敏入口 |
| `POST /api/me/subscriptions/copy` | 会话 | 现有归属/业务规则 | 本人套餐或聚合 | 否 | 否 | 取得或创建可复制链接 |
| `GET /api/notices` | 会话 | 现有归属/业务规则 | 平台已发布公告 | 否 | 否 | 读取用户公告 |
| `POST /api/password/forgot` | 无面板会话 | 限流；已验证邮箱才发 | 邮箱 | 是 | 否 | 一致成功响应，符合条件时发起找回 |
| `POST /api/password/reset` | 无面板会话 | D1 就绪＋验证码 | 验证码关联用户 | 是 | 否 | 重置密码及提升会话版本 |
| `POST /api/register` | 无面板会话 | 注册模式、验证码、邀请码规则 | 待建账户 | 是 | 否 | 创建账户及相关登记 |
| `GET /api/register/config` | 无面板会话 | 无 | 注册配置 | 是 | 否 | 返回模式 |
| `POST /api/register/send-code` | 无面板会话 | 注册模式、邮箱规则及限流 | 目标邮箱 | 是 | 否 | 发验证码 |
| `POST /api/setup` | 无面板会话 | 初始化密钥 | 首次管理员 | 是 | 否 | 仅空系统初始化 |
| `GET /api/shares` | 会话 | 现有归属/业务规则＋模块规则 §5 | 本人分享 | 否 | 否 | 列出自身分享 |
| `POST /api/shares` | 会话 | 现有归属/业务规则＋模块规则 §5 | 本人有效套餐权益 | 否 | 否 | 受全局开关、创建策略、scope 与额度限制 |
| `DELETE /api/shares/:id` | 会话 | 现有归属/业务规则 | 本人分享 | 否 | 否 | 删除 |
| `PUT /api/shares/:id` | 会话 | 现有归属/业务规则 | 本人分享 | 否 | 否 | 写入 |
| `POST /api/shares/:id/disable` | 会话 | 现有归属/业务规则 | 本人分享 | 否 | 否 | 停用 |
| `POST /api/shares/:id/enable` | 会话 | 现有归属/业务规则 | 本人分享 | 否 | 否 | 启用 |
| `POST /api/shares/:id/reset-token` | 会话 | 现有归属/业务规则 | 本人分享 | 否 | 否 | 轮换凭据 |
| `POST /api/shares/:id/reveal` | 会话 | 现有归属/业务规则 | 本人分享 | 否 | 否 | 读取原始链接 |
| `POST /api/shares/:id/revoke` | 会话 | 现有归属/业务规则 | 本人分享 | 否 | 否 | 撤销 |
| `GET /api/shares/:token/export` | 条件会话 | token；按配置需登录或分享 Cookie | token 所指分享及有效权益 | 条件 | 条件 | 导出文件或返回订阅链接，受访问量限制 |
| `GET /api/shares/:token/meta` | 条件会话 | token；按配置需登录或分享 Cookie | token 所指分享 | 条件 | 否 | 返回可见摘要 |
| `POST /api/shares/:token/verify` | 条件会话 | token、密码；按配置需登录 | token 所指分享 | 条件 | 否 | 签发分享会话 Cookie |
| `POST /api/shares/revoke-all` | 会话 | 现有归属/业务规则 | 本人分享 | 否 | 否 | 撤销全部 |
| `GET /api/system/instance` | 无面板会话 | 无 | 部署 | 是 | 是 | 返回实例 ID，缺失时初始化；公开 CORS |
| `GET /api/tickets` | 会话 | 现有归属/业务规则 | 本人工单 | 否 | 否 | 列出本人工单 |
| `POST /api/tickets` | 会话 | 现有归属/业务规则 | 本人工单 | 否 | 否 | 创建工单 |
| `GET /api/tickets/:id` | 会话 | 现有归属/业务规则 | 本人指定工单 | 否 | 否 | 读取 |
| `POST /api/tickets/:id/close` | 会话 | 现有归属/业务规则 | 本人指定工单 | 否 | 否 | 关闭 |
| `POST /api/tickets/:id/replies` | 会话 | 现有归属/业务规则 | 本人指定工单 | 否 | 否 | 回复 |
| `GET /api/user/nodes` | 会话 | 现有归属/业务规则 | 本人权益 | 否 | 否 | 可用节点视图 |
| `GET /api/user/subscription` | 会话 | 现有归属/业务规则＋统一订阅 ready | 本人 | 否 | 否 | 统一订阅摘要、格式和分享开关 |
| `GET /api/user/subscription/nodes` | 会话 | 现有归属/业务规则＋统一订阅 ready | 本人 | 否 | 否 | 聚合套餐节点名称及协议 |
| `POST /api/user/subscription/reset-token` | 会话 | 现有归属/业务规则＋统一订阅 ready | 本人 | 否 | 否 | 轮换聚合 token，保留兼容分支 |
| `ALL /s` | 无面板会话 | 无 | 空 token | 是 | 是 | 404 |
| `ALL /s/*` | 无面板会话 | 无 | 未匹配分享/订阅路径 | 是 | 是 | 404 |
| `GET /s/:token/:client?` | 无面板会话 | 套餐 token 或分享浏览器文档；见 §5 | token 所属用户/套餐或分享 | 是 | 是 | 新 token 渲染；分享文档回退；失效 token 拒绝 |
| `GET /sub/:token/:client?` | 无面板会话 | 旧 token alias＋统一订阅开关 | 旧 token 映射用户/套餐 | 是 | 是 | 按客户端渲染与 ETag |

已存在但未挂载的 Hono 集合包括 `adminDeliveryRoutes/userDeliveryRoutes`（`worker/delivery/routes.ts`）、`publicSubscriptionRoutes`（`worker/public-subscriptions.ts`）、`backfillRoutes` 与 `templateRoutes`。例如 `/api/subscriptions` 与 `/api/user/subscriptions` 的会话 middleware 单独存在，实际新摘要路径是单数 `/api/user/subscription`；某些旧 UI、测试和 helper 仍引用旧交付路由。中间件导致未挂载路径仍可能先返回 401。后台任务并非新增 HTTP 路由，只有上述状态和手动操作 API。

## 5. 模块默认可用性

| 模块 | 原有条件与行为 | 核对位置 |
| --- | --- | --- |
| 分享 | 政策默认 enabled/createAllowed 为 true，默认匿名、无密码、不显原始链接，默认上限每用户 20 个活跃分享、最大有效期 90 天。新建须登录、shares D1 ready、有效 scope、容量及有效期。账户 admin 对功能 enabled 有旧分支，createAllowed 仍生效。管理动作查本人，管理员另有全局禁用/撤销。公开 meta/verify/export 由 token、状态、过期、登录/密码配置、可用权益及次数决定。原始链接、文件和面板分享文档是不同入口。 | `worker/shares/{routes,service,schema,session,repository}.ts` |
| 知识库 | 会话用户可读已发布文章（列表、详情、搜索一致）；草稿后台可读。前端 /kb 只向普通用户开放，后端读取允许有效管理员会话。无用户所有权、匿名分类和独立附件接口。 | `worker/kb/{routes,service,repository}.ts`，`src/app/router.tsx` |
| APP 下载 | 全局默认开启；账户登录后返回启用 APP 和有效 HTTPS 平台链接；关闭时目录空、指定详情 404。管理员可编辑；外部下载站的文件访问独立。 | `worker/apps/routes.ts`，`worker/db/settings-repository.ts`，`src/features/apps` |
| 独立订阅 | 登录时在本人套餐入口读取/复制链接；机器访问无需会话，以 package token 或旧 /sub alias 获得所属套餐内容。校验相关开关、用户状态、凭据及 scope；撤销不可用，暂停或到期由权益解析提供零节点结果。 | `worker/plans/{routes,entitlements,tokens}.ts`、`worker/delivery/unified-routes.ts` |
| 聚合订阅 | 同帐号下按有效套餐与节点组求并集，按节点 ID 去重；统一订阅 ready/public ready 以及 accounts/catalog D1 就绪门槛。登录的本人可轮换聚合凭据，管理员可代指定用户操作。 | `worker/plans/{routes,entitlements}.ts`、`worker/delivery/{unified-routes,user-access}.ts` |
| 套餐与节点组 | 管理员分配、编辑、续期、暂停、恢复、撤销；用户查询本人实例。定义到组多对多，实例的有效期及状态各自独立。禁用节点、源资格、动态规则和排除继续在业务权限内判断。 | `migrations/0031_plan_schema.sql`、`worker/plans`、`worker/catalog` |
| 兑换码 | 用户登录后通过两个新别名，以本人 ID、幂等键及服务端账号检查兑换；限制、记账及套餐发放保持原子。旧批次 preview/confirm/history 仍挂载，写入受 rollout（仓库默认 100%）与旧条件；后台新旧管理接口均在。 | `worker/plans/{routes,redeem}.ts`、`worker/redemption/routes.ts` |
| 多域名 | 限制关是代码缺省；开时按 panel/subscription purpose 使用验证且启用的绑定，越界 404；主验证订阅域才用于生成链接，无主域返回空。健康、实例与探针例外。Cookie 随域隔离。旧 0007 表与 0029 以后绑定模式需在 live 区分。 | `worker/domains/{routes,host-gate,domain-service}.ts` |
| 后台任务 | Worker scheduled 无用户会话，处理一个最早到期的远程源并记录 KV 状态，同时清理部分限流行；生产触发配置需另核查，仓库 wrangler 无 cron triggers。后台有编译作业、手动刷新和到期通知/邮件广播。 | `worker/index.ts`、`worker/operations/cron.ts`、`worker/delivery/compile-jobs.ts`、`worker/admin/routes.ts` |
| 缓存 | /api 默认 no-store，公开订阅及 token 元数据响应私有、不存储，订阅可按 ETag 返回 304。前端内存按路径和请求参数缓存/并发合并，切换身份或写入时失效。域名门控用 revision 加 15 秒进程缓存，Catalog 有 WeakMap 快照，旧编译及分享有 KV 派生数据路径。权限实施须在服务端判断后才走渲染/响应缓存，避免沿用可撤权的长 TTL。 | `src/app/{api,data-cache,session}`、`worker/delivery/artifacts.ts`、`worker/domains/domain-service.ts`、`worker/platform/http.ts` |
| 公开链接与 API 客户端 | 面板浏览器经 `src/app/api.ts` 和分享 API 使用同源会话请求。Mihomo、sing-box、Surge、Loon、Quantumult X、V2RayN、NekoBox、Shadowrocket、generic 使用订阅 token；按路径平台、format 或 UA 选择渲染。公开分享浏览器文档按 Accept 区分。探针与健康检查无会话，后台业务 API 无独立机器人授权。仓库未能证明外部调用方实际清单。 | `worker/delivery/unified-routes.ts`、`worker/renderers`、`src/features/shares` |

## 6. 阶段 1–4 预计修改文件

本次完整实施阶段 1–4，覆盖用户功能与权限控制，按阶段递进直至阶段 4 验收。阶段 1 保留邮箱可空、规范化、唯一性及旧认证兼容。发送验证邮件和邮箱变更验证流程不在实施范围内。头像展示保持现状，新增头像上传与存储不在实施范围内。

权限注册表定义 6 个 key。本次仅对 `share.create`、`knowledge.read`、`app.download` 强制执行权限检查。`subscription.access`、`subscription.redeem`、`subscription.reset_token` 仅在注册表定义，本次不强制执行，后续单独启用。

| 阶段 | 现有文件及预计工作 |
| --- | --- |
| 1 资料 | `worker/accounts/schema.ts`、`d1-repository.ts`、`repository.ts`、`account-routes.ts`、`admin-routes.ts`（同目录）；仅复核 `email-binding.ts`、`email-change.ts`、`public-routes.ts` 兼容性；`worker/plans/me.ts` 调整摘要；`worker/admin/audit.ts` 复用审计。新文件候选 `migrations/0035_user_profiles.sql`，编号按实施时主线确认。 |
| 2 权限 | `worker/app.ts`、`worker/app-env.ts`、`worker/accounts/auth.ts`、`worker/db/settings-repository.ts`、`worker/admin/audit.ts`，以及 `worker/shares/{routes,service}.ts`、`worker/kb/{routes,service}.ts`、`worker/apps/routes.ts`。新文件候选 `worker/permissions/{registry,repository,service}.ts` 与 `migrations/0036_feature_permissions.sql`。 |
| 3 管理端与用户端接入 | `worker/accounts/admin-routes.ts`、`worker/permissions/service.ts` 接入用户覆盖及默认策略管理 API；`worker/accounts/account-routes.ts` 提供本人有效权限；`src/features/accounts/{UsersPage,UserDetailPage,AccountPage,ProfileCard}.tsx`、`src/features/accounts/profile.ts`、`src/features/user/MinePage.tsx`、`src/features/plans/{MyPlansPage,MyPlanDetailPage,UserPlansPanel}.tsx`、`src/features/system/SystemPage.tsx`、`src/app/{api.ts,data-cache.ts,session.tsx,router.tsx,AppShell.tsx}`、`src/styles/{pages-plans-me.css,app.css}`。保留现有导航和归属校验，UI 只反映服务端权限。 |
| 4 逐模块扩展与验收 | `worker/plans/{routes,redeem,entitlements}.ts`、`worker/delivery/{unified-routes,user-access,artifacts}.ts`、`worker/redemption/routes.ts`、`worker/shares/{routes,service}.ts`（限制新建，兼容历史分享）、`worker/kb/{routes,service}.ts`（列表、详情、搜索）、`worker/apps/routes.ts`（下载目录与详情）、`worker/domains/{host-gate,domain-service}.ts`、`worker/accounts/admin-routes.ts`（purge 兼容），以及 `src/features/delivery/MySubscriptionsPage.tsx`、`src/features/shares/ShareDialog.tsx`、`src/features/kb/{KbPage,KbArticlePage}.tsx`、`src/features/apps/AppsPage.tsx`。订阅、兑换及 token 轮换按既有规则做兼容验证。刷新 Worker 与浏览器回归，范围见 §9。 |

## 7. 增量迁移 SQL 草稿

阶段 1 仅扩展资料，旧数据可保持 NULL，账户资料版本与 session_version 独立。用户名冲突查询通过后仍须确认改名政策。沿用邮箱可空及非空规范化邮箱唯一约束，保持旧认证兼容。暂不新增 last_login_at，需确认用途和写入策略。迁移在 D1 记录下各执行一次；SQLite 的 ADD COLUMN 本身不能重复，重复部署依赖迁移账本而非吞异常。

```sql
-- 候选 0035_user_profiles.sql
ALTER TABLE users ADD COLUMN display_name TEXT;
ALTER TABLE users ADD COLUMN admin_note TEXT;
ALTER TABLE users ADD COLUMN profile_version INTEGER NOT NULL DEFAULT 1 CHECK (profile_version > 0);

-- 候选 0036_feature_permissions.sql
CREATE TABLE permission_defaults (
  permission_key TEXT PRIMARY KEY NOT NULL,
  effect TEXT NOT NULL CHECK (effect IN ('allow', 'deny')),
  updated_by TEXT,
  updated_at TEXT NOT NULL,
  version INTEGER NOT NULL DEFAULT 1 CHECK (version > 0)
);

CREATE TABLE user_permission_overrides (
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  permission_key TEXT NOT NULL REFERENCES permission_defaults(permission_key) ON DELETE RESTRICT,
  effect TEXT NOT NULL CHECK (effect IN ('allow', 'deny')),
  updated_by TEXT,
  updated_at TEXT NOT NULL,
  PRIMARY KEY (user_id, permission_key)
);
CREATE INDEX user_permission_overrides_key ON user_permission_overrides(permission_key);

-- 每用户一次原子变更一代。inherit 删除覆盖但仍推进版本。
CREATE TABLE user_permission_versions (
  user_id TEXT PRIMARY KEY NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  version INTEGER NOT NULL CHECK (version > 0)
);

INSERT INTO permission_defaults(permission_key,effect,updated_at)
VALUES ('share.create','allow',CURRENT_TIMESTAMP),
       ('knowledge.read','allow',CURRENT_TIMESTAMP),
       ('app.download','allow',CURRENT_TIMESTAMP)
ON CONFLICT(permission_key) DO NOTHING;
```

首批 allow 只作为原有业务许可后的追加判定；开关缺失等于 unenforced，全局/角色/资源规则仍照旧。SQL 初始化幂等，三项订阅权限本次仅作注册表定义，未来单独启用时由注册表校验后初始化，默认拒绝。操作者 ID 存审计软引用，用户 purge 可级联清除覆盖及版本。后续写入应把乐观版本守卫、覆盖变更、脱敏审计组成原子写入，并测试版本冲突时整组无变动。若仍有 KV 账户，确认 D1 权威切换及用户锚点完整后再启用这些写入；勿让 KV 和 D1 同时决定身份。

## 8. 备份、恢复演练与运行回滚

1. 发布前由有权限的协调员记录 Worker 版本、迁移账本、域名与模块设置、D1 Time Travel 恢复位置，并以受控存储完成 D1 SQL 导出。同步保全启用中的 KV 状态与加密/会话密钥的恢复引用，记录导出窗口和校验值；缓存可重建。包含邮箱、摘要、加密 token 的数据只进入受控存储。
2. 将导出恢复到隔离 D1 或本机 SQLite，用合成数据/脱敏副本验证表、行计数、FK、已部署迁移号、版本和历史 URL。仓库 `scripts/plan-migration-rehearsal/` 与 `development/tests/fixtures/plans/production-shape.sql` 可补测 0033 生产形态。外部邮件及任务使用隔离绑定。阶段 0 使用内存 SQLite 和一个合成用户完成本地备份、草稿应用和备份恢复。33 个上行迁移通过，外键违规为 0；草稿保留用户 ID 与会话版本，重复初始化保持 3 条默认策略；恢复后合成用户原样且新权限表不存在。生产恢复流程未经演练。
3. 发布按扩展 → 兼容读写 → 幂等初始化 → shadow → 按 key 试点 enforce → 扩大。shadow 只留权限 key、原因和汇总差异，避免邮箱、token 与订阅 URL。短期观测登录/403/订阅/兑换对照组。
4. 应用回滚先停对应 enforce/试点，回到原角色、账户、所有权和业务开关；清理派生权限和前端缓存，回退兼容 Worker 版本，保留新增字段和表、用户 ID 与既有凭据。角色、验邮和禁用决策可产生持久写入，需预先设计应用层逆转规则及明确批准；关闭新增功能权限无需回写账户。若 D1 数据受损，先冻结相关写入并在隔离目标复核恢复点及差额，生产恢复由协调员决策，避免覆盖后续注册、续期、兑换和 token 轮换。

## 9. 回归基线

磁盘初始可用 3.9 GiB。`npm ci --offline` 缓存缺 zod tarball，改用已有、同一 lockfile SHA-256 的本地依赖树（链接到现有依赖目录）。未安装新依赖。基线实测如下。

| 命令 | 实际结果 |
| --- | --- |
| `./node_modules/.bin/tsc -b` | 退出 0，无诊断。 |
| `npm test` | 注册的 77 个 Worker 测试文件均因 Cloudflare pool 启动需监听 127.0.0.1，出现 77 个 `listen EPERM` 错误；实际执行 0 测试。 |
| `vitest run --config development/vitest-pages-node.config.ts` | 19 文件，274/274 通过。 |
| `vitest run --config development/vitest.controls.config.ts` | 8 文件，36/36 通过。 |
| `vitest run --config development/vitest.templates.config.ts` | 4 文件通过、1 失败，92 通过、1 失败。模板导入候选输出未包含预期 HTTPS rule-provider URL。 |
| `vitest run --config development/vitest-subscriptions-node.config.ts` | 1 文件通过、2 失败，8 通过、5 失败。同一模板断言；另有旧订阅请求实得 500（预期 200、404、410 分别一项），以及临时分享用例因缺少当前要求的 scope 失败。归因需在完整 Worker 基线复核。 |

各 Node 配置用例有重叠。Browser E2E 未运行，依赖本地 Worker/服务监听。保留并在支持 loopback 的隔离环境补跑这些现有用例：

| 现有测试文件 | 已覆盖行为 |
| --- | --- |
| `development/tests/worker/{session,account-security,d1-profile,d1-admin-users,d1-registration,http}.test.ts` | Cookie、坏签名、密码更换后旧会话、换邮箱后登录、最后管理员、回收站与恢复、受保护写入的 Origin、关闭/邀请注册。 |
| `development/tests/worker/{shares-api,kb,d1-apps-refactor}.test.ts` | 分享密码/登录/访问次数、轮换、容量和期限；KB 草稿在列表/搜索/详情隐藏；APP 开关默认开及关闭后隐藏、越权写入。 |
| `development/tests/worker/{plan-regression,plan-entitlements,plan-me,plan-redeem,plan-migration}.test.ts` | 同一定义多实例独立 token、期限快照、空输出可解析、节点去重和边界、原 alias、聚合/单套餐隔离、兑换并发/失败整组回滚/幂等重放。 |
| `development/tests/worker/{d1-domains,operations-cron,unified-subscription,subscription-token}.test.ts` | 跨域启用、探针验证、主域链接、禁用使缓存失效、scheduled 远程刷新、订阅 token。 |
| `development/tests/browser/{auth,me-polish,plan-user,plan-admin,system-domains,user-subscriptions}.spec.ts` | 浏览器会话、移动端个人中心、套餐入口和管理、多域名和用户订阅。 |
| `development/tests/ui/{data-cache,my-plans,users-page,user-pages-style,navigation-structure}.test.*` | 请求失效、套餐状态展示、管理列表、页面和导航结构，已纳入 Node 子集。 |

既有邮箱更换与找回纳入兼容回归。新增能力需要补：旧会话下改名仍保留历史链接；本人字段白名单；默认/覆盖继承矩阵；并发最后管理员与版本守卫；状态变更跨 Worker 隔离实例即时撤权；历史分享与公开订阅、不同域名、各客户端；按权限错误后恢复；切换 enforce 后旧行为回归。

## 10. Roye 的 /me 悬浮模式记录

`src/app/router.tsx` 的普通用户 `/me` index 渲染 `MinePage`，子路由有 `plans`、`plans/:instanceId`、`:section`。外层 `src/app/AppShell.tsx` 渲染 `src/ui/PageFrame.tsx` 的 `.workspace`（圆角、背景、边框、阴影）与 `main.workspace-content`（滚动内容）。页面内 `MineFrame` 通过 `PageContainer` 输出 `.content-scope.content-page[data-width="detail"]`，包含 `.page-stack.upd-page.upd-mine`；内部资料 `ProfileHeader`、`PlanOverviewCard/.upd-mine-overview`、设置 `.upd-mine-menu` 分区。后两者各有自己的边框/背景，见 `src/styles/pages-plans-me.css`。包住全部信息的外部视觉容器指向 `.workspace`；底部设置列表另有独立卡片，须据页面截图确认 Roye 指的是哪个边框。

`src/app/mobile-bar.ts` 读取 localStorage 的 `subpanel:mobile-bar`，仅值 inset 切入 inset，缺失或不可读时 floating。管理员使用 scoped 偏好。`AppShell` 把 style 写为根 `data-mobile-bar`，下发 context，`/me/display` 可通过 `MobileBarOptions` 切换。`src/styles/app.css` 在 width < 768px 分别对 floating 内容底部预留与 inset 容器样式处理；`MinePage` 无独立悬浮条件。未来 CSS 变更要精确限定 /me 和 floating 视口，避免影响共用 workspace。阶段 0 无 UI 修改。

## 11. 协调员 live D1 只读复核

28 条适用于仓库 schema 的 SELECT 已在本地执行验证，迁移账本及生产归档查询待协调员确认。各行单独运行 SELECT。只汇报结构、计数与非敏感布尔配置。涉及旧表的行先从 sqlite_schema 确认表和列存在。不要执行本文草稿或从生产复制敏感字段到报告。

| 查询 | 验证点 |
| --- | --- |
| `SELECT name, type FROM sqlite_schema WHERE type IN ('table','view') ORDER BY name;` | 对照本地 33 个迁移后的表，确认生产旧归档及实际迁移账本名称。 |
| `SELECT name, sql FROM sqlite_schema WHERE tbl_name='users' ORDER BY name;` | 主键、角色约束、软删除、用户名和邮箱索引。 |
| `SELECT name, sql FROM sqlite_schema WHERE type='table' AND lower(sql) LIKE '%references%users%';` | 人工核对所有用户外键与删除策略，区分含类似文字的表。 |
| `SELECT name, sql FROM sqlite_schema WHERE name IN ('legacy_subscriptions_archive','subscriptions','user_plans','subscription_tokens','redemptions','shares','audit_logs','email_verifications','email_change_requests','domain_bindings','kb_articles','app_platforms');` | 确认关键信息、作用域、关联及归档结构。 |
| `SELECT name FROM d1_migrations ORDER BY id;` | 仅账本存在时运行，确认应用的迁移序列（含生产专用变更）。 |
| `SELECT key,value FROM system_settings WHERE key IN ('accounts_d1_ready','catalog_d1_ready','apps_d1_ready','delivery_d1_ready','shares_d1_ready','unified_subscription_ready','unified_subscription_public_ready','domain_restriction_enabled','show_app_downloads','registration_mode');` | 实际 D1、统一订阅、域名及注册/下载开关。 |
| `SELECT json_extract(value,'$.enabled') AS enabled,json_extract(value,'$.createAllowed') AS creation_allowed,json_extract(value,'$.requireLoginDefault') AS login_required FROM system_settings WHERE key='share_settings';` | 复核分享全局行为。 |
| `SELECT role,enabled,CASE WHEN deleted_at IS NULL THEN 0 ELSE 1 END AS deleted,COUNT(*) AS n FROM users GROUP BY 1,2,3;` | 状态分布与可用管理员数。 |
| `SELECT COUNT(*) FROM (SELECT lower(trim(username)) FROM users GROUP BY lower(trim(username)) HAVING COUNT(*)>1);` | 改名前用户名规范化冲突簇数。 |
| `SELECT COUNT(*) FROM users WHERE username<>lower(trim(username));` | 旧用户名非规范数量。 |
| `SELECT COUNT(*) FROM (SELECT lower(trim(email)) FROM users WHERE email IS NOT NULL GROUP BY lower(trim(email)) HAVING COUNT(*)>1);` | 邮箱冲突簇数，包括软删除。 |
| `SELECT COUNT(*) FROM users WHERE (email IS NULL AND (email_normalized IS NOT NULL OR email_verified_at IS NOT NULL)) OR (email IS NOT NULL AND (email_normalized IS NULL OR email_normalized<>lower(trim(email))));` | 空邮箱、规范化与验证字段异常。 |
| `SELECT COUNT(*) FROM users WHERE email IS NOT NULL AND email_verified_at IS NULL;` | 未验邮箱规模。 |
| `SELECT password_algorithm,password_iterations,COUNT(*) FROM users GROUP BY 1,2;` | 旧密码参数分布，验证兼容，无盐和 hash 输出。 |
| `SELECT COUNT(*) FROM users WHERE session_version<0;` | 会话版本异常。 |
| `SELECT status,COUNT(*) FROM user_plans GROUP BY status;` | 新套餐采用与状态分布。 |
| `SELECT COUNT(*) FROM user_plans p LEFT JOIN users u ON u.id=p.user_id WHERE u.id IS NULL;` | 套餐孤儿数。 |
| `SELECT COUNT(*) FROM (SELECT user_id FROM user_plans GROUP BY user_id HAVING COUNT(*)>1);` | 多套餐用户规模。 |
| `SELECT COUNT(*) FROM plan_node_groups g LEFT JOIN groups n ON g.group_id=n.id WHERE n.id IS NULL;` | 套餐分组关联完整性。 |
| `SELECT scope,revoked_at IS NOT NULL AS revoked,COUNT(*) FROM subscription_tokens GROUP BY 1,2;` | 两类凭据及撤销分布。 |
| `SELECT COUNT(*) FROM legacy_subscription_routes;` | 旧链接 alias 数量。 |
| `SELECT COUNT(*) FROM legacy_subscriptions_archive;` | 仅生产归档存在时核查数量，并复核 purge 保留条件。 |
| `SELECT COUNT(*) FROM redemptions r LEFT JOIN user_plans p ON r.user_plan_id=p.id AND r.user_id=p.user_id WHERE p.id IS NULL;` | 新兑换与用户套餐关联。 |
| `SELECT COUNT(*) FROM redemption_records r LEFT JOIN users u ON r.user_id=u.id WHERE u.id IS NULL;` | 旧兑换软引用孤儿。 |
| `SELECT status,COUNT(*) FROM shares GROUP BY status;` | 已有分享历史；再按实际 schema 核 scope 与访问策略。 |
| `SELECT COUNT(*) FROM shares s LEFT JOIN users u ON s.owner_user_id=u.id WHERE u.id IS NULL;` | 查分享 owner 关联。 |
| `SELECT COUNT(*) FROM kb_articles;` | 知识库规模；结合 schema 核实发布状态口径。 |
| `SELECT enabled,COUNT(*) FROM apps GROUP BY enabled;` | APP 可用规模。 |
| `SELECT b.purpose,b.enabled,b.is_primary,d.verification_status,COUNT(*) FROM domain_bindings b JOIN domains d ON d.id=b.domain_id GROUP BY 1,2,3,4;` | 按用途的主域、启用和验证状态，无需暴露域名。 |
| `SELECT COUNT(*) FROM audit_logs;` | 现有审计规模，复核保留期。 |

## 12. 撞车与待 Roye 拍板

- **归档表形态**。`legacy_subscriptions_archive` 被 purge 与订阅拉取统计直接查询，33 个常规迁移重放后不存在；`0033_plan_backfill.sql` 备注为生产形态专有。需确认生产实际 DDL 并在两种形态回归。当前读后写的最后管理员校验也缺并发通过证明。
- **邮箱信任与管理员操作**。既有管理员可直接把邮箱标为已验证并用于邮箱登录/找回。本次邮箱验证流程保持现状，资料改动须核对旧认证兼容性。确认已有临时密码一次显示流程的后续契约。
- **用户名与头像**。确认是否允许自行改登录名、变更频率、历史保留/冲突规则、软删除账户邮箱和用户名复用时机。头像使用现有计算方式和外部地址，保持现状。是否采集 last_login_at 需确认。
- **分享**。确认管理员作为消费者受 deny 时的行为、管理员代建的权限主体，以及历史链接在用户停用、分享创建权限撤销和全局分享开关变化时的产品语义。旧后台创建入口的 subscriptionId 与新 scope 契约需要专门验收。
- **KB 与 APP**。确认是否要引入当前不存在的匿名/私有分类、托管附件或私有文件。首批权限应覆盖目前同一入口族，外链按其发布方能力处理。
- **订阅与兑换**。三项订阅权限本次仅注册，强制校验留待后续单独启用。仍需确认旧兑换迁移保留期，并回归已发 token、跨域及客户端行为。真实外部调用方尚需协调员盘点。
- **角色、审计与界面**。确认最后管理员原子约束、审计保留、批量权限的原子范围与幂等、资料和权限版本策略；确认 /me 大卡目标以便只改对应容器。
- **发布闸门**。远端 main 实时值、生产 D1/KV 开关和归档、部署 cron、完整 Worker 测试仍待确认。Node-only 失败用例须分类为环境、历史契约或真实回归，作为阶段 1 开始前的验收条件。

PHASE0_DONE
