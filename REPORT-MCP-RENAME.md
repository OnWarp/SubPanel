# 报告：管理端「Agent 接入」改名叫 MCP

分支 `task/mcp-rename`，基底 main `aaba780`。只改面向用户的显示文案，路由、API 路径、工具 id、环境变量、代码标识符、文件名全部未动。

## 改动明细

| 文件 | 位置 | 改动 |
| --- | --- | --- |
| `src/app/navigation.ts` | 侧边栏 tab | label `Agent 接入` → `MCP`（`/system/agent` 路径不变） |
| `src/features/system/AgentAccessSection.tsx` | 加载失败提示 | `无法加载 Agent 接入设置` → `无法加载 MCP 设置` |
| `src/features/system/AgentAccessSection.tsx` | 页面标题 | `<Section title="Agent 接入">` → `MCP` |
| `src/features/system/AgentAccessSection.tsx` | 开关标签 | `启用 Agent 接入` → `启用 MCP` |
| `worker/mcp/admin-actions.ts` | `agent_connections_list` 描述 | `读取 Agent 接入开关、…` → `读取 MCP 开关、…`（其余表述原样保留） |
| `worker/mcp/admin-actions.ts` | `agent_service_update` 标题 | `设置 Agent 接入开关` → `设置 MCP 开关`（工具 id 不变） |
| `development/tests/browser/subpanel-mcp.spec.ts` | 开关选择器 | `getByRole('switch', { name: '启用 MCP' })`，与标签同步 |
| `development/tests/fixtures/admin-tools.json` | 生成物 | 由 `node development/scripts/check-admin-actions.mjs --write-tools` 重新生成（204 个动作校验通过，diff 恰为上述工具标题/描述两处），未手改 |
| `development/tests/fixtures/admin-write-parity-stage3-r2.md` | 对照表行 | 行首写操作名 `设置 Agent 接入开关` → `设置 MCP 开关`，行内工具 id `agent_service_update` 不变 |
| `development/screenshots/subpanel-mcp/*` | 截图 | subpanel-mcp.spec.ts 本次运行再生，展示改名后的界面 |

未动的部分（按要求核实）：路由 `/system/agent`、API `/api/admin/system/agent`、工具 id（`agent_service_update`、`agent_connections_list` 等）、环境变量、代码标识符、文件名。其余含「Agent」的工具标题（查看/管理 Agent 连接、查看/确认 Agent 审批）指连接与审批对象本身，非「Agent 接入」页面名，按简报清单不在本次范围。

## 英文 i18n 检查

全仓检索 `Agent Access`（src/worker/shared/gateway/scripts/public，含 *.ts/*.tsx/*.json/*.js）：无任何出现。仓库本身无 i18n/locales 文件（界面文案硬编码中文），故无英文侧改动。

## 验证结果（基底 aaba780 之上全绿）

| 项目 | 结果 |
| --- | --- |
| `npm run check` | 通过。wrangler types + 三个 admin 校验脚本 + tsc -b + oxlint，0 错误（84 条为基线已有的 lint 警告，非本次引入） |
| `npm run check:patterns` | 通过（`check-page-patterns: 通过，未发现不符合模板的改动`） |
| 受影响单测（mcp-admin-stage3 / mcp-stage2 / admin-permission-expansion） | 3 个文件 23 用例全部通过 |
| 全量 vitest（无 `.dev.vars`） | 112 个测试文件全部通过：868 passed，1 skipped，0 failed，退出码 0。运行前确认 `.dev.vars` 不存在（工作树本就没有，无需删除） |
| Playwright `subpanel-mcp.spec.ts` | 2 passed（11.3s），退出码 0。vite dev 起在自由端口 4370（避开 4173/4180），`SUBPANEL_EXTERNAL_SERVER=1` + `PLAYWRIGHT_BASE_URL`，D1 重置+迁移+就绪标志与 test-e2e.mjs 同流程；`.dev.vars` 由脚本临时生成、跑完即删，密钥未入仓 |

## 说明与假设

- Playwright 复用项目 e2e 流程（wrangler d1 migrations apply + system_settings 就绪标志 + .dev.vars 临时密钥），仅把 vite 端口参数化为 4370；未改动仓库内 e2e 脚本。
- 验收「无残留 Agent 接入」：源码/测试/fixture 范围内 `Agent 接入` 已全部清除（仅历史报告/设计文档 BRIEF.md、REPORT-MCP-STAGE*.md、DESIGN-MCP.md 中的历史记载保留，属过往记录非用户界面）。
- 本次未合 main、未部署，按指令止于分支推送。

DONE-MCP-RENAME
