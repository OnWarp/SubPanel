# 通知策略优先级模型（policy priority）

口径变更：Roye 2026-12-07 23:44 定。原方案 §5 的四档策略模式（disabled / opt_in / opt_out / required）被推翻：管理员不需要四档权限逻辑，只需要设置优先级；用户端是否启用由用户自己设置，用户端默认不启用非必要通知。P2 已上线的四档下拉框随之改为三档。

## 模型

每事件 × 渠道一个优先级，三档：

| 优先级 | 含义 | 用户端表现 |
| --- | --- | --- |
| `required`（必达） | 始终投递，用户不可关闭；事务性消息（验证码、密码重置等）固定必达 | 显示为已开启且锁定 |
| `optional`（普通） | 是否投递由用户偏好决定，**默认关闭** | 用户可自行开关，初始为关 |
| `disabled`（停用） | 不投递，后端拒绝投递与修改 | 不出现在用户端 |

后端解析（`worker/notifications/core/policy.ts` `resolvePolicy`）：渠道全局关闭 → 拒绝；`required` → 直接投递；`optional` → 查 `notification_preferences`，`opt_in` 行投递、无行或 `opt_out` 行拒绝；`disabled` → 拒绝。管理员将一格设为停用时立即取消该组合的待投递任务；用户 API 无法绕过必达的锁定（409）与停用的隐藏（列表不返回、写入 409）。

## 四档 → 三档映射（0064 迁移执行）

- `disabled` → `disabled`
- `required` → `required`
- `opt_in` → `optional`
- `opt_out` → `optional`

实现（`migrations/0064_notification_policy_priority.sql`）：`notification_policies` 重建为带 `priority` 列的表；原 `mode` 列保留为废弃的回滚备份（新写入按 `optional → opt_out`、`required → required`、`disabled → disabled` 镜像，见 `legacyModeMirror`），与 0062「旧表不动作回滚备份」纪律一致，P4 清理时再删。迁移可重跑：重跑对同一组行产出相同结果。

## 用户偏好迁移

偏好表 `notification_preferences` 的行值语义不变：`opt_in` 行 = 用户明确开启，`opt_out` 行 = 用户明确关闭。变化只在缺省语义：

- 旧模型：`opt_out` 策略下无行 = 隐式订阅（开）。
- 新模型：`optional` 下无行 = 默认关闭（用户端默认不启用非必要通知）。

因此**迁移不改任何偏好行**（0 行变更）：隐式开启的用户自动落到默认关闭；用户明确保存过的偏好行（无论开或关）原样保留并继续生效。影子对比期，这一差异会以 legacy `send` vs unified `skip`（`not_opted_in`）的分歧记录出现在影子表里，供切换（P4）前复核。

## 接口变化

- `PATCH /api/admin/notifications/policies`：入参 `priority ∈ {required, optional, disabled}`；旧四档值（opt_in/opt_out 或 `mode` 字段）返回 400。
- `GET /api/admin/notifications/events`、`GET .../policies`：策略字段由 `mode` 改为 `priority`。
- 用户偏好接口 `GET/PUT /api/me/notifications/preferences` 语义不变（`mode ∈ {opt_in, opt_out}`），仅缺省值逻辑变化：`optional` 项缺行即关。`required` 项写入返回 409（POLICY_REQUIRED），`disabled` 项 409（POLICY_DISABLED）且不出现在列表。
- Admin Action（`notification_center_policies_update` 等）随 HTTP 接口同步。

## 界面

- 管理端「通知策略」矩阵：每格三档选择（必达 / 普通 / 停用），默认普通；事务性行固定显示「必达（不可关）」。样式向权限授权表靠拢：紧凑行、清晰列头、少解释文字。
- 用户端「账户设置 → 通知偏好」：必达项已开启且锁定；普通项默认关、可开关；停用项不出现。
- Telegram 列（P3 并行线）合入后由收尾协调员将同一选择器扩展到该列。

## P5 补记：管理员受众事件的默认优先级（已定 required，迁移 0066 执行）

`plan.created` 与 `user.registered` 的受众是管理员（`audience: 'admin'`，`worker/notifications/core/events.ts:28,39`），用户偏好 API 本来就拒绝这两类事件（不出现在矩阵、写入 404，`core/routes.ts:164,188`；P5 测试 `notification-center-p4.test.ts` 明确断言）。而 23 行策略种子（0062/0063/0065）全部是 `optional`，语义是「无偏好行 = 默认不投递」——因此生产上若无管理员手动把这两类组合在矩阵里设为 `required`，管理员通知将默认不投递。

**已定：设为 `required`（必达）**。Roye 2026-12-08 01:30 回「继续做」批准。迁移 0066（P5 收尾）把这两类事件的 6 行策略（inapp/email/telegram）改为 required，mode 同步镜像为 required；其余 17 行策略不变。
