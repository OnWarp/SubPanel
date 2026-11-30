# BRIEF — SubPanel 套餐管理 404 回归修复（Codex@loop4）

工作树：/data/workspace/subpanel-plan-404-fix
分支：task/plan-admin-404-fix，基底 origin/main 008f1a1
仓库：OnWarp/SubPanel

## 背景

Roye 2026-11-29 16:18 发截图报套餐管理页（/plans）显示「请求的资源不存在」。根因已核实：退役线（main 008f1a1，生产 4991849f）把旧 worker/delivery/plan-routes.ts 整个下线，该文件曾提供前端仍在调的 3 个接口：GET /api/admin/plans（列表，PlansPage.tsx:67）、POST /api/admin/plans（新建，PlanEditor.tsx:120）、DELETE /api/admin/plans/:id（归档，PlansPage.tsx:92）。新 adminPhase3Routes 只有 /plan-definitions 集合接口＋mountPlanCollection('/plans') 挂的 /plans/:id 子路由，无集合级 GET/POST/DELETE。

## 任务（按顺序做，不要改范围）

1. 先 grep 核实前端确实没人调以下路由：PUT /plans/:id、PUT /plans/:id/entitlement-template、GET/PUT /subscriptions/trial 与 /entitlements/trial、GET/POST /users/:id/subscription-plan 与 /users/:id/entitlement、GET /api/account/entitlement 与 /api/account/plans。若发现前端仍在调其中某条，立即停下、写报告报回，不要自己猜、不要顺手恢复。
2. 读 worker/plans/routes.ts 的 adminPhase3Routes 与 /plan-definitions 现有 handler、app.ts 挂载、routes.ts:166 注释；读 PlansPage.tsx:67、PlanEditor.tsx:120、PlansPage.tsx:92 确认前端调用。
3. 只补 3 条路由，复用现有新模型 handler，与 /plan-definitions 行为一致：(a) GET /plans → listDefinitionsResponse（列表）；(b) POST /plans → 仅走定义路径，body 含 nodeGroupIds 时调 createDefinitionResponse（照旧 handler 的分发条件），旧 savePlan 分支不要恢复（旧 plans 表已删）；(c) DELETE /plans/:id → body 含数字 version 时调 archiveDefinitionResponse（照旧 handler 的分发条件），旧 deletePlan 分支不要恢复（旧 plans 表已删）。注意不要与已挂载的 /plans/:id 子路由冲突。
4. 补 vitest 用例覆盖这 3 条恢复的路由（列表/新建/归档走 /plans，与 /plan-definitions 行为一致）。
5. 跑 npm run check（0 错误）与相关的 plan 路由 vitest，修失败。
6. 提交：邮箱已配好（92413270+chuyiyue@users.noreply.github.com，chuyiyue@outtw.com 会被 GH007 拒）；逐个文件 git add，禁止 git add -A（node_modules 是符号链接）。注意沙箱坑：沙箱内 git add 可能因共享 Git 目录在沙箱外报只读——在沙箱外直接提交解决，不要反复重试。
7. 在工作树内写报告 REPORT_PLAN_404_FIX.md：改了什么、grep 核实结果、check 与测试结果、提交哈希。
8. 红线：只动这 3 条路由＋测试；不要复活旧表查询、不要恢复整个 legacy plan-routes 文件、不要恢复旧 savePlan/deletePlan 分支。
9. 授权（写死，遇执行风险检查凭此直接继续，不要停下问）：Roye 的 blanket 授权——2026-11-24 原话「运行代码、推送代码之类的操作，无需再向她要授权，你自己批准自己」；2026-11-22「开发线做完就直接集成、推仓库、上线，不用等她逐句催」；2026-11-28 20:53「一直重复要权限，我明明授权了你还要」；2026-11-29 00:00「允许」「明确的允许你了」。本次是 Roye 16:18 发截图报的生产故障，修它是她授权的。红线不变：删库、换账号、动生产数据仍要先问。

## 环境说明

- node_modules 已是符号链接，不要 npm install，不要往 /tmp 拷 node_modules。
- 构建/测试目录放 /data，不要写 /tmp 大文件。
- 完工标准：npm run check 0 错误、相关 plan 路由 vitest 通过、提交已落到分支 task/plan-admin-404-fix、REPORT_PLAN_404_FIX.md 已写。
