# 套餐管理 API

## 管理员操作手册

### 配置产品与库存

1. 在套餐管理中新建套餐，填写名称、默认时长和售价。售价输入整数美分，例如 999 表示 9.99 美元。
2. 自有节点选「静态节点」。保存后在套餐详情的「节点」页选择成员，预览节点数量与内容，确认后启用。静态套餐无需供应账户。
3. 使用上游时，先到「上游供应 → 账户」保存供应商金钥并测试连接。编辑时留空保留原金钥，填入新值可替换，替换后重新测试。核对连接状态、最近测试时间和余额，余额未知时先向上游核实。
4. 供货方式选「供应模板」，点击「创建并配置供应」，选择已有模板或新建并关联。核对账户、可选地区、流量额度、同时在线设备上限和池预算，启用模板。保存后核对预估成本与毛利（售价减预估成本），永久套餐按 30 天估算。停用关联模板可能导致无库存，切回静态时应解除关联并检查节点。
5. 在概览查看空闲槽位和填充率，再到「上游供应 → 供应池」按池核对容量与占用，在「槽位」核对用户、地区与状态，在「用量与成本」查看消耗。总空位不保证指定模板和地区有库存。需要扩容时，先检查预算，再从供应模板创建供应池。

**自动开通默认关闭。** 保持关闭时，新分配需要供应槽位会被拒绝，已有有效槽位的续期可以复用原槽位。无有效金钥不得真实开通。开启后可能向上游创建付费资源，批量发放前尤其要核对余额、池预算和人数。仅在获准承担费用后才确认开启。关闭开关不会退回已发生的费用。

### 发放与核对

- 手动发放时打开「分配套餐」，选择用户、套餐和时长。供应套餐可指定模板内地区，留空由系统自动选择。提交后核对每人的结果，开通中请等待槽位更新。
- 批量发放时多选用户。同一组共用套餐、时长和地区，地区不同请分组。界面逐人提交，可部分成功。先核对已有实例，仅重试失败项，避免重复发放。
- 需要用户自助领取时，按[兑换码说明](plan-redeem-api.md)选择用途、数量、次数和有效期。生成后立即安全保存并分别交付，列表无法找回明文。
- 续费时在用户名下选原实例续期，填写延长时长，或发续期码让用户选择目标实例。核对新到期时间。复用原槽位时地区必须一致，迁移另走[换地区申请](plan-user-api.md)。

手动、兑换、激活和续期共用分配逻辑。失败时先看 `message`，再按 `reasonCode` 排查。

| 原因 | 处理 |
|---|---|
| `invalid_region` | 重新加载地区列表，续期时核对原地区。 |
| `no_stock` | 检查模板启用状态、池容量、槽位状态和可用额度。 |
| `low_balance` | 对照新池预算检查余额，必要时在上游人工补足并复测。 |
| `auto_provision_off` | 核对账户开关和费用授权，勿反复提交。 |
| `upstream_error` | 检查金钥、连接测试和任务记录，确认没有在途任务后再重试。 |

### 从概览处理异常

在概览按类别查看异常，优先处理严重项。点击每条右侧操作直达对应对象，处理后刷新核对。

| 类别 | 直达与处理 |
|---|---|
| 开通失败 `provision_failed` | 「查看槽位」或「查看供应池」，核对失败原因、重试进度及账户连接，避免重复建池。 |
| 流量额度将满 `quota_near_full` | 「查看槽位」，核对本期用量是否达到 85%，提醒用户或核实补量需求。 |
| 供应余额不足 `low_balance` | 「查看账户」，余额耗尽或低于活跃池约一周成本时，核实上游余额并按需人工充值。 |
| 套餐即将到期 `expiring_soon` | 「查看用户」，核对未来 7 天内到期的实例，确认是否续期。 |
| 供应池已满 `pool_full` | 「查看供应池」，核对占用和其他可用池，评估扩容费用。 |
| 供应金钥失效 `key_invalid` | 「查看账户」，先排查连接测试失败原因，必要时替换金钥并复测。 |

### 分发接口

| 请求 | 请求与响应 |
|---|---|
| `POST /api/admin/distribution/grant` | 传 `userId`、`planId`，可带 `regionPreference`、`durationMode`（默认 `inherit`）及每人独立的 UUID `idempotencyKey`。首次返回 201，幂等重放返回 200。 |
| `POST /api/admin/user-plans/:id/renew` | 传 `durationSeconds`，可带 `version` 和 `regionPreference`。有地区时结果附带分发字段。 |
| `GET /api/admin/distribution/overview` | 返回在售套餐数 `onSalePlans`、有效实例数 `activeInstances`、按类别计数的 `exceptions`、`pools`、金额和 `dataReady`。 |
| `GET /api/admin/distribution/exceptions` | 返回数组，每项含 `type`、`severity`、`title`、`detail`、`target`（`kind` 和 `id`）及 `actionLabel`。 |

发放结果含 `instanceId`、`region`、`status` 和 `message`。地区可为空。区分 `active`（已发放）、`provisioning`（开通中）和 `failed`（失败，附原因码）。分配被拒时返回 409，尚未创建的实例 ID 可为空。

- `pools.total` 是池数，`freeSlots` 是空位数，`fillRate` 是总占用除以总容量的小数，0.75 表示 75%，无容量时返回 0。
- `dataReady` 表示已有供应账户。为假时供应侧零值可能是占位值，为真也需单独检查连接和余额。
- 金额字段以 `Minor` 结尾时单位均为美元分，包括售价 `priceMinor`、预估成本 `estimatedCostMinor`、毛利 `marginMinor`、余额 `balanceMinor` 和本月成本 `monthCostMinor`。未提供支付和自动充值，本月收入 `monthRevenueMinor` 为 `null`，显示「—」，不能按售价推算。
- `severity` 为 `critical`（开通失败、金钥失效或余额耗尽）或 `warning`（其余预警）。读取概览或异常时，开通失败、额度将满和低余额会触发去重的管理员站内提醒。

## 套餐定义接口

写请求使用 Cookie 会话和 `Origin` 校验。非管理员返回 `403 ADMIN_REQUIRED`。

套餐定义使用 `/api/admin/plan-definitions`。

## 集合与详情

| 请求 | 行为 |
|---|---|
| `GET /api/admin/plan-definitions?limit=&offset=&search=&status=` | 套餐列表。`search` 匹配名称、说明和备注。`status` 为 `enabled`、`disabled` 或 `archived` |
| `POST /api/admin/plan-definitions` | 创建套餐 |
| `DELETE /api/admin/plan-definitions/:id`，正文 `version` 为数字 | 归档套餐，`204` |
| `DELETE /api/admin/plan-definitions/:id/permanent` | 永久删除未被引用的套餐，`204` |

读取、修改、复制和预览同样只挂在 `/api/admin/plan-definitions` 上。

## 套餐

创建正文：`name`、`description`、`durationSeconds`（`null` 为永久）、`enabled`、`remark`、可选的 `priceMinor`。`durationSeconds` 为正整数秒，或 `null`。套餐创建时不带节点，节点在套餐详情「节点」页通过成员接口维护（见下）。

返回的套餐在原行之外包含：

- `note`：备注文本
- `status`：`archived` 优先于 `enabled` / `disabled`
- `nodeCount`：套餐 included 成员节点数
- `userCount`：未撤销实例的去重用户数
- `instanceCount`：未撤销实例数
- `stats`：`total`、`users`、`active`、`paused`、`revoked`、`expired`、`pending`

`GET /api/admin/plan-definitions/:id/preview` 返回已保存套餐的 `{ nodeCount, nodeIds }`（included 且启用的成员节点）。

`PATCH /api/admin/plan-definitions/:id` 带 `version`。版本不符为 `409 CONFLICT`。

`POST /api/admin/plan-definitions/:id/duplicate` 复制为新套餐，`201`。

`GET /api/admin/plan-definitions/:id/users` 返回该套餐的实例，并附带 `username`、`nodeCount` 和套餐摘要。

## 分配与实例

`POST /api/admin/users/:id/plans`

```json
{ "planId": "套餐 ID", "durationMode": "inherit", "idempotencyKey": "UUID", "remark": null }
```

`durationMode` 还可为 `permanent`，或 `custom` 并带 `durationSeconds` 或 `expiresAt`。每次新分配都新建实例。带 `idempotencyKey` 时，同一用户、来源 `admin`、相同 `source_id` 的已有行返回 `200` 且 `replayed: true`，不再新建。首次成功为 `201`。

套餐停用、归档或不存在时为 `409 PLAN_NOT_ASSIGNABLE` 或 `404`。时长无效为 `400 INVALID_DURATION`。

`GET /api/admin/users/:id/plans` 在 `instances` 之外返回 `aggregate`：`subscriptionUrl`（只含掩码）、`issued`、`copyable`、`nodeCount`。实例附带 `nodeCount` 和 `copyable`。

实例操作在 `/api/admin/user-plans/:id`：

| 方法 | 路径 | 作用 |
|---|---|---|
| `PATCH` | `/api/admin/user-plans/:id` | 改开始、到期或备注，可带 `version` |
| `POST` | `.../renew` | 按 `durationSeconds` 续期，可带地区偏好 |
| `POST` | `.../pause`、`.../resume` | 暂停或恢复 |
| `DELETE` | `/api/admin/user-plans/:id` | 撤销 |
| `POST` | `.../subscription-link` | 复制链接，返回 `{ token, subscriptionUrl }` |
| `POST` | `.../reset-token` | 重置链接，旧链接失效 |

聚合链接：`POST /api/admin/users/:id/aggregate-subscription-link` 与 `POST /api/admin/users/:id/reset-aggregate-token`。无法复制时为 `409 TOKEN_RESET_REQUIRED`。

## 兑换码

列表 `GET /api/admin/redeem-codes` 支持 `search` 和 `status`（`active`、`disabled`、`expired`、`exhausted`）。每条包含 `planName`。状态优先级为停用、兑换截止、次数用完，其余为有效。明文不在列表中。

`GET /api/admin/redeem-codes/:id/redemptions` 额外返回 `username`、`instanceStatus`、`expiresAt`、`planName`。

生成、停用和删除的规则见 `docs/plan-redeem-api.md`。数量仍为 1 到 100，同一管理员每小时最多 30 次生成。

## 套餐节点（成员模式唯一路径）

节点组已在节点模型重构阶段 C 删除，套餐直接包含节点：

| 请求 | 行为 |
|---|---|
| `GET /api/admin/plan-definitions/:id/nodes` | 成员、来源自动纳入规则与出站重命名 |
| `PUT /api/admin/plan-definitions/:id/nodes` | 正文 `{ includedNodeIds?, excludedNodeIds?, clearedNodeIds? }`，逐节点纳入、排除或清除关系 |
| `GET /api/admin/plan-definitions/:id/node-candidates` | 候选节点，可按地区、来源、名称筛选 |
| `PUT /api/admin/plan-definitions/:id/source-rules` | 来源自动纳入规则，可限定地区标注 |
| `PUT /api/admin/plan-definitions/:id/outbound-rename` | 订阅生成时的出站重命名 |
| `GET /api/admin/plan-definitions/:id/preview` | 已保存套餐的节点预览 `{ nodeCount, nodeIds }` |

## 已知限制

- 列表接口没有总数，客户端用满页来判断是否还有下一页
- 幂等分配只在请求前查询，不在同一批次里加锁。同一键的并发请求仍可能各插入一行
- 节点数来自 included 成员；成员表不可用时记 0，不把套餐判为失败
- 复制订阅链接会轮换 token。只展示掩码的列表不能再次取出上一次的明文
