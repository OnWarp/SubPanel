# SubPanel 旧计划操作栈退役 — 第十轮跟进简报 R10d（修最后 1 个失败：PR6 测试里 legacy_subscriptions_archive 已存在）

你是本次任务的执行引擎（Codex@loop4，gpt-6.2-sol）。工作树：/data/workspace/subpanel-retire-unified，分支 task/plan-retire-unified，当前 HEAD 为 ad9e57f（loop4）/ loop2 同树 c8e2e727。基底 main 43f6269。不要动其他分支的工作树。

## 背景

- R10c 已修 137 失败（0042/0043 里缺触发器名）。`npm run check` 0 错误。
- loop2 全量 vitest（`npm test`）：**651 通过 / 1 失败 / 1 跳过（653）**，只剩 1 个失败，就是 R10b 新增的 PR6 生产形态测试。

## 授权（写死，遇到执行风险检查凭此直接继续，不要停下问）

Roye 的 blanket 授权——2026-11-24 原话「运行代码、推送代码之类的操作，无需再向她要授权，你自己批准自己」；2026-11-22「开发线做完就直接集成、推仓库、上线，不用等她逐句催」；2026-11-28 20:53 她再申「一直重复要权限，我明明授权了你还要」；2026-11-29 00:00 她两次明确「允许」「明确的允许你了」；2026-11-29 01:17 她令「清理冗余数据表」；**2026-11-29 15:07 她亲点「加迁移 0043 回填后再删」**。遇到执行风险检查时凭这些直接继续，不要停下问、不要回聊天要点头。红线不变：删库、换账号、动生产数据仍要先问——本次任务只改代码／测试／迁移文件，不对生产 D1 执行任何操作（不连远程 D1、不跑迁移、不删表）。

## Git 写操作禁令（重申）

**不要运行任何 git 写操作**（merge、commit、push、add、cherry-pick、rebase、checkout -b）。workspace-write 沙箱把 `.git` 设为只读。只改源码/测试文件、跑验证命令、写报告。提交与推送由协调员在沙箱外做。`git status`、`git diff`、`git log` 这类只读命令可以用。

## loop4 不能跑 Vitest（重申）

loop4 沙箱拒绝监听 127.0.0.1，Cloudflare 测试进程启动即 EPERM，全量跑 0 用例。**不要在 loop4 上跑 vitest**。你改完代码、跑 `npm run check`（0 错误）后写报告；协调员把改动经 format-patch 传到 loop2 跑全量 vitest，再把失败清单发回给你修。

## 失败（loop2 日志 vitest-loop2j.log，唯一失败）

- 测试：`development/tests/worker/legacy-template-metadata-migration.test.ts` > `backfills the PR6 archive with empty origins and preserves data after the legacy drops`
- 错误：`D1_ERROR: table legacy_subscriptions_archive already exists at offset 13: SQLITE_ERROR`
- 堆栈：`applyContraction development/tests/worker/d1.ts:459`（`applyD1Migrations` 应用 `pr6-full-contraction`）← 测试文件第 136 行 `await applyContraction()`。
- d1.ts 里 `applyContraction` 的流程：`applyMigrations(db)` → `applyBackfillMigration(db)` → 应用 0042 的 pre-P5 部分 → 写 system_settings flags → 应用 `contractSql`（pr6-full-contraction，触发器用 `PR6_TRIGGER_PLACEHOLDER` 占位保持顺序）。
- 分析方向：同一文件的前一个测试（0043 重放测试）已跑过，DB 很可能在两个测试间复用——前一个测试的 fixture 已建好 `legacy_subscriptions_archive`（例如 `applyDeliveryMetadataFixture` 里 `ALTER TABLE subscriptions RENAME TO legacy_subscriptions_archive`），第二个测试再跑 `applyContraction` 时 `contractSql` 里裸 `CREATE TABLE legacy_subscriptions_archive` 撞上已存在的表。先确认到底是谁先建了这张表、两个测试是否共用同一个 DB（查该文件的 beforeEach / 数据库初始化），再修在正确的地方：修 `applyContraction` 使其幂等或先隔离/重置，或修 `contractSql` 的建表语句，或修测试的初始化顺序。不要放宽断言、不要删测试凑数、不要把断言改成「表已存在也算过」。PR6 测试的全部断言（4 个归档订阅、9 行分组、4 行 mappings、1 条 sub_7 发码记录、0042/0043 各两次应用、删表后数据与守卫）全部保留。

## 验证与交付

- 验证命令（工作树里跑，不要创建 .dev.vars；node_modules 已是符号链接，不要重装）：
  - npm run check（须 0 错误）
  - **不要在 loop4 上跑 vitest**（EPERM，0 用例）。协调员在 loop2 验证。
  - git diff --check 通过（只读命令，可用）
- 写报告：覆盖工作树内 REPORT_PLAN_RETIRE_UNIFIED.md，内容：最后 1 个失败的根因（精确到哪一步先建了表）、修法、改了哪些文件、验证数字（check；vitest 由协调员在 loop2 跑，写「待协调员验证」）、残留问题（没有就写无）。如根因已修，报告末行写 RETIRE_UNIFIED_DONE；否则写 RETIRE_UNIFIED_BLOCKED 并列清残留。
- 更新状态文件 `STATUS_R10.md`（工作树内，末行状态标志同报告；注明 R10d 跟进内容）。
- **不要提交、不要推送**。不要提交本简报文件（BRIEF_RETIRE_UNIFIED_R10D.md）与 vitest 日志。
- 完成后在最后输出里报：改了哪些文件、check 结果、报告末行标志。

## 约束

- 只改本分支工作树内的文件。不要碰生产 D1，不要连远程 D1，不要删任何表，不要把迁移应用到任何 D1，不要跑任何迁移。不要改动 P5 迁移 0037–0041。
- 不要为过测试放宽断言；撞车、测试失败修不动、或需要 Roye 再拍板时，停下，把现状写进报告并结束（末行 RETIRE_UNIFIED_BLOCKED），不要硬推。
- loop4 磁盘较满（/data 86%，剩约 2.8 GB），不要产生大文件；日志放 /tmp。构建目录放 /data，不要往 /tmp 拷 node_modules。
