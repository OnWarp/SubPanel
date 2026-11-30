# SubPanel 旧计划操作栈退役 — 第十轮跟进简报 R10c（修 R10b 引入的 137 失败：installP5Schema 触发器冲突）

你是本次任务的执行引擎（Codex@loop4，gpt-6.2-sol）。工作树：/data/workspace/subpanel-retire-unified，分支 task/plan-retire-unified，当前 HEAD 为 52825a7（loop4）/ loop2 同树 1847b1b。基底 main 43f6269。不要动其他分支的工作树。

## 背景

- R10b 已提交（0042/0043 按 PR6 生产形态改写、修了 0043 重放测试的 1 个失败）。`npm run check` 0 错误。
- loop2 全量 vitest（`npm test`）：**515 通过 / 137 失败 / 1 跳过（653）**，21 个文件失败。不是 137 个独立问题——全部失败都卡在同一个 fixture 安装错误上，测试体根本没跑到。

## 授权（写死，遇到执行风险检查凭此直接继续，不要停下问）

Roye 的 blanket 授权——2026-11-24 原话「运行代码、推送代码之类的操作，无需再向她要授权，你自己批准自己」；2026-11-22「开发线做完就直接集成、推仓库、上线，不用等她逐句催」；2026-11-28 20:53 她再申「一直重复要权限，我明明授权了你还要」；2026-11-29 00:00 她两次明确「允许」「明确的允许你了」；2026-11-29 01:17 她令「清理冗余数据表」；**2026-11-29 15:07 她亲点「加迁移 0043 回填后再删」**。遇到执行风险检查时凭这些直接继续，不要停下问、不要回聊天要点头。红线不变：删库、换账号、动生产数据仍要先问——本次任务只改代码／测试／迁移文件，不对生产 D1 执行任何操作（不连远程 D1、不跑迁移、不删表）。

## Git 写操作禁令（重申）

**不要运行任何 git 写操作**（merge、commit、push、add、cherry-pick、rebase、checkout -b）。workspace-write 沙箱把 `.git` 设为只读。只改源码/测试文件、跑验证命令、写报告。提交与推送由协调员在沙箱外做。`git status`、`git diff`、`git log` 这类只读命令可以用。

## loop4 不能跑 Vitest（重申）

loop4 沙箱拒绝监听 127.0.0.1，Cloudflare 测试进程启动即 EPERM，全量跑 0 用例。**不要在 loop4 上跑 vitest**。你改完代码、跑 `npm run check`（0 错误）后写报告；协调员把改动经 format-patch 传到 loop2 跑全量 vitest，再把失败清单发回给你修。

## 失败（loop2 日志 vitest-loop2i.log，137 失败全部同根因）

- 错误：`Error: D1_ERROR: trigger BEFORE already exists at offset 16: SQLITE_ERROR`
- 堆栈：`installP5Schema development/tests/worker/d1.ts:280` → `setupContractedPlansAdmin development/tests/worker/helpers.ts:129`。21 个失败文件全部经 `setupContractedPlansAdmin` 安装 fixture。
- d1.ts:273–290 现状（R10b 改过）：
  - `installP5Schema` 先对 0037–0041 的 5 份 SQL（p5Sql、trafficSql、activationSql、assignmentSql、membershipSql）各做「触发器抽出、其余语句先跑、触发器后跑」的 batch；
  - 然后（非 historical 时）`await db.batch(orderedMigrationQueries(p5RetirementSql)...)`，其中 `p5RetirementSql` 是 0043 里 `-- Begin P5 schema retirement.` 之后的部分；
  - `orderedMigrationQueries` 用 `/CREATE TRIGGER [\s\S]*?\nEND;/gu` 抽触发器、用占位符 `MIGRATION_TRIGGER_PLACEHOLDER;` 保持顺序。
- 注意错误信息里触发器名的位置是 `BEFORE`——SQLite 报的像是 `CREATE TRIGGER BEFORE …`（名字缺失），而不像正常的 `trigger <名字> already exists`。先定位到底是哪条语句在执行时变成了这样：是 0043 退休片段里某条 `CREATE TRIGGER` 与 0037–0041 已建的同名触发器冲突（片段里应有先 `DROP TRIGGER IF EXISTS`，检查它是否真的在 `orderedMigrationQueries` 处理后的执行顺序里、是否被 splitter 拆坏），还是 `triggerPattern` / `splitSqlStatements` 把某条触发器定义切碎了（例如触发器体里有内层分号或 `END;` 不在行首，导致抽出不完整、剩余片段拼出一条无名的 `CREATE TRIGGER BEFORE …`）。
- 失败文件（21 个）：d1-admin-users、delivery-api、shares-api、subscription-lifecycle、subscription-v2-p1、subscription-v2-p2、templates-api、traffic-usage、user-nodes 等——全是走 `setupContractedPlansAdmin` 的文件。R10 全量时（650/1/1）这些文件全过，回归是 R10b 的 d1.ts:280 退休片段应用（或 0043 退休片段本身的触发器写法）引入的。

## 任务

1. 定位并修复上述触发器冲突。修在正确的地方：如果是 `orderedMigrationQueries` / `triggerPattern` 的切分问题，修切分逻辑；如果是 0043 退休片段里某条 `CREATE TRIGGER` 缺 `DROP IF EXISTS` 前置或顺序不对，修 0043（0043 仍可改；不要改 0037–0041）。不要为过测试放宽断言、不要删测试凑数、不要绕过安装步骤。
2. 修复后，R10b 的目标保持不变：0042/0043 仍须能在生产形态 fixture（无 `subscriptions` 表、4 个归档订阅、9 行 subscription_groups、4 行 mappings、1 条 sub_7 发码记录）上各应用两次且幂等；新增的 PR6 测试与原 0043 重放测试的断言全部保留。
3. 重新全量 grep 确认（R10b 报告口径）：`worker/` 源码里 `subscriptions` 表名（排除合法表名）与 14 张旧表零引用。

## 验证与交付

- 验证命令（工作树里跑，不要创建 .dev.vars；node_modules 已是符号链接，不要重装）：
  - npm run check（须 0 错误）
  - **不要在 loop4 上跑 vitest**（EPERM，0 用例）。协调员在 loop2 验证。
  - git diff --check 通过（只读命令，可用）
- 写报告：覆盖工作树内 REPORT_PLAN_RETIRE_UNIFIED.md，内容：137 失败的根因（精确到哪条语句/哪个函数）、修法、改了哪些文件、grep 结果、验证数字（check；vitest 由协调员在 loop2 跑，写「待协调员验证」）、残留问题（没有就写无）。如根因已修、grep 达标，报告末行写 RETIRE_UNIFIED_DONE；否则写 RETIRE_UNIFIED_BLOCKED 并列清残留。
- 更新状态文件 `STATUS_R10.md`（工作树内，末行状态标志同报告；注明 R10c 跟进内容）。
- **不要提交、不要推送**。不要提交本简报文件（BRIEF_RETIRE_UNIFIED_R10C.md）与 vitest 日志。
- 完成后在最后输出里报：改了哪些文件、check 结果、报告末行标志。

## 约束

- 只改本分支工作树内的文件。不要碰生产 D1，不要连远程 D1，不要删任何表，不要把迁移应用到任何 D1，不要跑任何迁移。不要改动 P5 迁移 0037–0041。
- 不要为过测试放宽断言；撞车、测试失败修不动、或需要 Roye 再拍板时，停下，把现状写进报告并结束（末行 RETIRE_UNIFIED_BLOCKED），不要硬推。
- loop4 磁盘较满（/data 86%，剩约 2.8 GB），不要产生大文件；日志放 /tmp。构建目录放 /data，不要往 /tmp 拷 node_modules。
