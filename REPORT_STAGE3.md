# 用户端四页完善 · 阶段 3

分支 `task/user-four-pages-stage3`，基底 `origin/main` `a5ba1ba`（审阅整改 PR 4 已合入；分支由 `2d7755d` 先 rebase 到 `025975b`（设计系统 PR 4），再 rebase 到 `a5ba1ba`；第二次 rebase 在 `HomePage.tsx` 冲突，取阶段 3 侧解决，见“与 PR4 的交互”），阶段 1 合并提交 `698058a`。Pi 实现约一半后限流，Codex 续跑完成复核修补与测试，协调员在沙箱外复验并修复五处问题（见“协调员复核修复”）。本报告为协调员复验版，取代 Codex 沙箱内写的初版中“未验证”的部分。

## 交付记录

| 提交 SHA | 用户角色及入口 | 测试数据 | 操作 | 预期 / 实际 | 接口结果或截图 | 回退结果 | 状态 |
| --- | --- | --- | --- | --- | --- | --- | --- |
| 见“提交记录” | 普通用户 · 首页 | 旧账号、A/B 多实例、共享成员、待激活、无套餐 | 查看并点击摘要，令 A 到期后刷新 | 旧账号 1/1，多实例 2/3，A 到期后 1/2，共享成员、待激活、无套餐均 0/0。两张卡分别跳订阅和节点 | Playwright stage1 用例 1/1（含新增首页断言） | A 到期后得到 1/2 的断言已通过 | 已通过 |
| 见“提交记录” | 普通用户 · 首页提醒 | 临期 A、待激活实例、激活过期实例 | 点击前往处理 | 文案含实例名，分别进入所属实例详情；激活过期显示“激活期限已过” | stage1 浏览器用例（临期 A、待激活均点入 `/me/plans/:instanceId`）与 stage3 模拟用例（待激活）均通过；激活过期文案为静态复核＋协调员补丁，未单独立用例 | 待复验 | 已通过（激活过期文案未单独立用例） |
| 见“提交记录” | 普通用户 · 首页公告 | 四条按接口顺序排列的公告，其中一条长标题 | 查看前三条，点击公告或全部公告 | 仅显示前三条，长标题最多两行，跳转原公告详情或列表 | stage3 模拟用例 4/4（含两行截断 CSS 断言与详情跳转） | 待复验 | 已通过 |
| 见“提交记录” | 普通用户 · 首页 | 概览或公告返回 503 | 分别打开首页 | 失败区显示错误，其他成功区继续呈现。概览失败时无替代数值 | stage3 模拟用例 4/4（overview/notices 单区失败隔离） | 待复验 | 已通过 |
| 见“提交记录” | 普通用户 · 首页 / 我的 | 默认节点、下载，另加工单 | 关闭下载、移除底栏工单 | 下载消失，首页工单和“我的”目录工单均可用 | Worker 用例（下载过滤与恢复原位）通过；stage3 模拟用例（底栏工单移除后仍可从“我的”进入）通过 | 下载恢复原位的 Worker 断言已通过 | 已通过 |
| 见“提交记录” | 管理员 · 系统设置 | 超 6 项、未知目的地、HTTP、带凭据 HTTPS、缺标题和空标题 | 发布 | 各返回 400，默认配置保持 | Worker 用例 4/4（含上述六类拒绝与默认保持） | 默认项保持的断言已通过 | 已通过 |
| 见“提交记录” | 管理员 · 系统设置 | 两个同 revision 写入，另含显式空列表 | 并发提交，再用新 revision 保存空列表 | 一次 200、一次 409，旧请求保留胜出版本。更新后用户接口返回空数组 | Worker 用例 4/4（409 体含 currentRevision/current，空列表保存后用户端返回 `[]`） | 后台可恢复默认并保存 | 已通过 |
| 见“提交记录” | 普通用户 · 快捷入口接口 | HTTPS 外链、停用项、知识库默认允许与用户拒绝覆盖 | 拉取发布配置并变更模块权限 | 外链保持原样，返回体只有发布元数据和可见项。停用或无权入口隐藏 | Worker 用例 4/4；响应含 `private, no-store` | 继承知识库权限后恢复原顺序的断言已通过 | 已通过 |
| 见“提交记录” | 普通用户 · 首页 | 昵称、用户名、头像、多套餐流量记录 | 核对字段和分区 | 昵称来自 `display_name`，缺失用用户名，头像缺失用占位。多个套餐有额度记录时只展示跳往订阅页的文案 | stage3 模拟用例（昵称＋头像断言）通过；概览与遮罩接口类型已核对 | 不涉及持久写入 | 已通过 |
| 见“提交记录” | 管理员 · 系统设置 | 草稿、另一管理员先发布、移除全部入口 | 核对保存、冲突和离开确认 | 版本独立，409 保留草稿，切换入口类型重建目标字段，启停保持顺序，支持保存空列表 | 代码静态复核＋ Worker 409/空列表用例通过；管理端浏览器交互未跑 | 手动重新载入或采用最新版本后保留草稿 | 未验证（管理端浏览器交互） |
| 见“提交记录” | 普通用户 · 订阅页 | 1 份长期有效套餐、聚合链接未签发 | 复制聚合链接后看重置按钮 | 复制签发聚合令牌后列表刷新，重置按钮出现；重置后旧链接 404、新链接可用 | user-subscriptions 用例 1/1（协调员修复复制后不刷新问题后通过，见下） | 重置流程本身已通过 | 已通过 |

## 摘要口径（来源：阶段 1 结论）

首页摘要取一次 `GET /api/me/overview` 的顶层 `nodeCount` 与 `plans.active`（同一请求时刻，复用 `EntitlementResolver`，聚合按节点 ID 去重）。`plans.active` 为有效实例数，`nodeCount` 为去重可用节点数。旧摘要 `GET /api/user/subscription` 返回真实聚合地址且可能懒签发，首页不再调用它；列表渲染走只读遮罩接口，真实地址仅由明确复制操作取得。五类样例预期与阶段 1 一致：旧账号 1/1、多实例 2/3（A 到期后 1/2）、共享成员本人 0/0、待激活 0/0、无套餐 0/0。

## 方案与实际代码复核

1. `worker/plans/me.ts` 的 `readOverview` 将同一个 `now` 交给 `readPlanSummary` 与 `EntitlementResolver`。有效订阅取 `plans.active` 的有效实例数，节点取按 ID 去重后的顶层 `nodeCount`。旧页面取遮罩接口聚合计数并可能用临期数回退，现已改用一次概览请求，错误时渲染“加载摘要失败”。
2. 原概览有 `avatarUrl` 和 `username`。参照 `MinePage/ProfileHeader` 的账号资料来源，在概览补充 `display_name`（`worker/accounts/profiles.ts` 的 `readProfileFields`），首页优先显示昵称，缺失时按用户名和头像占位分别回退。身份行只展示头像和名称。
3. 原权限 SQL 使用的 `user_permissions` 与现有表结构不符。知识库和下载入口现按 `hasEffectivePermission` 解析 `permission_defaults` 与 `user_permission_overrides`，保留管理员通行规则。下载还取全站开关，与 `/api/apps` 一致；下载另要求 `app.download` 权限。工单入口独立于底栏。
4. 原 `unifiedExpiryReminder` 只生成账号级临期文案，也受浏览器偏好控制。首页现在只用只读遮罩列表的 `packages` 构造实例提醒，明确标出套餐名并使用阶段 2 的 `/me/plans/:instanceId`。待激活直接提示，临期保留原偏好；协调员补：`activationExpired` 的实例此前无任何提醒，现显示“激活期限已过”。流量模型只有额度和加额记录，缺少实测用量和剩余额度。旧 `homeTrafficLine` 依赖同时提供已用和剩余数据，首页不再使用该来源。两个或更多套餐有独立额度记录时显示“查看各套餐用量”，各实例数据不相加。
5. 公告没有独立置顶字段，已有 `sort_order` 管理优先级。接口按 `sort_order ASC, published_at DESC, id DESC` 返回可见公告，首页沿用顺序取前三条。轮播改为链接列表，标题采用两行截断规则，公告详情沿用 `/notices?notice=<id>`。
6. 原首页读取 `/api/user/subscription`，该接口可能懒签发并返回真实聚合 URL。首页现仅保留页头“打开订阅”。完整链接及客户端选择由订阅页负责，首页省略可选的复制按钮（方案要求首页只留“查看订阅”，未保留次要复制按钮）。实现无新增签发或重置逻辑。
7. 快捷入口为空时整段收起。移动端样式设两列，外链带外跳图标、`target="_blank"` 和 `rel="noopener noreferrer"`。原管理端会将派生的站内图标写回严格校验接口，同时无法发布空草稿。现管理端读写统一使用原始条目，表单可启停、切换类型并保存空列表。条件写与审计仍在同一批次，审计只包含修订号以免持久化链接地址。首页资源分别按固定路径加载，避免订阅状态变更触发重复请求。身份键变化时账户子树重新挂载并取消旧请求。内存 API 缓存按会话变更清空，快捷入口请求绕过该缓存并使用服务端 `private, no-store`，公告快照由 `peekSessionApi` 校验当前身份。
8. 协调员补：复制聚合链接后订阅页不刷新（见“协调员复核修复”第 2 项）。另：`user-subscriptions.spec.ts` 的剪贴板授权写死 4173 端口源，非默认端口运行会超时，改为无源授权（见第 3 项）。

## 协调员复核修复（Codex 交付后，沙箱外）

1. `aria-hidden="true"` 字符串传给动态 lucide 图标组件，`npm run check` 报 4 处 TS2769。改为 `aria-hidden={true}`（`HomePage.tsx` 2 处、`HomeShortcutsSection.tsx` 3 处，含一处同模式未报错的并行修复）。修后 check 0 错误。
2. 订阅页复制聚合链接后不刷新，重置按钮不出：阶段 3 按方案去掉首页懒签发后，聚合令牌只在复制时才签发，但 `LinkActions` 复制成功后不刷新列表，`aggregate.issued` 仍为 false，`canReset` 恒假，重置按钮永不出现（阶段 2 能通过是因为旧首页访问时懒签发已建好令牌）。修复：`LinkActions` 加可选 `onCopied` 回调，取到链接后调用；聚合区传入 `onCopied={reload}`，复制/导入后重拉 `GET /api/me/subscriptions?view=account`。单份复制不受影响。
3. `user-subscriptions.spec.ts` 的 `grantPermissions` 写死源 `http://127.0.0.1:4173`，在 4176 端口跑时 `clipboard.readText()` 无权限，首个剪贴板断言 5000ms 超时。改为无源授权（与 `modal-p2`、`user-four-pages-stage2` 等用例一致）。
4. 提醒补 `activationExpired`：此前该状态的实例在首页无任何提醒，现显示“`实例名 · 激活期限已过`”并跳套餐详情。
5. `user-subscriptions.spec.ts` 的套餐区定位器 `getByRole(region, { name: 我的订阅 })` 在新基底上超时：审阅整改 PR 4（`9c73352`）把订阅页套餐区标题由“我的订阅”改为“我的套餐”，stage-2 用例的定位器随之失效。改为 `{ name: 我的套餐 }`（产品代码未动）；重跑 6/6 通过。

## 验证（协调员沙箱外复验）

| 检查 | 本分支 | 基底对照与结论 |
| --- | --- | --- |
| `npm run check`（无 `.dev.vars`） | **已通过**，0 错误、74 条警告（551 文件） | 基底 `a5ba1ba`：0 错误、76 条警告（546 文件）。差值 −2 条为首页重写去掉的两个 React Compiler 提示（`Date.now` 非纯函数与 effect 内 setState），无新增警告 |
| Vitest 全量 `npm test`（无 `.dev.vars`） | **已通过**，85 文件全部通过，701 通过、1 跳过 | 基底 `a5ba1ba`：84 文件，697 通过、1 跳过。差值恰为新增 `home-shortcuts.test.ts` 4 个用例，零新增失败 |
| Playwright `user-four-pages-stage1.spec.ts` | **已通过**，1/1（本地 D1＋vite dev 4176＋真实 Chromium，含新增首页断言） | 首次跑通前补了本地 `.dev.vars` 的两个缺口（见下） |
| Playwright `user-four-pages-stage3.spec.ts` | **已通过**，4/4（模拟接口：四段渲染、overview/notices 单区失败隔离、工单独立于底栏＋下载关闭隐藏） | — |
| Playwright `user-subscriptions.spec.ts` | **已通过**，1/1（先跑 stage1 用例初始化同一本地 D1，再跑本用例；含复制→重置→旧链接 404/新链接 200） | 首次跑通前修了剪贴板授权源与复制后不刷新两处问题（见上）；第二次 rebase 后因 PR4 改名定位器失效，修后重跑通过（见第 5 项） |

## 本地验证环境说明（供后续复验）

- `wrangler d1 migrations apply --local` 只建表不写就绪标志；浏览器用例开头自种 7 个 D1 就绪标志（与 `development/test-e2e.mjs` 同款），清 `.wrangler/state`、重应用迁移 0001–0049 后干净重跑。
- Playwright 登录须临时 `.dev.vars`（验证完删除，`git status` 确认无残留；**vitest 全量与 check 必须在不含 `.dev.vars` 的工作树跑**——`wrangler types --check` 会把 `.dev.vars` 里的键算进 `Env` 类型，导致 `worker-configuration.d.ts` 过期而 check 失败）。
- 本次 `.dev.vars` 除 `DATA_ENCRYPTION_KEY`、`SESSION_KEY`（43 字符 base64url）与 `BOOTSTRAP_SECRET` 外，还须加 `P5_REDEMPTION_FINGERPRINT_KEY`（43 字符 base64url，否则兑换码创建 503）与 `REDEMPTION_HMAC_KEYS`（`{"active":"v1","keys":{"v1":"<43 字符 base64url>"}}`，否则兑换码创建 500）。以上均为本地随机值，非生产密钥。
- `user-subscriptions.spec.ts` 用固定用户名 `unified-browser-user`，同一本地 D1 不可重跑；须先跑 stage1 用例初始化同一 D1（该用例自带 setup），再跑本用例。
- Playwright 跑在 4176 端口（4173/4174/4175 已被其他线的 dev 服务器占用），用临时配置 `development/playwright.config.temp.ts`（baseURL 4176＋`SUBPANEL_EXTERNAL_SERVER=1`，已删，不入仓）。

## 提交记录

- 单次提交（Codex 交付＋协调员复核修复）：Codex 复核修补 Pi 的代码、补测试、写报告初版；协调员沙箱外复验后修复 `aria-hidden` 类型、订阅页复制后刷新、提醒补 `activationExpired`、剪贴板授权源，并更新本报告为复验版。
- 截图：`screenshots/home-fix/`（stage3 用例生成）随本次提交入仓；`screenshots/subsc-720-pagination/` 的 4 张图由用例每次运行重生成（本次运行后已还原，不入仓，避免二进制噪音）。

## 与 PR4（审阅整改）的交互

- `HomePage.tsx` rebase 冲突：PR4 把聚合订阅区与“兑换套餐”按钮（`RedeemPlanDialog`）移到首页首屏（`HomeFrame` 的 `subscription` 槽）；阶段 3 按方案重写首页、移除首页订阅链接区与旧 `HomeDashboard`，冲突取阶段 3 侧。后果：无有效套餐用户在首页不再直接看到“兑换套餐”按钮，兑换入口仍在订阅页（页头“打开订阅”→订阅页“兑换套餐”按钮，PR4 同款组件）；方案 §2 称无订阅时“主操作可引导去已有兑换入口”，属方案内。如需在首页恢复显式兑换按钮，留给阶段 4 或后续线。
- 订阅页套餐区标题改名（“我的订阅”→“我的套餐”）导致 stage-2 用例定位器失效，已修（见“协调员复核修复”第 5 项）；产品代码未动。
- PR4 其余改动（列表状态恢复、设置就地反馈、投递详情等）未改本线文件，rebase 无冲突。

## 未验证项

- 管理端首页快捷入口的浏览器交互（409 保留草稿、空列表保存、离开确认）：仅静态复核＋ Worker 用例覆盖接口语义，未跑浏览器。
- 移动端真机布局（390px 截图为 Playwright 模拟视口，非真机）、同页面账号切换、回退演练（合 main 后为单合并提交，`git revert` 可整体回退，未演练）。
- 阶段 4（个人中心与视觉回归）保持独立交付。

## 合 main 与部署

- 合 main：分支 `task/user-four-pages-stage3`（`e15c3ed`）经临时分支快进合入 `main`，`main` 现为 `e15c3ed`；基底 `a5ba1ba`。本节由后续提交补记（报告更新本身另成一次 main 提交，不改阶段 3 的单次提交）。
- 生产 D1 备份：`wrangler d1 export subpanel-d1 --remote`，`/root/subpanel-d1-backup-20261202-stage3.sql`（331,446 字节，迁移前）。
- 迁移 0049：单文件 `wrangler d1 execute subpanel-d1 --remote --file migrations/0049_home_shortcuts.sql`（禁用 `migrations apply --remote`）；执行成功，`changed_db: true`，表数 95（迁移后），库大小 1,650,688→1,658,880 字节。
- 迁移前后计数无损：users=2、user_plans=0、p5_subscription_memberships=0、subscription_tokens=0、redeem_codes=0、redemptions=0、system_settings=43、notices=0、tickets=0、shares=0、user_entitlements_legacy=0；新表 `home_shortcuts_settings`=0 行。
- 部署：hwsg `python3 /root/subpanel-dev/redeploy_subpanel.py`，DONE；新版本 `38dbddaf-4e26-4adf-a65f-097b6854fd27`（100% 流量，2026-12-01T22:04:28Z）。
- 生产核实（2026-12-02 约 06:10 SGT）：`https://sub.warp.dpdns.org/` 200、`/home` 200、`/api/bootstrap` 200（`{"initialized":true,"user":null}`）；`https://sub.owarp.bond/` 200、`/api/bootstrap` 200。未登录：`/api/me/overview` 401、`/api/me/home-shortcuts` 401、`/api/admin/system/home-shortcuts` 401、`/api/me/notices` 401、`/api/notices` 401。

- 合 main、hwsg 部署（D1 迁移 0049 先备份生产 D1 再单文件 `wrangler d1 execute --remote --file`，禁用 `migrations apply --remote`）、生产核实结果待部署后补记。
