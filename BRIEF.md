# 简报：Agent 接入改名叫 MCP

## 任务

把管理端「Agent 接入」改名叫「MCP」。只改面向用户的显示文案，功能、路由、接口、标识符不动。

## 已查到的出现位置（2026-12-06 23:13 实查，基底 main aaba780）

- `src/app/navigation.ts:54`：侧边栏 `{ to: '/system/agent', label: 'Agent 接入' }` → label 改成 `MCP`
- `src/features/system/AgentAccessSection.tsx:160`：`无法加载 Agent 接入设置` → `无法加载 MCP 设置`
- `src/features/system/AgentAccessSection.tsx:230`：`<Section title="Agent 接入">` → `MCP`
- `src/features/system/AgentAccessSection.tsx:231`：`<Switch label="启用 Agent 接入"` → `启用 MCP`
- `worker/mcp/admin-actions.ts:31`：工具描述里的 `Agent 接入开关` → `MCP 开关`（表述顺一下）
- `worker/mcp/admin-actions.ts:60`：工具标题 `设置 Agent 接入开关` → `设置 MCP 开关`
- `development/tests/browser/subpanel-mcp.spec.ts:120`：选择器 `getByRole('switch', { name: '启用 Agent 接入' })` 随标签同步改
- `development/tests/fixtures/admin-tools.json`：由注册表生成，**用项目工具重新生成，不要手改**
- `development/tests/fixtures/admin-write-parity-stage3-r2.md`：提及旧名的表格行随之更新

## 不动的部分

- 路由 `/system/agent` 不动（不改路径、不加跳转）
- API 路径 `/api/admin/system/agent` 不动
- MCP 工具 id（`agent_service_update` 等）不动
- 环境变量、代码标识符、文件名不动
- 另查英文 i18n 里有无 `Agent Access` 字样，有则同步改成 `MCP`

## 验收

- 管理端侧边栏显示 `MCP`，点进去页面标题、开关标签、提示文案都是 `MCP`，无残留 `Agent 接入`
- `npm run check` 0 错误、`npm run check:patterns` 通过、受影响单测通过、全量 vitest 通过（删 `.dev.vars` 再跑）、Playwright subpanel-mcp.spec.ts 通过

## 执行要求

- 分支 `task/mcp-rename`，基底 main aaba780
- 引擎：loop1 上 Vibe CLI GLM 5.3（`--model zai-glm-5-3`，`--max-turns 400 --yolo`），派活前先验 PONG；不要 `--resume`
- 做完走独立复验 → `--no-ff` 合 main → 部署 → 生产核实 → 回本聊天（SubPanel UI更新）简洁汇报
- 近回合上限时在干净的点停下、更新报告、WIP 提交＋推分支再停
- 合 main 用 `git worktree add --detach origin/main`；推送带 `GIT_SSH_COMMAND="ssh -i ~/.ssh/subpanel-deploy -o IdentitiesOnly=yes"`；提交邮箱用 noreply 地址 92413270+chuyiyue@users.noreply.github.com；禁止 `git add -A`，逐个文件 add
- Vibe CLI 按量计费，不用等额度、不用等重置。运行代码、推送代码无需再向 Roye 要授权，自己批准自己；红线不变：删库、换账号、动生产数据仍要先问
