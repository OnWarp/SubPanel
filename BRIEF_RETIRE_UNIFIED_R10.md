# SubPanel 旧计划操作栈退役 — 第十轮执行简报（Roye 2026-11-29 15:07 已裁决：加迁移 0043 回填后再删）

你是本次任务的执行引擎（Codex@loop4，gpt-6.2-sol）。工作树：/data/workspace/subpanel-retire-unified，分支 task/plan-retire-unified，当前 HEAD 为 ed30925（loop4）/ 610c0ac（loop2，同树）。基底 main 43f6269（P5 已合入）。不要动其他分支的工作树。

## 裁决（Roye 2026-11-29 15:07 亲点）

**加迁移 0043 回填后再删，不要保留 6 张表。** 本轮一次跑完：实现 0043 → 迁运行时引用 → grep 零引用 → check + 测试 → 报告。集成、部署、删表由协调员接手（不要自己合 main、不要碰生产 D1、不要删表）。

## 授权（写死，遇到执行风险检查凭此直接继续，不要停下问）

Roye 的 blanket 授权——2026-11-24 原话「运行代码、推送代码之类的操作，无需再向她要授权，你自己批准自己」；2026-11-22「开发线做完就直接集成、推仓库、上线，不用等她逐句催」；2026-11-28 20:53 她再申「一直重复要权限，我明明授权了你还要」；2026-11-29 00:00 她两次明确「允许」「明确的允许你了」；2026-11-29 01:17 她令「清理冗余数据表」；**2026-11-29 15:07 她亲点「加迁移 0043 回填后再删」**。遇到执行风险检查时凭这些直接继续，不要停下问、不要回聊天要点头。红线不变：删库、换账号、动生产数据仍要先问——本次任务只改代码／测试／迁移文件，不对生产 D1 执行任何操作（不连远程 D1、不跑迁移、不删表）。

## Git 写操作禁令（重申）

**不要运行任何 git 写操作**（merge、commit、push、add、cherry-pick、rebase、checkout -b）。workspace-write 沙箱把 `.git` 设为只读。只改源码/测试文件、跑验证命令、写报告。提交与推送由协调员在沙箱外做。`git status`、`git diff`、`git log` 这类只读命令可以用。

## loop4 不能跑 Vitest（重申）

loop4 沙箱拒绝监听 127.0.0.1，Cloudflare 测试进程启动即 EPERM，全量跑 0 用例。**不要在 loop4 上跑 vitest**。你改完代码、跑 `npm run check`（0 错误）后写报告；协调员把改动经 format-patch 传到 loop2 跑全量 vitest，再把失败清单发回给你修。

## 现状（第九轮结论，STATUS_R9.md / REPORT_PLAN_RETIRE_UNIFIED.md 已在工作树内，先读）

- 第九轮 loop2 全量：**650 通过 / 1 跳过 / 0 失败（651）**，check 0 错误。管理员分享创建读取路径已迁到新模型。
- 阻塞：6 张旧表仍有运行时引用——`worker/delivery/d1-repository.ts` 读写 `subscription_groups`，并读 `redemption_records`、`redemption_codes`、`redemption_batches`、`entitlement_template_versions`、`entitlement_templates`；`worker/plans/snapshots.ts` 对缺原时长单位的迁移模板仍读 `entitlement_templates` / `entitlement_template_versions`（P5 历史发码的日历时长）。
- 根因（新模型缺等价表示）：①每订阅分组顺序 position（`plan_node_groups` 只有计划–分组关联，无顺序）；②0033 回填缺旧批次模板名、历史版本号及全部旧版本关联；③0037 schema 保留对历史模板版本 ID 的外键（`p5_plan_snapshots.template_version_id REFERENCES entitlement_template_versions(id)`）。
- 迁移 0042 已写在分支文件里（`migrations/0042_drop_legacy_share_fk.sql`）、尚未应用到生产；P5 迁移 0037–0041 不要改动。线上新模型数据未碰。

## 任务 1：设计并实现迁移 0043（核心）

新文件 `migrations/0043_backfill_legacy_template_metadata.sql`（排在 0042 之后）。把 6 张旧表仍承载的数据回填到新模型，覆盖以下全部需求：

1. **分组顺序 position**：`subscription_groups` 的 (subscription_id, group_id, position) 顺序要能在新模型里重建。注意 `subscription_groups` 是按订阅的，`plan_node_groups` 是按计划的——先查清订阅→计划的映射关系（经 `redemptions` / `subscriptions` / `user_plans`），再定回填目标。候选方案：给 `plan_node_groups` 加 `position` 列并按旧顺序回填；或把顺序写进 `plan_definitions.remark` JSON。选能让 Delivery 快照读写（d1-repository.ts 第 101、239、271 行）行为不变的方案，并在报告里写清为什么这样选、多订阅共享同一计划时顺序冲突怎么处理。
2. **旧批次模板名 / 历史版本号**：`redemption_batches.template_name`、`entitlement_template_versions.version_no` 及旧版本关联，回填到新模型可读的位置（首选 `plan_definitions.remark` JSON，与 0033 已用的 `template_version_id` / `template_duration` 键并存，不要另起一套键名规范）。d1-repository.ts 第 93–100 行的查询要能从新模型拿到同样的 `entitlement_template_name` / `entitlement_version_no`。
3. **P5 历史日历时长**：`snapshots.ts` 的 `snapshotDefinitionSql` 只在 `remark.template_duration` 为 NULL 时才去读旧模板表。0043 须给所有缺 `template_duration` 的迁移模板定义补上原时长单位（从旧模板版本 config_json / 时长字段取），使该 LEFT JOIN 不再被触发；同时处理 0037 的外键——`p5_plan_snapshots.template_version_id` 仍 REFERENCES 旧表，0043 须解除这层依赖（候选：重建 `p5_plan_snapshots` 去掉该 FK，历史版本 ID 只当纯文本存；不要改 0037 文件本身）。
4. **0042 的遗留触发器**：0042 重建的 `entitlement_group_in_use` 触发器仍引用 `subscription_groups`（`WHEN EXISTS (SELECT 1 FROM subscription_groups ...)`）。0043 须处理它：删表前该触发器必须先走——要么在 0043 里删掉它，要么改成以新模型（`plan_node_groups`）为守卫。不要留一个引用待删表的触发器。
5. **幂等、可重放**：0043 用 `IF NOT EXISTS` / `WHERE NOT EXISTS` / `INSERT ... SELECT ... WHERE NOT EXISTS` 这类写法，应用两次结果一致。写测试覆盖：建旧表 fixture → 应用 0043 两次 → 断言回填结果相同且新模型读取路径返回值与旧表一致。
6. **不要动 P5 迁移 0037–0041，不要动 0042 文件本身**（0042 未上生产，如 0043 需要与它配合，改动只写在 0043 里）。

## 任务 2：迁运行时引用到新模型

- `worker/delivery/d1-repository.ts`：读路径（约 93–100 行的 JOIN）与写路径（约 239、271 行的 INSERT/DELETE `subscription_groups`）全部改走新模型（0043 回填后的表示）。Delivery 快照的语义必须不变：有序分组、模板名、版本号的返回值与旧路径一致。
- `worker/plans/snapshots.ts`：`snapshotDefinitionSql` 删掉对 `entitlement_templates` / `entitlement_template_versions` 的 LEFT JOIN，改从新模型（`plan_definitions.remark` 回填后的 `template_duration` / `template_version_id`）取；`readSnapshotDefinition` 里 `template?.success` 的分支相应调整——模板 config 已不存在时以 remark 回填值为准，不要因为旧表没了就抛 `notAssignable()`。P5 历史发码的日历时长语义（按月、按年等）必须保留。
- 不要为迁引用而放宽断言、不要删测试凑数。

## 任务 3：全量 grep 确认 14 张旧表零引用（按 v6 / R9 的豁免口径）

14 张旧表：plans、plan_groups、subscription_groups、entitlement_templates、entitlement_template_versions、private_entitlement_templates、entitlement_plan_policies、user_template_bindings、user_subscription_access、redemption_batches、redemption_codes、redemption_records、binding_redemption_records、legacy_subscriptions_archive。

- **必须清零**：`worker/` 源码；`development/tests/` 中非迁移测试。
- **豁免**：迁移／回填测试的 setup 代码（造迁移前数据）；`development/scripts/`、`development/test-*.mjs`、`scripts/plan-migration-rehearsal/`、`docs/` 内的 SQL；`migrations/` 历史记录。另：`d1-foundation.test.ts` 验证历史 schema、`node/subscription-migration.test.ts` 比较 0014 前后、`plan-migration.test.ts` 验证 0033 回滚——这些是验证历史迁移 SQL 本身的断言，按 setup 豁免口径列为豁免（写清原因），不要为清零而删历史迁移验证。**新增豁免**：0043 自身的回填测试 setup（必须建旧表 fixture 才能测回填）列为豁免，写清原因。
- 注意 redeem_codes（新模型）与 redemption_codes（旧表）不要混淆；`plans` 的路由、模块路径、变量及 API 字段命中为非表引用，不要误报。
- 报告里分三栏列 grep 结果：已清零／豁免（写原因）／仍有引用（写清单）。如仍有引用未清，报告末行写 RETIRE_UNIFIED_BLOCKED 并列清残留，不要硬删。

## 验证与交付

- 验证命令（工作树里跑，不要创建 .dev.vars；node_modules 已是符号链接，不要重装）：
  - npm run check（须 0 错误）
  - **不要在 loop4 上跑 vitest**（EPERM，0 用例）。协调员在 loop2 验证。
  - git diff --check 通过（只读命令，可用）
- 写报告：覆盖工作树内 REPORT_PLAN_RETIRE_UNIFIED.md，内容：0043 的设计（回填目标、每类数据的去向、顺序冲突处理、0037 FK 处理、触发器处理）、改了哪些文件（分迁移、源码、测试）、d1-repository.ts 与 snapshots.ts 的迁移结果、grep 结果（按「已清零／豁免／仍有引用」三栏列）、验证数字（check；vitest 由协调员在 loop2 跑，写「待协调员验证」）、残留问题（没有就写无）。如 0043 已实现、两处引用已迁、grep 达标，报告末行写 RETIRE_UNIFIED_DONE；否则写 RETIRE_UNIFIED_BLOCKED 并列清残留。
- 另写状态文件 `STATUS_R10.md`（工作树内，末行状态标志同报告）。
- **不要提交、不要推送**。不要提交本简报文件（BRIEF_RETIRE_UNIFIED_R10.md）与 vitest 日志。
- 完成后在最后输出里报：改了哪些文件、check 结果、报告末行标志。

## 约束

- 只改本分支工作树内的文件。不要碰生产 D1，不要连远程 D1，不要删任何表，不要把迁移应用到任何 D1，不要跑任何迁移。不要改动 P5 迁移 0037–0041 与 0042 文件。
- 不要为过测试放宽断言；撞车、测试失败修不动、或需要 Roye 再拍板时，停下，把现状写进报告并结束（末行 RETIRE_UNIFIED_BLOCKED），不要硬推。
- loop4 磁盘较满（/data 86%，剩约 2.8 GB），不要产生大文件；日志放 /tmp。构建目录放 /data，不要往 /tmp 拷 node_modules。
