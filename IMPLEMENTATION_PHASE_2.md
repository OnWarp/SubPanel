# 阶段 2 · 第二步实现记录

## 文件

- `worker/accounts/permissions.ts` 公开阶段 1 单键解析器的通用查询入口，沿用覆盖优先和缺失行拒绝语义。
- `worker/accounts/feature-access.ts` 按会话角色及用户 ID 检查权限，复用审计接口记录拒绝，并设置 `private, no-store`。
- `worker/shares/routes.ts` 仅在自助新建路由接入 `share.create`。
- `worker/kb/routes.ts` 在用户侧列表、文章详情和搜索接入 `knowledge.read`。
- `worker/apps/routes.ts` 在应用列表和详情接入 `app.download`，保留兼容空列表及全局关闭时详情的 404。
- `src/app/data-cache.ts` 将用户知识库和应用 API 排除出客户端响应缓存。
- `src/app/router.tsx` 为知识库列表和文章详情接入路由守卫。
- `src/features/kb/KbAccess.tsx` 等待知识库 API 确认访问，并展示加载及错误状态。
- `src/features/kb/kb-visibility.ts` 为知识库入口和路由守卫获取最新的 API 判定及列表。
- `src/features/kb/KbPage.tsx` 使用守卫提供的列表，并在搜索被拒绝时隐藏知识库内容。
- `src/features/kb/KbArticlePage.tsx` 在文章详情请求成功后展示正文。
- `src/features/apps/downloads-visibility.ts` 让首页和「我的」下载入口等到应用列表 API 确认开启后显示。
- `src/features/apps/AppsPage.tsx` 根据应用列表的最新响应显示或清除外链。
- `src/features/user/MinePage.tsx` 按知识库 API 判定显示「帮助与支持」中的知识库入口。
- `development/tests/worker/helpers.ts` 增加权限覆盖和拒绝审计的测试辅助函数。
- `development/tests/worker/shares-api.test.ts` 覆盖自助新建权限、审计、既有链接及管理员创建。
- `development/tests/worker/kb.test.ts` 覆盖三条知识库路由的权限、审计和管理员访问。
- `development/tests/worker/apps-api.test.ts` 覆盖应用列表和详情的权限、审计、管理员访问及全局关闭。
- `development/tests/browser/user-perm-phase2.spec.ts` 增加一条用例检查撤权前后的入口、直达路由、正文和外链。
- `IMPLEMENTATION_PHASE_2.md` 记录实现范围、验证结果和交付阻塞。

## 验证

- `npm run check` 成功，0 错误、77 条警告（协调员在 loop1 沙箱外复跑一致）。
- 全量 Vitest（协调员在 loop1 沙箱外复跑）：**79 文件全部通过、657 通过、1 跳过**，exit 0；main 基线对照见下。
- Playwright（协调员在 loop1 沙箱外复跑，手动起 vite 4173，不走 test-e2e.mjs）：新增用例 `checks feature access before showing member entry points, articles or download links` **1/1 通过**（6.4s）。
- 使用 Node SQLite、0036 权限表和真实 Hono 权限门运行 3 条独立冒烟用例，3 条通过，覆盖默认放行、覆盖优先、管理员访问及脱敏后的审计路由模板。
- `git diff --check` 通过。全程无 `.dev.vars`，已清理验证生成的本地状态，未创建临时管理员数据。

## 协调员复验（2026-11-30，loop1，沙箱外）

- Codex 在 `-s workspace-write` 沙箱内跑全量 Vitest 得 0 条（79 池启动错误，`listen EPERM`）且 Playwright 0 条，原因是沙箱禁本地监听；**不是代码问题**。协调员在沙箱外直接跑，全部通过（见上）。
- 全量 Vitest 基线对照：干净 main f22291e 同配置复跑：79 文件、654 通过、1 跳过。657 − 654 = +3（新增 3 例全过），0 回归。
- 本地 D1 全新库 `migrations apply --local` 在 0043 失败：`no such table: legacy_subscriptions_archive`。0043 读该表，但没有任何迁移创建它（只有生产形态库里才有）。**这是 main 已有问题，与阶段 2 无关**（阶段 2 未改任何迁移）。本地 E2E 用空 stub 表绕过：先 `CREATE TABLE legacy_subscriptions_archive (...)` 再 apply，0043 即 ✅（空库 backfill 插 0 行）；该 stub 只存在于本地 `.wrangler/state`，不进仓库、不影响生产。
- test-e2e.mjs 启动时会 `rmSync(.wrangler/state)`，会清空本地 D1；本次 E2E 按阶段 1 的做法手动起 vite（4173）＋直接跑 playwright，绕过该清理；跑完已停 vite、清掉本地 state。
- `.git` 只读是 Codex 沙箱内的挂载限制，沙箱外 `.git` 可写；提交与推送由协调员在沙箱外完成。

## 未做事项

- 本次范围以决策稿的已定范围为限。历史分享管理与访问、管理员代建及后台路由继续使用既有规则，`LAST_ADMIN` 保护沿用现有逻辑。私有知识库分类、附件、ACL、文件代理、签名 URL 和订阅权限执行留在本次范围之外。
- 本次沿用 0036，决策稿及订阅、兑换和令牌数据未改动。
- 仓库身份为 `chuyiyue` / `92413270+chuyiyue@users.noreply.github.com`。沙箱将 `.git` 挂载为只读，显式 `git add` 无法创建 `.git/index.lock`，暂存及提交未完成。未推送。

## 已知风险

- 权限撤销在下一次受保护的 API 请求时生效，已打开且没有发出新请求的页面不会实时刷新，已获取的外站链接继续由源站控制。
- 审计采用尽力写入，D1 审计写入失败时继续返回预定的拒绝响应。
- 完整 Worker 和浏览器回归仍待具备本地监听权限的环境验证。

IMPLEMENTATION_DONE
