# SubPanel MCP 阶段 3 执行报告

## 2.0 覆盖盘点

盘点了 206 条管理端点。表中操作 ID 为拟迁移契约。域名验证探针属于公开的域名所有权验证流程，纳入域名业务核对。

基线已有缺口包括未注册的业务意图、批量撤销审批及任务、邮件审批及去重投递、敏感材料录入及受控下载。

## 2.1–2.3 实现与开放缺口

阶段 3 为部分交付。已登记 193 个独立操作意图，其中 99 个已注册、94 个仍待迁移。另有 10 条兼容别名、2 条纯状态路由，以及 1 条一次性兑换码下载路由。附录逐条列出端点，剩余缺口也冻结在 mapping fixture 的 `existingUnregisteredActions` 中。

| 顺序 | 模块 | 已实现及缺口 |
| --- | --- | --- |
| 2.1 | Web 执行策略 | 会话身份、管理员权限检查、可接入版本检查的策略钩子及 Web 来源审计。套餐定义和实例的已迁移写操作在业务事务内记账；网页策略标记已审计，避免旧中间件重复记账。 |
| 1 | 套餐与订阅 | 已接入原有预览、列表、详情、编辑、归档、实例变更和批量分配预检。本轮补齐创建、复制、兑换码、批量分配、模板、流量加额、成员、订阅查询，以及永久删除和批量撤销的面板审批。网页响应与状态码保持原样。敏感材料走掩码投影或一次性交付。密码设置与重置仍不属于本模块。 |
| 2 | 用户与账户 | 已接入用户编辑、软删除、恢复、权限读取和权限更新。与网页共用服务：最后管理员保护和会话失效同时覆盖 D1 与旧账户快照；权限、软删除和恢复按用户范围执行，每次成功执行只记一条审计，来源区分 web 与 mcp。对照测试锁定网页 JSON、状态码和错误码。密码设置与密码重置仍为开放缺口，见下方。 |
| 3 | 节点目录 | 已接入全部 34 个操作：来源、节点、节点组、导入预检、同步、拉取任务和编译任务。网页入口走共享执行器，状态码和 JSON 保持原样。新建与导入按重试键去重。删除来源、提交同步和批量订阅提交走面板审批。节点明文和测试输出在委托侧只返回脱敏投影。没有因无法迁移而留下的目录缺口。 |
| 4 | 注册与邀请 | 12 个操作仍为开放缺口。邀请码发放缺少幂等记录和敏感交付；注册配置和域名限制尚未共享执行器及审计对照。 |
| 5 | 域名 | 7 个操作仍为开放缺口。主域更改需要冻结受影响用途及目标版本并接入审批；普通记录变更和验证尚未共享执行器。公开域名探针继续承担所有权验证。 |
| 6 | 内容与导航 | 26 个操作仍为开放缺口。公告及知识库需核对草稿和可见范围，应用需处理受控下载，导航和快捷入口仍缺少共享执行器及响应对照。 |
| 7 | 邮件与通知 | 21 个操作缺少注册；模板逻辑提取、配置掩码、审批、事务内投递登记、供应商去重与结果待核对均未实现。 |
| 8 | 系统及 MCP 管理 | Agent 的 5 个操作仍为开放缺口，系统设置、日志及任务也尚未迁移。扩权、签发授权、重新启用需要独立确认的流程仍待设计接入。 |
| 9 | 其余 | 系统管理（含第 8 项）共 19 个操作仍为开放缺口。工单及分享需要资源权限和凭据投影；日志、活动及统计未加入可分页的安全输出，任务触发未接入审计和权限复核。 |
| 2.3 | 幂等与审批 | 套餐创建、复制、模板、兑换码、批量分配、流量撤销、成员移除和模板授权按重试键去重：相同参数返回原结果，不同参数冲突。永久删除和批量撤销先返回预览与审批地址，面板确认后执行；审批单次使用，目标或版本变化后失效，代理自报 confirmed 会被拒绝。节点来源、节点、节点组的创建和目录拉取任务使用同一重试键规则。删除来源、确认同步和批量订阅提交复用审批表。邮件及其他未迁移模块的审批仍未实现。 |

### 套餐与订阅开放缺口

本模块已盘点的 39 个操作和新增的批量撤销均已注册。没有因无法迁移而留下的套餐缺口。

敏感材料的处理：

- 兑换码生成：网页 `POST /api/admin/redeem-codes` 仍返回 201 `{ batchId, codes }`。MCP 只返回批次、数量、尾号、`deliveryId` 和交付地址，明文写入 `mcp_sensitive_deliveries`，由 `GET /api/admin/plan-deliveries/:id` 领取一次。该下载路由不是工具。审计和工具输出不含明文兑换码。
- 订阅链接、实例凭据重置和聚合链接：网页仍返回 `{ token, subscriptionUrl }`。MCP 返回用户、实例、模式、是否轮换和掩码链接，最后一段替换为 `••••••••`。
- 订阅列表的 `tokenPrefix` 在 MCP 中固定为 `••••••••`，网页保留原前缀。订阅摘要的链接同样只在 MCP 中掩码。`users/:id/plans` 继续使用已掩码的链接。统一订阅凭据重置只返回新的修订号。实例预览只返回节点数量和摘要。
- 订阅列表不额外要求统一订阅开关，与原来的面板列表一致。摘要、预览、拉取统计和模板授权仍走原来的统一订阅检查。

批量撤销登记时写一条 `plan.instance.batch_revoke`。执行器对每个成功实例再调用共享撤销服务，因此还会产生 `plan.instance.revoke`。后者是共享撤销的效果，不是同一次批量动作的第二条登记。

幂等记录、业务提交和审计在同一次 D1 批次中完成。创建类结果若要在提交后回读，批次内先写入待定声明，再更新为安全结果。网页不写 `mcp_idempotency`。

MCP 续期仍要求实例版本，网页仍接受不带版本的请求。MCP 的分配版本列表仍限制每页 100 条，网页仍返回完整列表。

### 用户与账户开放缺口

- `users_password`（`POST /api/admin/users/:id/password`）和 `users_reset_password`（`POST /api/admin/users/:id/reset-password`）未注册。两处都接收明文新密码，重置还会在 JSON 中返回 `temporaryPassword`。设计要求明文先经面板一次性录入页换成短时引用，目前没有该录入页。把 `newPassword` 放进工具参数会让密码进入代理上下文。网页入口保持原样：设置密码返回用户对象，重置返回用户对象和一次性密码，管理员账号仍返回 409 `ADMIN_PASSWORD_SELF_SERVICE`。

### 节点目录开放缺口

本模块 34 个操作均已注册。没有因无法迁移而留下的目录缺口。

敏感材料的处理：

- 订阅正文、远程地址、请求头和节点凭据不是工具参数。网页仍先做原来的 JSON 校验，因此 422、校验详情和既有错误码不变。服务把正文写入 KV `catalog-material:<uuid>`，300 秒过期；动作只接收 `materialRef` 和 sha256 `materialHash`，读取后删除。幂等摘要使用材料哈希和公开字段，重放不必再读 KV。
- 目前没有目录材料录入页。委托不能自行提交订阅正文、请求头或节点凭据。这是录入限制，这些操作仍然已注册，网页仍走共享执行器。
- 节点详情和测试输出选择脱敏投影，不新增受控下载路由。网页保持原 JSON，并继续发送 `Cache-Control: no-store`。MCP 只返回字段名、数量、是否配置了传输，以及测试输出的计数和字节数，不含凭据或正文。现有 `GET /api/admin/plan-deliveries/:id` 只渲染兑换码，不能用来展示节点明文。
- 目录列表、导入预览和来源摘要继续去掉凭据、`rawVariants` 和 etag，并掩码远程主机。网页和 MCP 使用这份既有安全投影。节点上限 100、统一订阅复核最多 32 个用户，写在动作说明里，网页 JSON 不新增字段。

审批与长任务：

- `catalog_sources_delete`、`catalog_sources_confirm_sync_create`、`compile_jobs_batch_create` 为高影响。首次调用返回预览和审批地址，面板确认后再次调用才执行。审批单次使用。目标或版本变化后，查看审批为 404，确认审批为 409 `VERSION_CONFLICT`。代理自报 `confirmed` 不在严格输入里，返回 `VALIDATION_FAILED`。
- 分组删除仍是普通写操作。分组仍被引用时返回 409 `GROUP_IN_USE`。文件和手动来源创建按重试键去重，不走审批。远程来源创建延迟同步，确认同步才是导入提交。
- 拉取任务返回任务对象。可查询状态、逐项结果和尝试记录。创建按 `requestId` 去重，网页仍返回 202 `{ job }`。编译批量任务返回 `job`，可查询进度、下载逐项 JSON，并取消剩余项。重试未完成项会生成新预览。
- 目录写入在依赖变化时仍可能另记 `compile.invalidate.catalog`。批量编译沿用 `subscription_batch.created`，并在该条明细里写来源，不另记一条动作审计。二者都是既有效果记录。

网页保留目录专有错误码。MCP 工具通道只公开既有公共错误码，其余目录错误码在工具结果中显示为 `INTERNAL_ERROR`。

## 2.4 操作差异及改动文件

- 新增 `plan_definitions_preview`、`plan_definitions_preview_saved`、`user_detail`。用户详情工具输出限于 ID、用户名、角色、启用状态及活跃套餐计数。
- 此前已注册 `plan_assignments_preview_create`、`plan_definitions_archive`、`plan_definitions_assignment_versions_list`、`plan_definitions_detail`、`plan_definitions_list`、`plan_definitions_update`、`plan_definitions_users_list`、`user_plan_pause`、`user_plan_renew`、`user_plan_resume`、`user_plan_revoke`、`user_plan_update`。
- 本轮新增 `plan_assignments_cancel`、`plan_assignments_create`、`plan_assignments_detail`、`plan_definitions_create`、`plan_definitions_delete_permanent`、`plan_definitions_duplicate`、`plan_templates_copy`、`plan_templates_create`、`plan_templates_delete`、`plan_templates_detail`、`plan_templates_list`、`plan_templates_update`、`plan_templates_versions_list`、`redeem_code_batches_disable`、`redeem_codes_create`、`redeem_codes_delete`、`redeem_codes_list`、`redeem_codes_redemptions_list`、`redeem_codes_update`、`subscriptions_list`、`traffic_grants_revoke`、`user_plans_batch_revoke`、`user_plans_batch_revoke_cancel`、`user_plans_batch_revoke_detail`、`user_plans_members_delete`、`user_plans_members_list`、`user_plans_preview_list`、`user_plans_reset_token`、`user_plans_subscription_link`、`users_aggregate_subscription_link`、`users_plans_list`、`users_reset_aggregate_token`、`users_subscription_fetch_stats_list`、`users_subscription_preview_list`、`users_subscription_reset_token`、`users_subscription_summary_list`、`users_template_bindings_delete`、`users_template_bindings_list`、`users_template_bindings_preview_list`、`users_template_bindings_private_template`、`users_template_bindings_replace`、`users_template_bindings_update`。
- 用户账户本轮新增 `user_update`、`user_recycle`、`user_restore`、`users_permissions_list`、`users_permissions_update`。`users_password` 与 `users_reset_password` 仍未注册。
- 节点目录本轮新增 `catalog_groups_create`、`catalog_groups_delete`、`catalog_groups_detail`、`catalog_groups_plans_list`、`catalog_groups_preview_create`、`catalog_groups_update`、`catalog_list`、`catalog_nodes_create`、`catalog_nodes_details_create`、`catalog_nodes_test_output_create`、`catalog_nodes_update`、`catalog_preview_create`、`catalog_refresh_jobs_attempts_list`、`catalog_refresh_jobs_create`、`catalog_refresh_jobs_detail`、`catalog_refresh_jobs_items_list`、`catalog_refresh_jobs_list`、`catalog_sources_cancel_sync_create`、`catalog_sources_confirm_sync_create`、`catalog_sources_create`、`catalog_sources_delete`、`catalog_sources_preview_diff_create`、`catalog_sources_refresh_create`、`catalog_sources_sync_runs_list`、`catalog_sources_update`、`compile_jobs_batch_capabilities_list`、`compile_jobs_batch_create`、`compile_jobs_batch_preview_create`、`compile_jobs_cancel`、`compile_jobs_detail`、`compile_jobs_items_list`、`compile_jobs_list`、`compile_jobs_retry`、`compile_jobs_run`。
- 本轮修改 `worker/plans/{admin-actions,admin-input,admin-result,definition-users,routes,service}.ts`，以及 `worker/plans/assignments.ts` 和网页审计策略。新增对照测试与工具清单同步更新。
- 变化：OAuth 授权目录从注册表计算，授权页列出请求的操作及高影响标识。只读授权只包含全部动作均为只读的权限。三项阶段 2 工具的契约无变化。
- 移除：无。
- `worker/admin/actions/{web,catalog}.ts`、`worker/admin/audit.ts`、`worker/app-env.ts` 加入网页策略及审计责任标识。
- `worker/plans/{admin-actions,definition-preview,routes}.ts` 和 `worker/accounts/{admin-actions,admin-detail,admin-routes,admin-service}.ts` 提供共享预览、详情和用户账户变更逻辑。
- `worker/mcp/{oauth,routes}.ts` 从现有注册表派生可请求权限。
- `development/scripts/check-admin-actions.mjs` 校验模块导出与注册表并维护工具元数据快照；`development/tests/fixtures/{admin-action-mapping,admin-tools}.json` 保存覆盖和工具契约。
- `development/tests/worker/{admin-route-inventory,mcp-stage2}.test.ts` 和 `development/tests/browser/subpanel-mcp.spec.ts` 扩展了对照用例。
- 新增迁移 `migrations/0052_plan_mcp_tasks.sql`：审批快照、一次性敏感交付、批量分配的连接绑定，以及批量撤销任务。没有 down 脚本。`user_purge` 的原插入语句不依赖新列。

| 新操作 | 共享实现 | 权限与风险 | 输入与输出 |
| --- | --- | --- | --- |
| `plan_definitions_preview` | `worker/plans/service.ts` 的 `previewDefinitionGroups` | `plan_definitions.read`，只读，限全局范围 | 节点组 ID → 节点数、组摘要、空组 ID |
| `plan_definitions_preview_saved` | `worker/plans/definition-preview.ts` 的 `previewSavedDefinition` | `plan_definitions.read`，只读，限全局范围 | 套餐 ID → 同一预览结构 |
| `user_detail` | `worker/accounts/admin-detail.ts` 的 `readAdminUserDetail` | `users.detail`，只读，检查用户范围 | 用户 ID → 脱敏账户摘要 |

| 本轮操作 | 共享实现及对照 |
| --- | --- |
| 套餐列表、详情、关联用户 | `service.ts` 的定义查询与 `definition-users.ts` 的关联实例查询。对照锁定 JSON envelope、`/plans` 别名及成功状态。 |
| 套餐编辑、归档 | `service.ts` 的 `updateDefinition`。网页保留编辑 JSON 和归档 204；版本、连接有效性和业务审计由同一 D1 批次校验或提交。 |
| 套餐实例编辑、续期、暂停、恢复、单笔撤销 | `service.ts` 的 `mutateInstance`。对照锁定网页实例对象与撤销 204。MCP 测试覆盖缺少权限、跨用户范围、缺少版本及过期版本。实际 SDK 浏览器测试比较两入口续期结果。 |
| 套餐分配快照版本、批量分配预检 | `assignments.ts` 的 `listAssignmentVersions` 和 `previewAssignment`。对照锁定列表与预检 JSON，以及未知用户的网页 400 与错误详情。 |
| 用户编辑、软删除、恢复 | `admin-service.ts` 的 `updateAdminUser`、`recycleAdminUser`、`restoreAdminUser`。网页保留原 JSON 与状态码；D1 与旧快照共用最后管理员保护和会话失效。 |
| 用户权限读取、更新 | `permissions.ts` 的读取与版本化写入。网页保留 400 校验详情和权限 JSON；写审计仍在同一 D1 批次，并带 web 或 mcp 来源。 |

未注册的操作 ID 为拟议名称。仍未注册的入口若会返回敏感凭据，需要在开放对应委托前设计安全的等价流程。节点明文详情已注册：网页保留原 JSON，委托侧使用脱敏投影。

审批视图按 `action_id` 分支。`user_purge` 的查询和确认语句保持不变，不读取 `snapshot_json`。永久删除和批量撤销在面板确认时核对目标和版本；批量撤销把审批消费、快照守卫和任务登记放进同一 D1 批次。批量分配在存在连接绑定时按授权复查，网页任务没有该绑定。邮件发送仍无这套复查。注册表仍使用静态模块导入。套餐动作从 `worker/plans/admin-actions.ts` 再导出，目录和 OAuth 权限随之更新。

## 2.5 与 §3 验收对照

1. 路由与 mapping 逐条双向比较，排除中间件，断言漏映射信息包含方法、路径和模块。当前源码管理员路由守卫挂载在 `/api/admin/*`；其他前缀管理员入口清单为空。
2. 注册的 99 个动作均可追溯到管理入口。CI 比较缺口白名单，新增无注册意图会失败。尚未加入业务导入边界检查，无法通用检测入口绕过执行器。
3. SDK 测试通过真实 Worker 路由遍历目录页并检查只读委托的写工具隐藏和直调拒绝；当前真实目录只有一页，多页游标另由模拟 53 项的传输测试覆盖。
4. 工具快照校验输入输出 Schema、枚举、权限、风险和重试策略。支持逐次审阅差异，尚无自动规则强制在权限扩大时添加对应测试。
5. 阶段 2 两组初始数据的套餐分配对照继续适用。套餐创建、永久删除、批量撤销、订阅凭据和兑换码交付有网页与 MCP 对照。批量撤销的面板确认覆盖目标变化和单次使用。
6. 新增读取工具通过注册表发现。永久删除和批量撤销拒绝代理自报的 confirmed，并在目标版本变化后使审批失效。兑换码和订阅链接不进入工具输出。
7. 未达到每个后台操作均有验收记录的全量上线条件。尚需覆盖安装升级、关闭服务后管理回归和每项业务写操作的对照。

## §5 验证

所有 check 与 Vitest 均在没有 `.dev.vars` 的当前沙箱工作树中执行。未设置 `MCP_PUBLIC_ORIGIN`。

### 套餐与订阅剩余操作

| 命令 | 退出码 | 结果 |
| --- | --- | --- |
| `node development/scripts/check-admin-actions.mjs --write-tools` | 0 | 注册表与 65 个工具契约一致。 |
| `npx vitest run --config development/vitest.config.ts --project worker`（22 个受影响的 Worker 测试文件，含 `plan-admin-stage3.test.ts`） | 0 | 22 个文件，161 项通过、1 项跳过（`subscription-v2-p3` 原有跳过）。套餐创建幂等、永久删除审批、批量撤销、凭据掩码和兑换码一次性交付均通过。 |
| `npm run check` | 0 | 最终运行 0 错误，78 条 lint 警告。首次因返回值重复字段、未使用导入和 JSON 状态类型失败，修正后复跑。 |
| `npm run check:patterns` | 0 | 页面模式通过。 |

审批面板的套餐删除、批量撤销和兑换码交付界面未在浏览器中点验。

### 用户与账户

| 命令 | 退出码 | 结果 |
| --- | --- | --- |
| `npm test --` 6 个受影响的 Worker 测试文件 | 0 | 6 个文件，51 项通过。含用户网页响应、状态码、范围和来源审计对照。 |
| `npx vitest run --config development/vitest-subscriptions-node.config.ts development/tests/node/user-profiles.test.ts` | 0 | 1 个文件，4 项通过。权限写审计带 `source: web`，失败审计仍回滚。 |
| `npm run check` | 0 | 最终运行 0 错误，77 条 lint 警告。权限视图收窄后复跑。 |
| `npm run check:patterns` | 0 | 页面模式通过。 |
| `node development/scripts/check-admin-actions.mjs --write-tools` | 0 | 注册表与 23 个工具契约一致。 |

### 本轮续跑

| 命令 | 退出码 | 结果 |
| --- | --- | --- |
| `npm test -- --reporter=verbose`（7 个受影响的 Worker 测试文件） | 0 | 7 个文件通过，72 项通过、1 项跳过。早期运行因测试夹具缺少快照元数据及清单文件在测试运行期间变更而失败，修正后重跑。 |
| `npm run check` | 0 | 最终运行 0 错误，77 条 lint 警告。 |
| `npm run check:patterns` | 0 | 页面模式通过。 |
| `node development/scripts/check-admin-actions.mjs` | 0 | 注册表与 18 个工具契约一致；200 条端点及 170 个未登记操作与清单一致。 |
| Playwright 本地 Worker 与 D1 首轮 | 1 | 全目录的 OAuth scope 超过原 128 字符上限，两个场景均在同意页之前返回无效请求。上限现随注册目录计算，客户端、回调、令牌寿命及 Origin 策略保持原约定。 |
| `wrangler d1 migrations apply subpanel-d1 --local`；`wrangler d1 execute subpanel-d1 --local` | 0 | 对两次全新本地状态应用迁移至 0050，写入 7 个就绪标志。浏览器结束后还原此前的本地状态。 |
| `node node_modules/@playwright/test/cli.js test -c development/playwright.config.ts subpanel-mcp.spec.ts` | 0 | 复跑 2 项通过。实际 SDK 客户端 `subpanel-sdk-local` 连接 `http://127.0.0.1:43184/mcp`，OAuth 回调为 `http://127.0.0.1:49157/callback`。授权列出完整目录及只读子集；套餐详情与网页 JSON 相同，网页及 MCP 的续期均增加 30 秒，实例状态及版本一致。永久删除、缩权、刷新、撤销及重连用例通过。 |

### 节点目录

| 命令 | 退出码 | 结果 |
| --- | --- | --- |
| `node development/scripts/check-admin-actions.mjs --write-tools` | 0 | 注册表与 99 个工具契约一致。 |
| `npx vitest run --config development/vitest.config.ts`（12 个受影响的 Worker 测试文件：`catalog-admin-stage3.test.ts`、`catalog-api.test.ts`、`catalog-groups.test.ts`、`catalog-import.test.ts`、`catalog-raw-variants.test.ts`、`admin-overview.test.ts`、`admin-route-inventory.test.ts`、`core-f.test.ts`、`d1-catalog-apps.test.ts`、`operations-cron.test.ts`、`mcp-stage2.test.ts`、`plan-admin-stage3.test.ts`） | 0 | 12 个文件，86 项通过。来源创建的网页响应和重试键、节点明文脱敏、来源删除审批均通过。 |
| `npm run check` | 0 | 0 错误，79 条 lint 警告。 |
| `npm run check:patterns` | 0 | 页面模式通过。 |

审批面板的来源删除、同步提交和批量订阅变更文案未在浏览器中点验。

### 前一轮基线

| 命令 | 退出码 | 结果 |
| --- | --- | --- |
| `npm run check` | 0 | 最终运行 0 错误，77 条 lint 警告，无 TS5033。首次 OAuth 改动引起的 TypeScript 错误已修复后复跑。 |
| `npm run check:patterns` | 0 | 页面模式检查通过。 |
| `node development/scripts/check-admin-actions.mjs` | 0 | 校验 6 个注册动作及工具快照。 |
| `npm test -- development/tests/worker/admin-route-inventory.test.ts development/tests/worker/plan-admin.test.ts development/tests/worker/mcp-stage2.test.ts development/tests/worker/mcp-transport.test.ts` | 0 | 4 个文件，27 项通过。 |
| `timeout 240s npm test` | 124 | 首轮全量测试超时，未产生汇总。 |
| `npm test -- --reporter=verbose` | 0 | 全量复跑 96 个文件通过，761 项通过、1 项跳过（共 762 项）。 |
| `wrangler d1 migrations apply subpanel-d1 --local`，随后执行 7 个本地就绪标志的 INSERT | 0 | 两次应用 49 个迁移至 0050；复跑前移出本次生成的本地状态。 |
| `node node_modules/@playwright/test/cli.js test -c development/playwright.config.ts subpanel-mcp.spec.ts` | 0 | 2 项通过。首轮因 Node 要求 JSON 导入属性退出 1，修复后用干净 D1 复跑。 |
| `git diff --check` | 0 | 补丁空白检查通过。 |

### 真实 SDK 与本地 Worker / D1

客户端为 `subpanel-sdk-local`，SDK 使用 `Client` 与 `StreamableHTTPClientTransport`。Vite 手动绑定 `127.0.0.1:43183`，启用 `SUBPANEL_EXTERNAL_SERVER=1`。OAuth 回调为 `http://127.0.0.1:49157/callback`。

| 步骤 | 结果 |
| --- | --- |
| OAuth 浏览器同意、回调、令牌兑换 | 通过；完整授权看到 6 项，只读授权看到 4 项只读工具。 |
| 双入口套餐分配及预览 | 通过；网页分配返回 201，MCP 并发同键返回同一权益，变更参数后返回冲突，权益有效期一致；草稿预览、已有套餐预览和旧别名响应一致。 |
| 阶段 2 永久删除预览与审批 | 通过；返回 `approval_required`，代理自报确认和面板确认前的执行均被拒绝；面板确认后执行返回 `queued`，重复提交失败。 |
| 刷新、缩权、撤销及重新连接 | 通过；刷新令牌轮换，只读新连接可以使用读操作；缩权后缓存的写工具调用被拒绝，撤销后令牌请求返回 401。 |
| 阶段 3 批量撤销的真实审批执行 | 对照测试已通过：预览、版本变化失效、面板单次确认、网页 202。本轮未重跑真实 SDK 浏览器审批。 |

截图位于 `development/screenshots/subpanel-mcp/`，以 `stage3-` 开头，覆盖完整及只读授权、连接、阶段 2 永久删除审批和撤销。

## 生产侧待办

覆盖及验收缺口归零后，由协调员确定稳定 HTTPS origin 并安排实际目标客户端的授权、刷新、重连、撤销和关闭后网页管理测试。本次只使用本地环境，未设置 `MCP_PUBLIC_ORIGIN`，未提交、推送、合并、部署或操作生产 Worker、D1、secrets。

## 附录：端点与操作对照

| 入口 | 业务域 | 操作或排除原因 | 盘点状态 |
| --- | --- | --- | --- |
| `DELETE /api/admin/apps/:id` | 内容与导航 | `apps_delete` | 待迁移 |
| `DELETE /api/admin/catalog/groups/:groupId` | 节点与节点组 | `catalog_groups_delete` | 已迁移 |
| `DELETE /api/admin/catalog/sources/:sourceId` | 节点与节点组 | `catalog_sources_delete` | 已迁移 |
| `DELETE /api/admin/email-domains/:domain` | 注册与邀请 | `email_domains_delete` | 待迁移 |
| `DELETE /api/admin/invitations/:id` | 注册与邀请 | `invitations_delete` | 待迁移 |
| `DELETE /api/admin/invites/:id` | 注册与邀请 | `invites_delete` | 待迁移 |
| `DELETE /api/admin/kb/articles/:id` | 内容与导航 | `kb_articles_delete` | 待迁移 |
| `DELETE /api/admin/kb/categories/:id` | 内容与导航 | `kb_categories_delete` | 待迁移 |
| `DELETE /api/admin/mail-templates/:key` | 邮件与通知 | `mail_templates_delete` | 待迁移 |
| `DELETE /api/admin/notices/:id` | 内容与导航 | `notices_delete` | 待迁移 |
| `DELETE /api/admin/plan-definitions/:id` | 套餐与订阅 | `plan_definitions_archive` | 已迁移 |
| `DELETE /api/admin/plan-definitions/:id/permanent` | 套餐与订阅 | `plan_definitions_delete_permanent` | 已迁移 |
| `DELETE /api/admin/plan-templates/:id` | 套餐与订阅 | `plan_templates_delete` | 已迁移 |
| `DELETE /api/admin/plans/:id` | 套餐与订阅 | `duplicate (plan_definitions_archive)` | 已接入共享操作 |
| `DELETE /api/admin/redeem-codes/:id` | 套餐与订阅 | `redeem_codes_delete` | 已迁移 |
| `DELETE /api/admin/system/domains/:kind/:id` | 域名 | `system_domains_delete` | 待迁移 |
| `DELETE /api/admin/user-plans/:id` | 套餐与订阅 | `user_plan_revoke` | 已迁移 |
| `DELETE /api/admin/user-plans/:instanceId/members/:membershipId` | 套餐与订阅 | `user_plans_members_delete` | 已迁移 |
| `DELETE /api/admin/users/:id` | 用户与账户 | `user_recycle` | 已迁移 |
| `DELETE /api/admin/users/:id/template-bindings/:templateId` | 套餐与订阅 | `users_template_bindings_delete` | 已迁移 |
| `GET /api/admin/activity-events` | 系统管理 | `activity_events_list` | 待迁移 |
| `GET /api/admin/activity-events/:id` | 系统管理 | `activity_events_detail` | 待迁移 |
| `GET /api/admin/activity-settings` | 邮件与通知 | `activity_settings_list` | 待迁移 |
| `GET /api/admin/apps` | 内容与导航 | `apps_list` | 待迁移 |
| `GET /api/admin/audit-logs` | 系统管理 | `audit_logs_list` | 待迁移 |
| `GET /api/admin/catalog` | 节点与节点组 | `catalog_list` | 已迁移 |
| `GET /api/admin/catalog/groups/:groupId` | 节点与节点组 | `catalog_groups_detail` | 已迁移 |
| `GET /api/admin/catalog/groups/:groupId/plans` | 节点与节点组 | `catalog_groups_plans_list` | 已迁移 |
| `GET /api/admin/catalog/refresh-jobs` | 节点与节点组 | `catalog_refresh_jobs_list` | 已迁移 |
| `GET /api/admin/catalog/refresh-jobs/:id` | 节点与节点组 | `catalog_refresh_jobs_detail` | 已迁移 |
| `GET /api/admin/catalog/refresh-jobs/:id/attempts` | 节点与节点组 | `catalog_refresh_jobs_attempts_list` | 已迁移 |
| `GET /api/admin/catalog/refresh-jobs/:id/items` | 节点与节点组 | `catalog_refresh_jobs_items_list` | 已迁移 |
| `GET /api/admin/catalog/sources/:sourceId/sync-runs` | 节点与节点组 | `catalog_sources_sync_runs_list` | 已迁移 |
| `GET /api/admin/compile-jobs` | 节点与节点组 | `compile_jobs_list` | 已迁移 |
| `GET /api/admin/compile-jobs/:id` | 节点与节点组 | `compile_jobs_detail` | 已迁移 |
| `GET /api/admin/compile-jobs/:id/items` | 节点与节点组 | `compile_jobs_items_list` | 已迁移 |
| `GET /api/admin/compile-jobs/batch/capabilities` | 节点与节点组 | `compile_jobs_batch_capabilities_list` | 已迁移 |
| `GET /api/admin/email-domains` | 注册与邀请 | `email_domains_list` | 待迁移 |
| `GET /api/admin/invitations` | 注册与邀请 | `invitations_list` | 待迁移 |
| `GET /api/admin/invites` | 注册与邀请 | `invites_list` | 待迁移 |
| `GET /api/admin/kb/articles` | 内容与导航 | `kb_articles_list` | 待迁移 |
| `GET /api/admin/kb/articles/:id` | 内容与导航 | `kb_articles_detail` | 待迁移 |
| `GET /api/admin/kb/categories` | 内容与导航 | `kb_categories_list` | 待迁移 |
| `GET /api/admin/mail-broadcasts` | 邮件与通知 | `mail_broadcasts_list` | 待迁移 |
| `GET /api/admin/mail-templates` | 邮件与通知 | `mail_templates_list` | 待迁移 |
| `GET /api/admin/notices` | 内容与导航 | `notices_list` | 待迁移 |
| `GET /api/admin/operations/status` | 系统管理 | `status (Cron health probe)` | 已分类 |
| `GET /api/admin/overview` | 系统管理 | `overview_list` | 待迁移 |
| `GET /api/admin/plan-assignments/:id` | 套餐与订阅 | `plan_assignments_detail` | 已迁移 |
| `GET /api/admin/plan-deliveries/:id` | 套餐与订阅 | `download (一次性兑换码交付)` | 已接入受控下载 |
| `GET /api/admin/plan-definitions` | 套餐与订阅 | `plan_definitions_list` | 已迁移 |
| `GET /api/admin/plan-definitions/:id` | 套餐与订阅 | `plan_definitions_detail` | 已迁移 |
| `GET /api/admin/plan-definitions/:id/assignment-versions` | 套餐与订阅 | `plan_definitions_assignment_versions_list` | 已迁移 |
| `GET /api/admin/plan-definitions/:id/preview` | 套餐与订阅 | `plan_definitions_preview_saved` | 已迁移 |
| `GET /api/admin/plan-definitions/:id/users` | 套餐与订阅 | `plan_definitions_users_list` | 已迁移 |
| `GET /api/admin/plan-templates` | 套餐与订阅 | `plan_templates_list` | 已迁移 |
| `GET /api/admin/plan-templates/:id` | 套餐与订阅 | `plan_templates_detail` | 已迁移 |
| `GET /api/admin/plan-templates/:id/versions` | 套餐与订阅 | `plan_templates_versions_list` | 已迁移 |
| `GET /api/admin/plans` | 套餐与订阅 | `duplicate (plan_definitions_list)` | 已接入共享操作 |
| `GET /api/admin/plans/:id` | 套餐与订阅 | `duplicate (plan_definitions_detail)` | 已接入共享操作 |
| `GET /api/admin/plans/:id/preview` | 套餐与订阅 | `duplicate (plan_definitions_preview_saved)` | 已接入共享预览 |
| `GET /api/admin/plans/:id/users` | 套餐与订阅 | `duplicate (plan_definitions_users_list)` | 已接入共享操作 |
| `GET /api/admin/redeem-codes` | 套餐与订阅 | `redeem_codes_list` | 已迁移 |
| `GET /api/admin/redeem-codes/:id/redemptions` | 套餐与订阅 | `redeem_codes_redemptions_list` | 已迁移 |
| `GET /api/admin/share-settings` | 系统管理 | `share_settings_list` | 待迁移 |
| `GET /api/admin/shares` | 系统管理 | `shares_list` | 待迁移 |
| `GET /api/admin/site/settings` | 系统管理 | `site_settings_list` | 待迁移 |
| `GET /api/admin/stats` | 系统管理 | `stats_list` | 待迁移 |
| `GET /api/admin/subscriptions` | 套餐与订阅 | `subscriptions_list` | 已迁移 |
| `GET /api/admin/system/agent` | MCP 管理 | `agent_connections_list` | 待迁移 |
| `GET /api/admin/system/agent/approvals/:id` | MCP 管理 | `agent_approval_detail` | 待迁移 |
| `GET /api/admin/system/app-downloads` | 内容与导航 | `system_app_downloads_list` | 待迁移 |
| `GET /api/admin/system/domains` | 域名 | `system_domains_list` | 待迁移 |
| `GET /api/admin/system/home-shortcuts` | 内容与导航 | `system_home_shortcuts_list` | 待迁移 |
| `GET /api/admin/system/mail` | 邮件与通知 | `system_mail_list` | 待迁移 |
| `GET /api/admin/system/notifications` | 邮件与通知 | `system_notifications_list` | 待迁移 |
| `GET /api/admin/system/registration` | 注册与邀请 | `system_registration_list` | 待迁移 |
| `GET /api/admin/system/reminders` | 邮件与通知 | `system_reminders_list` | 待迁移 |
| `GET /api/admin/system/status` | 系统管理 | `status (System readiness probe)` | 已分类 |
| `GET /api/admin/system/subscription-platforms` | 内容与导航 | `system_subscription_platforms_list` | 待迁移 |
| `GET /api/admin/system/user-navigation` | 内容与导航 | `system_user_navigation_list` | 待迁移 |
| `GET /api/admin/system/user-settings` | 系统管理 | `system_user_settings_list` | 待迁移 |
| `GET /api/admin/tickets` | 系统管理 | `tickets_list` | 待迁移 |
| `GET /api/admin/tickets/:id` | 系统管理 | `tickets_detail` | 待迁移 |
| `GET /api/admin/user-plans/:id/preview` | 套餐与订阅 | `user_plans_preview_list` | 已迁移 |
| `GET /api/admin/user-plans/:instanceId/members` | 套餐与订阅 | `user_plans_members_list` | 已迁移 |
| `GET /api/admin/user-plans/batch-revoke/:taskId` | 套餐与订阅 | `user_plans_batch_revoke_detail` | 已迁移 |
| `GET /api/admin/users` | 用户与账户 | `user_search` | 阶段 2 已注册 |
| `GET /api/admin/users/:id` | 用户与账户 | `user_detail` | 已迁移 |
| `GET /api/admin/users/:id/permissions` | 用户与账户 | `users_permissions_list` | 已迁移 |
| `GET /api/admin/users/:id/plans` | 套餐与订阅 | `users_plans_list` | 已迁移 |
| `GET /api/admin/users/:id/subscription/fetch-stats` | 套餐与订阅 | `users_subscription_fetch_stats_list` | 已迁移 |
| `GET /api/admin/users/:id/subscription/preview` | 套餐与订阅 | `users_subscription_preview_list` | 已迁移 |
| `GET /api/admin/users/:id/subscription/summary` | 套餐与订阅 | `users_subscription_summary_list` | 已迁移 |
| `GET /api/admin/users/:id/template-bindings` | 套餐与订阅 | `users_template_bindings_list` | 已迁移 |
| `GET /api/admin/users/:id/template-bindings/:templateId/preview` | 套餐与订阅 | `users_template_bindings_preview_list` | 已迁移 |
| `PATCH /api/admin/catalog/nodes/:nodeId` | 节点与节点组 | `catalog_nodes_update` | 已迁移 |
| `PATCH /api/admin/plan-definitions/:id` | 套餐与订阅 | `plan_definitions_update` | 已迁移 |
| `PATCH /api/admin/plan-templates/:id` | 套餐与订阅 | `plan_templates_update` | 已迁移 |
| `PATCH /api/admin/plans/:id` | 套餐与订阅 | `duplicate (plan_definitions_update)` | 已接入共享操作 |
| `PATCH /api/admin/redeem-codes/:id` | 套餐与订阅 | `redeem_codes_update` | 已迁移 |
| `PATCH /api/admin/site/settings` | 系统管理 | `site_settings_update` | 待迁移 |
| `PATCH /api/admin/system/agent/:id` | MCP 管理 | `agent_connection_update` | 待迁移 |
| `PATCH /api/admin/system/domains/:kind/:id` | 域名 | `system_domains_update` | 待迁移 |
| `PATCH /api/admin/user-plans/:id` | 套餐与订阅 | `user_plan_update` | 已迁移 |
| `PATCH /api/admin/users/:id` | 用户与账户 | `user_update` | 已迁移 |
| `PATCH /api/admin/users/:id/permissions` | 用户与账户 | `users_permissions_update` | 已迁移 |
| `POST /api/admin/apps` | 内容与导航 | `apps_create` | 待迁移 |
| `POST /api/admin/apps/:id/enabled` | 内容与导航 | `apps_enabled` | 待迁移 |
| `POST /api/admin/catalog/groups` | 节点与节点组 | `catalog_groups_create` | 已迁移 |
| `POST /api/admin/catalog/groups/preview` | 节点与节点组 | `catalog_groups_preview_create` | 已迁移 |
| `POST /api/admin/catalog/nodes` | 节点与节点组 | `catalog_nodes_create` | 已迁移 |
| `POST /api/admin/catalog/nodes/:nodeId/details` | 节点与节点组 | `catalog_nodes_details_create` | 已迁移 |
| `POST /api/admin/catalog/nodes/:nodeId/test-output` | 节点与节点组 | `catalog_nodes_test_output_create` | 已迁移 |
| `POST /api/admin/catalog/preview` | 节点与节点组 | `catalog_preview_create` | 已迁移 |
| `POST /api/admin/catalog/refresh-jobs` | 节点与节点组 | `catalog_refresh_jobs_create` | 已迁移 |
| `POST /api/admin/catalog/sources` | 节点与节点组 | `catalog_sources_create` | 已迁移 |
| `POST /api/admin/catalog/sources/:sourceId/cancel-sync` | 节点与节点组 | `catalog_sources_cancel_sync_create` | 已迁移 |
| `POST /api/admin/catalog/sources/:sourceId/confirm-sync` | 节点与节点组 | `catalog_sources_confirm_sync_create` | 已迁移 |
| `POST /api/admin/catalog/sources/:sourceId/preview-diff` | 节点与节点组 | `catalog_sources_preview_diff_create` | 已迁移 |
| `POST /api/admin/catalog/sources/:sourceId/refresh` | 节点与节点组 | `catalog_sources_refresh_create` | 已迁移 |
| `POST /api/admin/compile-jobs/:id/cancel` | 节点与节点组 | `compile_jobs_cancel` | 已迁移 |
| `POST /api/admin/compile-jobs/:id/retry` | 节点与节点组 | `compile_jobs_retry` | 已迁移 |
| `POST /api/admin/compile-jobs/:id/run` | 节点与节点组 | `compile_jobs_run` | 已迁移 |
| `POST /api/admin/compile-jobs/batch` | 节点与节点组 | `compile_jobs_batch_create` | 已迁移 |
| `POST /api/admin/compile-jobs/batch/preview` | 节点与节点组 | `compile_jobs_batch_preview_create` | 已迁移 |
| `POST /api/admin/email-domains` | 注册与邀请 | `email_domains_create` | 待迁移 |
| `POST /api/admin/invitations` | 注册与邀请 | `invitations_create` | 待迁移 |
| `POST /api/admin/invitations/:id/delete` | 注册与邀请 | `duplicate (invitations_delete)` | 已分类 |
| `POST /api/admin/invites` | 注册与邀请 | `invites_create` | 待迁移 |
| `POST /api/admin/jobs/expiry-reminders` | 系统管理 | `jobs_expiry_reminders_create` | 待迁移 |
| `POST /api/admin/kb/articles` | 内容与导航 | `kb_articles_create` | 待迁移 |
| `POST /api/admin/kb/categories` | 内容与导航 | `kb_categories_create` | 待迁移 |
| `POST /api/admin/mail-broadcasts` | 邮件与通知 | `mail_broadcasts_create` | 待迁移 |
| `POST /api/admin/mail/test` | 邮件与通知 | `mail_test_create` | 待迁移 |
| `POST /api/admin/notices` | 内容与导航 | `notices_create` | 待迁移 |
| `POST /api/admin/plan-assignments` | 套餐与订阅 | `plan_assignments_create` | 已迁移 |
| `POST /api/admin/plan-assignments/:id/cancel` | 套餐与订阅 | `plan_assignments_cancel` | 已迁移 |
| `POST /api/admin/plan-assignments/preview` | 套餐与订阅 | `plan_assignments_preview_create` | 已迁移 |
| `POST /api/admin/plan-definitions` | 套餐与订阅 | `plan_definitions_create` | 已迁移 |
| `POST /api/admin/plan-definitions/:id/duplicate` | 套餐与订阅 | `plan_definitions_duplicate` | 已迁移 |
| `POST /api/admin/plan-definitions/preview` | 套餐与订阅 | `plan_definitions_preview` | 已迁移 |
| `POST /api/admin/plan-templates` | 套餐与订阅 | `plan_templates_create` | 已迁移 |
| `POST /api/admin/plan-templates/:id/copy` | 套餐与订阅 | `plan_templates_copy` | 已迁移 |
| `POST /api/admin/plans` | 套餐与订阅 | `duplicate (plan_definitions_create)` | 已分类 |
| `POST /api/admin/plans/:id/duplicate` | 套餐与订阅 | `duplicate (plan_definitions_duplicate)` | 已分类 |
| `POST /api/admin/plans/preview` | 套餐与订阅 | `duplicate (plan_definitions_preview)` | 已接入共享预览 |
| `POST /api/admin/redeem-code-batches/:id/disable` | 套餐与订阅 | `redeem_code_batches_disable` | 已迁移 |
| `POST /api/admin/redeem-codes` | 套餐与订阅 | `redeem_codes_create` | 已迁移 |
| `POST /api/admin/shares` | 系统管理 | `shares_create` | 待迁移 |
| `POST /api/admin/shares/:id/disable` | 系统管理 | `shares_disable` | 待迁移 |
| `POST /api/admin/shares/:id/revoke` | 系统管理 | `shares_revoke` | 待迁移 |
| `POST /api/admin/system/agent/approvals/:id` | MCP 管理 | `agent_approval_decide` | 待迁移 |
| `POST /api/admin/system/domains/:kind` | 域名 | `system_domains_create` | 待迁移 |
| `POST /api/admin/system/domains/:kind/:id/challenge` | 域名 | `system_domains_challenge_create` | 待迁移 |
| `POST /api/admin/system/domains/:kind/:id/primary` | 域名 | `system_domains_primary_create` | 待迁移 |
| `POST /api/admin/system/domains/:kind/:id/verify` | 域名 | `system_domains_verify_create` | 待迁移 |
| `POST /api/admin/system/notifications/connections` | 邮件与通知 | `system_notifications_connections_create` | 待迁移 |
| `POST /api/admin/system/notifications/connections/:id/verify` | 邮件与通知 | `system_notifications_connections_verify_create` | 待迁移 |
| `POST /api/admin/system/notifications/targets` | 邮件与通知 | `system_notifications_targets_create` | 待迁移 |
| `POST /api/admin/system/notifications/targets/:id/:action{verify&#124;test}` | 邮件与通知 | `notification_target_verify_or_test` | 待迁移 |
| `POST /api/admin/tickets/:id/close` | 系统管理 | `tickets_close` | 待迁移 |
| `POST /api/admin/tickets/:id/reopen` | 系统管理 | `tickets_reopen` | 待迁移 |
| `POST /api/admin/tickets/:id/replies` | 系统管理 | `tickets_replies` | 待迁移 |
| `POST /api/admin/traffic-grants/:id/revoke` | 套餐与订阅 | `traffic_grants_revoke` | 已迁移 |
| `POST /api/admin/user-plans/:id/pause` | 套餐与订阅 | `user_plan_pause` | 已迁移 |
| `POST /api/admin/user-plans/:id/renew` | 套餐与订阅 | `user_plan_renew` | 已迁移 |
| `POST /api/admin/user-plans/:id/reset-token` | 套餐与订阅 | `user_plans_reset_token` | 已迁移 |
| `POST /api/admin/user-plans/:id/resume` | 套餐与订阅 | `user_plan_resume` | 已迁移 |
| `POST /api/admin/user-plans/:id/subscription-link` | 套餐与订阅 | `user_plans_subscription_link` | 已迁移 |
| `POST /api/admin/user-plans/batch-revoke` | 套餐与订阅 | `user_plans_batch_revoke` | 已迁移 |
| `POST /api/admin/user-plans/batch-revoke/:taskId/cancel` | 套餐与订阅 | `user_plans_batch_revoke_cancel` | 已迁移 |
| `POST /api/admin/users/:id/aggregate-subscription-link` | 套餐与订阅 | `users_aggregate_subscription_link` | 已迁移 |
| `POST /api/admin/users/:id/password` | 用户与账户 | `users_password` | 待迁移 |
| `POST /api/admin/users/:id/plans` | 套餐与订阅 | `user_plan_assign` | 阶段 2 已注册 |
| `POST /api/admin/users/:id/purge` | 用户与账户 | `user_purge` | 阶段 2 已注册 |
| `POST /api/admin/users/:id/reset-aggregate-token` | 套餐与订阅 | `users_reset_aggregate_token` | 已迁移 |
| `POST /api/admin/users/:id/reset-password` | 用户与账户 | `users_reset_password` | 待迁移 |
| `POST /api/admin/users/:id/restore` | 用户与账户 | `user_restore` | 已迁移 |
| `POST /api/admin/users/:id/subscription/reset-token` | 套餐与订阅 | `users_subscription_reset_token` | 已迁移 |
| `POST /api/admin/users/:id/template-bindings/private-template` | 套餐与订阅 | `users_template_bindings_private_template` | 已迁移 |
| `POST /api/admin/users/:id/template-bindings/replace` | 套餐与订阅 | `users_template_bindings_replace` | 已迁移 |
| `PUT /api/admin/activity-settings` | 邮件与通知 | `activity_settings_update` | 待迁移 |
| `PUT /api/admin/apps/:id` | 内容与导航 | `apps_update` | 待迁移 |
| `PUT /api/admin/catalog/groups/:groupId` | 节点与节点组 | `catalog_groups_update` | 已迁移 |
| `PUT /api/admin/catalog/sources/:sourceId` | 节点与节点组 | `catalog_sources_update` | 已迁移 |
| `PUT /api/admin/kb/articles/:id` | 内容与导航 | `kb_articles_update` | 待迁移 |
| `PUT /api/admin/kb/categories/:id` | 内容与导航 | `kb_categories_update` | 待迁移 |
| `PUT /api/admin/mail-templates/:key` | 邮件与通知 | `mail_templates_update` | 待迁移 |
| `PUT /api/admin/notices/:id` | 内容与导航 | `notices_update` | 待迁移 |
| `PUT /api/admin/share-settings` | 系统管理 | `share_settings_update` | 待迁移 |
| `PUT /api/admin/system/agent` | MCP 管理 | `agent_service_update` | 待迁移 |
| `PUT /api/admin/system/app-downloads` | 内容与导航 | `system_app_downloads_update` | 待迁移 |
| `PUT /api/admin/system/domain-restriction` | 注册与邀请 | `system_domain_restriction_update` | 待迁移 |
| `PUT /api/admin/system/home-shortcuts` | 内容与导航 | `system_home_shortcuts_update` | 待迁移 |
| `PUT /api/admin/system/mail` | 邮件与通知 | `system_mail_update` | 待迁移 |
| `PUT /api/admin/system/notifications/connections/:id` | 邮件与通知 | `system_notifications_connections_update` | 待迁移 |
| `PUT /api/admin/system/notifications/switch` | 邮件与通知 | `system_notifications_switch_update` | 待迁移 |
| `PUT /api/admin/system/notifications/targets/:id` | 邮件与通知 | `system_notifications_targets_update` | 待迁移 |
| `PUT /api/admin/system/notifications/targets/:id/rules/:event` | 邮件与通知 | `system_notifications_targets_rules_update` | 待迁移 |
| `PUT /api/admin/system/registration` | 注册与邀请 | `system_registration_update` | 待迁移 |
| `PUT /api/admin/system/reminders` | 邮件与通知 | `system_reminders_update` | 待迁移 |
| `PUT /api/admin/system/subscription-platforms` | 内容与导航 | `system_subscription_platforms_update` | 待迁移 |
| `PUT /api/admin/system/user-navigation` | 内容与导航 | `system_user_navigation_update` | 待迁移 |
| `PUT /api/admin/system/user-settings` | 系统管理 | `system_user_settings_update` | 待迁移 |
| `PUT /api/admin/users/:id/template-bindings/:templateId` | 套餐与订阅 | `users_template_bindings_update` | 已迁移 |
