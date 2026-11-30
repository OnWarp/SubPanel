# R10d 状态

- loop2 上一轮 651 通过、1 失败、1 跳过。唯一失败源于 0043 重放测试在同一测试库中将 `subscriptions` 改名为 `legacy_subscriptions_archive`，后续 PR6 fixture 创建归档表时撞名。
- PR6 生产形态测试现于初始化前调用 `emptyDatabase(db)` 清理测试库及迁移记录，保留原有全部断言。
- `npm run check` 通过，0 错误、78 条警告。`git diff --check` 通过。全量 Vitest 待协调员验证（loop2）。详见 [R10d 报告](REPORT_PLAN_RETIRE_UNIFIED.md)。

RETIRE_UNIFIED_DONE

## R10 最终（协调员执行，2026-11-29 08:0x SGT）

- 引擎：Codex@loop4（gpt-6.2-sol），R10＋R10b＋R10c＋R10d 四轮。PONG 3,979 tokens。
- 集成：main 43f6269 未超前，无需 rebase；分支快进合入 main 并推送：main 008f1a1（008f1a111e513a9b144229096055d1de137bf401），分支 task/plan-retire-unified 同步推送。
- 迁移：生产实测先行（subscriptions 表缺失＝PR6 手工收缩形态）。备份 /root/subpanel-d1-backup-20261129-r10-pre42.sql 后应用 0042（shares FK 已去、触发器在），再应用 0043：delivery_subscriptions 4、delivery_group_order 9、provenance 4（sub_7 '111'/ae94fab4 redeemed=1，其余「迁移专属模板」）、plan_template_history 6、plan_batch_history 1、p5_plan_snapshots template_version_id 已去 FK、foreign_key_check 空。
- 部署：redeploy_subpanel.py，生产部署 4991849f-b7b7-41d0-b606-63044f0dcab0（2026-11-29T07:56:29Z，100%），上一版 390b2f62。端点：/api/bootstrap 200、/ 200、/home 200、/api/me/* 401。
- 删表：备份 /root/subpanel-d1-backup-20261129-r10-pre-drop.sql 后按依赖顺序删 14 张旧表，残留 0、foreign_key_check 空、回填数据完好（4/9/4/4）。
- 删表后复验：端点同上；plan_definitions 7、user_plans 4、redeem_codes 1、聚合 token 1；usr_2 聚合 63 节点；plan_template_history 6、plan_batch_history 1。
- 验证数字：npm run check 0 错误；loop2 全量 vitest 652 通过 / 1 跳过 / 0 失败（653）。

RETIRE_UNIFIED_DONE
