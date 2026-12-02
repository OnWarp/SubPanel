# SubPanel「每次加载都要转圈半天」执行报告

- 分支：`task/loading-cache-slow`，基底 `origin/main` 2e60702 → rebase 到 bd71cb6
- 用户反馈：Roye 2026-12-02 13:40，首页每次加载转圈半天，怀疑加载缓存掉了
- 结论：缓存确实掉了——首页数据没有任何跨加载持久化，每次重载都要等总览等接口跑完才出摘要；另 bootstrap 每次读全量账号快照是顺手修掉的卫生问题，本地实测不是用户体感的主因

## 根因（实测定性）

1. **首页数据无跨加载缓存**：`src/app/data-cache.ts` 只是进程内 `Map`，刷新即丢。`HomePage` 的 `useHomeResource` 用 `api(path, {cache:'no-store'})` 直接等网络，总览/订阅/公告三路并行、每路本地 0.9–2.0 秒，摘要要等最慢的一路。
2. **全屏转圈卡在 bootstrap 之后**：`router.tsx` 在 `useSession` bootstrap 完成前只渲染 `正在加载`；bootstrap 之后摘要仍要等总览，三段串起来就是用户看到的“转圈半天”。
3. **bootstrap 读全量账号快照**：`GET /bootstrap` 先 `readAccounts()`——整张 users 表 + zod 逐行解析（含密码哈希），只为回答“系统是否已初始化”。已改为只查 `hasAdminUser`（`SELECT 1 … WHERE role='admin' LIMIT 1` / KV 快照 `.some`）。但本地 203 用户实测：改前匿名中位约 0.20 秒、改后约 0.28 秒，登录态两侧均为约 0.20 秒，差异在噪声内——该改动是随用户量增长才显形的卫生修复，不是这次体感改善的主因。
4. **vitest 基底的 data-cache 1 项失败是过期用例**，不是产品 bug：`/api/kb` 本来就在 `excludedPaths`（权限敏感、永不缓存），用例却期望它在相关写后仍留在缓存里。

未动：各页功能与数据口径、导航与布局、登录态；`/api/me/home-shortcuts` 仍不缓存（管理端配置入口，沿用原排除逻辑）；边缘缓存配置未动（`/assets/*` 一年 immutable、HTML `max-age=0, must-revalidate` 均正常）。

## 改动

| 文件 | 内容 |
|---|---|
| `worker/accounts/d1-repository.ts` | 新增 `hasAdminUser(db)`：`SELECT 1 … WHERE role='admin' LIMIT 1`，不带 deleted 过滤（与旧 `readAccounts` 口径一致） |
| `worker/accounts/repository.ts` | 新增 `hasAdminUser(env)`：D1 走探针，KV 读一次快照 `.some(role === 'admin')` |
| `worker/accounts/public-routes.ts` | `GET /bootstrap` 改走 `hasAdminUser` 再解析会话，不再读全量快照；响应形状与语义不变 |
| `src/app/data-cache.ts` | sessionStorage 持久化：键 `subpanel:data-cache:v1`、TTL 5 分钟、上限 200 条（淘汰最旧）、按写入身份打标签；`setPersistIdentity()` / `restorePersistedCache(identity)`（同身份且未过期才恢复，不覆盖内存）；`persistEntry()` 随 `entries.set` 写入；`invalidateCache(家族)` 同步清掉持久化副本，全量失效有意不碰持久化（恢复时按身份过滤）。全部读写 try/catch + `sessionStorage` 不存在时降级 |
| `src/app/api.ts` | `changeSession()` 在 `invalidateCache()` 后 `setPersistIdentity(identity)` + `restorePersistedCache(identity)`；`peekSessionApi()` 增加可选第三参数 `init` |
| `src/features/user/HomePage.tsx` | `useHomeResource` 改 SWR：初始值取 `peekSessionApi(path, user, {cache:'no-store'})`（命中即先渲染），随后 `api()` 照常重验证；重验证失败时保留已显示数据，仅无数据可显时置 `failed`（与 `HomeNotices` 同款）。与 `usePlanResource` 用同一 `no-store` 键变体，首页与套餐页共享同一份持久化总览 |
| `development/tests/ui/data-cache.test.ts` | 过期断言 `/api/kb` → `/api/notices` 并加注释；新增 `cross-load persistence` 3 用例（同身份跨模拟重载恢复、TTL 10 分钟过期、相关写清掉持久化副本） |
| `development/tests/worker/accounts-repository.test.ts` | `hasAdminUser` KV 用例（空快照 false、写管理员快照后 true）。D1 分支由 Playwright 时序用例端到端覆盖 |
| `development/tests/browser/loading-timing.spec.ts` | 新增（Codex 起草、我接手后补断言）：390/1440px 各冷加载与重载四组时序 + 重载断言——摘要出现时间必须早于最早完成的 `/api/me/overview` 响应结束 |

## 改前改后加载耗时（Playwright 真实浏览器，本地 vite dev）

真 before/after 对照：同一台 loop1、同一 vite（端口 4199，数据库证明：时序用户 `usr_2`/`usr_3` 落在我方 D1 文件 3585…c589.sqlite），before 用 `git stash` 切回 main 代码跑，after 为修复后。注意 4173 端口常被并行线占用，第一次 before 跑曾误中 mobile-nav 线的 vite，已作废；下表只用 4199 这一对。

| 宽度 | 加载 | 摘要出现（改前 → 改后） | 转圈结束 | 总览响应结束 |
|---|---|---|---|---|
| 390px | 重载 | 6992 → **4699 ms（−2293，−33%）** | 5499 → 4699 | 6792 → 5481 |
| 1440px | 重载 | 9993 → **4695 ms（−5298，−53%）** | 7405 → 4694 | 9406 → 6203 |
| 390px | 冷加载 | 14498 → 7615 ms（−47%） | 11689 → 6277 | 14190 → 7500 |
| 1440px | 冷加载 | 12606 → 5955 ms（−53%） | 9196 → 4056 | 11696 → 5757 |

解读：重载是干净的修复效果——改前摘要等总览跑完才出现（6992 > 6792、9993 > 9406），改后摘要在转圈一结束就出现（4699 = 转圈结束、4695 ≈ 转圈结束），总览仍在后台重验证（5 分钟 TTL + 立即重验证，不是显示过期数据）。冷加载首次访问无缓存可恢复，摘要仍等总览；冷加载两组数字差距主要来自两次跑之间盒子负载不同（改前首屏 10388 ms、改后 5320 ms），不作为修复效果 claim。

bootstrap 微基准（203 用户，vite dev，各 5 次）：改前匿名 0.19–0.28 秒（中位约 0.20）、登录态 0.11–0.21 秒（中位约 0.20）；改后匿名 0.11–0.41 秒（中位约 0.28）、登录态 0.19–0.30 秒（中位约 0.20）。本地无可测差异。

## 验证（逐项）

- `npm run check`：最终树 0 错误、74 警告（与基底一致）
- data-cache UI 套件：**43/43 通过**（原 40 项 + 新增 3 项；基底 39/40，唯一失败为上述过期用例）
- `accounts-repository` worker 用例：通过
- 直接相关单文件套件（Roye 限流令下只跑相关单测，全量暂缓）：`d1-accounts` 6/6、`session` 2/2、`setup` 3/3、`frontend-api` 5/5，全部通过
- Playwright `loading-timing.spec.ts`：改后 **2/2 通过**；改前同一用例 2 项失败，且失败点正是新增断言（摘要 9399 > 总览结束 8806；7500 > 7401），断言有效
- **全量 vitest 未跑**：Roye 2026-12-02 15:33 令杀进程、最多三条并行，全量两次被外部信号杀掉（35 分钟跑、`VITEST_EXIT=143`；重跑后我按令主动杀掉）。基底 692 通过 / 9 失败 / 1 跳过（9 项为 `plan-entitlements` 3 项 + `spa-fallback` 6 项并行负载超时）。待有空位后补跑，届时以该基底为对照

## 遗留与后续

- 全量 vitest 待补跑（见上）。
- 总览接口本身服务端耗时（本地 0.9–2.0 秒）未优化；本次用 SWR 让重载先渲染缓存，后续可另立线做服务端侧。
- 边缘情况：sessionStorage 被同源篡改导致持久化值形状异常时，`usePlanOverview` 已有 normalize 兜底进错误态；`HomePage` 摘要区直接读 `overview.plans.active`，该风险仅限同源篡改（已有该权限的脚本本就完全控制页面），未另加校验。
- 过程事故（已恢复，需协调员知晓）：共享仓库的 stash 栈是跨 worktree 的；我一次 `git stash pop` 误取了并行 UI/UX 线刚压入的 stash，把它的 7 个文件改动（`package.json`、`package-lock.json`、`src/main.tsx`、`src/styles/{app,content-ui,pages-nav,tokens}.css`）应用到了本工作树。已把这 7 个文件原样重新压回栈顶（`stash@{0}`，消息注明归属，请 UI/UX 线负责人在自己的 worktree 里取回），本线改动随后按引用弹出，无丢失。教训：多线共用同一仓库时，`stash pop` 必须先 `stash list` 核对并按引用取。
