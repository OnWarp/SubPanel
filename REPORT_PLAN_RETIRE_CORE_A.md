# 旧计划操作栈退役线 A

分配为 Codex@loop4。分支为 `task/plan-retire-core`，基底为 `76011dd`。改动保留在工作树，由协调员接手。没有暂存、提交、推送、合并、连接远程 D1 或执行删表。

## 旧表基线盘点

在 Git 跟踪文件中按完整表名扫描。以下是第一轮的迁移前结果。短名称 `plans` 和 `subscriptions` 也会匹配导入路径、变量及 API 路径，表格是文本盘点。

| 表名 | A 线文件 | 其余 worker 文件 | worker 以外的命中文件数 |
| --- | --- | --- | --- |
| `plans` | `worker/accounts/admin-routes.ts`, `worker/accounts/d1-repository.ts`, `worker/delivery/bindings.ts`, `worker/delivery/compiler.ts`, `worker/delivery/lifecycle.ts`, `worker/delivery/plan-routes.ts`, `worker/delivery/plans.ts`, `worker/delivery/routes.ts`, `worker/delivery/shadow.ts`, `worker/delivery/unified-routes.ts` | `worker/accounts/registration.ts`, `worker/admin/audit.ts`, `worker/admin/service.ts`, `worker/app.ts`, `worker/catalog/d1-repository.ts`, `worker/catalog/routes.ts`, `worker/delivery/d1-repository.ts`, `worker/delivery/service.ts`, `worker/delivery/traffic-usage.ts`, `worker/plans/admin-summary.ts`, `worker/plans/me.ts`, `worker/plans/routes.ts` | 125 |
| `subscriptions` | `worker/accounts/admin-routes.ts`, `worker/accounts/d1-repository.ts`, `worker/delivery/backfill.ts`, `worker/delivery/plan-routes.ts`, `worker/delivery/plans.ts`, `worker/delivery/routes.ts`, `worker/delivery/shadow.ts`, `worker/delivery/user-nodes.ts` | `worker/admin/audit.ts`, `worker/app.ts`, `worker/catalog/routes.ts`, `worker/delivery/compile-jobs.ts`, `worker/delivery/d1-repository.ts`, `worker/delivery/expiry.ts`, `worker/delivery/schema.ts`, `worker/delivery/service.ts`, `worker/domains/platforms.ts`, `worker/migration/delivery.ts`, `worker/migration/run.ts`, `worker/plans/routes.ts`, `worker/templates/repository.ts`, `worker/templates/routes.ts`, `worker/tickets/service.ts` | 175 |
| `entitlement_templates` | `worker/accounts/d1-repository.ts`, `worker/delivery/backfill.ts`, `worker/delivery/bindings.ts`, `worker/delivery/plan-routes.ts`, `worker/delivery/plans.ts`, `worker/delivery/user-nodes.ts` | `worker/admin/service.ts`, `worker/catalog/d1-repository.ts`, `worker/delivery/d1-repository.ts`, `worker/delivery/entitlement-templates.ts`, `worker/delivery/subscription-batch.ts`, `worker/redemption/service.ts` | 22 |
| `entitlement_template_versions` | `worker/delivery/backfill.ts`, `worker/delivery/bindings.ts`, `worker/delivery/plan-routes.ts` | `worker/delivery/d1-repository.ts`, `worker/delivery/entitlement-templates.ts`, `worker/redemption/routes.ts`, `worker/redemption/service.ts` | 21 |
| `entitlement_plan_policies` | `worker/accounts/d1-repository.ts`, `worker/delivery/bindings.ts`, `worker/delivery/plan-routes.ts`, `worker/delivery/plans.ts` | `worker/admin/service.ts` | 8 |
| `plan_groups` | `worker/delivery/plans.ts` | `worker/catalog/d1-repository.ts`, `worker/delivery/service.ts` | 20 |
| `user_template_bindings` | `worker/accounts/d1-repository.ts`, `worker/delivery/backfill.ts`, `worker/delivery/bindings.ts`, `worker/delivery/plan-routes.ts`, `worker/delivery/plans.ts`, `worker/delivery/user-nodes.ts` | `worker/admin/service.ts`, `worker/delivery/entitlement-templates.ts`, `worker/redemption/service.ts` | 18 |
| `unified_subscription_mappings` | `worker/delivery/backfill.ts` | `worker/delivery/legacy-compatibility.ts` | 7 |
| `legacy_subscriptions_archive` | `worker/accounts/admin-routes.ts`, `worker/delivery/unified-routes.ts` | 无 | 15 |
| `redemption_codes` | `worker/delivery/backfill.ts` | `worker/delivery/d1-repository.ts`, `worker/delivery/entitlement-templates.ts`, `worker/redemption/routes.ts`, `worker/redemption/service.ts` | 21 |
| `redemption_batches` | `worker/delivery/backfill.ts` | `worker/delivery/d1-repository.ts`, `worker/delivery/entitlement-templates.ts`, `worker/redemption/routes.ts`, `worker/redemption/service.ts` | 21 |
| `user_subscription_access` | `worker/accounts/d1-repository.ts`, `worker/delivery/backfill.ts`, `worker/delivery/bindings.ts` | `worker/admin/service.ts`, `worker/delivery/subscription-batch.ts`, `worker/delivery/user-access.ts`, `worker/plans/service.ts` | 14 |
| `subscription_template_bindings` | `worker/delivery/backfill.ts`, `worker/delivery/shadow.ts` | `worker/delivery/repository.ts`, `worker/templates/repository.ts`, `worker/templates/routes.ts` | 13 |
| `subscription_template_origins` | `worker/delivery/backfill.ts` | `worker/delivery/d1-repository.ts`, `worker/delivery/entitlement-templates.ts` | 11 |
| `conversion_bindings` | `worker/delivery/backfill.ts`, `worker/delivery/shadow.ts` | `worker/templates/repository.ts` | 7 |
| `binding_redemption_records` | `worker/delivery/shadow.ts` | `worker/redemption/service.ts` | 12 |
| `redemption_records` | `worker/delivery/backfill.ts` | `worker/delivery/d1-repository.ts`, `worker/delivery/entitlement-templates.ts`, `worker/redemption/service.ts` | 19 |
| `private_entitlement_templates` | `worker/accounts/admin-routes.ts`, `worker/delivery/backfill.ts`, `worker/delivery/bindings.ts`, `worker/delivery/plan-routes.ts` | `worker/delivery/entitlement-templates.ts` | 10 |

## 本轮改动

| 文件 | 改动 |
| --- | --- |
| `worker/delivery/plans.ts` | 计划读写与分组改用定义和分组关系，沿用旧计划 DTO。试用在注册事务中创建实例及套餐令牌。授权结果读取新模型管理端摘要。 |
| `worker/delivery/plan-routes.ts` | 套餐操作路由调用新模型适配器。历史模板关联路由将关系存入定义的备注元数据。 |
| `worker/delivery/bindings.ts` | 将套餐实例投影为历史绑定 DTO。变更在一个 D1 批次内校验版本、写实例和令牌，并记录请求编号供重放。新授权复用了 `assignPlan` 和兑换共用的 `prepareInstanceGrant`，因为旧接口的替换及请求记录必须随授权一起提交。 |
| `worker/delivery/backfill.ts` | 保留签名、路由调用和响应字段。历史回填执行为空操作，清单和预检反映回填已结束，对账读取新模型。 |
| `worker/delivery/user-nodes.ts` | 按有效实例读取分组和直连节点，保留分页、筛选和节点归属字段。 |
| `worker/delivery/compiler.ts` | 从新令牌或兼容别名解析用户和套餐实例，再从新模型解析节点。缺少授权凭据返回无授权。 |
| `worker/delivery/lifecycle.ts` | 分类时复用目录快照，并由编译器查询新授权。 |
| `worker/delivery/routes.ts` | 输出预览读取新定义及用户授权。历史 CRUD 的限制见下文。 |
| `worker/delivery/shadow.ts` | 读取新模型节点及兑换计数，保留对账响应字段。历史节点和格式比较已经退役。 |
| `worker/delivery/unified-routes.ts` | 仅移除订阅抓取统计中的归档查询。响应继续包含用户聚合统计。 |
| `worker/accounts/admin-routes.ts` | 移除归档及可清理的套餐历史阻挡条件，保留分享历史守卫。 |
| `worker/accounts/d1-repository.ts` | 用户列表的订阅数和到期筛选改读新模型。清除用户时依次处理兼容别名、兑换记录、令牌、实例、私有定义及其兑换码。共享兑换码及累计使用次数保留。 |

## 就地 helper

| 文件 | 函数 | 用途 |
| --- | --- | --- |
| `worker/delivery/plans.ts` | `planMetadata` | 解析切换迁移及旧 DTO 所需的元数据。 |
| `worker/delivery/plans.ts` | `findDefinition` | 通过新定义 ID 或迁移来源 ID 定位定义。 |
| `worker/delivery/bindings.ts` | `definitionBinding`、`bindingSnapshot`、`bindingInstances` | 构造兼容的绑定配置及状态，读取用户拥有的实例。 |
| `worker/delivery/bindings.ts` | `readBindingRevision`、`mutatePlanBinding`、`commitBinding` | 从请求记录读版本，适配旧操作，原子写入实例、令牌和幂等记录。 |
| `worker/delivery/user-nodes.ts` | `addNode` | 在节点列表上累加套餐与分组来源。 |

## 验证

- `npm run check` 的 Wrangler 类型文件检查通过，随后 `tsc -b` 报 3 条 TS5033。共享 `node_modules/.tmp` 的构建缓存只读。
- 下列无缓存检查通过，退出码 0。Wrangler 类型文件为最新，三个 TypeScript 项目均为 0 错误，oxlint 为 0 错误并报告警告。
- 按基线逐一检查 18 个表名。使用 `rg -U` 跨行匹配 SQL 的 `FROM / JOIN / INTO / UPDATE / REFERENCES / TABLE` 上下文，再核对短名。A 线文件内直接 SQL 引用为零。下表列出范围外 worker 中的直接命中。迁移、测试夹具等范围外基线文件见上表。
- 按简报未运行 Vitest，由协调员在沙箱外跑。没有创建 `.dev.vars`。
- `git diff --check` 通过。`git status --short` 仅有下表 12 个源码修改及启动时已存在的未跟踪简报和报告。

```sh
WRANGLER_LOG_PATH=/tmp/subpanel-retire-a-wrangler.log ./node_modules/.bin/wrangler types --check &&
npx tsc --noEmit --incremental false -p tsconfig.app.json &&
npx tsc --noEmit --incremental false -p tsconfig.node.json &&
npx tsc --noEmit --incremental false -p tsconfig.worker.json &&
npx oxlint -c development/oxlint.json
```

| 表名 | A 线直接 SQL | 其余 worker 的直接 SQL |
| --- | --- | --- |
| `plans` | 0 | worker/admin/service.ts, worker/catalog/d1-repository.ts, worker/delivery/d1-repository.ts, worker/delivery/service.ts |
| `subscriptions` | 0 | worker/delivery/d1-repository.ts, worker/delivery/service.ts, worker/templates/repository.ts |
| `entitlement_templates` | 0 | worker/admin/service.ts, worker/catalog/d1-repository.ts, worker/delivery/d1-repository.ts, worker/delivery/entitlement-templates.ts, worker/delivery/subscription-batch.ts, worker/redemption/service.ts |
| `entitlement_template_versions` | 0 | worker/delivery/d1-repository.ts, worker/delivery/entitlement-templates.ts, worker/redemption/routes.ts, worker/redemption/service.ts |
| `entitlement_plan_policies` | 0 | worker/admin/service.ts |
| `plan_groups` | 0 | worker/catalog/d1-repository.ts, worker/delivery/service.ts |
| `user_template_bindings` | 0 | worker/admin/service.ts, worker/delivery/entitlement-templates.ts, worker/redemption/service.ts |
| `unified_subscription_mappings` | 0 | worker/delivery/legacy-compatibility.ts |
| `legacy_subscriptions_archive` | 0 | 无 |
| `redemption_codes` | 0 | worker/delivery/d1-repository.ts, worker/delivery/entitlement-templates.ts, worker/redemption/routes.ts, worker/redemption/service.ts |
| `redemption_batches` | 0 | worker/delivery/d1-repository.ts, worker/delivery/entitlement-templates.ts, worker/redemption/routes.ts, worker/redemption/service.ts |
| `user_subscription_access` | 0 | worker/admin/service.ts, worker/delivery/subscription-batch.ts, worker/delivery/user-access.ts, worker/plans/service.ts |
| `subscription_template_bindings` | 0 | worker/delivery/repository.ts, worker/templates/repository.ts, worker/templates/routes.ts |
| `subscription_template_origins` | 0 | worker/delivery/d1-repository.ts, worker/delivery/entitlement-templates.ts |
| `conversion_bindings` | 0 | worker/templates/repository.ts |
| `binding_redemption_records` | 0 | worker/redemption/service.ts |
| `redemption_records` | 0 | worker/delivery/d1-repository.ts, worker/delivery/entitlement-templates.ts |
| `private_entitlement_templates` | 0 | worker/delivery/entitlement-templates.ts |

`git diff --stat`

```text
 worker/accounts/admin-routes.ts   |   8 +-
 worker/accounts/d1-repository.ts  |  24 ++--
 worker/delivery/backfill.ts       | 186 ++--------------------------
 worker/delivery/bindings.ts       | 232 ++++++++++++++++++++++++-----------
 worker/delivery/compiler.ts       |  52 +++++---
 worker/delivery/lifecycle.ts      |   2 +-
 worker/delivery/plan-routes.ts    |  42 +++----
 worker/delivery/plans.ts          | 246 +++++++++++++++++++-------------------
 worker/delivery/routes.ts         |  12 +-
 worker/delivery/shadow.ts         | 140 ++--------------------
 worker/delivery/unified-routes.ts |   4 +-
 worker/delivery/user-nodes.ts     |  75 ++++++------
 12 files changed, 427 insertions(+), 596 deletions(-)
```

## 未解决问题与协调员交接

- `worker/delivery/routes.ts` 导出的历史 CRUD 路由当前没有在 `worker/app.ts` 挂载，仍通过范围外的 `worker/delivery/service.ts` 读写旧订阅表。旧创建接口接受无用户订阅，旧更新接口支持把已有订阅改为无用户。新模型的实例及令牌都需要用户外键，无法在当前模型和允许的改动范围内保留这种成功行为。协调员需确认退役这些导出或批准兼容方案。
- `unified-routes.ts` 的模板绑定列表仍从范围外的 `readUserAccess` 返回旧访问版本，而变更现用请求记录版本。遇到令牌重置或者历史版本差异时，预览或写入可能返回 409。简报只允许修改这个文件的归档引用，版本读写需要在集成时一起切换。历史模板关联在基底迁移中也没有导入，新增关联元数据目前不参与授权范围，须确认关系端点的退役或兼容语义。
- 抓取统计由用户聚合键继续提供，独立归档 ID 对应的历史计数不再计入。若仍有旧订阅、授权或检查点外键引用待删除用户，D1 批次会整体回滚，需按表退役顺序验证永久删除。协调员可在沙箱外用生产形状的本地夹具验证，线上数据核对由协调员负责。
- 此工作树可供续改。当前还不能作为零依赖或 API 兼容性已完成的删表依据。

A_BLOCKED: 新模型无法表示历史 CRUD 接受的无用户订阅，且绑定版本接口的兼容修复超出授权文件范围。

## 协调员补记（2026-11-29，第二轮后、第三轮中断时）

- 协调员沙箱外独立复验（loop4 工作树，`npm run check` 全过：wrangler types 最新、tsc 0 错误、oxlint 0 错误/78 警告；A 线 18 张旧表 SQL 引用自查为零；`adminDeliveryRoutes`/`userDeliveryRoutes` 在 `worker/app.ts` 及其他文件均无挂载引用，确认未挂载）。
- 全量 vitest 对照：基底 76011dd（loop2 干净工作树实测）77 文件通过、603 通过、1 跳过、0 失败；迁移后（loop4 实测，日志 `vitest-a.log`）62 文件通过、15 文件失败、548 通过、55 失败、1 跳过。失败文件：admin-accounts、d1-admin-users、d1-delivery-shares、d1-domains、delivery-api、entitlements、plan-admin、plan-entitlements、shares-api、subscription-v2-p1/p2/p3、traffic-usage、unified-subscription、user-nodes。失败形态示例：plan-entitlements 报“订阅不存在”；entitlements 期望 state none 实得 active。
- 第三轮（修复 55 失败）只改了 3 个测试文件（admin-accounts、entitlements、plan-entitlements，共约 49 行）即中断：Codex 撞用量上限，PONG 同样报 `You have hit your usage limit ... try again at 10:07 PM`，第三轮 70,963 tokens 后终止。本分支提交为 WIP 状态，55 失败未清，两项 A_BLOCKED 设计问题未决。恢复路径：额度恢复后在 loop4 用 `codex exec resume` 续跑第三轮，或由协调员改派其他引擎。
- 本提交不含简报与日志文件（BRIEF_*、check-a.log、vitest-a.log、plan-retire-core-a-codex*.log 留在 loop4 工作树未跟踪）。

A_BLOCKED: Codex 用量上限，第三轮只改了 3 个测试文件后中断，待额度恢复后续跑；另 55 个 vitest 失败未清、两项设计问题未决。
