# 用户端四页阶段 2 订阅及节点

工作分支 `task/user-four-pages-stage2`，基底 `origin/main`。本报告由执行代理写成：Codex 在实现中途撞上用量上限退出，剩余收尾（验收用例补丁、沙箱外验证、报告、提交、推送）由执行代理直接完成，详见“执行经过”。

## 分支与提交

| 提交 | 内容 |
|---|---|
| `6333a01` | 用户端四页 阶段 2：订阅聚合/单份复制与节点双视图（Codex 实现，14 文件，+790/−71） |
| `dc701eb` | 验收补丁提交 | 验收用例补丁：补 `/api/setup` 初始化、Origin 请求头、FormSelect combobox 点选；user-subscriptions.spec.ts 跑出的 6 张基准截图更新 |
| 本提交 | 本报告 |

基底：`9e01503`（合并移动端导航测试债收尾后；开工时为 `7e436de`，实现后 rebase 到 `9e01503`，无冲突）。
阶段 1（`task/user-four-pages-stage1`）截至推送时仍未合入（远端无此分支；loop1 本地提交 `f42bda4` 未推）。本线未引入阶段 1 的任何代码与口径结论。

## 执行经过（与简报的偏差）

- Codex（loop1，gpt-6.2-sol）实现完成度很高：订阅页、节点页、服务端 node-browser、两组 vitest 用例、新 Playwright 用例均已写好。写报告前撞上用量上限退出（`You've hit your usage limit… try again at 8:24 PM`，142,085 tokens），`codex exec resume` 复验同样报限额，确认无法续跑。未尝试换引擎：剩余工作是验收与收尾，执行代理直接接手更稳。
- 验收发现新 Playwright 用例有两处缺陷，均已由执行代理修复（不是实现代码的问题）：
  1. 缺 `/api/setup` 初始化：用例直接调 `/api/login`，未初始化的系统返回 403。按既有 `admin-groups.spec.ts` 模式补 `GET /api/bootstrap` → 未初始化时 `POST /api/setup`（`setupSecret` 取 `process.env.BOOTSTRAP_SECRET`）。
  2. `selectOption` 用在 FormSelect 上：FormSelect 是自定义 combobox（`role=combobox` 的 button），不是原生 select。改成点开 trigger 再点 `role=option`（`按订阅`），与既有用例写法一致。
  3. 同一原因：API 请求须带 Origin 请求头（无 Origin 时写接口返回 403），`send` 助手改为统一带上。
- 4173/4174 端口当时被并行线（设计系统 PR 2/PR 3 的 vite）占用，Playwright 改跑 4175＋临时配置 `development/playwright.stage2.config.ts`（跑完已删）。user-subscriptions.spec.ts 里剪贴板授权 origin 写死 4173，跑时临时改 4175、跑完已用 `git checkout` 还原（`git status` 确认干净）。
- Playwright 登录按 2026-12-02 测试债收尾线教训：临时建 `.dev.vars`（与测试进程同一套 43 字符 base64url 密钥：BOOTSTRAP_SECRET、DATA_ENCRYPTION_KEY、SESSION_KEY），验证完已删除并 `git status` 确认无残留。注意：带 `.dev.vars` 时 `npm run check` 会在 `wrangler types --check` 失败（类型 hash 不一致），check 须在删掉它之后跑——已照此执行。
- 本地 D1 每次重跑前清 `.wrangler/state`、重应用迁移 0001–0048、重插 7 个 ready 标志，与 `development/test-e2e.mjs` 的隔离方式一致。

## 做了什么（按简报逐项）

### 订阅页（方案 §3）

- 首屏固定聚合订阅：新组件 `src/features/delivery/PackageSubscriptions.tsx`，显示“聚合订阅”、有效份数、去重节点数、遮罩地址，主操作“复制聚合链接”，次操作“导入客户端”，一句话“包含当前账号所有可用订阅的节点”。一份订阅也维持相同结构。
- 其下“我的订阅”：一份套餐实例一行，名称、状态、到期/激活时间、节点数、“复制单独链接”；可用项排前、同状态按临期优先、过期项默认折叠进 `<details>`；同名套餐用日期＋实例短标识（前 8 位）区分；手机操作放第二行（CSS `.stage2-package-actions`）。
- 情形处理：有效且可交付、待激活（显示激活条件与截止时间、聚合区同时给原因 `activationRequired`）、已暂停/过期/撤销（沿用服务端列表语义，撤销实例移除）、有效但暂无节点（“套餐有效，暂无可用节点”）、缺主域/令牌不可恢复/请求失败（具体文案＋重试/恢复入口；复制以真实地址取得且剪贴板写入成功为准，浏览器拒绝时弹手动复制对话框）。
- 直接复用已有接口：`GET /api/me/subscriptions?view=account`（新增 `view=account` 全量视图；默认分页不变）、`POST /api/me/subscriptions/copy`（`instanceId: null` 聚合、具体 id 单份）。列表渲染不触发签发；遮罩地址不当真实地址；真实地址不进日志/缓存/错误文案。聚合与单份共用同一已验证订阅主域；不因界面改版签发或重置令牌。
- 旧分支回退保留：无自有实例的账号（`ownsInstances=false`）继续走原统一订阅页；legacy 分支保留；`GET /api/user/subscription/presentation` 新增端点只返回展示所需的 `ownsInstances`、导入平台、分享开关。
- 订阅详情页“查看节点”：`MyPlanDetailPage` 对 active 实例加链接到 `/nodes?view=subscriptions&instance=…`。

### 节点页（方案 §4）

- 页头“我的节点”＋去重总数；工具行“全部节点 / 按订阅”切换（FormSelect combobox）＋名称搜索；协议筛选放“更多筛选”次级位置。
- 全部节点（默认）：稳定节点 ID 去重，列为节点名、协议、所属订阅；多来源显示首个名称及“另 N 份”可展开；桌面 DataTable，手机协议和归属放名称下方；行 key 由数组下标改为稳定节点 ID。
- 按订阅：每份有效实例一个分区（套餐名、匹配数、节点），共享节点可出现在多个分区，分区数之和可大于总数；多分区先收起，点开时加载本组；从订阅详情进入定位对应实例。
- 搜索与空态：搜索作用于当前视图，分组显示各自命中数；无命中提供“清除筛选”；无订阅 / 有效但无节点 / 读取失败分别展示。
- URL 查询参数：视图、查询、所选实例写入 URL，返回页面可恢复，筛选改变时重置游标。
- 服务端：新增 `worker/plans/node-browser.ts`（查询解析＋投影，游标为 `[displayName, id]` 稳定排序、搜索在分页前执行、权限由 `EntitlementResolver` 先算再分页）；新接口 `GET /api/user/subscription/node-browser`；`EntitlementResolver` 返回新增 `nodeIdsByInstance`（只加字段，不改原有解析）。

### 测试

- vitest 新增 2 用例（`development/tests/worker/plan-entitlements.test.ts`）：只读投影不签发凭据＋聚合/单份复制作用域对照（A/B 到期后聚合与 B 仍可用）；节点浏览去重、实例匹配、稳定游标、空态、越权 404、非法游标 400。
- Playwright 新增 `development/tests/browser/user-four-pages-stage2.spec.ts`（验收样例全流程，见下）。
- `development/tests/browser/user-subscriptions.spec.ts` 适配：按钮名改为“复制聚合链接”、路由拦截改到新 `view=account` 接口、分页 mock 补 `expiresAt`、区域名改为“我的订阅”。

## 验证结果

| 检查 | 结果 |
|---|---|
| `npm run check`（无 `.dev.vars` 工作树） | **已通过**，0 错误、78 警告（与基底警告数一致） |
| vitest 全量 | **已通过**，84 文件、695 通过、1 跳过（基底 693 通过＋1 跳过，差值恰为新增 2 用例，零新增失败） |
| Playwright `user-four-pages-stage2.spec.ts` | **已通过**，1/1（本地 vite 4175、干净 D1、Chromium 真实浏览器） |
| Playwright `user-subscriptions.spec.ts` | **已通过**，1/1（先经 API 初始化管理员；剪贴板 origin 临时改 4175，跑完已还原） |
| 新 spec 用 TypeScript 独立检查 | **已通过**，0 错误 |
| `git diff --check` | **已通过** |

基底对照说明：`user-subscriptions.spec.ts` 单独跑在 main 上也会失败——它没有自初始化步骤，未初始化的系统上 `/login` 会跳到初始化页。这是既有测试隔离缺口，不是阶段 2 回归（main 上该文件同样无 setup 步骤，已核对 `9e01503` 版）。本次验证先用 API 初始化管理员后再跑，通过。

## 交付记录

测试数据（Playwright 新用例）：合成账号 `stage2-browser-user`，A＝N1、N2，B＝N2、N3；vitest 用例用合成数据（节点名 Same / Same (2) / Third 的去重对照）。回退结果：工作树可 `git checkout` 回基底；本地 D1 为一次性测试状态，不涉生产。

| 提交 SHA | 用户角色及入口 | 测试数据 | 操作 | 预期 / 实际 | 接口结果或截图 | 回退结果 |
|---|---|---|---|---|---|---|
| `6333a01` | 普通用户，订阅页 | A＝N1、N2，B＝N2、N3 | 复制聚合链接 | 聚合输出 3 个 / 实际 N1、N2、N3 | **已通过**。Playwright `user-four-pages-stage2.spec.ts` 1/1；vitest 复制作用域用例通过 | 未验证（本地测试状态） |
| `6333a01` | 普通用户，订阅页 | 同上 | 复制 A 单独链接 | 输出 N1、N2，不含 N3 / 实际一致 | **已通过**。同上 | 未验证 |
| `6333a01` | 普通用户，订阅页 | 同上 | 复制 B 单独链接 | 输出 N2、N3，不含 N1 / 实际一致 | **已通过**。同上 | 未验证 |
| `6333a01` | 普通用户，节点页“全部” | 同上 | 打开 /nodes | 3 行，去重，N2 行显示“另 1 份” / 实际一致 | **已通过**。同上 | 未验证 |
| `6333a01` | 普通用户，节点页“按订阅” | 同上 | 切换按订阅，展开 A、B | 两组各 2 行，N2 同时出现在两组 / 实际一致 | **已通过**。同上 | 未验证 |
| `6333a01` | 普通用户，节点页搜索 | 同上 | 搜 `missing`，再清除筛选 | 无匹配空态＋“清除筛选”；清除后恢复 / 实际一致 | **已通过**。同上 | 未验证 |
| `6333a01` | 普通用户，订阅详情→节点 | 同上 | 点 A 的“查看节点” | URL 带 `instance=A`，A 分区展开 / 实际一致 | **已通过**。同上 | 未验证 |
| `6333a01` | 普通用户，订阅页＋节点页 | A 到期（PATCH expiresAt 为过去） | 刷新订阅页、再复制聚合与 B | 聚合 1 份有效订阅 · 2 个去重节点，A 行隐藏；聚合与 B 均输出 N2、N3 / 实际一致 | **已通过**。同上；vitest 到期后对照用例通过 | 未验证 |
| `6333a01` | 普通用户，订阅页 | 统一订阅账号（1 份实例） | 复制聚合、重置链接、分页 720px 布局 | 复制与重置行为不变，分页布局 720px 居中无横向溢出 / 实际一致 | **已通过**。Playwright `user-subscriptions.spec.ts` 1/1 | 未验证 |
| `6333a01` | 开发者，静态检查 | 无 `.dev.vars` 工作树 | `npm run check`、vitest 全量 | 0 错误、695 通过 1 跳过 / 实际一致 | **已通过**。见上表 | 已通过（工作树可回基底） |
| `6333a01` | 共享成员、未激活、无套餐账号 | — | 共享聚合口径、待激活复制 409、无套餐不签发 | 以阶段 1 交付为准，留待后续接 / 未做 | **未验证**（等阶段 1 合入） | 未验证 |

## 方案引用与代码不符之处

- 方案 §3 称 `GET /api/me/subscriptions`“已返回 aggregate 和 packages”：属实，但默认走分页，只读投影新增 `view=account` 全量参数才一次拿全量；聚合另增 `activeCount`、`domainConfigured`、`activationRequired` 三个投影字段（原接口没有）。
- 方案 §3 称“共享会员已有专用 subscription-link 路由，应核对其授权、节点及聚合口径”：本次只核对了代码——共享成员仍走原 `subscription-link` 与 `…/nodes`，本人聚合只纳入自有实例，`membershipId` 未传入自有复制接口；运行时验收留待阶段 1 合入后补（见下）。
- 方案 §4“游标排序用稳定字段加 ID”：实现为游标 `[displayName, id]`，排序先名称后 ID，与方案一致。
- 其余引用（接口路径、挂载位置、状态语义）与代码核对一致，无不符。

## 因等阶段 1 而留待后续接的清单

阶段 1 未合入，以下按简报留待阶段 1 合入后再接，本线**没有自己另定口径**：

1. 统一与套餐两条路径的令牌来源、主域和重置作用域比对结论：本线只复用现有 `copy` 接口，未改任何令牌逻辑；阶段 1 的比对结论合入后，须再核对一次聚合/单份复制是否与结论一致。
2. 共享会员聚合口径：共享成员的订阅页与节点页展示、成员聚合是否纳入、到期后成员链接语义，须按阶段 1 的共享样例结论验收（vitest/Playwright 目前只覆盖自有实例与越权 404）。
3. 五类样例的页面级验收（旧账号、未激活、无套餐三类的订阅/节点页展示）：阶段 1 只做了服务端样例固定，页面显示部分须在阶段 1 合入后补跑。
4. 阶段 1 的 `GET /api/me/overview` 新增 `nodeCount` 与本线页面无冲突（本线未改概览接口），但首页摘要口径对齐属于阶段 3。

## 明确留给阶段 3/4 的项

- 阶段 3 首页：摘要、提醒、公告、快捷入口配置（GET/PUT `/api/admin/system/home-shortcuts` 与 GET `/api/me/home-shortcuts`）与预览。
- 阶段 4 个人中心：摘要口径对齐、订阅入口补齐、视觉回归（390px/1440px 深浅色对照）。
- 本线未做：不改任何令牌、不签发或重置令牌、不改生产数据、无 D1 迁移、无部署。

## 其他说明

- 截图：`user-subscriptions.spec.ts` 每次跑都会重写 `screenshots/home-fix/` 与 `screenshots/subsc-720-pagination/` 共 6 张；本次一并提交。home-fix 两张新旧肉眼一致（约 25 字节 PNG 编码噪声）；subsc-720-pagination 四张因订阅页改版而变，是新布局的真实截图（桌面 720px 居中、手机操作换第二行，均已目视确认）。小瑕疵：桌面截图里“复制单独链接”按钮文字贴边较紧，属视觉细节，未改。
- 工作树无 `.dev.vars`、无临时配置文件；`BRIEF_STAGE2.md`、`CODEX_TASK.md`、`PLAN_USER_FOUR_PAGES.md` 三份协调文件留在工作树未提交（与阶段 1 的做法一致）。
- 未合 main、未部署，由协调员接手。
