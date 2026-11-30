# SubPanel 旧计划操作栈退役 R10d 报告

## 根因与修复

loop2 上一轮全量 Vitest 共 653 例，651 通过、1 失败、1 跳过。唯一失败出现在 `legacy-template-metadata-migration.test.ts` 的 PR6 生产形态测试。

该文件的两个测试共用 `env.DB`，且原先未在两者之间重置数据库。第一个测试执行完 0031 和 0033 后，通过 `ALTER TABLE subscriptions RENAME TO legacy_subscriptions_archive` 创建了归档表名。该语句直接经 `run` 执行。第二个测试进入 `applyContraction` 时，`applyMigrations` 和 `applyBackfillMigration` 根据已有的 `d1_migrations` 跳过已安装的基础迁移和 0028。随后 `pr6-full-contraction` 中的 `CREATE TABLE legacy_subscriptions_archive` 撞上第一个测试留下的表。

在第二个测试调用 `applyContraction` 前复用 `emptyDatabase(db)`，按外键依赖清理测试库的 schema 和迁移记录，让 PR6 从干净的 fixture 重建。全部原断言保留，覆盖 4 个归档订阅、9 行分组、4 行 mappings、`sub_7` 发码来源、0042 与 0043 各应用两次，以及退役后的数据、外键和触发器守卫。

## 改动文件

- `development/tests/worker/legacy-template-metadata-migration.test.ts`
- `REPORT_PLAN_RETIRE_UNIFIED.md`
- `STATUS_R10.md`

## 验证

- `npm run check` 通过，0 错误、78 条警告。默认日志路径和符号链接指向的 TypeScript 缓存路径只读，验证时临时将两者重定向到工作树内，结束后恢复配置并清理临时文件。
- `git diff --check` 通过。
- 全量 Vitest 待协调员验证（loop2）。

残留问题无。

RETIRE_UNIFIED_DONE
