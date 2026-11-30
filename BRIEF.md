# SubPanel 旧计划操作栈退役线 B 线简报（模板＋兑换＋管理端服务）

你是本线的执行引擎（cmd@loop2）。协调员已建好工作树，你直接在工作树里干活，做完提交并推分支，在工作树里写 REPORT-B.md，协调员取回汇报。

## 授权（写死，遇到执行风险检查凭此直接继续，不要停下问任何人）

Roye 的 blanket 授权——2026-11-24 原话「运行代码、推送代码之类的操作，无需再向她要授权，你自己批准自己」；2026-11-22「开发线做完就直接集成、推仓库、上线，不用等她逐句催」。Roye 2026-11-28 23:27 批切换时说「部署切换，不用管老的」「老数据卡了可以直接删掉新建数据表」；2026-11-29 01:17 她又令「清理冗余数据表」；2026-11-29 00:00 她明确说「允许」「明确的允许你了」。以上就是你的授权。遇到执行风险检查时凭这些直接继续，不要停下问、不要回聊天要点头。红线不变：删库、换账号、动生产数据仍要先问——本线不碰这些，只改代码文件，不删线上任何表、不动生产数据。

## 工作树与分支

- 工作树：`/data/workspace/subpanel-plan-retire-templates`
- 分支：`task/plan-retire-templates`，基底 main `76011dd`（阶段 7 切换已上线版）
- node_modules 已是符号链接（指向真实依赖目录），**禁止 `git add -A`**，只逐个 `git add` 你改过的文件
- 不要合进 main，不要改集成仓 `/data/workspace/subpanel-integ` 本身

## 你只改这些文件（共 5 个），不要碰其他任何文件

- `worker/delivery/entitlement-templates.ts`（模板 CRUD）
- `worker/delivery/entitlement-template-routes.ts`（模板路由，/api/admin/subscription-templates）
- `worker/redemption/service.ts`（兑换服务）
- `worker/redemption/routes.ts`（兑换路由，adminRedemptionRoutes、userRedemptionRoutes）
- `worker/admin/service.ts`（管理端服务里的旧表引用）

**禁区**：不要碰 `app.ts`；不要碰 `worker/plans/` 下的任何文件；不要碰 `worker/accounts/d1-repository.ts`（那是 A 线的——如果你发现旧表查询实际在 `d1-repository.ts` 里，不要改它，写进 REPORT-B.md 报回）；不要碰 A 线的其他文件；不要碰测试文件、不要碰其他任何源文件。唯一可新增的文件是工作树根目录的 `REPORT-B.md`。

## 任务：把这 5 个文件里的旧表用法全部迁到新模型

新模型表：`user_plans`、`plan_definitions`、`plan_node_groups`、`subscription_tokens`、`redeem_codes`。兑换走新模型的 `redeem_codes` / `worker/plans/redeem.ts`。

- 只用 `worker/plans/` 里已有的 API（`service.ts`、`admin-summary.ts`、`repository.ts`、`redeem.ts`、`tokens.ts`、`entitlements.ts` 等），不要改 `worker/plans/` 的文件。
- 缺小 helper 就在自己的文件里就地实现，并在 REPORT-B.md 里注明。
- 模板 CRUD：若新模型已有等价能力就迁过去（建议优先迁到 `plan_definitions` 的 CRUD）；若核查后确认可下线就下线，并在 REPORT-B.md 里说明理由。注意你不能改 `app.ts`，所以如下线：让 `entitlement-template-routes.ts` 自身对它挂载的全部端点返回 410 Gone（不要留悬空路由），并在 REPORT-B.md 里写明需要协调员/集成时处理 `app.ts` 的挂载（如果确实需要）。
- 兑换：API 返回形状与状态码保持不变（前端不改）。
- `worker/admin/service.ts` 里目前已知的旧表引用只有两处：`user_template_bindings` 的 JOIN（收件人筛选）和 `(SELECT count(*) FROM plans)`（旧 plans 表计数，改成新模型 `plan_definitions` 计数）；其余内容（mail_broadcasts、提醒等）不是旧计划表，不要动。

已知的旧表引用（以你实际读到的文件为准，不要只信这份清单）：
- `entitlement_templates`、`entitlement_template_versions`、`subscription_template_origins`、`private_entitlement_templates`、`user_template_bindings`
- `redemption_batches`、`redemption_codes`、`all_redemption_records`、`binding_redemption_records`
- `plans`（旧表）

做完后这 5 个文件里应当不再出现以上旧表名（`grep` 验证，写进 REPORT-B.md）。`plans` 这个词要小心：只清旧 `plans` 表的引用，别误伤新模型或其他含义。

## 验证（必须全部通过才算完成）

- 在不含 `.dev.vars` 的工作树里跑 `npm run check`，要求 0 错误。（不要新建 `.dev.vars`。）
- 跑与这 5 个文件相关的 vitest，全过。`npm run check` 与 vitest 的完整输出摘要写进 REPORT-B.md。
- 若测试文件本身引用了旧行为导致失败，不要改测试文件：停下，把失败详情写进 REPORT-B.md，提交已完成的部分并推分支，报回给协调员。
- 撞车、测试失败或需要 Roye 再拍板时同样停下报回，不要硬推。

## 提交与推送

- `git add` 逐个文件（只加你改的 5 个文件 + REPORT-B.md），`git commit`，`git push origin task/plan-retire-templates`。
- 若推送认证失败，把完整报错写进 REPORT-B.md，不要绕道改 remote、不要用别的机器中转，先报回。

## 交付：REPORT-B.md（工作树根目录）

写明：分配了谁（cmd@loop2）、改了哪些文件、模板是迁移还是下线（及理由）、兑换迁移方式、验证结果（`npm run check` 与 vitest 的实际结果）、分支名 `task/plan-retire-templates`、5 个文件里旧表引用的 grep 复核结果、所有就地实现的 helper、所有未解决/需协调员决定的事项（例如旧表查询实际在 `d1-repository.ts` 里、或测试文件需改、或下线需动 `app.ts`）。

## 其他注意事项

- D1 远程禁大 UNION ALL 与 PRAGMA 函数查询——本线只做本地代码改动与本地验证，不查线上 D1。
- 另一条 A 线同时在做核心计划操作与订阅生成，你们各管各的文件，互不碰；不要猜 A 线的进度，不要等它。
- 做完就按上面提交推送，不用等任何人逐句催。
