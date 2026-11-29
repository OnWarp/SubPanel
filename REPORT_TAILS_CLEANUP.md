# SubPanel 小尾巴收尾报告

基底为 `008f1a1`，未新增迁移，未推送，未访问 404 修复工作树。

## 1. 生命周期格式报告

`classifySubscription` 读取 D1 中的平台注册表，按目录排序输出当前键名、显示名和渲染能力。Mihomo 的完整规则与 sing-box 的可选完整规则由当前渲染器决定。自动识别和无法识别的渲染器仍以 `generic` 计算节点输出。新增 D1 Vitest 用例覆盖自定义 Mihomo 平台、修改预置平台渲染器以及删除预置平台。无套接字的 Vitest 冒烟测试验证了同一分类器的渲染器选择和回退，D1 用例因 Worker 池启动受阻而未执行。当前基底没有调用 `classifySubscription` 的路由，覆盖范围为分类器本身。

## 2. 平台管理 E2E

加入 `development/tests/browser/platform-manage-e2e.spec.ts`。文件头说明了本地 D1、初始化密钥、严格模式密钥和 4173 端口。旧稿的授权夹具改为基底现行的套餐定义和分配接口，订阅令牌断言改为 43 字符 base64url。保留平台新增、重命名和删除的真实请求，以及平台操作和域名弹窗断言。

在空 SQLite 中重放迁移，确认 `0007_domain_stage.sql` 为面板与订阅各播种一个 `sub.warp.dpdns.org`，`0029_domain_bindings.sql` 将它们归并为同一域名记录、两个用途绑定。默认面板用途确有一个域名。

Playwright 可发现 3 个用例，0 个实际执行。直接启动时，现有配置从 `development/` 目录解析相对 Vite 路径而失败。改用仓库根目录启动外部 Vite 后，Cloudflare 插件在枚举网络接口时遇到 `uv_interface_addresses` 的 EPERM。Wrangler 的本地 D1 迁移也因监听 `127.0.0.1` 被拒绝而未启动。

另在 SQLite 重放中定位到全新库的 SQL 前置条件。普通迁移在 0043 因缺少 `legacy_subscriptions_archive` 停止。在 0028 后设置 PR6 就绪标记并插入仓库已有的 `docs/unified-subscription-pr6-full-NOT-EXECUTED.sql`，然后继续 0029–0043，空 SQLite 重放全部通过。此为本地夹具配方，未在真实 D1 或生产执行。可以在独立迁移副本中把该收缩步骤插在 0028 与 0029 之间，再对一次性本地库执行迁移。之后从根目录启动 4173 Vite，设 `SUBPANEL_EXTERNAL_SERVER=1` 运行该 spec，避免使用会清空本地状态的 `npm run test:e2e` 包装器。

## 3. Wrangler nonce 脱敏

保留 `observability.redact_query_string: true` 并注明由锁定版本转发。已查阅缓存的 4.156.0、4.164.0 以及锁定安装的 4.166.0 的 schema 和 CLI，三版均接受这个位置。4.166.0 的部署序列化也包含该字段，`wrangler types --check` 无未知字段警告。未取得 4.161.0 的发布包，简报中的警告未复现。官方 4.128.0 发布说明记录了该字段的引入位置。 [Wrangler 4.128.0 发布说明](https://github.com/cloudflare/workers-sdk/releases/tag/wrangler%404.128.0)

**最终状态**为锁定版本配置启用请求 URL 查询串脱敏，适用于 Cloudflare Workers Observability 日志和追踪中的域名验证 nonce。保留 `invocation_logs: false`。未部署或查询线上日志，线上生效状态未实测。

## 4. 旧订阅页空 div

全仓检索仅发现空节点本身和一条仅给其子节点排版的 CSS 规则，未发现其他引用。删除空节点及其专用规则。

## 5. 清理（协调员在 loop2 完成）

- 旧集成分支 `integ-platform-manage`：本地和远端均已核实不存在，不用删。
- 两个断链目录 `/data/workspace/subpanel-integ-broken` 与 `/data/workspace/subpanel-plan-refactor-phase7b-broken`：已抽查（关键文件 diff 全是被 plan-retire 取代的旧代码；8 个 main 外文件确系 main 提交 bca8075 删除的旧文件），已删除，loop2 释放约 1.0G。
- `/data/workspace/subpanel-uncommitted-backup` 的 8 个文件：逐个 diff 后**全部有独特内容，一个都不能删**——platform-ui 三件（`platform-settings.ts`、`platform-settings.test.ts`、`DomainSettingsSection.tsx`）含 main 从未有过的 `position` 排序功能（`validatePlatformPosition` 等，`git log -S` 在 main 历史里查无此功能）；`playwright.verify-local.config.ts` 是独立的 4186 端口本地验证配置；phase4 三份文档（`PLAN_REFACTOR.md` 273 行套餐重构方案等）在 main 里无对应文件；`integ-platform/platform-manage-e2e.spec.ts` 就是任务 2 的稿（与已取回的副本一致）。备份目录原样保留，等父代理拍板。

## 6. Playwright 截图

开启 `CLOUDFLARE_INCLUDE_PROCESS_ENV=true`，用 Wrangler 本地变量加载器验证了临时生成的 `BOOTSTRAP_SECRET`、`DATA_ENCRYPTION_KEY`、`SESSION_KEY` 均转为 Worker secret 绑定，值与进程环境变量一致。三项均使用 43 字符 base64url，无需建立 `.dev.vars`。真实 Worker 启动在网络接口检查出错，且本地 D1 迁移无法打开监听套接字。运行未到达 `/api/setup`，无法实测管理员初始化。

**新增截图 0/8。** 严格模式的桌面及 390px 深浅色 4 张、订阅页 720px 和分页的桌面及 390px 深浅色 4 张均待补拍。

## 收尾验证与提交

- `npm run check` 退出码 0。Wrangler 类型、TypeScript 和 Oxlint 均完成。Oxlint 有 78 个警告、0 个错误。全程无 `.dev.vars`。检查时临时使用同一套共享依赖的逐项符号链接，为 TypeScript 和 Vite 提供本地缓存位置，随后恢复原 `node_modules` 链接。
- 原样运行 `npm test` 全量 Worker Vitest。0 通过、0 断言失败、79 个启动错误，均为 Worker 池监听本地地址时发生 EPERM，测试体未执行。
- 无套接字验证 20 个文件、275 个测试通过，其中仓库 Node 子集 274 个，另有 1 个使用模拟编译输入的生命周期冒烟测试。
- 当前工作树的 Git 元数据在只读目录，原分支无法创建 `index.lock`。使用同一工作树生成提交，分支 `task/subpanel-tails-cleanup` 保存在本地 Git 目录 `.worktrees/tails-commit.git`。原工作树分支引用仍指向基底。预先存在的任务简报留作工作输入。

## 协调员补验（2026-11-29，直接在 loop4 exec 执行，绕过 Codex 沙箱）

- 全量 Worker Vitest：79 个文件通过，653 通过、1 跳过（共 654），133.82 秒。其中 d1-platforms.test.ts 10 个用例通过。
- 平台 E2E：3 个用例全部通过（16.4 秒）。本地 D1 按本报告配方重建：0043 暂移、应用 0001-0042、置 7 个就绪标志、执行 PR6 收缩 SQL、恢复 0043 再应用；vite 4173 从仓根启动，根路径与 /api/bootstrap 均 200。
- 截图 8/8 已补拍（user-subscriptions.spec.ts 一次运行产出）：
  - screenshots/home-fix/desktop-light.png、desktop-dark.png、mobile-light.png、mobile-dark.png（桌面 1280x720、移动 390x844）
  - screenshots/subsc-720-pagination/desktop-light.png、desktop-dark.png、mobile-light.png、mobile-dark.png
- 密钥由运行期生成（43 字符 base64url），未写入仓库；工作树无 .dev.vars；0043 已恢复，工作树除截图与本报告外干净。

## 部署修正（2026-11-29 协调员）

- wrangler.jsonc 里 Codex 加的注释行（// Wrangler from the lockfile forwards ...）已删：redeploy_subpanel.py 用 json.load 读该文件，不支持 JSONC 注释，首轮部署因此在注入 routes 前失败、生产未动。字段 redact_query_string: true 本身保留，结论不变。
