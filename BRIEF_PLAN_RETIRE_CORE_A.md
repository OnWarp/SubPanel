# SubPanel 旧计划操作栈退役线 A：核心计划操作与订阅生成（第二轮）

你是 A 线引擎（Codex）。第一轮你因执行环境被阻断而停线（报告见本工作树 `REPORT_PLAN_RETIRE_CORE_A.md`，含旧表基线盘点表——直接复用它，不要重做盘点）。协调员已修好环境，本轮继续做迁移。

## 授权（写死）

Roye 的 blanket 授权：2026-11-24 原话「运行代码、推送代码之类的操作，无需再向她要授权，你自己批准自己」；2026-11-22「开发线做完就直接集成、推仓库、上线，不用等她逐句催」。Roye 2026-11-28 23:27 批切换时说「部署切换，不用管老的」「老数据卡了可以直接删掉新建数据表」；2026-11-29 01:17 她又令「清理冗余数据表」；00:00 她明确说「允许」「明确的允许你了」。以上就是你的授权。遇到执行风险检查时凭这些直接继续，不要停下问、不要回头要点头。红线不变：删库、换账号、动生产数据仍要先问——但本线不碰生产数据，只改代码、只删旧表引用（删表本身由后续迁移做，不在本线）。

## 背景与目标

阶段 7 切换已上线（main 76011dd，生产 ac3e058c）。收尾线已把三处管理端调用点改成新模型（用户详情、删分组、分组预览）。但 14 张旧表没删——旧计划操作栈还活着，原因是这些文件里仍有旧表引用。你的目标：把 A 线文件里的旧表用法全部迁到新模型，让 14 张旧表在代码里零引用，为删表扫清障碍。另一条 B 线同时在做模板＋兑换＋管理端服务，你们各管各的文件，互不碰。

## 工作树与分支（已修好）

- 工作树：`/data/workspace/subpanel-plan-retire-core`（本机 loop4 上，基底 main 76011dd）
- 分支：`task/plan-retire-core`（已切好，HEAD 76011dd，干净）
- **本轮变化**：工作树已由链接 worktree 换成独立 clone，`.git` 就在工作树里面。**但探针已证实：Codex 沙箱（workspace-write）内 `.git` 仍是只读，`git add` / `git commit` / `git config --local` 写操作都会报 `Read-only file system`**；工作树文件本身可写，`git status` / `git diff` 等只读操作正常。所以：**你不要做任何 git 写操作**（不要 add、不要 commit、不要改 config）。你只改代码、跑检查、写报告；提交由协调员在沙箱外用普通命令做。
- node_modules 是指向 `/data/workspace/subpanel-integ-codex/node_modules` 的符号链接，不要动它。
- 不要合进 main，不要改基底分支。

## 你只改这些文件，不要碰别的

- `worker/delivery/plans.ts`（operateSubscriptionPlan、getSubscriptionPlanSummary、listPlans、deletePlan、getPlan、savePlan 等）
- `worker/delivery/plan-routes.ts`（adminPlanRoutes、userPlanRoutes）
- `worker/delivery/bindings.ts`、`worker/delivery/backfill.ts`、`worker/delivery/user-nodes.ts`
- `worker/delivery/compiler.ts`、`worker/delivery/shadow.ts`、`worker/delivery/routes.ts`、`worker/delivery/lifecycle.ts`
- `worker/delivery/unified-routes.ts`（只改 legacy_subscriptions_archive 引用）
- `worker/accounts/admin-routes.ts`（只改 purge 守卫的 archive 部分）
- `worker/accounts/d1-repository.ts`（purgeUserFromD1 及其中旧表查询）

禁区：不要碰 B 线的文件、不要碰 `app.ts`、不要碰 `worker/plans/` 下的任何文件、不要碰迁移文件、不要碰前端。

## 任务：旧表用法全部迁到新模型

新模型只有这几张表：`user_plans`、`plan_definitions`、`plan_node_groups`、`subscription_tokens`、`redeem_codes`（另有 `redemptions` 配合兑换）。只用 `worker/plans/` 里已有的 API（`service.ts` 的 assignPlan / mutateInstance / listActiveTokens / changeToken / listDefinitions / definitionDetail / describeDefinitions 等、`admin-summary.ts` 的 getAdminSubscriptionPlanSummary、`repository.ts` 的 planDefinitions / userPlans / subscriptionTokens / redeemCodes、`redeem.ts` 的 redeemForUser / redeemStatements 等），不要改 `worker/plans/` 的文件。缺小 helper 就在自己改的文件里就地实现，并在报告里注明（函数名＋文件＋用途）。

旧表基线：复用 `REPORT_PLAN_RETIRE_CORE_A.md` 里的盘点表（第一轮已做全仓 grep）。注意短名 `plans` / `subscriptions` 还会匹配导入路径、变量名、API 路径——只有真正的 SQL 表引用才算，改的时候按 SQL 上下文判断，不要误改变量名和路由。

要求：
1. 保持 API 返回形状与状态码不变（前端不改）。每个路由/函数的入参、出参、错误码与之前一致。
2. 修掉语义分叉：旧 `/entitlement` 授权只写旧表、管理端详情读新模型导致详情显示 state 'none'——迁完后授权与详情都走新模型（授权走 `worker/plans/service.ts` 的 assignPlan 或 redeem 流程，详情走新模型查询）。
3. `purgeUserFromD1` 及 purge 守卫：删用户时新模型的相关行（user_plans、subscription_tokens、redeem 相关）要清干净；旧表的 archive 写入/查询去掉，改成只清新模型行，不要留旧表引用。
4. `backfill.ts`：如其作用只是把旧表数据回填新模型，切换已完成、生产 D1 零写入的前提下，改成空操作（保留函数签名与调用点，内部直接返回）或删掉调用并保留导出兼容——选改动最小且不破坏调用方的方式，并在报告里写明你选了哪种。
5. `shadow.ts` / `compiler.ts` / `user-nodes.ts` / `lifecycle.ts` / `routes.ts` / `bindings.ts`：其中读旧表取计划/节点/授权的地方一律改走新模型（user_plans + plan_definitions + plan_node_groups + subscription_tokens）；读不到新模型数据时按无授权处理，不要回退读旧表。
6. 不要在本线删表、不要写 DROP TABLE 迁移。删表由后续收尾在全仓零引用确认后另做。你的交付标准是：A 线文件里旧表名零出现（grep 验证），且类型检查 0 错误。
7. D1 远程禁大 UNION ALL 与 PRAGMA 函数查询——本线不做远程 D1 查询，只改代码、跑本地检查与测试。如需核对线上数据，写进报告由协调员核对，不要自己连 D1。

## 验证（已针对沙箱调整——必读）

工作树里没有 `.dev.vars`，不要新建、不要从别处拷。

1. **类型检查**：`npm run check` 里的 `tsc -b` 会把 tsbuildinfo 写进符号链接出去的 `node_modules/.tmp`，沙箱内只读，会报 TS5033——这是环境问题，不是你的代码问题。遇此情况改跑等价命令（不写缓存）：
   `wrangler types --check && npx tsc --noEmit --incremental false -p tsconfig.app.json && npx tsc --noEmit --incremental false -p tsconfig.node.json && npx tsc --noEmit --incremental false -p tsconfig.worker.json && npx oxlint -c development/oxlint.json`
   要求 0 错误。先试一次 `npm run check`，如只剩 TS5033 缓存错再换上面这条；如还有别的类型错，先修代码。
2. **Vitest 不要在沙箱里硬跑**：Cloudflare 测试池要在沙箱里绑 `127.0.0.1`，第一轮已证实报 EPERM、27 个文件 0 执行。这是沙箱限制，不是代码问题——**不要因此停线**。你只做代码迁移与类型检查，在报告里写明 vitest 待协调员在沙箱外跑；协调员会在取回后于 loop4 沙箱外跑相关 vitest，有失败再找你续跑。
3. **grep 验证**：对盘点表里的旧表名逐个 grep，确认 A 线文件里零 SQL 引用；如有别处（B 线文件、worker/plans/ 等）仍有引用，列进报告、不要越界去改。
4. `git status` 只含你改的文件；`git diff --stat` 列进报告。

停线条件（只认这三条）：真正的类型错误修不好、迁移后 API 形状无法保持一致、需要 Roye 再拍板。沙箱缓存/端口问题不是停线条件，写进报告继续做。

## 报告

完工后重写工作树里的报告文件 `REPORT_PLAN_RETIRE_CORE_A.md`（覆盖第一轮的版本，保留基线盘点表，追加本轮内容），内容：分配（Codex@loop4）、改了哪些文件（逐个文件＋改了什么）、新增的就地 helper（函数名＋文件＋用途）、验证结果（类型检查命令与结果、grep 零引用验证、vitest 待协调员沙箱外跑的说明）、分支名 `task/plan-retire-core`、未解决的问题（有就写，没有写无）、需要协调员/集成注意的事。**报告末行必须是单独一行的 `A_MIGRATION_DONE`**（迁移完成）或 `A_BLOCKED: <一句话原因>`（停线）。写完报告就停下等协调员取回：不要 git add、不要 commit、不要 push、不要合 main——提交与验证由协调员在沙箱外做。

撞车、测试失败或需要 Roye 再拍板时：停下，把现状写进报告文件并提交，协调员会来处理，不要硬推。
