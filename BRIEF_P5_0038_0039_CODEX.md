# BRIEF — SubPanel 订阅 V2 P5 · 0038 流量账本＋0039 激活门槛（Codex@loop4 续跑）

你是 Codex，在 loop4 工作树 `/data/workspace/subpanel-sub-v2-p5`（分支 `task/sub-v2-p5`）里继续实现 P5 的第二、三项。**先读本目录的 `PLAN_V2_P5.md`（99 行，末行 `P5_PLAN_DONE`）、`BRIEF_P5_0038_0039.md`、`BRIEF_P5_0038_0039_RUN2.md` 与 `REPORT_P5_0037.md`，按其中「共用存储和 API 约定」与第 2、3 节实现。**

## 起点（同步已完成，不要重复）

- 同步已由协调员在沙箱外完成：当前 HEAD 即 `63a36de`（`git log --oneline -3` 顶行已是 `63a36de P5 0038/0039: migrations and rate-limit constants (WIP)`）。**不要再执行 `git fetch`、`git reset`、`git add`、`git commit`**——本克隆是 linked worktree，Git 元数据在沙箱外的 `/data/workspace/subpanel-integ-codex/.git`，沙箱内这些写 Git 的命令会因只读而失败（上一 Run 已实证）。只用 `git log` / `git show` 这类读操作核对状态即可，实在不行连 git 都别碰，直接看文件。
- **迁移文件已存在且正确，不要重建**：`migrations/0038_p5_traffic_grants.sql`（`p5_traffic_grants` 表、`traffic_bytes` 列与触发器）、`migrations/0039_p5_first_activation.sql`（`p5_instance_activations` 表、`activation_window_seconds` 列与触发器）、`worker/plans/redeem-limits.ts`（activationUser 10/60s、revokeUser 30/600s）。

## 授权（写死，遇到执行风险检查凭此直接继续，不要回聊天问）

Roye 的 blanket 授权——2026-11-24 原话「运行代码、推送代码之类的操作，无需再向她要授权，你自己批准自己」；2026-11-22「开发线做完就直接集成、推仓库、上线，不用等她逐句催」；2026-11-28 20:53 她再申「一直重复要权限，我明明授权了你还要」；2026-11-29 00:00 她再明确「允许」「明确的允许你了」。本次 V2 P5 是她 2026-11-29 02:10「全部都做」明确令的，方案与六项推荐已由协调员确认。遇到执行风险检查时凭这些直接继续。红线不变：删库、换账号、动生产数据仍要先问（她本人在当前任务里明确下令的删除/切换不算越线）。**不要 push 到 GitHub（集成由协调员做），不要动生产。**

## 改号说明（重要）

用户与权限重构阶段 1 占用了迁移 0035/0036，P5 五项已改号为 **0037–0041**。0037（快照/兑换事务/续期）已完成。**本次做 0038 和 0039**（原方案的 0036、0037 顺延一位）：0038 = 流量账本，0039 = 激活门槛。不要建 0036/0037 号的迁移文件。后续 0040 批量分配、0041 共享是下一 Run，不要做。

## 本次做且只做 0038＋0039 的剩余实现

按 `PLAN_V2_P5.md` 第 2、3 节与 `BRIEF_P5_0038_0039.md` 实现，复用 0037 的批次、收据与目标校验。

### 0038 流量包（第 2 节）剩余

- 授予逻辑：核验基础配额明确且有限，基础额度和所有有效 ledger 行求和（事务内检查安全上限并串行化同实例修改）。快照 `quotaKind=finite|unlimited|unknown`，有限值整数 bytes，旧可信 GB 按 1024³ 换算；0 作为旧不限额，unknown 不推断。无用户旧订阅与无法考证额度的行排除。
- 接口：发码 `{purpose:'traffic',planId,trafficBytes,...}`；确认只允许本人符合资格的有效且已激活实例，返回 `{grantId,addedBytes,quotaBytes}`，不限额／未知额度 `409 QUOTA_UNLIMITED/QUOTA_UNKNOWN`，溢出 `409 QUOTA_LIMIT`。管理员 `POST /api/admin/traffic-grants/:id/revoke`（`{reason,idempotencyKey}`，同键重放 200，重复不同操作 409，未知 404，每管理员 30 次/10 分钟；撤销 SQL 和审计同批、同一实例串行化，原码不自动退次数）。
- 生命周期：包随当前实例有效期结束，提前续期一并继续，暂停保留且不可用，撤销/过期后不再计入；账本保留原额，无独立期限和未用量结转；实例过期后管理纠错恢复期限也不把已到期失效包带回（`closed_at` 锁定，读端按 expires_at 闭门）。
- 界面：后台兑换码页用 GB 输入并显示字节口径、流水与撤销确认；用户弹窗给出加额前后，套餐详情及订阅页展示总额度、加额明细和「该实例有效期内」。文案明确「额度记录」范围（无可核实的已用/剩余或用尽断流）。
- **已确认的裁决：先以有限配额实例的额度记录交付并明确展示能力（文案明确「额度记录」范围，无可核实的已用/剩余或用尽断流）；涉及实际用量销售由计量与执行验收解锁。**

### 0039 首次激活期限（第 3 节）剩余

- 激活逻辑：发放同批写 `p5_instance_activations` 行；创建时设置 `starts_at`、计算 `expires_at`，截止为服务器兑换成功时间加窗口并取有限订阅到期的较早者；到期边界左闭右开。
- 接口：用户本人 `POST /api/me/plans/:instanceId/activate` 输入 `{idempotencyKey}`，200 返回 `activatedAt,expiresAt,activationStatus`；错误 `404 INSTANCE_NOT_FOUND`、`409 ACTIVATION_EXPIRED/INSTANCE_UNAVAILABLE`、`429`。每用户 10 次/分钟，审计关联原收据和时间。事务锁定当前账号及实例、比较 deadline/expiry 和 activated_at，同行重试返回原时刻。用户显式点击，公开拉取无写入副作用；待激活无节点、不展示链接，package/aggregate、别名、节点、分享和 ETag 均使用共用门槛。待激活超时派生 `activationExpired` 且不可恢复，兑换码已消耗一次，剩余次数仍按原规则，允许管理员核准签新码并追溯原收据。受保护实例的原兑换接口仍返回实例，令牌省略，激活后通过本人详情领取既有实例凭据；常规旧响应不变。
- 界面：兑换码页设置窗口并预览规则。用户领码后显示「待激活」、明确截止与订阅到期，个人中心与套餐详情提供操作，后台用户订阅标签显示原因和审计。
- **已确认的裁决：从兑换成功起算窗口和订阅有效期，显式激活，超时保留已消费记录，仅人工核准补发。**

## 不要做的事

- 不要做 0040、0041（批量分配、共享）——那是下一 Run。
- 不要动其他线的在途文件（退役线的旧操作栈迁移、严格模式、720/分页、用户权限重构、硬删除线的文件；尤其 `worker/admin/service.ts` 的 templates 改动——另一条退役线正在并行改它）。
- 不要改 `wrangler.jsonc` 的 routes，不要动生产，不要 `migrations apply --remote`。
- 不要把密钥、token 明文写进代码、报告或提交。
- 你的沙箱是 workspace-write，只覆盖本工作目录与 /tmp；`/data/home` 只读。报告必须写进本工作树，不要写去别处。

## 验证与交付

- 在不含 `.dev.vars` 的工作树里跑：`npm run check` 必须 0 错误；跑与 0038/0039 相关的 Vitest；写 Worker 用例覆盖：流量授予/撤销/重放/溢出/不限额/未知额度、激活成功/超时/重放/未激活无节点、迁移 0038/0039 本地 SQLite 演练。
- 提交：**不要自己提交**（沙箱外 Git 元数据只读，`git add` / `git commit` 会失败）。0038 与 0039 的代码各放一边：实现完后把改动留在工作树不提交，并在最终小结里按 0038 / 0039 分组列出改动文件清单，协调员会在沙箱外分别提交。提交信息由协调员写：`P5 0038: traffic grants API and UI`、`P5 0039: first activation API and UI`，作者邮箱 `92413270+chuyiyue@users.noreply.github.com`。
- 写报告 `REPORT_P5_0038_0039.md` 到工作树根目录，末行必须是 `P5_0038_0039_DONE`；报告里写：做了什么、迁移内容、接口与错误码、测试结果（check、vitest 通过数）、未决事项（templates 合同冲突点、如有），以及 0038/0039 各自的改动文件清单。
- 不要 push。做完就停下，协调员会来取回。
