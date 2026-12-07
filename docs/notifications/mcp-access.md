# 通知中心 MCP 接入说明（P5 终版）

> 统一通知中心重构 P5 交付物。说明管理员 MCP 客户端如何接入通知中心、可调用哪些 tool、只读与写操作的边界、密钥不可见性保证。核对口径：Admin Action 注册表 220 个操作，MCP 同构生成 220 个 tool（`development/tests/fixtures/admin-tools.json` 断言），其中通知中心类 25 个。

## 1. 接入端点与认证

- MCP 端点：`POST/GET/DELETE /mcp`（`worker/mcp/routes.ts`），OAuth 保护资源；未带合法 Bearer token 返回 401（Playwright 断言：`subpanel-mcp.spec.ts`）。
- 管理端「MCP 连接」页（`/api/admin/mcp/connections`，Admin Action `mcp_*` 系列）可创建连接、颁发 token；连接地址为 `<站点 origin>/mcp`。
- 只读 SDK 客户端（`worker/mcp/clients.ts` `sdkLoopbackClient`）用于服务端自测与 e2e；真实发送一律 mock。

## 2. 通知中心类 MCP Tool（25 个，均由 Admin Action 同构生成）

| 分组 | Tool id | 读写 |
|---|---|---|
| 事件与策略 | `notification_center_events_list`、`notification_center_policies_list`、`notification_center_policies_update` | 读 / 读 / 写 |
| 渠道 | `notification_center_channels_list`、`notification_center_channel_update`、`notification_center_channel_test` | 读 / 写 / 写（测试投递） |
| 模板 | `notification_center_templates_list`、`notification_center_template_update`、`notification_center_template_preview`、`notification_center_template_reset` | 读 / 写 / 写 / 写 |
| 投递记录 | `notification_center_deliveries_list`、`notification_center_delivery_retry` | 读 / 写（重试） |
| 生产者切换 | `notification_center_producer_modes_list`、`notification_center_producer_mode_update`、`notification_center_shadow_mismatches_list` | 读 / 写 / 读 |
| Telegram | `notification_center_telegram_webhook_register` | 写（注册 webhook，缺密钥 409 不出站） |
| 旧通知设置（兼容） | 其余 `notification_*`（连接/目标/规则/模板/测试投递等，见 `admin-tools.json`） | 沿用旧语义 |

HTTP 对应：`/api/admin/notifications/*` 前缀（P1 起）+ `PATCH /api/admin/notifications/producer-modes`（P2/P4）。旧路由 `/api/admin/system/notifications/*` 与 `/system/notifications` 前端页重定向到通知中心（P4 断言）。

## 3. 只读校验与密钥不可见

- 只读调用不产生任何真实投递：`subpanel-mcp.spec.ts` 用只读客户端列通知操作、读策略、读投递记录，并断言响应 JSON 不含任何密钥值（Bot Token / Webhook Secret / SMTP 密码只以 secret 引用名存在 `notification_channels.config`，密钥值只在 Worker secret 与出站调用中出现）。
- 写操作（策略更新、渠道更新、生产者切换、模板保存、webhook 注册）走 Admin Action 审计与幂等键，与 Web 管理端同权同果；生产者切到 `unified` 受渠道启用门禁（409）。
- 生产环境限制同 `p4-switch-runbook.md` §5：无 cron trigger 前不得把生产者切到 `unified`；MCP 切换与 Web 切换受同一门禁约束。

## 4. 验证证据

- `npm run check` 内置 `check-admin-actions.mjs` 校验 220 个 Admin Action 与 MCP tool 一致；`development/tests/worker/notification-center-p4.test.ts` 断言 MCP 三方（HTTP / Admin Action / MCP tool）一致性。
- Playwright `subpanel-mcp.spec.ts` 2/2：只读连接列操作、读策略、读投递记录、密钥不可读；无 token 访问 `/mcp` 401。
