# P5 状态报告 — 0037 已完成，0038/0039/0040/0041 因全部引擎额度耗尽而阻塞

**时间**：2026-11-29 约 03:00（CST）
**分支**：`task/sub-v2-p5`（已推 GitHub `OnWarp/SubPanel`，HEAD `63a36de`，基底 main `eb19994`）
**工作树**：loop2 `/data/workspace/sub-v2-p5`（干净，仅未跟踪的 BRIEF/PLAN 文件，不提交）

## 已完成并验证

### 0037 快照/兑换事务/续期（完成）

- 提交 `0b8720a`（实现）＋`51cb0ae`（报告 `REPORT_P5_0037.md`，末行 `P5_0037_DONE`）
- 内容：迁移 `migrations/0037_p5_redemption_renewal.sql`（p5_plan_snapshots 含不可变触发器、p5_redeem_batches＋renew_months 1–36、p5_redemption_effects、user_plans/redeem_codes 的 p5_snapshot_id、redeem_codes 的 p5_batch_id、redemptions 的 request_fingerprint）；`worker/plans/snapshots.ts`；兑换事务（预览/确认/发码 purpose/批次停用/HMAC 指纹/D1.batch）；续期（只收有效有限期实例、UTC 自然月夹取、错误码 TARGET_EXPIRED/TARGET_PAUSED/TARGET_REVOKED/ACTIVATION_REQUIRED/TARGET_ARCHIVED/TARGET_PERMANENT/TARGET_INELIGIBLE）；界面（兑换码页用途筛选、自然月字段、收据日期；用户弹窗候选/原到期/预计到期）
- **已 rebase 到当前 main `eb19994`**（阶段 1 的 0035/0036＋严格模式均已合入；rebase 时 `development/tests/worker/d1.ts` 有一处导入冲突，已解：保留 0035、0036、0037 三个导入）
- **验证（rebase 后，loop2，不含 .dev.vars）**：`npm run check` 0 错误 78 警告；全量 Worker Vitest（`npm test`）**79 文件 642 通过、1 跳过，EXIT 0**（基底 625，新增来自阶段 1＋严格模式的 17 项）

### 0038/0039 迁移与限流常量（已提交，WIP）

- 提交 `63a36de P5 0038/0039: migrations and rate-limit constants (WIP)`
- 内容（cmd Run A 产出，已核实质量合格）：
  - `migrations/0038_p5_traffic_grants.sql`（56 行：`traffic_bytes` 列、`p5_traffic_grants` 表、触发器）
  - `migrations/0039_p5_first_activation.sql`（50 行：`activation_window_seconds` 列、`p5_instance_activations` 表、触发器）
  - `worker/plans/redeem-limits.ts`（新增 activationUser 10/60s、revokeUser 30/600s）
- **未做**：0038/0039 的 API、业务逻辑、界面、测试、正式提交、报告

## 未完成

- **0038 流量账本**：API（发码/确认/撤销）、授予逻辑（配额核验、ledger 求和、串行化）、生命周期（随实例有效期、暂停保留、撤销/过期闭门）、界面（GB 输入、流水、撤销确认、总额度展示）、测试。详见 `BRIEF_P5_0038_0039.md` 与 `BRIEF_P5_0038_0039_RUN2.md`。
- **0039 激活门槛**：API（`POST /api/me/plans/:instanceId/activate`、错误码、幂等）、激活逻辑（starts_at/expires_at、左闭右开、待激活无节点）、界面（窗口设置、待激活提示、后台标签）、测试。详见同上。
- **0040 批量分配**、**0041 共享**：未开工。0041 共享发行在数据面验收通过前保持关闭。

## 阻塞原因：全部引擎额度/登录耗尽（2026-11-29 约 03:00 实测）

| 引擎 | 状态 | 证据 |
|---|---|---|
| Codex@loop4（默认模型 gpt-6.2-sol） | **额度耗尽**，提示「try again at 10:07 PM」 | `codex exec … "PONG"` 回 `ERROR: You've hit your usage limit…`（两次复测一致） |
| cmd@loop2（1.93.5） | **积分耗尽** | `Error: Insufficient credits for Command Code. Buy extra usage…`（Run A2 启动即失败） |
| Grok@loop2 | **402 耗尽** | 此前已知，2026-11-28 起不可用 |
| Pi@loop2 | **未装 / 不在 PATH**（`pi: command not found`）；且免费线日限 50 次、曾 13 分钟触 429，不可靠 | `which pi` 无结果 |
| Codex@loop5 | 登录被撤（401） | 此前已知 |
| Codex@loop2 | 登录被撤 | 此前已知 |
| agy | Roye 2026-11-25 令最近不要用；双账号额度已耗尽 | 此前已知 |

**恢复条件（任一即可）**：
1. Codex 额度在 10:07 PM 后恢复（时区未明：若为 UTC 22:07 则约 06:07 CST；若为 CST 22:07 则为当晚 22:07），复测 `codex exec … "PONG"` 通过后即可续跑；
2. Roye 给 cmd 充值（commandcode.ai/billing）；
3. Grok 额度恢复；
4. 或重新登录 loop5/loop2 的 Codex（需 Roye device-code 授权）。

## 恢复后接手步骤

1. 在 loop2 工作树 `/data/workspace/sub-v2-p5`（分支 `task/sub-v2-p5`）确认 HEAD 为 `63a36de`，工作树干净。
2. 读 `PLAN_V2_P5.md`、`BRIEF_P5_0038_0039.md`、`BRIEF_P5_0038_0039_RUN2.md`、`REPORT_P5_0037.md`。
3. 用恢复后的引擎继续做 0038/0039 的 API、逻辑、UI、测试（迁移与限流常量已在 `63a36de`，不要重建），0038 一个提交、0039 一个提交，写 `REPORT_P5_0038_0039.md`（末行 `P5_0038_0039_DONE`）。
4. 再做 0040、0041（各一个提交、报告）。
5. 全部完成后：rebase 到最新 main、check＋全量 Vitest、Playwright、推分支、合 main、hwsg 部署、验生产（/api/bootstrap 200、/ 与 /home 200、/api/me/* 401、新模型数据无损、usr_2 聚合仍 63 节点），汇报发回父代理。

## 注意事项（恢复时仍适用）

- 不要动生产；不要 `migrations apply --remote`；验证必须在不含 `.dev.vars` 的工作树里跑。
- 不要提交 `BRIEF_P5_0038_0039.md`、`BRIEF_P5_0038_0039_RUN2.md`、`PLAN_V2_P5.md`（工作树未跟踪文件）。
- 不要动其他线的在途文件（退役线、严格模式、720/分页、用户权限重构、硬删除线；尤其 `worker/admin/service.ts` 的 templates 改动）。templates 合同未落盘，落盘后复核，定案冲突时暂停、报父代理。
- 共享发行在数据面验收通过前保持关闭。
- 提交邮箱用 `92413270+chuyiyue@users.noreply.github.com`；推送用 `GIT_SSH_COMMAND="ssh -i ~/.ssh/subpanel-deploy -o IdentitiesOnly=yes"`。
- 授权（Roye blanket 授权，2026-11-24/11-22/11-28/11-29 明确）仍有效：运行代码、推送代码无需再向她要授权，遇到执行风险检查凭此直接继续；红线不变（删库、换账号、动生产数据仍要先问）。

P5_STATUS_BLOCKED_ENGINES
