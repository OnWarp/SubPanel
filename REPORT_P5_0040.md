# P5 0040 批量分配

## 迁移与事务

- `migrations/0040_p5_batch_assignments.sql` 新建批次和逐用户结果表，限制每个管理员的请求键唯一、每个项目的发放实例唯一、全局只有一个运行批次。复合外键校验实例与领取人一致。成功、失败和取消均记录完成时间。
- 接单时固定快照 ID、去重后的用户、备注和请求指纹。项目记录领取人当时的会话版本，用于判断执行前账号已禁用或权限状态已变化。未找到的用户在预检时报 400。私有套餐或模板不允许批量分发给其他用户。
- 每个实例从其发放时间起按快照时长计算有效期，`source=admin`，`source_id` 由批次和用户组成。复用单人发放构造。在同一 D1 批事务内重新检查项目、用户和套餐，写入实例、package 凭据、按需生成 aggregate 凭据、项目结果和审计。
- 每次后台唤醒处理最多 10 项。接单、活动批次查询、取消和 Worker 定时入口均可唤醒执行器。重启后先处理运行批次仍排队的项目。取消与发放以事务提交顺序为准，已完成项目保留。批次创建、开始、项目结果、完成和取消均写入审计。审计省略备注、请求指纹和凭据。

## 接口与界面

- `POST /api/admin/plan-assignments/preview` 接受 `{planId,templateVersionId,userIds}`。这里的 `templateVersionId` 是所选 `p5_plan_snapshots.id`。200 返回固定权益摘要及逐用户排除理由，去重后限 100 人。
- `POST /api/admin/plan-assignments` 增加 `idempotencyKey` 和可选 `remark`。首次接单 202，同键同文 200，同键异文 409。每管理员滚动十分钟最多五批，超出返回 429。等待中的批次依次进入全局运行槽。
- `GET /api/admin/plan-assignments/:id?limit&cursor` 返回状态、计数和分页项目，每管理员每分钟 60 次。项目错误为 `USER_UNAVAILABLE`、`PLAN_NOT_ASSIGNABLE` 或 `ASSIGNMENT_CONFLICT`。 `POST /api/admin/plan-assignments/:id/cancel` 取消仍排队的项目并返回批次状态。
- 套餐详情「用户」标签提供选版本、搜索手选、预览、确认、逐项结果和取消。搜索逻辑与单人分配共用。版本下拉从该套餐已有快照读取，用户中心从实际发出的实例读取。

## 验证与未决事项

- 工作树无 `.dev.vars`。`npm run check` 为 0 错误、77 条警告。Pages/Node Vitest 共 19 文件、274 用例通过。
- SQLite 从迁移 0001 顺序演练至 0041，并在先完成 PR6 收缩的本地数据库重复演练。两种布局均通过外键检查。使用实际 Worker 服务和内存 SQLite 验证预览排除、101 人拒绝、排队取消、进程恢复、并发抢占、执行间账号变化、部分失败与 100 人批次分页。直接调用路由验证接单 202、重放 200、异文 409 和非法输入 400。
- 相关 Worker 测试已补充。命令 `npm test -- plan-admin plan-entitlements plan-migration plan-redeem plan-me plan-regression shares-api` 的 7 个测试文件均因 Miniflare 绑定 `127.0.0.1` 时出现 `listen EPERM` 而未运行，需在 loop2 复跑。SQLite 演练覆盖服务与路由行为，D1 和 Worker 集成仍待复跑。

P5_0040_DONE
