# 用户端四页阶段 1 数据对齐（协调员复验版）

工作分支 `task/user-four-pages-stage1`。基底 `origin/main` `4491650`（阶段 2 已合入；本线自 `46f650d` 起步，期间依次 rebase 过 `7e436de`、 `9e01503`、 `4491650`，三次均无冲突）。本报告取代 Codex 沙箱内写的初版：沙箱内 Vitest/Playwright 因回环监听与 Chromium 启动受限未能运行，协调员在沙箱外全部重跑通过。未合并、未部署、未接触生产 D1。合 main 与部署由协调员接手。

## 交付记录

| 提交 SHA | 用户角色及入口 | 测试数据 | 操作 | 预期 / 实际 | 接口结果或截图 | 回退结果 |
|---|---|---|---|---|---|---|
| `4491650`（基底） | 旧账号，公开旧链接及本人概览 | 独立旧账号拥有一份 N1 套餐，历史别名指向该实例 | 匿名拉取旧链接，登录查看投影后再拉取 | **已通过**。两次均为 N1，原链接继续可匿名交付 | Vitest 对齐用例：旧别名 `/sub/…/clash` 两次均返回 N1；Playwright：legacy 账号下载旧链接为 N1，登录后仍为 N1 | 基底对照 worktree 上 `plan-entitlements` 单文件通过（见“验证及回退”） |
| `4491650`（基底） | 多实例账号，概览、订阅列表、节点、复制 | A＝N1、N2，B＝N2、N3 | 读取列表，分别复制聚合、A、B，再令 A 到期并重用现有链接 | **已通过**。有效份数及去重节点 2/3 → 1/2；聚合 N1、N2、N3 → N2、N3，A N1、N2 → 空，B 始终 N2、N3 | Vitest 对齐用例全断言通过；Playwright：聚合/单份下载与摘要一致，A 到期后聚合变为 N2、N3，A 链接返回空，B 不变 | 同上 |
| `4491650`（基底） | 共享成员，专用共享入口 | 成员获邀 A 并接受，本人无自有实例 | 拉取成员节点及链接，第三方尝试复制，A 到期后拉取 | **已通过**。共享 N1、N2，本人聚合为空，越权 404，A 到期后成员链接 404 | Vitest 共享断言通过（`…/nodes`、`subscription-link`、越权 404、成员 copy 404）；Playwright：共享链接下载 N1、N2，第三方 subscription-link 404、copy 404，A 到期后共享链接 404 | 同上 |
| `4491650`（基底） | 未激活账号，概览及订阅列表 | 唯一实例的待激活套餐含 N3 | 读投影，尝试复制单份与聚合 | **已通过**。有效实例 0、可用节点为空，两个复制请求均为 409 | Vitest：待激活套餐行 `status pending、nodeCount 0、subscriptionUrl null、copyable false`，单份复制 409；Playwright：聚合复制 409、单份复制 409 | 同上 |
| `4491650`（基底） | 无套餐账号，概览及订阅列表 | 独立账号，无实例、无凭据 | 读概览、列表及节点 | **已通过**。有效实例 0、节点为空、套餐列表为空、读列表后仍未签发聚合凭据 | Vitest 与 Playwright 均有样例；Playwright：`packages []、aggregate.issued false` | 同上 |
| `4491650`（基底） | 开发者，本地静态检查 | 无 `.dev.vars` 的工作树 | `npm run check`、全量 vitest、新 Playwright 用例 | **已通过**。check 0 错误、78 条既有警告；vitest 696 通过 1 跳过（84 文件）；Playwright stage1 用例 1/1 | 见“验证及回退” | 回退演练见下 |

## 代码核对与阶段 2 可用口径

1. `worker/app.ts` 确实挂载 `userPhase3Routes` 到 `/api/me`。`GET /api/me/subscriptions` 返回 `plans`、`aggregate` 和 `packages`。套餐有 `instanceId`、状态、节点数及遮罩地址。该 GET 只读凭据元数据。聚合计数独立于套餐列表的分页和搜索。遮罩地址及 `copyable` 是投影字段，`copyable` 并不保证主域配置或当前节点可用。无套餐列表也可能显示可复制能力，阶段 1 样例只读取它。
2. `POST /api/me/subscriptions/copy` 的空 `instanceId` 选择本人聚合，具体 ID 选择本人自有实例。两者使用 `subscription_tokens` 的独立 `scope`，分别按 `user_id` 和 `user_plan_id` 取有效凭据，并使用同一个已验证的订阅主域生成 `/s/…`。显式 copy 可以按原行为首次签发；已有可解密凭据则复用，迁移凭据不可恢复时可能返回 `TOKEN_RESET_REQUIRED`。自有单份和聚合重置均按目标作用域撤销，可影响相同作用域的历史别名。现有 Vitest 用例覆盖独立重置，新用例在合成数据中比较复制来源、主域、输出和操作前后的凭据记录。重置相关实现未改动。
3. 现有 UI 的统一订阅摘要走 `GET /api/user/subscription`，与方案所述的遮罩列表是两个不同入口。旧摘要为当前调用者返回真实聚合地址，并在满足条件时调用 `changeToken(..., 'copy')`，可能懒签发。阶段 1 保留该兼容行为。阶段 2 的列表渲染必须走只读遮罩接口，真实地址仅由明确复制操作取得。新增概览数据只返回计数。复制与公开交付路径现有 `private, no-store` 和 `no-referrer` 头仍适用。新增用例不保存真实地址到报告、截图或 trace。应用内事件及审计按用户、实例和动作记录，外层日志与持久缓存仍需做运行时复验。
4. 共享成员从 `POST /api/me/shared-plans/:membershipId/subscription-link` 提取已有成员凭据，使用同一订阅主域及 `/sub/…`。读取和交付依赖有效成员凭据、双方启用、允许共享的快照及有效的拥有者实例。节点走同一路径下的 `GET …/nodes`；解析对象是授予者的单份实例。本人聚合只纳入本人自有实例。不要把 `membershipId` 传给自有套餐复制接口。
5. `/sub/…` 也承接历史别名，其摘要映射可指向聚合或单份，按原授权有效期交付。测试样例为已有历史路由别名，另外保留当前 UI 的 legacy 分支。过期自有实例的未撤销凭据按原语义可返回 200 和合法空订阅，失效的共享成员链接则返回 404。**实测补记：`/sub/` 只接受 16 位字母数字旧别名或 43 位令牌（`tokenPattern`），32 位 UUID 别名会直接 404；新测试已改用 16 位别名。**
6. `GET /api/me/overview` 新增顶层 `nodeCount`，与现有 `plans.active` 使用同一请求时刻。概览、套餐列表节点数、统一节点接口及公开自有交付共用 `EntitlementResolver`。聚合按节点 ID 去重，每份分别计数，重叠节点可以计入多份。服务器按账号可用性、实例所有权、套餐启用、起止时间、激活状态和资源可用性决定节点。有效套餐可以没有可用节点。共享成员另有上述授权检查。当前统一节点接口只返回名称、协议，阶段 2 才补可用的分组投影及稳定行 ID。
7. 报告中的差异均为源码核对，运行时结果以测试日志为准。阶段 1 没有生产迁移、生产数据写入、令牌改动、页面改动或部署。

## 五类样例预期节点集合（阶段 2 可直接用）

| 样例 | 有效订阅 | 去重节点 | 聚合链接 | 单份链接 | 备注 |
|---|---|---|---|---|---|
| 旧账号 | 1 | N1（1 个） | N1（原链接继续可用） | N1 | 历史别名指向该实例，匿名可交付 |
| 多实例 | A、B 共 2 | N1、N2、N3（3 个） | N1、N2、N3 | A：N1、N2；B：N2、N3 | A 到期后变为 1 份、N2、N3；A 链接返回空，B 与聚合仍可用 |
| 共享成员 | 本人 0，成员 1 | 本人聚合 0；成员可见 N1、N2 | 本人聚合为空 | 成员经 `subscription-link` 得 N1、N2 | 越权复制 404；A 到期后成员链接 404 |
| 未激活 | 0 | 空 | 复制 409 | 复制 409 | 行状态 pending、nodeCount 0、copyable false |
| 无套餐 | 0 | 空 | 未签发（issued false） | 无 | 读列表不触发签发 |

## 验证及回退（协调员沙箱外复验，基底 4491650）

| 检查 | 本分支 | 对照与结论 |
|---|---|---|
| `npm run check` | **已通过**，0 错误、78 条警告 | 与基底警告数一致，无新增 |
| Vitest 全量（`npm test`） | **已通过**，84 文件全部通过，696 通过、1 跳过 | 基底 4491650 为 695 通过、1 跳过（阶段 2 交付记录）；差值恰为本线新增 1 个对齐用例，零新增失败 |
| Playwright `user-four-pages-stage1.spec.ts` | **已通过**，1/1（本地 D1＋vite dev 4174＋真实 Chromium） | 首次沙箱外跑通前修了三处测试夹具问题（见下），非运行时回归 |
| 回退演练 | **已通过**。基底对照 worktree（`origin/main` 干净检出）上 `npm run check` 0 错误，`plan-entitlements` 单文件 13/13 通过（本分支同文件 14 个用例＝基底 13＋新增 1）；本分支改动只涉及 4 个文件，`git revert` 可单提交整体回退 | 回退后运行时与基底一致 |

## 协调员修测试夹具的三处问题（均只改测试，不改运行时）

1. Vitest 对齐用例的旧别名 `stage1LegacyAlias` 为 17 位，`/sub/` 的 `tokenPattern` 只接受 16 位字母数字或 43 位令牌，首个旧链接断言 404。改为 16 位 `stage1LegacyAlis`。同问题也出现在浏览器用例的 32 位 UUID 别名上，改为前 16 位十六进制字符。
2. Vitest 凭据快照用 `db...all()` 全量对象比较，D1 元数据 `last_row_id` 会被无关写入（访问/审计记录）推高。改为只比较 `.results` 行数据。
3. 浏览器用例在干净本地 D1 上跑时：① 未种 7 个 D1 就绪标志（`accounts/catalog/apps/delivery/shares_d1_ready`、`unified_subscription_ready`、`unified_subscription_public_ready`），目录读写走 KV 而套餐创建直读 D1 `groups` 表，建套餐报 `GROUP_NOT_FOUND` 400——用例开头现按 `development/test-e2e.mjs` 同款 SQL 自种标志；② `domain_bindings` 的 `purpose` 有唯一约束，setup 已种一条 `subscription` 绑定，直接 INSERT 第二条会 `UNIQUE constraint failed`——改为 UPDATE 重定向已有行（不存在时才 INSERT）；③ 4173 端口被设计系统 PR 2 的 dev 服务器占用，改用 4174＋临时 Playwright 配置（配置已删，不入仓）。

## 交给协调员（合 main / 部署）

- 分支 `task/user-four-pages-stage1`，提交 SHA 见协调员汇报（`git ls-remote` 核对）。4 个文件：`worker/plans/me.ts`（概览加 `nodeCount`）、`development/tests/worker/plan-entitlements.test.ts`（对齐用例＋待激活/共享断言）、`development/tests/browser/user-four-pages-stage1.spec.ts`（五类账号浏览器用例）、本报告。无 D1 迁移，无页面改动，无令牌改动。
- 阶段 2 已先行合入 main（`4491650`，生产 `5216d690`）；阶段 2 的验收样例与本线口径一致（聚合 3 个、单份各 2 个、A 到期后 1 份 2 节点），且阶段 2 在 `GET /api/me/subscriptions` 上新增 `view=account` 参数与聚合投影字段（`activeCount`、`domainConfigured`、`activationRequired`），与本线新增的概览 `nodeCount` 无冲突。本线合入后，阶段 3（已派）可直接用本报告的口径结论。
- 阶段 2/3/4 的后续工作：阶段 2 已完成订阅页与节点页；阶段 3 接首页计数、提醒、公告及快捷入口配置；阶段 4 接个人中心入口与跨布局、主题视觉回归。
