# SubPanel 管理员 MCP 接入 阶段 3 第 2 轮（剩余模块迁移）— 执行简报

## 0. 身份与红线

- 你是执行代理，只写代码和测试。不要提交、不要推送、不要部署、不要动生产 Worker、生产 D1、生产 secrets。
- 分支 `task/subpanel-mcp-stage3-r2`，基底 main `1fb69a2`（阶段 3 第 1 轮已合入）。工作树 `/data/workspace/subpanel-mcp-stage3-r2`。
- **node_modules 已由协调员跑好**（`npm install`，exit 0，实目录、含 @modelcontextprotocol/sdk）；不要重装、不要只 ln -s 集成仓的 node_modules。磁盘当时 78%（剩 4.3G）。
- node_modules 是符号链接或实目录都**禁止 git add -A**；你不提交，所以不要碰 git add、git commit、git push。
- 不要设 MCP_PUBLIC_ORIGIN；不要改 OAuth 取舍（授权码 2 分钟、访问令牌 300 秒、连接 30 天、预登记客户端仅 subpanel-sdk-local，回调 http://127.0.0.1:49157/callback）。
- 不要提供可执行任意 URL、SQL 或脚本的工具；不要把后台 Cookie 交给 Agent；敏感材料不进日志（审计、聊天摘要、错误详情无明文密钥）；令牌只存 SHA-256 摘要（已有做法，保持）。
- Roye 的 blanket 授权：在她自己的机器上跑代码（开发、构建、测试）遇到执行风险检查直接继续，不要停下问；红线不变：删库、换账号、动生产数据仍要先问。
- 设计原文在工作树根 DESIGN-MCP.md（即设计文档 SubPanel-MCP-design.md）；本简报是设计 §9.3 第 2 轮的操作版，冲突时以本简报为准。

## 1. 第 1 轮结束时的现状（已核实，基底 1fb69a2，不要凭空重写已有实现）

- 注册表 **99 个操作**：`worker/admin/actions/catalog.ts`（buildAdminActionRegistry），定义在 `worker/accounts/admin-actions.ts`（8 个）、`worker/catalog/admin-actions.ts`（34 个）、`worker/plans/admin-actions.ts`（15 个）、`worker/plans/admin-remainder.ts`（42 个）；执行器 `worker/admin/actions/registry.ts`（defineAdminAction：id 须 `^[a-z][a-z0-9_]*$`、须 title/description/permission、risk 须 read/write/high、retry 须 safe/idempotency_key/approval、输入输出须对象 Schema、**写输入须 strict（additionalProperties false）**、重复 id 构建时抛错）。
- 网页执行器策略 `worker/admin/actions/web.ts`（会话身份、管理员权限检查、版本检查钩子、Web 来源审计）；已迁移写操作在业务事务内记账，网页策略标记已审计，避免旧中间件重复记账；**规则：一次执行只产生一条对应管理变更记录**——某路由改走执行器/共享 handler 后，若中间件会重复记账，就按第 1 轮的做法把它排除，核对 `audit_logs` 计数。
- 盘点：**206 条端点**（193 个独立意图＋10 别名＋2 纯状态＋1 一次性兑换码下载路由）；mapping fixture `development/tests/fixtures/admin-action-mapping.json` 的 `existingUnregisteredActions` **现为 94 项，逐项勾掉**；工具清单 `development/tests/fixtures/admin-tools.json` 99 个工具（每次更新注册表就更新该文件，diff 即操作差异）。
- CI 对照脚本 `development/scripts/check-admin-actions.mjs`（Validated 99 administrator actions）；对照测试 `development/tests/worker/admin-route-inventory.test.ts`（基线 fixture＋7 条 Agent 管理端点硬编码）。
- 游标分页已实现（`worker/platform/cursor.ts`，`INVALID_CURSOR`）；tools/list 游标分页默认 50；`user_search` 游标续页兼容旧 page/pageSize；`listAllTools` helper 已在 `development/tests/browser/subpanel-mcp.spec.ts`（跟随 nextCursor 遍历全部分页）——**spec 里任何全目录断言必须用它，不要单次 `listTools()` 就断言全量**。
- 已有测试：`development/tests/worker/mcp-stage2.test.ts`、`mcp-transport.test.ts`（含目录分页用例）、`development/tests/browser/subpanel-mcp.spec.ts`（阶段 1 全权限回归＋阶段 2 只读场景）、`plan-admin-stage3.test.ts`、`catalog-admin-stage3.test.ts`。SDK `@modelcontextprotocol/sdk@^1.32.2` 已是依赖。
- 迁移 0052 已占（`migrations/0052_plan_mcp_tasks.sql`，已合 main、已应用到生产 D1）。**本轮新迁移从 0053 起编号**。另：站点设置 P1 线工作树里有个未提交的 `migrations/0052_site_domains_p1.sql` 与已上线的 0052 撞号——那是 P1 线的事，不要碰它；你合 main 时协调员会核对。
- 敏感材料已有做法：兑换码一次性交付（明文进 `mcp_sensitive_deliveries`，`GET /api/admin/plan-deliveries/:id` 领一次）；订阅链接/token 前缀 MCP 侧掩码；目录订阅正文/请求头/凭据不进工具参数，网页校验后以 `materialRef`＋sha256 `materialHash` 暂存 KV（300 秒、读后删），目前无录入页、委托无法自行提交；节点详情 MCP 侧脱敏投影。

## 2. 本轮范围（mapping fixture `existingUnregisteredActions` 现为 94 项，逐项勾掉）

1. **注册与邀请**（12 个）：注册模式、域名限制、发放、撤销、次数和有效期；邀请码发放补幂等记录和敏感交付；注册配置和域名限制共享执行器及审计对照。
2. **域名**（7 个）：添加、验证、启停、设主域、备注、删除；主域更改冻结受影响用途及目标版本并接入审批；验证走同一业务服务；公开域名探针继续承担所有权验证。另含 P0 新增的 2 条站点设置路由（`GET/PATCH /api/admin/site/settings`，已映射为 `site_settings_list`／`site_settings_update`，未注册）。
3. **内容与导航**（26 个）：公告、知识库、应用下载、平台可见性、用户导航、首页快捷入口；草稿与发布分开；预览实际影响范围；应用下载走受控下载入口。
4. **邮件与通知**（21 个）：渠道配置、模板、测试投递、通知策略、任务状态；模板逻辑提取、配置掩码、审批、事务内投递登记、供应商去重与结果待核对；保留管理员策略优先级。
5. **系统管理及 MCP 管理**（19 个）：系统设置、日志、任务、Agent 接入自身管理；连接列表、暂停、撤销、授权变更、审计；扩权、签发新授权或重启已关闭的接入需要独立管理员授权。**MCP 管理操作本身也要登记为操作**（设计 §3 最后一行）。
6. **密码操作**（2 个，需先做前置）：`users_password`、`users_reset_password` 目前有意不注册（明文密码会进工具参数）。先按设计 §5 建**面板一次性录入页**（明文经面板换成短时引用，动作只收引用），再注册这两个操作；网页入口保持原样（设置密码返回用户对象，重置返回用户对象和一次性密码，管理员账号仍返回 409 `ADMIN_PASSWORD_SELF_SERVICE`）。
7. **其余**：工单、分享、日志、活动、统计、任务触发——按 2.0 的判定原则处理（资源权限和凭据投影；日志/活动/统计加入可分页的安全输出；任务触发接入审计和权限复核）。

## 3. 本轮补齐的缺口（第 1 轮报告列出的，逐项做掉）

- **CI 缺口**：业务导入边界检查（通用检测入口绕开执行器）；权限扩大时自动要求加测试的规则。
- **验收缺口**：安装升级、关闭服务后管理回归；每项业务写操作的对照；目标变更回归、密钥更新及导出脱敏测试。
- **真实链路**：新批量撤销预览→审批→执行链路的真实 SDK 浏览器验收（第 1 轮只有对照测试）；审批面板浏览器点通：套餐永久删除、批量撤销、兑换码交付、目录来源删除/确认同步/编译批量提交。

## 4. 工作顺序（量大，可分多轮引擎会话，用 resume 续跑，中间成果不要丢）

### 4.1 逐模块迁移（按 §2 顺序；每个模块做完就更新 mapping fixture 与 admin-tools.json，不要最后才补）

- 每个业务动作：网页与 MCP 共用同一执行实现；网页入口保持原 URL、原响应格式、原交互（执行器返回 structuredContent，网页路由按原响应字段映射回原 JSON，状态码也原样，例如分配成功 201、重放 200、删除 204）。每个改动的路由都要有对照测试锁定原响应。
- 若某路由的业务逻辑目前直接写在路由层，先提取共享函数，再由网页入口与动作 handler 共同调用——**禁止复制粘贴两份业务逻辑**。
- 读操作也要登记（risk read）；一个操作对应一个业务意图，多个 UI 入口可复用同一操作；复制链接、切换表格视图等本地交互只记录等价结果，不建操作。

### 4.2 邮件和批量任务：幂等及审批

- 创建或发放类操作带幂等键（复用 `mcp_idempotency` 模式：grant＋action＋key 唯一、同键同参返原结果、同键异参冲突）。
- 高影响操作（永久删除、批量撤销、切换主域、群发、签发管理授权）走审批：首次调用只生成预览＋审批地址，面板确认后凭审批引用执行；服务端固定目标集合、关键版本和参数摘要并绑定发起连接、操作者、动作及过期时间；审批一次性消费；目标变化、权限收回或审批过期时要求重新预览；Agent 自报 confirmed 不能替代面板确认。
- 外部副作用（发邮件等）用事务内登记、事务外投递，向供应商传递幂等标识；供应商缺少去重能力且投递结果未知时标为待核对，避免直接重发。
- 长任务返回 job_id；提供查询进度、下载逐项结果及取消剩余部分的操作；每批开始复核授权，撤销后停止尚未执行的部分，已成功的明细继续可查。

### 4.3 每次更新输出操作差异

- 每次更新注册表就更新 `development/tests/fixtures/admin-tools.json`，diff 即操作差异；报告里单列新增／变化／移除的操作清单（相对第 1 轮的 99 个操作）。

### 4.4 CI 路由/注册表对照（设计 §9 末节 5 步，全部通过，含本轮新增的两项）

1. 实际 Hono app 挂载路由表收集管理端点（方法＋完整路径模板去重），排除中间件条目；另登记受管理员权限保护但位于其他前缀的入口。**新路由缺少映射时 CI 输出具体方法、路径和模块并失败**。
2. 从业务操作注册表生成第二份数据，每项声明对应的网页入口和 Agent 工具名（mapping fixture 即此数据）；多个旧端点可映射同一动作，一个端点可按业务分支映射多个动作。
3. 以测试管理员建立覆盖所有当前操作的委托，通过真实 MCP 入口遍历 tools/list 全部分页；目录与注册表比较，再用只读委托验证写工具隐藏且直接调用也被拒绝。
4. 同时比较输入输出 Schema、枚举值、权限及副作用分类；可写字段或授权范围扩大时要求增加权限测试并输出变更摘要。**新增：业务导入边界检查（通用检测入口绕开执行器时 CI 失败）；权限扩大自动要求加测试的规则。**
5. 真实链路双入口回归：两套相同初始数据分别经网页 API 和 MCP 执行套餐分配，比较权益、有效期、任务状态及业务审计（忽略随机 ID 和来源字段）。扩展到本轮新增的高影响操作（至少批量撤销预览→审批→执行链路）。

## 5. 验收（设计 §9.3＋§9 验收场景，逐项验证并记录在报告里）

1. 206 条端点全部有映射；`existingUnregisteredActions` **清零**（全量上线时缺口清零，设计 §9.5 末句）。
2. 每个业务动作：网页与 MCP 共用同一执行实现；网页响应格式与迁移前一致（对照测试锁定）；一次执行只产生一条对应管理变更记录，来源 web/mcp 可辨。
3. 邮件和批量任务接入幂等及审批；高影响操作无面板确认不能执行；Agent 自报 confirmed 被拒。
4. CI 五步全部通过（含新增的导入边界检查与权限扩大规则）。
5. 验收场景逐项对照：新增后台业务动作只改业务模块、MCP 适配器零改动、授权后客户端刷新可见；漏注册或绕开执行器时 CI 对照失败；网页和 Agent 分别分配同一类套餐结果一致、审计能区分来源；并发重试同一幂等键只产生一条权益；授权调整后客户端继续调用缓存工具被服务端立即拒绝；审批后参数或目标变化时旧审批不能执行、重复提交不再次触发；更新密钥或导出数据时审计、聊天摘要和错误详情无明文密钥；新增高风险模块自动出现在可授权目录。
6. 全量回归：每项后台业务操作有对应验收记录；安装升级、关闭服务、撤销连接均不影响面板正常管理。

## 6. 新迁移

- 如需新表或字段，写 `migrations/0053_*.sql` 起编号的文件即可，不要自己 apply --remote（协调员备份后单文件执行）。

## 7. 验证

- npm run check 0 错误；npm run check:patterns；受影响的单测；vitest 走 npm test。
- check 与 vitest 必须在删掉 .dev.vars 的工作树跑；沙箱内 npm run check 报 TS5033 是沙箱产物、沙箱外重跑为准，如实记录哪些是在沙箱内跑的、哪些留给协调员沙箱外重跑，不要谎报。
- Playwright：走 `node development/test-e2e.mjs <spec>`（自动补 .dev.vars、起 vite 4173、跑指定 spec）；手动起 vite 时用 `--host 127.0.0.1`（默认只绑 IPv6，Playwright 的 127.0.0.1 会 ERR_CONNECTION_REFUSED）；test-e2e 写死 4173 端口且探活会接受任何已占端口的服务器，多线并行（站点设置 P1 线在跑）须各线用不同端口，复跑前确认端口空闲。新增本轮场景：批量撤销真实链路、审批面板点通（套餐永久删除、批量撤销、兑换码交付、目录来源删除/确认同步/编译批量提交）；截图进 `development/screenshots/subpanel-mcp/`（`stage3-r2-` 开头）。
- 真实 Agent 测试：用真实 MCP SDK Client（Client 加 StreamableHTTPClientTransport）在本地 Worker 加本地 D1 上走一遍新增的高影响操作预览→审批→执行链路，记录客户端与回调地址及每步结果。
- 本地 D1 状态污染会让重跑失败：清 `.wrangler/state`、重应用迁移 0001 至最新、按 development/test-e2e.mjs 第 35–48 行插 7 个就绪标志后干净重跑。
- 长命令用后台跑加日志轮询；不要前台跑超过 270 秒的命令。
- **不要用 heredoc 传含反引号/`$`/双引号的 Python 脚本**（第 1 轮实测：引号体操会静默改坏字符串导致断言失败）；传脚本改用 `instabox exec loop1 --stdin` 喂文件。

## 8. 交付

- 工作树根写 **REPORT-MCP-STAGE3-R2.md**（注意：不要写 REPORT-EXECUTOR.md——该文件名在 main 里是被跟踪文件；也不要覆盖已在 main 里的 REPORT-MCP-STAGE3.md，那是第 1 轮的报告）：改了哪些文件、§2 各模块的完成情况、4.3 的操作差异清单（新增／变化／移除，相对 99 个操作）、§5 验收逐条对照（含真实 Agent 测试的客户端、回调地址、每步结果）、验证结果（命令加退出码加通过数）、未完成项与缺口清单、生产侧待补做清单（origin 待定后的连接测试）。
- 报告末行写 DONE-STAGE3-R2。
- 不要提交、不要推送、不要部署。
