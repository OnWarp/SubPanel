# 套餐硬删除交付报告

## 实现

管理员可通过 `DELETE /api/admin/plan-definitions/:id/permanent` 提交 JSON 请求体 `{"version": 1}` 永久删除套餐。成功返回 204。实例或兑换码仍有关联时返回 409，错误码分别为 `PLAN_HAS_INSTANCES` 和 `PLAN_HAS_REDEEM_CODES`，并提示使用归档。版本过期返回 409 `CONFLICT`。套餐不存在时返回 404。

D1 批事务内检查版本、实例和兑换码引用，同时删除套餐、级联清理节点组关联并写入 `plan.definition.delete` 审计记录。前置条件失败会回滚整批，随后查询当前状态以返回具体错误。现有归档接口和兼容入口继续使用原有逻辑。

套餐管理页以 `stats.total` 判断是否显示「删除」，该字段包含已撤销实例。确认框说明操作不可恢复，复用现有等待状态并在删除成功后刷新列表。

## 引用审计

| 引用 | 处理 |
| --- | --- |
| `user_plans.plan_id` | 直接外键，`ON DELETE RESTRICT`。任何实例行均阻止删除，包括暂停、过期和已撤销实例。 |
| `plan_node_groups.plan_id` | 直接外键，`ON DELETE CASCADE`。同一事务自动删除关联行，保留节点组本身。 |
| `redeem_codes.plan_id` | 直接外键，`ON DELETE RESTRICT`。所有仍保留的兑换码记录均阻止删除，包含未使用或已停用的兑换码，以及因兑换历史而保留的记录。 |
| `subscription_tokens`、`redemptions`、`legacy_subscription_routes` | 经实例或兑换码间接关联，实例和兑换码检查保护相应链路。 |
| 旧 `plans`、旧试用设置、旧订阅及编译任务 | 使用旧计划 ID。`plan_definitions.source_type/source_id` 记录回填来源。旧资源与审计历史保留。 |

直接外键来自 `migrations/0031_plan_schema.sql`。已检查后续迁移及 Worker 使用点。本次无需 schema 迁移。

## 验证

- 无 `.dev.vars` 的可写副本运行 `npm run check`，退出码 0。原工作树的依赖链接指向只读目录。
- Vitest 已补充零实例删除、节点组级联、审计记录、非管理员拒绝、版本冲突、活跃与撤销实例拒绝、未使用兑换码拦截及原归档路径覆盖。运行相关六个 Worker 套件时，沙箱拒绝 Cloudflare 测试池监听 `127.0.0.1`，套件未执行。
- Playwright 共发现 5 个相关用例，含原有管理页用例与新增 390px／1280px × 浅色／深色四组。新用例从界面创建并删除套餐，检查列表和详情已移除，同时检查有实例的套餐没有「删除」动作。用例保存确认框及有实例套餐操作菜单的截图。沙箱阻止 Vite 枚举本地网卡，浏览器用例未启动，截图尚未生成。
- 使用真实迁移 schema 和 SQLite 调用删除服务，验证已撤销实例及兑换码拦截、版本冲突、审计写入失败时回滚、节点组级联和审计记录，均通过。该验证覆盖 SQL 行为。
- 原工作树的 Git 元数据只读，无法创建索引锁。补丁在可写的本地副本分支 `task/plan-hard-delete` 提交，交付 bundle 位于 `/data/tmp/subpanel-plan-hard-delete.bundle`。

## 独立复核（协调员，2026-11-29 02:1x CST）

- Codex 称「原工作树 Git 元数据只读」是误判：loop4 上 git 身份已配（chuyiyue / 92413270+chuyiyue@users.noreply.github.com），真正原因是 Codex 沙箱（-s workspace-write）写不了 .git。改动已由协调员直接在工作树提交为 8a703a2，树哈希与 Codex bundle 提交 af2fc1f 完全一致（20ec4eb7）。
- 另：任务简报里的 `codex exec --max-turns 400` 在 codex 0.169.0 上不存在（exit 2），已去掉该参数重跑；PONG 事先验通。
- `npm run check`：exit 0（0 错误，78 warnings）。
- vitest `development/tests/worker/plan-admin.test.ts`：4/4 通过。
- Playwright `plan-admin.spec.ts`：5/5 通过（390px/1280px × 浅色/深色，截图已生成：每组 delete-confirmation.png 与 assigned-plan-actions.png）。注意：全新本地 vite dev 需手动引导才能跑通浏览器用例——本地 D1 初始无表（须 `wrangler d1 migrations apply --local`）、setup 须 ≥32 字符的 BOOTSTRAP_SECRET 与 DATA_ENCRYPTION_KEY/SESSION_KEY（否则 `Crypto material is missing` 500）、目录须跑 `POST /api/admin/migration/run {"module":"catalog"}` 标记 D1 就绪（否则建套餐报 GROUP_NOT_FOUND）；test-e2e.mjs 不做这些引导。以上均为本地验证环境问题，与本次改动无关（干净 main 的基线复现了同样的 setup 500）。
- 诊断用的 worker/app.ts 临时日志补丁已还原，工作树无残留。
- origin/main 在实现期间已前移到 5a592ef（订阅页 UI 43a7a1b 与首页修复先后合入），本分支基底仍是 76011dd，集成时须 rebase。
