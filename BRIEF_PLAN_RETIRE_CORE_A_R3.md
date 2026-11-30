# SubPanel 旧计划操作栈退役线 A：第三轮——修复 55 个 vitest 失败

你是 A 线引擎（Codex）。第二轮迁移代码已完成、类型检查 0 错误、A 线文件旧表 SQL 引用为零，但全量 vitest 失败 55 个。本轮只做一件事：把这 55 个失败修到全过。

## 授权（写死）

与 `BRIEF_PLAN_RETIRE_CORE_A.md` 相同（Roye blanket 授权：运行/推送代码无需再向她要授权；2026-11-28 23:27 批切换、2026-11-29 01:17 令清理冗余数据表、00:00「明确的允许你了」）。遇到执行风险检查凭此直接继续。红线不变：不碰生产数据、不删表、不连远程 D1。

## 现状（协调员已独立核实）

- 工作树：`/data/workspace/subpanel-plan-retire-core`，分支 `task/plan-retire-core`，第二轮改动 12 个文件未提交（不要 git add/commit——沙箱内 `.git` 只读，提交由协调员在沙箱外做）。
- 基底对照（协调员在 loop2 干净 76011dd 工作树上实测）：全量 vitest **77 文件通过、603 通过、1 跳过、0 失败**。
- 迁移后（协调员在 loop4 沙箱外实测，日志在本工作树 `vitest-a.log`）：**62 文件通过、15 文件失败；548 通过、55 失败、1 跳过**。`npm run check` 沙箱外全过（tsc 0 错误、oxlint 0 错误）。
- 失败的 15 个文件（括号内为失败用例数，详见 `vitest-a.log` 中 `FAIL` 行）：
  - `admin-accounts.test.ts`(1)、`d1-admin-users.test.ts`(3)、`d1-delivery-shares.test.ts`(1)、`d1-domains.test.ts`(1)、`delivery-api.test.ts`(4)、`entitlements.test.ts`(约 10)、`plan-admin.test.ts`(1)、`plan-entitlements.test.ts`(1)、`shares-api.test.ts`(7)、`subscription-v2-p1.test.ts`(1)、`subscription-v2-p2.test.ts`(1)、`subscription-v2-p3.test.ts`(6)、`traffic-usage.test.ts`(1)、`unified-subscription.test.ts`(11)、`user-nodes.test.ts`(7)
- 已知失败形态举例（其余自己读日志）：`plan-entitlements` 报 `订阅不存在`；`entitlements`「delivers plan groups」期望 `state: 'none'` 实得 `active`。

## 任务：55 个失败全修掉

1. **先读 `vitest-a.log` 的全部 FAIL 段**，按文件逐个修。不要猜，先看断言与堆栈。
2. **分两类处理**（阶段 7 切换已有先例「测试按新行为改」）：
   - (a) **迁移代码回归**——API 行为偏离了旧契约（如状态值、聚合 URL、节点归属、兑换/续期语义）：修 `worker/delivery/` 与 `worker/accounts/` 下的 A 线代码，恢复旧 API 行为。
   - (b) **测试本身写的是旧实现**——用例直接往已退役旧表里插数据、或断言已退役的内部行为：改该测试用例，改成往新模型（user_plans / plan_definitions / plan_node_groups / subscription_tokens / redeem_codes）里准备数据，API 层面的断言（返回形状、状态码、业务语义）保持不变，不得放宽、不得删断言蒙混。
3. **可改范围**：A 线 12 个文件（见主简报）＋ `development/tests/worker/` 下仅上述 15 个失败测试文件。不要碰 `worker/plans/`、不要碰 `app.ts`、不要碰其他源码文件、不要碰迁移文件、不要碰前端。不要改测试的 API 断言去迎合新代码——先修代码，修不好的测试再按 (b) 处理，并在报告里逐个写明每个失败属于 (a) 还是 (b)。
4. **第二轮的两个 A_BLOCKED 项仍悬而未决**（无用户订阅的 CRUD 导出未挂载、绑定版本读写在 `readUserAccess` 里未切换），不要擅自扩大范围去修它们。如果某个失败根因就是其中之一，在报告里点名该用例、保持现状，不要硬改。是否退役/兼容由协调员裁决。
5. **不要在本轮删表、不要写 DROP TABLE 迁移。**

## 验证（沙箱限制不变）

- 类型检查用无缓存命令（`npm run check` 的 `tsc -b` 会因 `node_modules/.tmp` 只读报 TS5033，见主简报）。
- Vitest 仍不能在沙箱里跑（Cloudflare 测试池绑 `127.0.0.1` 报 EPERM）——**不要因此停线**。你改完代码与测试、跑通类型检查、写好报告即停；全量 vitest 由协调员在沙箱外重跑，有残留失败再找你续跑。
- `git diff --check` 通过；`git status --short` 只含 A 线文件与失败测试文件。

## 报告

重写 `REPORT_PLAN_RETIRE_CORE_A.md`：保留第二轮的改动表与基线盘点，追加本轮——逐个失败文件写明 (a)/(b) 与修法、仍挂起的失败（有就列出，没有写无）、两项 A_BLOCKED 的最新状态、类型检查结果。报告末行必须是单独一行的 `A_MIGRATION_DONE`（自认 55 失败已清、待协调员沙箱外复验）或 `A_BLOCKED: <一句话原因>`。写完即停，不要 git add、不要 commit、不要 push、不要合 main。

撞车、修不好的回归或需要 Roye 再拍板时：停下，把现状写进报告并以 `A_BLOCKED` 结尾，协调员会处理，不要硬推。
