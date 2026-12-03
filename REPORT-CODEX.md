# SubPanel 管理端列表页操作按钮统一

分支 `task/admin-list-actions-unify`，基底 `fde1d20`。

## 第一轮记录

第一轮改动 0 个应用页面。任务要求先用 Chromium 在 390px 和 1440px 完成改前普查、截图和布局断言对照，再修改页面。环境在服务和浏览器启动阶段均失败，因此本次停在改前阶段。

## 改前源码盘点

下表记录 JSX 插槽和源码中的排列顺序。实际像素位置、窄屏是否容纳全部按钮和改后结果均待测。源码能识别三种有页面操作的布局：内联标题操作区、工作区顶栏操作区、页签下方内容操作区。邀请页还在内容区卡片内提供创建动作。内联页头目前在容器小于 640px 时将操作区设为整行宽度，真实浏览器需核验套餐示例与同排要求的差异。

| 页面 | 改前标题 | 改前页签 | 改前操作 | 改前搜索/筛选 | 改后 |
| --- | --- | --- | --- | --- | --- |
| 用户 `/users` | 工作区顶栏 | 标题下 | 页签下，批量任务、邀请用户 | 操作下 | 待实施 |
| 邀请 `/invites` | 工作区顶栏 | 标题下 | 页签下，批量任务、邀请用户；注册邀请码卡片栏，创建邀请码 | 无 | 待实施 |
| 回收站 `/users/recycle-bin` | 工作区顶栏 | 标题下 | 页签下，批量任务、邀请用户 | 操作下 | 待实施 |
| 套餐 `/plans` | 内联页头 | 页头下 | 内联页头，新建套餐 | 页签下 | 待测 |
| 分享 `/delivery/shares` | 内联页头 | 页头下 | 内联页头，分享策略 | 页签下 | 待测 |
| 兑换码 `/delivery/redemptions` | 内联页头 | 页头下 | 内联页头，生成兑换码 | 页签下 | 待测 |
| 节点 `/catalog/nodes` | 内联页头 | 页头下 | 内联页头，添加节点 | 页签下 | 待测 |
| 来源 `/catalog/sources` | 内联页头 | 页头下 | 内联页头，添加来源 | 页签下 | 待测 |
| 节点组 `/catalog/groups` | 内联页头 | 页头下 | 内联页头，添加分组 | 页签下 | 待测 |
| 订阅 `/delivery/subscriptions` | 跳转到用户页 | 同用户页 | 同用户页 | 同用户页 | 待测目标页 |
| 模板 `/delivery/templates` | 跳转到套餐页 | 同套餐页 | 同套餐页 | 同套餐页 | 待测目标页 |
| 转换 `/delivery/conversions` | 跳转到套餐页 | 同套餐页 | 同套餐页 | 同套餐页 | 待测目标页 |
| 迁移 `/delivery/migration` | 跳转到用户页 | 同用户页 | 同用户页 | 同用户页 | 待测目标页 |
| 工单 `/delivery/tickets` | 工作区顶栏 | 标题下 | 无页面操作 | 页签下 | 待测 |
| 公告 `/operations/notices` | 工作区顶栏 | 标题下 | 页签下，刷新、新建公告 | 无 | 待实施 |
| 知识库 `/kb/manage` | 工作区顶栏 | 标题下 | 页签下，新建文章 | 操作下 | 待实施 |
| 客户端下载 `/catalog/apps` | 内联页头 | 页头下 | 内联页头，查看用户端、添加客户端 | 页签下，加载完成后出现 | 待测 |
| 操作记录 `/activity-events` | 工作区顶栏 | 标题下 | 工作区顶栏，记录设置 | 页签下 | 待实施 |
| 注册设置 `/system/registration` | 工作区顶栏 | 标题下 | 白名单表单内，添加 | 无列表筛选 | 待测 |
| 邮件设置 `/system/mail` | 工作区顶栏 | 标题下 | 各卡片和表单内，保存、测试、模板与群发操作 | 无列表筛选 | 待测 |
| 通知 `/system/notifications` | 工作区顶栏 | 标题下 | 通知卡片及其表单内 | 无列表筛选 | 待测 |
| 订阅分发 `/system/distribution` | 工作区顶栏 | 标题下 | 域名、平台与分享设置卡片内 | 域名列表控件在卡片内 | 待测 |
| 用户导航 `/system/user-navigation` | 工作区顶栏 | 标题下 | 用户移动端底栏表单内 | 无列表筛选 | 待测 |
| 运行状态 `/system/status` | 工作区顶栏 | 标题下 | 服务健康、系统状态两张卡片分别有刷新 | 无列表筛选 | 待测 |
| 首页快捷入口 `/system/home-shortcuts` | 工作区顶栏 | 标题下的系统导航 | 快捷入口表单内 | 无列表筛选 | 待测 |
| 审计日志 `/audit-logs` | 工作区顶栏 | 标题下 | 无页面操作 | 页签下 | 待测 |

例外尚未判定。邀请页包含三个候选操作，客户端下载包含两个，需在 390px 实测后才能判断是否需要 Roye 决定。设置页表中列出了各自的局部控件位置。

## 工作树交付

- `development/tests/browser/admin-list-actions.spec.ts` 覆盖上表 26 个入口。两个视口分别测量标题、页签、主要操作和列表筛选，附上坐标，并检查旧入口的跳转目标。
- `REPORT-CODEX.md` 记录源码盘点和验证阻塞。
- 按任务要求删除了临时 `TASK.md`。没有暂存、提交或推送。

## 验证与截图

| 项目 | 结果 |
| --- | --- |
| 本地 Vite 4191 | 端口绑定探测返回 `EPERM`。常规启动无法写入符号链接指向的 `node_modules/.vite-temp`，返回 `EROFS`。使用 Vite runner 重试后，Cloudflare 插件在 `uv_interface_addresses` 返回系统错误 1。 |
| 改前 Playwright | 两个 viewport 测试都被发现，均在 Chromium 启动阶段因 crashpad `setsockopt: Operation not permitted` 失败。未执行布局断言。 |
| 改后 Playwright | 未运行。 |
| 截图 | 实际 0 张，计划 104 张。上表每行对应四张，路径模板为 `development/screenshots/admin-list-actions/<路由去首斜线并将其余斜线换成连字符>-<390 或 1440>-<before 或 after>.png`。打开截图输出需设置 `ADMIN_LIST_ACTIONS_SCREENSHOTS=before` 或 `after`；外部 4191 服务对应 `ADMIN_LIST_ACTIONS_BASE_URL=http://127.0.0.1:4191`。 |
| `npm run check` | Wrangler 类型文件已是最新；`tsc -b` 写三个 `node_modules/.tmp/*.tsbuildinfo` 时返回 `EROFS`。另行以可写的构建信息路径运行三份 TypeScript 配置，全部退出 0；独立运行 `npm run lint` 也退出 0。 |
| `npm run check:patterns` | 退出 2，Node 子进程调用 Git 返回 `spawnSync git EPERM`。 |
| `npm test` | 默认运行在写入 Vite 临时配置时返回 `EROFS`。`npm test -- --configLoader runner` 重试后，7 个文件的 30 个测试通过，其余出现 85 个 Cloudflare worker 启动错误，根因为本地监听 `EPERM`。 |

验证时没有 `.dev.vars`。本地 D1 未初始化，也未删除数据库；没有成功启动的 Vite 服务需要清理。

## 第二轮改前与改后普查

用仓根启动的本地 Vite 4191 和 Chromium 实测 26 个入口，每个入口覆盖 390px 与 1440px。首轮本地启动后发现共享 `node_modules` 中的字体被 Vite 文件访问范围拦截，改用临时本地 Vite 配置放行符号链接目标目录，重新采集了全部改前截图，改后沿用同一配置。仅应用本地 D1 的 48 个迁移和 7 个就绪标志，用原 spec 的本地管理员初始化与登录流程。

表中的「标准」表示标题与右侧按钮在内联 PageHeader 同一行，页签在下一行，已有筛选位于内容前。改后影响 12 个实际页面、16 个入口（含 4 个既有跳转）。最后一列列出各入口的截图文件名前缀。

| 入口 | 改前实测 | 改后 | 截图前缀 |
| --- | --- | --- | --- |
| `/users` | 工作区标题 → 页签 → 批量任务、邀请用户 → 筛选 | 标准 | `users` |
| `/invites` | 工作区标题 → 页签 → 批量任务、邀请用户 → 注册邀请码卡片及创建按钮 | 保持原布局，待 Roye 决定 | `invites` |
| `/users/recycle-bin` | 工作区标题 → 页签 → 批量任务、邀请用户 → 筛选 | 标准 | `users-recycle-bin` |
| `/plans` | 桌面标题与新建套餐同排；390px 按钮另起一行，之后为页签、筛选 | 标准 | `plans` |
| `/delivery/shares` | 桌面标题与分享策略同排；390px 按钮另起一行，之后为页签、筛选 | 标准 | `delivery-shares` |
| `/delivery/redemptions` | 桌面标题与生成兑换码同排；390px 按钮另起一行，之后为页签、筛选 | 标准 | `delivery-redemptions` |
| `/catalog/nodes` | 桌面标题与添加节点同排；390px 按钮另起一行，之后为页签、筛选 | 标准 | `catalog-nodes` |
| `/catalog/sources` | 桌面标题与添加来源同排；390px 按钮另起一行，之后为页签、筛选 | 标准 | `catalog-sources` |
| `/catalog/groups` | 桌面标题与添加分组同排；390px 按钮另起一行，之后为页签、筛选 | 标准 | `catalog-groups` |
| `/delivery/subscriptions` | 跳转 `/users`，操作在页签后 | 跳转 `/users`，标准 | `delivery-subscriptions` |
| `/delivery/templates` | 跳转 `/plans`，390px 按钮另起一行 | 跳转 `/plans`，标准 | `delivery-templates` |
| `/delivery/conversions` | 跳转 `/plans`，390px 按钮另起一行 | 跳转 `/plans`，标准 | `delivery-conversions` |
| `/delivery/migration` | 跳转 `/users`，操作在页签后 | 跳转 `/users`，标准 | `delivery-migration` |
| `/delivery/tickets` | 工作区标题 → 页签 → 筛选 → 工单列表 | 原布局，无页面级按钮 | `delivery-tickets` |
| `/operations/notices` | 工作区标题 → 页签 → 刷新、新建公告 → 公告列表 | 标准，无筛选行 | `operations-notices` |
| `/kb/manage` | 工作区标题 → 页签 → 新建文章 → 筛选 | 标准，分类管理操作仍在所属区域 | `kb-manage` |
| `/catalog/apps` | 桌面标题与两个操作同排；390px 两个操作另起一行，之后为页签、筛选 | 标准 | `catalog-apps` |
| `/activity-events` | 标题与记录设置在工作区顶栏，之后为分类、筛选 | 标准 | `activity-events` |
| `/system/registration` | 工作区标题 → 页签 → 白名单等设置，添加在表单内 | 原布局，表单局部操作 | `system-registration` |
| `/system/mail` | 工作区标题 → 页签 → 邮件卡片及各自操作 | 原布局，卡片与表单局部操作 | `system-mail` |
| `/system/notifications` | 工作区标题 → 页签 → 通知卡片及表单操作 | 原布局，卡片与表单局部操作 | `system-notifications` |
| `/system/distribution` | 工作区标题 → 页签 → 域名、平台、分享设置及各自控件 | 原布局，卡片局部操作 | `system-distribution` |
| `/system/user-navigation` | 工作区标题 → 页签 → 用户移动端底栏设置 | 原布局，表单局部操作 | `system-user-navigation` |
| `/system/status` | 工作区标题 → 页签 → 两张状态卡片各自的刷新 | 原布局，卡片局部操作 | `system-status` |
| `/system/home-shortcuts` | 工作区标题 → 页签 → 快捷入口表单和操作 | 原布局，表单局部操作 | `system-home-shortcuts` |
| `/audit-logs` | 工作区标题 → 页签 → 筛选 → 日志列表 | 原布局，无页面级按钮 | `audit-logs` |

### 例外

`/invites` 在两个视口都保留原布局。390px 实测可用内容宽度 358px，三个原按钮宽度分别约 82、110、101px。同规格内联标题宽约 95px，标题和按钮组间隔 12px，两个按钮间隔合计 16px，总宽约 416px。待 Roye 决定如何放置三个操作。新 spec 的改后断言检查三个按钮仍在页签下方，并确认「创建邀请码」仍在「注册邀请码」卡片内。

### 改动文件

- `src/styles/content-ui.css` 在窄容器内让管理端内联列表页标题与操作保持同排，覆盖套餐、分享、兑换码、节点、来源、节点组和客户端下载。
- `src/features/accounts/UserManagementPage.tsx` 将用户页和回收站操作移入标题行，邀请页保留内容区操作。
- `src/features/activity/ActivityPage.tsx` 将记录设置随标题移入列表页页头。
- `src/features/kb/AdminKbPage.tsx` 将新建文章移入标题行。
- `src/features/system/AdminNoticesPage.tsx`、`src/features/system/NoticesSection.tsx` 将刷新与新建公告移入标题行，按钮继续使用原列表状态和回调。
- `development/tests/browser/admin-list-actions.spec.ts` 保留双视口与逐页坐标附件，验证标题行左右位置及邀请页例外。
- `development/tests/browser/admin-frontend.spec.ts`、`development/tests/ui/users-page.test.tsx` 更新用户页邀请操作位置的既有断言。
- `development/screenshots/admin-list-actions/`、`REPORT-CODEX.md` 保存截图与普查结果。

### 截图清单

[改前与改后截图目录](development/screenshots/admin-list-actions/)。普查表每个前缀对应四张 PNG，后缀分别为 `-390-before.png`、`-1440-before.png`、`-390-after.png`、`-1440-after.png`。跳转入口的截图用入口路径命名，画面为目标页。

### 验证结果

- 改前两项 Chromium 测试遍历全部 26 个入口并生成 52 张截图。基线的标准布局断言如期失败，390px 有 53 条，1440px 有 43 条。失败集中在按钮位于页签后、位于工作区顶栏或在窄屏另起一行。
- `npm run check:patterns` 通过。公告和知识库接入 `ListPage`，移动的原生按钮改用输出相同按钮类型、样式类和禁用状态的公共 `Button`。
- 改后 Chromium 新 spec 两项通过，覆盖 390px 与 1440px 的全部入口。104 张 PNG 的文件名和宽度逐项校验通过。邀请页的标题、页签和三个按钮在两个视口的测量坐标均与改前一致。
- 390px 用户页「邀请用户」按钮的顶部从 y=133 移到 y=64，页签从 y=64 移到 y=132，筛选位于 y=201。套餐「新建套餐」从 y=106 移到 y=64，标题位于 y=71，两者同排。客户端下载两个按钮均位于 y=64 且在标题右侧。坐标单位为 CSS 像素。
- 既有管理员邀请回归通过（1 项），验证从新页头进入邀请页、生成邀请码与批量操作。
- `npm run check` 退出 0，Wrangler 类型定义校验和 TypeScript 构建通过，Oxlint 有 75 条警告、0 个错误。
- `npm test -- --project ui` 通过，7 个测试文件、30 项测试。
- 知识库 Markdown Worker 测试单独通过，1 个文件、4 项测试。
- 全量 `npm test` 退出 0，92 个测试文件通过，732 项通过、1 项跳过，耗时约 18 分钟。
- 已关闭本轮 Vite 和 Playwright 进程，4191 端口已释放。临时 Vite/Playwright 配置、`.dev.vars` 和 `TASK2.md` 已删除。本地 D1 状态保留。分支仍在 `fde1d20`，改动留在工作树，未暂存、提交或推送。
