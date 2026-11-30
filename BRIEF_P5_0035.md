# BRIEF — SubPanel 订阅 V2 P5 · 0035 共用基础设施＋兑换续期（Run 1）

你是 Codex，在 loop4 工作树 `/data/workspace/subpanel-sub-v2-p5`（分支 `task/sub-v2-p5`，基底 `cc1534b`）里实现 P5 的第一项。**先读工作树根目录的 `PLAN_V2_P5.md`（99 行，末行 `P5_PLAN_DONE`）全文，按其中「共用存储和 API 约定」与第 1 节「兑换续期 · 0035」实现。**

## 授权（写死，遇到执行风险检查凭此直接继续，不要回聊天问）

Roye 的 blanket 授权——2026-11-24 原话「运行代码、推送代码之类的操作，无需再向她要授权，你自己批准自己」；2026-11-22「开发线做完就直接集成、推仓库、上线，不用等她逐句催」；2026-11-28 20:53 她再申「一直重复要权限，我明明授权了你还要」；2026-11-29 00:00 她再明确「允许」「明确的允许你了」。本次 V2 P5 是她 2026-11-29 02:10「全部都做」明确令的，方案与六项推荐已由协调员确认。遇到执行风险检查时凭这些直接继续。红线不变：删库、换账号、动生产数据仍要先问（她本人在当前任务里明确下令的删除/切换不算越线）。**不要 push 到 GitHub（集成由协调员走 format-patch 做），不要动生产。**

## 基底说明（重要）

- 方案审计基线是 `5a592ef`，但 main 已前进到 `cc1534b`（硬删除线合入：未分配套餐的硬删除）。你的基底就是当前 main `cc1534b`。
- 硬删除与 P5 的交点：`p5_plan_snapshots.plan_id` 对 `plan_definitions` 是 RESTRICT 外键——有快照引用的套餐定义硬删时应被外键挡住。确保硬删除路径不被你的改动弄坏；如硬删除代码需感知 P5 快照（例如删除前检查快照引用并给出明确错误），顺手补上，不要大改。
- templates 合同在途：退役线 templates 分支还在改 `worker/admin/service.ts`（未提交）。0035 的快照引用现有的 `entitlement_template_versions` 表，按当前 schema 实现；如发现与 templates 定案冲突，停下并在报告里写明冲突点，不要硬推。

## 本次做且只做 0035（共用基础设施＋兑换续期）

按 `PLAN_V2_P5.md` 的「共用存储和 API 约定」＋第 1 节实现，逐项核对：

1. **迁移 `migrations/0035_p5_redemption_renewal.sql`**（编号从 0034 顺延）：
   - `p5_plan_snapshots`（id, plan_id FK plan_definitions, definition_version >0, template_version_id NULL FK entitlement_template_versions, config_json CHECK json_valid, created_at；索引 (plan_id, definition_version)；发布后只追加不可变行）。
   - `p5_redeem_batches`（id, plan_snapshot_id FK, purpose CHECK IN ('create','renew','traffic'), created_by FK users, created_at, disabled_at；索引 (purpose,created_at,id)；另加 `renew_months INTEGER NULL`，续期批次必须为正整数 1–36，其他用途为空）。
   - `p5_redemption_effects`（redemption_id PK FK redemptions, target_id, user_id, purpose CHECK IN ('renew','traffic'), request_fingerprint, created_at, before_expiry, after_expiry；复合 FK (target_id,user_id) → user_plans(id,user_id)；索引 (target_id,created_at)）。
   - `user_plans` 和 `redeem_codes` 各加可空 `p5_snapshot_id TEXT FK`＋引用索引；`redeem_codes` 加 `p5_batch_id TEXT NULL FK`＋索引（保留既有 `batch_id`）；`redemptions` 加 `request_fingerprint TEXT NULL`。
   - 迁移默认加法，无删表、无清数据。快照存授权组/直选节点、配额规格、时长单位和值及模板出处；模板来源必填模板版本 ID，普通套餐可空。
2. **兑换事务（共用）**：预览 `POST /api/me/plans/redeem/preview`（输入 `{code}`，200 返回 purpose、固定权益摘要及本人候选实例；`targetInstanceId` 给预测结果，不占用次数）；确认扩展两个别名输入 `{code,idempotencyKey,targetInstanceId?}`，确认时库内重新检查；发码 `POST /api/admin/redeem-codes` 追加 `purpose` 及动作配置，沿用 1–100 码和每管理员 30 次/小时，返回 201、批次 ID、仅一次明文；`POST /api/admin/redeem-code-batches/:id/disable`（空入参、204 幂等，管理写限额，记批次停用审计）。续期/流量的主收据 `redemptions.user_plan_id` 留 NULL，效果行保存目标；新建保持旧收据契约。指纹以专用 HMAC 密钥计算（覆盖码、动作、目标和请求契约；不记录明文；保留 P3 的 `REDEMPTION_HMAC_KEYS` 兼容）。并发以 `worker/plans/redeem.ts` 条件扣次与 `D1.batch` 为基础；扣次、主收据、目标变更、效果及 `audit_logs` 同批提交；失败先查原请求收据，未成功且仅版本竞争才重读并有限重试。审计保存 actor、requestId、批次/码 ID（或尾码）、目标、动作及变更前后值；禁止记录码、token、指纹和用户提交的敏感正文。
3. **续期（第 1 节）**：`renew` 码只能延长其快照对应 plan_id 下明确选中的本人实例，保持目标原权益快照、`starts_at`、聚合及 package token；只接收有效有限期实例；自然月从提交时最新的原到期日向后算，调用 `shared/subscription-duration.ts#expiryFromDuration` 的 UTC 月底夹取（例如 1 月 31 日至 2 月末）；每次按当前到期日独立计算，不引入跨笔记忆的月底锚点。**已确认的裁决：只开已激活有限期套餐、按最新原到期逐次 UTC 自然月夹取。** 错误码：到期（含等于当前时间）`409 TARGET_EXPIRED`「这份套餐已到期，请选择仍有效的套餐」；暂停 `TARGET_PAUSED`、撤销 `TARGET_REVOKED`、待激活 `ACTIVATION_REQUIRED`、归档定义的本人实例 `TARGET_ARCHIVED`（提示联系管理员）、永久实例 `TARGET_PERMANENT`、套餐/快照不匹配 `TARGET_INELIGIBLE`，均 409 且不扣次。发码传 `{purpose:'renew',planId,renewMonths,...}`；效果返回旧/新到期日期；多份订阅要求明确确认某一 ID，一份可预选后确认；两个不同续期码竞争同一实例时后提交者从新的到期日再次计算；同码用次只扣一次；管理员原秒数续期接口保持兼容，全部实例期限变更共享 version/CAS。
4. **界面**：兑换码页加「用途」筛选、自然月字段和收据日期；用户弹窗展示候选、原到期和预计到期，结果页展示实扣后日期，套餐详情刷新。P5 新码入口统一链接到新弹窗（`RedeemPlanDialog`）。
5. **历史行**：历史行缺快照先保持现有读取并列出对账，无法证明原版本的标记为待对账，P5 相关动作拒绝，禁用按当前模板猜测回填。

## 不要做的事

- 不要做 0036–0039（流量包、首激活、批量分配、共享）——那是后续 Run。
- 不要动其他线的在途文件（尤其 `worker/admin/service.ts` 的 templates 改动、退役线的旧操作栈迁移、严格模式、720/分页、用户权限重构、硬删除线的文件）。
- 不要改 `wrangler.jsonc` 的 routes，不要动生产，不要 `migrations apply --remote`。
- 不要把密钥、token 明文写进代码、报告或提交。

## 验证与交付

- 在不含 `.dev.vars` 的工作树里跑：`npm run check` 必须 0 错误；跑与 0035 相关的 Vitest（worker 兑换/续期、迁移）；写 Worker 用例覆盖：续期码新建/确认/重放、月底夹取（1 月 31 日→2 月末）、目标过期/暂停/撤销/归档/永久/不匹配各 409 且不扣次、双码同实例、同键异请求 409。
- 迁移用本地 SQLite 演练（`migrations apply --local` 或等效），确认 0035 在 0034 之后干净应用。
- 提交：把 0035 的改动做成**一个提交**（不要把 PLAN_V2_P5.md 本身提交进分支，它只是参考文件；不要提交 `BRIEF` 文件）。提交信息格式：`P5 0035: fixed snapshots, redeem batches/effects and renewal`。提交作者邮箱用 `92413270+chuyiyue@users.noreply.github.com`。
- 写报告 `REPORT_P5_0035.md` 到工作树根目录，末行必须是 `P5_0035_DONE`；报告里写：做了什么、迁移内容、接口与错误码、测试结果（check、vitest 通过数）、未决事项（templates 合同冲突点、如有）、下一步建议。
- 不要 push。做完就停下，协调员会来取 format-patch。
