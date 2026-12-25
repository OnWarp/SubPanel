# 套餐管理 API

阶段 5 的管理端接口。用户兑换仍见 `docs/plan-redeem-api.md`。写请求使用 Cookie 会话和 `Origin` 校验。非管理员返回 `403 ADMIN_REQUIRED`。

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

创建正文：`name`、`description`、`durationSeconds`（`null` 为永久）、`enabled`、`remark`。`durationSeconds` 为正整数秒，或 `null`。套餐创建时不带节点，节点在套餐详情「节点」页通过成员接口维护（见下）。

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
| `POST` | `.../renew` | 按 `durationSeconds` 续期 |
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
