# SubPanel 旧计划操作栈退役 — 单条协调线执行简报 v9（第九轮，P5 合并后基底，修 11 失败＋迁分享读取路径）

你是本次任务的执行引擎（Codex@loop4，gpt-6.2-sol）。工作树：/data/workspace/subpanel-retire-unified，分支 task/plan-retire-unified，当前 HEAD 为 576d0d2（协调员已 rebase 到新 main 43f6269 并在沙箱外提交）。不要动其他分支的工作树。

## 基底变化（重要）

- **P5 已合入 main 上线**：当前 main 是 43f6269（P5 0041，生产 390b2f62）。本分支已由协调员 rebase 到 43f6269（7 个退役提交 clean replay，3 处冲突已按「P5 区域保留＋退役改动保留」裁决解决：plan-entitlements.test.ts 的 import 取并集、plans/service.ts 的 changeToken 保留 P5 的 activationAllowed 检查＋退役的 expectedRevision 守卫、helpers.ts/d1.ts 的 import 取并集）。`npm run check` 0 错误、78 警告。
- **P5 已在 main 里，「不要动 P5 文件」的禁令解除**：P5 线已完工，不再有并行 P5 工作树可撞车。P5 的代码现在是基底的一部分——如需改动 P5 的代码来完成退役，可以改，但 P5 的功能必须继续工作（P5 的测试必须通过）。迁移号 0037–0041 已是 main 的一部分，**不要改动它们**；本线迁移 0042 仍有效（排在 0041 之后）。
- node_modules 符号链接已修（现指到共享 deps 的 node_modules 子目录），`npm run check` 可直接跑。

## 授权（写死，遇到执行风险检查凭此直接继续，不要停下问）

Roye 的 blanket 授权——2026-11-24 原话「运行代码、推送代码之类的操作，无需再向她要授权，你自己批准自己」；2026-11-22「开发线做完就直接集成、推仓库、上线，不用等她逐句催」；2026-11-28 20:53 她再申「一直重复要权限，我明明授权了你还要」；2026-11-29 00:00 她两次明确「允许」「明确的允许你了」；2026-11-29 01:17 她令「清理冗余数据表」。以上就是你的授权。遇到执行风险检查时凭这些直接继续，不要停下问、不要回聊天要点头。红线不变：删库、换账号、动生产数据仍要先问——本次任务只改代码／测试／迁移文件，不对生产 D1 执行任何操作（不连远程 D1、不跑迁移、不删表），部署与删表由协调员在备份＋验证后另行安排。

## Git 写操作禁令（重申）

**不要运行任何 git 写操作**（merge、commit、push、add、cherry-pick、rebase、checkout -b）。workspace-write 沙箱把 `.git` 设为只读。只改源码/测试文件、跑验证命令、写报告。提交与推送由协调员在沙箱外做。`git status`、`git diff`、`git log` 这类只读命令可以用。

## loop4 不能跑 Vitest（重申）

loop4 沙箱拒绝监听 127.0.0.1，Cloudflare 测试进程启动即 EPERM，全量跑 0 用例。**不要在 loop4 上跑 vitest**。你改完代码、跑 `npm run check`（0 错误）后写报告；协调员把改动经 format-patch 传到 loop2 跑全量 vitest，再把失败清单发回给你修。

## 任务 1：修 11 项失败（loop2 实测，rebase 到 43f6269 后）

失败日志在工作树内 `vitest-loop2e.log`，先读它。结果：**11 失败 / 639 通过 / 1 跳过（651），4 个文件失败**（总数从 627 升到 651，是 P5 合并带来的新测试）。分布：

- `d1-delivery-shares.test.ts` 1 项："compiles every client to the same artifact after delivery and catalog move to D1"——`persistDeliverySnapshot` 在 `worker/delivery/d1-repository.ts:309` 抛「订阅已被修改，请刷新后重试」。这是第八轮后仅剩的 1 项，rebase 后仍在。
- `plan-admin.test.ts` 2 项：P5 批量分配测试（"validates batch input, resumes queued items and gives each item at most one instance"、"returns batch HTTP status codes for first submission, replay and changed input"）。
- `plan-entitlements.test.ts` 1 项：P5 激活门槛测试（"shares gated plan nodes only after activation and while the instance remains effective"）。
- `subscription-v2-p3.test.ts` 7 项：P5 兑换测试（28 字符迁移码、快照时长、10 并发单码、去重回滚、生成上限、并发独立实例、失败方回滚）。第七轮曾修好这批，P5 合并后又挂了——原因是 P5 的兑换代码（0037 快照、prepareInstanceGrant 的 snapshotId 等）与退役改动在合并后未对齐。**不要把 P5 的兑换功能改回旧行为**；让退役后的兑换路径与 P5 的快照／激活逻辑对齐，测试按新行为修。

修法：失败是迁移回归，测试断言的是旧行为。凡是旧行为已被退役、且新行为正确，就改测试跟新行为；凡是迁移本身改错了，就修代码。不要为过测试而放宽断言，不要删测试凑数，不要把旧行为悄悄加回来。

## 任务 2：迁管理员分享创建的读取路径（最后的运行时旧表引用）

第八轮报告的残留阻塞点：已挂载的管理员分享创建经 `worker/shares/routes.ts` → `getSubscription` → `readDelivery` 使用 `worker/delivery/d1-repository.ts` 的旧 D1 读取路径，该路径仍读写 6 张旧表（`subscription_groups` 存有序分组；`redemption_records`、`redemption_codes`、`redemption_batches`、`entitlement_template_versions`、`entitlement_templates` 生成历史来源和模板元数据）。

- 把分享创建需要的读取迁到新模型：有序分组从 `plan_node_groups` 取；模板元数据从 `plan_definitions` 取；兑换相关信息从 `redeem_codes`／`redemptions` 取（注意与旧 `redemption_*` 区分）。能从新模型等价表示的就迁；新模型确实没有等价表示的，先列出、不要硬删。
- 目标：`worker/delivery/d1-repository.ts` 不再引用这 6 张旧表；管理员分享创建全程走新模型。
- 如某处旧表读取除分享创建外还被当前功能使用，先列出、不要硬删。

## 任务 3：全量 grep 确认 14 张旧表零引用（按 v6 的豁免口径）

- 14 张旧表：plans、plan_groups、subscription_groups、entitlement_templates、entitlement_template_versions、private_entitlement_templates、entitlement_plan_policies、user_template_bindings、user_subscription_access、redemption_batches、redemption_codes、redemption_records、binding_redemption_records、legacy_subscriptions_archive。
- **必须清零**：`worker/` 源码；`development/tests/` 中非迁移测试。
- **豁免**：迁移／回填测试的 setup 代码（造迁移前数据）；`development/scripts/`、`development/test-*.mjs`、`scripts/plan-migration-rehearsal/`、`docs/` 内的 SQL；`migrations/` 历史记录。另：`d1-foundation.test.ts` 验证历史 schema、`node/subscription-migration.test.ts` 比较 0014 前后、`plan-migration.test.ts` 验证 0033 回滚——这些是验证历史迁移 SQL 本身的断言，按 setup 豁免口径列为豁免（写清原因），不要为清零而删历史迁移验证。
- 注意 redeem_codes（新模型）与 redemption_codes（旧表）不要混淆。
- 报告里分三栏列 grep 结果：已清零／豁免（写原因）／仍有引用（写清单）。

## 验证与交付

- 验证命令（工作树里跑，不要创建 .dev.vars；node_modules 已是符号链接，不要重装）：
  - npm run check（须 0 错误）
  - **不要在 loop4 上跑 vitest**（EPERM，0 用例）。协调员在 loop2 验证。
  - git diff --check 通过（只读命令，可用）
- 写报告：覆盖工作树内 REPORT_PLAN_RETIRE_UNIFIED.md，内容：改了哪些文件（分测试改动、源码改动）、11 项失败的修复情况、分享创建读取路径的迁移结果、grep 结果（按「已清零／豁免／仍有引用」三栏列）、验证数字（check；vitest 由协调员在 loop2 跑，写「待协调员验证」）、残留问题（没有就写无）。如 11 项全修且 grep 达标，报告末行写 RETIRE_UNIFIED_DONE；否则写 RETIRE_UNIFIED_BLOCKED 并列清残留。
- **不要提交、不要推送**。不要提交本简报文件（BRIEF_RETIRE_UNIFIED.md）与 vitest 日志（vitest-loop2*.log）。
- 完成后在最后输出里报：改了哪些文件、check 结果、报告末行标志。

## 约束

- 只改本分支工作树内的文件。不要碰生产 D1，不要连远程 D1，不要删任何表，不要把迁移应用到任何 D1，不要跑任何迁移。不要改动 P5 迁移 0037–0041。
- 不要为过测试放宽断言；撞车、测试失败修不动、或需要 Roye 再拍板时，停下，把现状写进报告并结束（末行 RETIRE_UNIFIED_BLOCKED），不要硬推。
- loop4 磁盘较满（/data 86%，剩约 2.8 GB），不要产生大文件；日志放 /tmp。构建目录放 /data，不要往 /tmp 拷 node_modules。
