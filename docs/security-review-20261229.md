# SubPanel 安全审查 · 2026-12-29

基线 `29cbb6c`，工作分支 `task/security-review-1229`。证据来自 Worker 路由、D1 迁移、配置及本地测试。供应范围为 Mitce 账户、分配、开通和交付。目录远程源另外抽查出站控制。

## 七项结论

1. **供应账户金钥加密与掩码 · 无问题。** 创建和替换均写 AES-GCM 密文及末四位，列表和变更响应仅投影公开字段，连接测试只保存摘要和固定错误信息。轮换清除旧连接摘要，旧金钥发起的在途测试必须匹配当前密文才能回写。生产配置要求从 Worker Secrets 取得 `DATA_ENCRYPTION_KEY` 与 `SESSION_KEY`，缺失即失败。兼容环境可从 KV 读取。证据 `worker/providers/routes.ts:16-29,36-44,47-74,90-114,159-167`、`worker/platform/crypto.ts:82-105,124-150`、`wrangler.jsonc:11-14`。测试 `development/tests/worker/provider-accounts.test.ts:36-93`。
2. **管理员 API 鉴权 · 无问题。** `/api/admin/*` 统一应用登录与管理员角色校验，各 HTTP 方法走同一中间件。域名管理分支使用同一角色检查，错误码不同。会话验证 HMAC 和 24 小时有效期，再读取账号状态、当前角色、会话版本与撤销记录，撤销查询故障时拒绝会话。角色检查直接读取账号角色。独立 MCP 管理传输另外核验当前管理员、客户端、授权及权限范围。证据 `worker/app.ts:107-148`、`worker/accounts/auth.ts:9-51`、`worker/accounts/session.ts:11-12,30-72,91-106`、`worker/mcp/routes.ts:28-59`。测试覆盖路由清单、供应账户和资源池权限、会话以及既有 GET/POST 授权回归。
3. **订阅交付令牌 · 有问题（低危，见 SR-02）。** 当前套餐及聚合令牌取 32 随机字节，兼容旧的 16 字符均匀生成格式，约 95 位熵。数据库按 SHA-256 摘要查找，需回显的令牌另存加密副本。令牌无独立到期时间，套餐有效期控制交付内容，重置在同批事务撤销现行令牌及旧别名。公开路由根据凭据解析所有者和套餐，带会话的操作使用当前主体。未知、撤销和有效凭据存在不同数据库分支，未实测时序。地址、令牌摘要和全局桶限制请求。证据 `worker/platform/crypto.ts:46-50`、`worker/delivery/subscription-token.ts:1-15`、`worker/delivery/service.ts:121-127`、`worker/plans/tokens.ts:9-25,38-59`、`worker/plans/service.ts:482-518`、`worker/delivery/unified-routes.ts:54-60,210-226,251-318,330-414`。测试覆盖自有与他人套餐、重置、撤销和到期交付。
4. **分配并发与 95% 上限 · 无问题。** 模板入口接受正安全整数，计划额度用 BigInt 算乘积并检查结果为安全整数。选池为预筛，写入批次重查 slot 数量、保留额度、池状态、模板版本和用户/套餐条件，再写 slot、任务和审计。SQL 整数上限等价于向下取整的 95%。建池竞争由账户池数预条件处理，同一有效套餐由唯一索引兜底，开通返回的实际额度也在提交时复核。证据 `worker/providers/pools/routes.ts:14-30,64-69`、`worker/providers/pools/scoring.ts:38-45`、`worker/providers/pools/allocation.ts:37-47,140-187`、`worker/providers/pools/queue.ts:98-113`、`worker/plans/service.ts:21-39`、`migrations/0082_provider_pools.sql:73-82`。已有测试覆盖额度拒绝、并发同键去重、套餐唯一性和事务回滚。
5. **开通任务幂等 · 有问题（低危及待证，见 SR-03、SR-04）。** 相同幂等键受数据库 UNIQUE 约束，请求内容不一致会拒绝，slot 的在途任务也有唯一索引。Worker 单次原子认领，租约重试沿用任务 ID，旧认领无法提交。额度随 slot 预留，重试成功只更新原 slot，未发现本地重复扣额度。实际供应副作用的幂等由适配器保证，生产入口当前没有接入此开通适配器。证据 `worker/providers/pools/allocation.ts:50-67,100-118,168-185`、`worker/providers/pools/queue.ts:40-76,96-174`、`migrations/0082_provider_pools.sql:59-81`、`worker/index.ts:20-40`、`worker/providers/lifecycle.ts:191-195`。已有 mock 测试确认重试复用请求 ID。
6. **SSRF 与上游 URL · 有问题（中危，已修，见 SR-01）。** Mitce 使用固定 HTTPS host 和前缀，各参数经路径编码或作为查询值，账户接口不接受自定义 base URL。无用户可选私网或元数据目的地，重定向不跟随，客户端默认 8 秒超时。基线成功响应未限制 JSON 大小。目录远程源使用独立生产 origin allowlist、私网校验及逐跳检查。证据 `worker/providers/routes.ts:9-14,121-134,159-167`、`worker/providers/mitce/client.ts:43-46,89-92,120-179`、`worker/catalog/egress-policy.ts:7-32`、`worker/catalog/remote.ts:106-125,223-284`、`worker/catalog/gateway.ts:144-202`。
7. **审计及应用日志泄密 · 无问题（就审查路径而言）。** 管理员通用审计使用路由模板和字段白名单，供应任务持久化固定错误码，应用错误输出固定事件名。订阅活动使用主机名、内部标识及结构化元数据。审查的日志调用未发现供应金钥、交付令牌、完整订阅 URL 或密码哈希。仓库生产配置关闭 invocation logs，Cloudflare 的此类日志可含请求 URL。证据 `worker/admin/audit.ts:10-49`、`worker/providers/pools/queue.ts:165-173`、`worker/providers/lifecycle.ts:224-232`、`worker/app.ts:187-201`、`worker/activity/events.ts:76-83,118-147`、`worker/activity/subscription.ts:44-70`、`wrangler.jsonc:30-36`。参考 [Cloudflare Workers Logs](https://developers.cloudflare.com/workers/observability/logs/workers-logs/)。

## 发现与处置

| 编号 | 严重度 | 证据与处置 |
| --- | --- | --- |
| SR-01 | 中危 | Mitce 响应缺少字节预算。即使目的地可信，上游响应异常也会使 Worker 全量缓冲后再解析，影响同一 isolate 的可用性。已在 `worker/providers/mitce/client.ts:157-179` 逐块计数，超过 4 MiB 即取消读取并返回现有错误类型。阈值由本次审查选定。回归 `development/tests/worker/mitce-client.test.ts:89-98` 使用本地多字节 JSON 验证无 Content-Length 时恰好达限可读、超出 1 字节拒绝。参考 [Cloudflare Workers 内存限制](https://developers.cloudflare.com/workers/platform/limits/)。 |
| SR-02 | 低危 | 公开套餐、聚合及旧别名凭据在请求入口读取，输出前只有成员凭据复查。已通过入口鉴权的请求可能跨过轮换完成时间。新请求会按撤销状态拒绝。保留现有请求语义。证据 `worker/delivery/unified-routes.ts:293-305,330-337,375-404`。 |
| SR-03 | 低危 | 管理员手动请求的 Idempotency-Key 可省略。无套餐实例的手工分配和手工建池在不带键时按独立操作处理，重复提交可排入多个独立任务。保留现有接口语义。证据 `worker/providers/pools/routes.ts:47-52,242-263`、`worker/providers/pools/allocation.ts:50-56,100-118`。 |
| SR-04 | 待证 | 真实上游在已完成写入但本地尚未记账时能否按照同一请求 ID 返回同一结果，不能由 mock 证明。未改代码。证据 `worker/providers/pools/queue.ts:46-57,96-130`、`worker/providers/mitce/client.ts:76-79,127-130`。 |
| SR-05 | 待证 | 目录和工作区接口向管理员直接返回上游 JSON。账户响应和连接测试走自己的字段投影。上游是否会在成功响应中回显供应金钥或其他非预期字段缺少真实合约证据。未改代码。证据 `worker/providers/routes.ts:90-114,116-149`、`worker/providers/mitce/client.ts:157-195`。 |

## 未覆盖

- ① 实际部署的 Secrets 内容及部署级数据加密密钥轮换未验证。
- ② 管理员鉴权以统一中间件、路由清单、会话及针对性用例为证据。未逐个方法运行动态绕过探测。
- ③ 未实测网络时序或针对并发撤销的攻击复现。已检查绑定、摘要及撤销路径。
- ④ 现有本地测试覆盖代表性竞争与额度拒绝。未做跨 isolate/真实 D1 压测或全量数值边界组合。
- ⑤ ⑥ 上游调用使用 mock。真实供应方重复写入语义、成功响应字段、DNS/TLS 行为、最大合法响应和在线时延未验证。
- ⑦ 未核对已部署的 Cloudflare 日志配置、Logpush、代理或历史日志。仓库配置及应用写入路径已核对。
