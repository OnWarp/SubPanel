# 套餐管理 404 修复报告

分支为 `task/plan-admin-404-fix`，基底为 `008f1a1`。实现：Codex@loop4（模型 gpt-6.2-sol，44,502 tokens）；沙箱外验证与提交：驱动员。

## 前端核实

用 `rg` 检查 `src/` 的路由字符串及 PUT 调用。未发现简报第 1 项所列接口的前端请求。`src/app/api.ts` 中的 `/api/account/entitlement` 与 `/api/account/plans` 仅用于缓存失效匹配。`UsersPage.tsx` 中的 `subscription-plan` 是跳转至用户订阅标签页的操作键。

确认 `PlansPage.tsx:67`、`PlanEditor.tsx:120`、`PlansPage.tsx:92` 分别请求套餐列表、新建和归档。三条路由由 `worker/app.ts` 已在 `/api/admin` 下挂载的 `adminPhase3Routes` 承接。

## 改动

- `GET /api/admin/plans` 复用 `listDefinitionsResponse`。
- `POST /api/admin/plans` 在对象含 `nodeGroupIds` 时调用 `createDefinitionResponse`。
- `DELETE /api/admin/plans/:id` 在对象含数字 `version` 时调用 `archiveDefinitionResponse`。
- 不符合新定义分发条件的 JSON 请求返回 404。未恢复旧表查询或旧写入分支。
- `plan-admin.test.ts` 覆盖新建、与 `/plan-definitions` 的列表结果一致、版本冲突、归档及旧输入拒绝；同时删掉了旧的“/plans 应 404”断言。

改动文件（共 2 个）：
- `worker/plans/routes.ts`（+17/−1）
- `development/tests/worker/plan-admin.test.ts`（+33/−3 左右，见提交）

## 验证（沙箱外重跑，全部通过）

Codex 在沙箱内验证受阻后按简报停下、未提交：
- `npm run check` 在沙箱内因 TypeScript 往共享 `node_modules/.tmp` 写构建信息文件报 `EROFS`，退出码 1，未执行 lint。
- Vitest 默认加载器写共享 `node_modules/.vite-temp` 报 `EROFS`；改 `--configLoader runner --no-cache` 后 Cloudflare 测试进程监听 `127.0.0.1` 报 `EPERM`。四个相关测试文件均未执行。

驱动员在沙箱外（instabox exec 直接跑）重跑：
- `npm run check`：CHECK-EXIT-0，78 warnings、0 errors。
- `npx vitest run --config development/vitest.config.ts development/tests/worker/plan-admin.test.ts`：初跑 6 通过、1 失败——新用例断言 `expect(plan).toMatchObject({ ...body, ... })` 含 `durationSeconds`，但定义序列化不回显该字段（既有用例的创建断言同样不含它，属测试写法错误、非路由问题）。驱动员仅改该断言为显式字段 `{ name: '兼容套餐', nodeGroupIds: [groupId], status: 'enabled', version: 1 }` 后重跑：7/7 通过（含新建、列表与 /plan-definitions 结果一致、版本冲突 409、归档 204、旧输入 404）。
- `npm run check` 改断言后重跑：CHECK-EXIT-0，78 warnings、0 errors。
- `git diff --check` 通过。

## 提交

提交哈希以集成后 main 为准，见协调员报告。
