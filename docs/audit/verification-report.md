# Phase 1 验证报告

## 验证方法

1. **代码实查**：逐文件扫描 `src/`（221 个文件）、`worker/`（250 个 ts）、`shared/`（9 个模块）、`migrations/`（59 up + 4 down）、`development/tests/`（vitest 129 + Playwright 61）。由三个并行子代理分别承担前端、后端、数据与测试子树扫描，主会话对关键接线文件（router.tsx、app.ts、admin actions registry、mcp transport/routes、wrangler 配置、index.ts scheduled）逐行复核。
2. **运行验证**：`npm run check`（wrangler types + 3 个 admin 盘点脚本 + tsc -b + oxlint）。未跑 vitest（简报未要求，且需先删 `.dev.vars`；本阶段为纯文档改动）。
3. **不以历史报告作证**：所有状态判定均来自本次实查；历史 `REPORT-*.md` 未被用作功能完成凭证。

## 抽查计数（与代码实查一致）

| 指标 | 实查数 | 方法 |
|---|---|---|
| 前端路由 `<Route path>` | 50 | 数 router.tsx Route 条目（含嵌套与 `*`） |
| 后端路由注册（严格 5 方法 + `.on([...])`） | 324，其中已挂载 299 | grep 各路由文件；扣除未挂载的 templates/routes.ts 21 + backfill-routes.ts 4 |
| Admin Action | 204 | `defineAdminAction({` 调用计数；registry 构建时重名抛错 |
| MCP Tool | 204（与 action 1:1） | transport.ts tools/list 直接映射 registry |
| 迁移文件 | 59 up（0001–0060 缺 0013）+ 4 down | ls migrations |
| 生产业务表 | 约 135 | CREATE TABLE 去重 146，扣除约 11 个迁移暂存表 |
| vitest 测试文件 | 129（worker 107 / ui 15 / node 4 / controls 3） | find development/tests |
| Playwright spec | 61 | find development/tests/browser |
| scheduled 处理器 | 9 个 waitUntil + 1 个 queue 消费者 | worker/index.ts + wrangler.jsonc queues |

## `npm run check` 结果

- 命令：`npm run check`（node_modules 已存在，未重新 install）
- 结果：**通过（exit 0）**。wrangler types、check-admin-actions、check-admin-executor-boundary、check-admin-permission-expansion、tsc -b 全部通过；oxlint 输出 84 warnings / 0 errors（均为既有 react-hooks 提示，与本次文档改动无关）。

## 验收自查（对应简报 §验收）

- 清单覆盖全部 11 项扫描范围：前端路由/导航/交互组件见 frontend-backend-matrix；API Client 见该文件 §3；后端路由、Admin Action、MCP、用户功能设置注册表（shared/user-settings-registry.ts，5 段 20+ 项）见 admin-mcp-matrix 与 feature-inventory；DB schema/迁移、定时任务、测试见 feature-inventory 计数与 data-test-scan 清单。
- `issues.md` 8 项问题每项均有代码位置与 grep/对比验证路径。
- 本报告写明验证方法为代码实查 + `npm run check`，未引用历史开发报告。

## 已知局限

- 计数为静态 grep/枚举结果，Hono 路由中若有动态拼接路径未覆盖（实查未发现）。
- 未运行 vitest/e2e；盘点型测试（admin-route-inventory、admin-permission-expansion）本身存在且被 check 脚本纳入，但本阶段未执行测试套件。
- ISSUE-04（生产缺 crons）与 ISSUE-08（MCP client 白名单）需要产品/部署配置确认，代码内无法完全证实或证伪。
