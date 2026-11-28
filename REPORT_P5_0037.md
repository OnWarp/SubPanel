# P5 0037 报告：固定快照、兑换事务与续期

基底 main `4987f2d`（720 列与分页已合入）。本项为 P5 五项中的第一项，原编号 0035，因用户与权限重构阶段 1 占用 0035/0036，**已改号为 0037**（快照/兑换事务/续期；后续 0038 流量账本、0039 激活门槛、0040 批量分配、0041 共享）。依赖顺序不变。

## 实现

- 提交：`f62f8dc P5 0037: fixed snapshots, redeem batches/effects and renewal`（23 文件，766 行新增，180 行删除；loop4 原提交 b5c2bf0，format-patch 中转落盘；rebase 到 4987f2d 无冲突）。
- 迁移 `migrations/0037_p5_redemption_renewal.sql`：
  - `p5_plan_snapshots`（plan_id FK plan_definitions RESTRICT、definition_version >0、template_version_id NULL FK entitlement_template_versions、config_json CHECK json_valid；索引 (plan_id, definition_version)；不可变触发器禁 UPDATE/DELETE/重插）。
  - `p5_redeem_batches`（plan_snapshot_id FK、purpose CHECK IN ('create','renew','traffic')、created_by FK users、created_at、disabled_at；索引 (purpose,created_at,id)；`renew_months INTEGER NULL`，续期批次 1–36）。
  - `p5_redemption_effects`（redemption_id PK FK redemptions、target_id、user_id、purpose CHECK IN ('renew','traffic')、request_fingerprint、created_at、before_expiry、after_expiry；复合 FK (target_id,user_id) → user_plans(id,user_id)；索引 (target_id,created_at)）。
  - `user_plans` 与 `redeem_codes` 各加可空 `p5_snapshot_id TEXT FK`＋引用索引；`redeem_codes` 加 `p5_batch_id TEXT NULL FK`＋索引（保留既有 `batch_id`）；`redemptions` 加 `request_fingerprint TEXT NULL`。
- 新文件 `worker/plans/snapshots.ts`（快照配置解析、定义 SQL、版本固定读取）。
- 兑换事务：预览 `POST /api/me/plans/redeem/preview`（purpose、固定权益摘要、本人候选实例；`targetInstanceId` 给预测结果，不占用次数）；确认扩展两别名输入 `{code,idempotencyKey,targetInstanceId?}`；发码 `POST /api/admin/redeem-codes` 追加 `purpose` 及动作配置；`POST /api/admin/redeem-code-batches/:id/disable`（204 幂等）。续期/流量主收据 `user_plans_id` 留 NULL，效果行保存目标。指纹以专用 HMAC 密钥计算（不记录明文，保留 P3 `REDEMPTION_HMAC_KEYS` 兼容）。扣次、主收据、目标变更、效果及 `audit_logs` 同批提交。
- 续期：`renew` 码只延长其快照对应 plan_id 下明确选中的本人实例，保持原权益快照、`starts_at`、聚合及 package token；只接收有效有限期实例；自然月从提交时最新的原到期日向后算，调用 `shared/subscription-duration.ts#expiryFromDuration` 的 UTC 月底夹取；每次按当前到期日独立计算。**已采纳裁决：只开已激活有限期套餐、按最新原到期逐次 UTC 自然月夹取。**
- 错误码（均 409 且不扣次）：`TARGET_EXPIRED`（含等于当前时间）、`TARGET_PAUSED`、`TARGET_REVOKED`、`ACTIVATION_REQUIRED`、`TARGET_ARCHIVED`（提示联系管理员）、`TARGET_PERMANENT`、`TARGET_INELIGIBLE`。
- 界面：兑换码页加「用途」筛选、自然月字段和收据日期；用户弹窗展示候选、原到期和预计到期，结果页展示实扣后日期，套餐详情刷新。

## 验证（loop2 工作树，不含 `.dev.vars`）

- `npm run check`：0 错误，78 警告（与基底一致）。
- 全量 Worker Vitest（`npm test`）：77 文件通过，**625 通过、1 跳过**，EXIT 0（基底 614，通过数增加来自新增续期用例）。
- 迁移：0037 文件已随测试套件内的 D1 演练应用；本地 SQLite 演练由 `plan-migration.test.ts` 覆盖。

## 未决事项

- templates 合同在途：退役线 templates 分支仍在改 `worker/admin/service.ts`（未提交）。0037 按当前 `entitlement_template_versions` 实现；落盘后复核版本 FK、私有模板授权与同一快照解析，发现定案冲突时暂停相应实现。
- 历史行缺快照保持现有读取并列出对账，无法证明原版本的标记为待对账，P5 相关动作拒绝。
- 共享发行在数据面验收通过前保持关闭（按方案风险要求）。

## 下一步

0038 流量账本、0039 激活门槛、0040 批量分配、0041 共享，按依赖顺序继续。0038/0039 复用 0037 的批次、收据与目标校验；0040 依赖固定模板版本与发放服务；0041 依赖固定权益、统一激活与流量归属。

P5_0037_DONE
