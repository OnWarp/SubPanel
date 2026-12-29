# SubPanel 双端视觉核对 · 2026-12-29

基线 `29cbb6c`，按 `src/app/router.tsx` 和各页签定义盘点。共 48 个页面场景 × 桌面 1440 × 900 和移动 390 × 844，合计 96 张主截图。管理员 31、普通用户 14、公开页 3。客户端下载按两种外壳各计一次，通知设置按三个可直达面板分别计数。另拍邀请跳转、滚动区域、账号菜单、抽屉、下拉和加载过程。证据在本机 `/tmp/visual-sweep-shots/`，初拍在 `before/`，文件名按下表编号加 `-390.png` 或 `-1440.png`，初始化图为 `setup390.png` 和 `setup1440.png`。复拍还包括 `skin/` 的模拟数据和 `e2e3/` 的骨架前后对照。

## 共用修复

- **导航**　桌面侧栏及移动抽屉显示管理、运营、系统三个折叠组。AppShell 的 AdminNavigation 直接渲染八个入口，移除 navigation.ts 分组字段及 admin-navigation.css、app.css 对应样式。保留整栏收起、左下账号和菜单内主题选择。见 a0、xa0。
- **顶栏**　移动页签另占一行。PageFrame 在 content-ui.css 中为标题和可横滑的页面选择器共用首行，搜索与操作排在下面。带徽标或头像时缩短标签轨道，保留头像位置。见 a1、a7、u4。
- **表单**　窄屏及认证面板标签堆在输入框上方。FormField 的容器宽度达到 280px 时使用 88px 标签列，达到 420px 时使用 120px 标签列，间距均为 12px。更窄的嵌套区域保留上下排列。见 a24、a25、g2。
- **表格**　xa3 与 a3 对比，加载提示把移动首行从 y=229 推至 265，骨架缺少列名。DataTable 首次加载提示保留读屏播报，骨架沿用正式单元格标签。新增双端首行纵坐标误差不超过 1px 的测试。
- **列表**　TicketThread 的回复和订阅套餐列表均有内外双框。pages-tickets.css 与 pages-plans-me.css 保留外框，内部只留行间线。概览分发摘要的灰色小卡改为无底色指标，overview.css 将移动资源卡改为 172px 固定宽度自动换行。

## 逐页记录

末列引用以上共用修复。无新增表示该场景未发现额外可复现偏差。表格骨架以套餐为抽样，其他表格继承同一组件。

|编号|页名及路由|桌面|移动|截图发现与处理|
|---|---|---|---|---|
|a0|管理员概览 `/dashboard`|已拍|已拍|导航、分发内卡与资源卡拉伸，见列表|
|a1|节点 `/catalog/nodes`|已拍|已拍|导航、顶栏、状态下拉向下、右勾正常|
|a2|来源 `/catalog/sources`|已拍|已拍|导航、顶栏|
|a3|套餐 `/plans`|已拍|已拍|导航、顶栏、表格骨架首行偏移，见表格|
|a4|套餐详情 `/plans/:id`|已拍|已拍|导航、顶栏、带状态长标题保留省略|
|a5|兑换码 `/delivery/redemptions`|已拍|已拍|导航、顶栏|
|a6|用户 `/users`|已拍|已拍|导航、顶栏|
|a7|用户详情 `/users/:id`|已拍|已拍|导航、顶栏、长账号标题和徽标挤压，缩短标签轨道|
|a8|邀请 `/invites`|已拍|已拍|导航、顶栏|
|a9|回收站 `/users/recycle-bin`|已拍|已拍|导航、顶栏、空态居中|
|a10|操作记录 `/activity-events`|已拍|已拍|导航、顶栏、空态居中|
|a11|操作详情 `/activity-events/:id`|已拍|已拍|导航、账号事件详情，桌面浮层、移动独立页|
|a12|通知投递 `/notifications/deliveries`|已拍|已拍|导航|
|a13|通知策略 `/notifications/policies`|已拍|已拍|导航、设置面板内页签无新增|
|a14|通知渠道 `/notifications/channels`|已拍|已拍|导航、表单|
|a15|通知模板 `/notifications/templates`|已拍|已拍|导航、表单，模板正文原样保留|
|a16|管理工单 `/delivery/tickets`|已拍|已拍|导航、顶栏|
|a17|工单详情 `/delivery/tickets/:id`|已拍|已拍|导航、回复双框，见列表及表单|
|a18|公告管理 `/operations/notices`|已拍|已拍|导航、顶栏、空态居中|
|a19|知识库管理 `/kb/manage`|已拍|已拍|导航、顶栏|
|a20|客户端管理 `/catalog/apps`|已拍|已拍|导航、顶栏、空态居中|
|a21|用户端设置 `/system/user-settings`|已拍|已拍|导航、顶栏、表单|
|a22|订阅分发 `/operations/distribution`|已拍|已拍|导航、顶栏|
|a23|上游供应 `/operations/providers`|已拍|已拍|导航、顶栏、表单，仅未配置态及模拟池|
|a24|注册设置 `/system/registration`|已拍|已拍|导航、顶栏、表单，域名输入与添加按钮对齐|
|a25|邮件设置 `/system/mail`|已拍|已拍|导航、顶栏、表单，邮件服务字段对齐|
|a26|站点设置 `/system/site`|已拍|已拍|导航、顶栏、表单|
|a27|MCP `/system/agent`|已拍|已拍|导航、顶栏|
|a28|审计日志 `/audit-logs`|已拍|已拍|导航、顶栏|
|a29|管理员个人中心 `/account`|已拍|已拍|导航|
|a30|管理员客户端下载 `/apps`|已拍|已拍|导航、空态居中|
|u0|首页 `/home`|已拍|已拍|无新增|
|u1|我的订阅 `/subscriptions`|已拍|已拍|套餐双框，见列表|
|u2|我的节点 `/nodes`|已拍|已拍|无新增|
|u3|个人中心 `/me`|已拍|已拍|无新增|
|u4|我的套餐 `/me/plans`|已拍|已拍|顶栏，套餐筛选与标题同行|
|u5|套餐详情 `/me/plans/:instanceId`|已拍|已拍|无新增|
|u6|安全 `/me/security`|已拍|已拍|无新增|
|u7|通知偏好 `/me/notifications`|已拍|已拍|表单|
|u8|公告 `/notices`|已拍|已拍|空态居中|
|u9|知识库 `/kb`|已拍|已拍|无新增|
|u10|文章 `/kb/:id`|已拍|已拍|无新增|
|u11|工单 `/tickets`|已拍|已拍|无新增|
|u12|工单详情 `/tickets/:id`|已拍|已拍|回复双框，见列表及表单|
|u13|客户端下载 `/apps`|已拍|已拍|空态居中|
|setup|初始化 `/setup`|已拍|已拍|表单|
|g1|登录 `/login`|已拍|已拍|表单|
|g2|注册 `/register`|已拍|已拍|表单|

## 核对边界

- 双端按页面查看标题、控件、卡片、表单、状态、空态和文案，独立滚动的内容区另存 27 张分屏图。主截图对应的文档均无横向溢出。节点状态菜单向下且右侧勾选，账号菜单内有颜色切换。其余下拉、悬停及异步过程仅抽样，未逐控件穷举。模板预览中的句号属于可编辑通知内容，未改写数据。
- `/invite/:token` 跳注册页，另存 g0。根路径、旧模板入口、系统默认项和旧别名、通知默认项、用户账号重定向及通配符无独立页面。开发专用 `/__examples/patterns/:pattern` 不属于业务页面。未覆盖全部查询参数、权限组合、弹窗及真实供应商开通状态。未调用 Mitce。
- 本地 Chromium 使用仓根 Vite 4181、隔离缓存、本地 D1 迁移与六个就绪标志。首轮部分等宽字体因依赖软链接被 Vite 拦截，skin 截图用仓内字体拦截器，第二批临时放行本机字体目录。配置及截图路径已还原。E2E 为相关子集，未跑全部浏览器规格。

## 测试实测

使用 `SUBPANEL_EXTERNAL_SERVER=1 PLAYWRIGHT_BASE_URL=http://127.0.0.1:4181 node_modules/.bin/playwright test -c development/playwright.config.ts`，下列名称均省略 `.spec.ts`，批次含重复回归，不累加为独立用例数。

|规格或命令|结果|
|---|---|
|mobile-topbar、admin-mobile-drawer、topbar-fill、settings-controls、user-four-pages-stage2、skin-phase5-shots|87/87 通过|
|distribution-ops、system-settings-alignment、mobile-topbar、admin-mobile-drawer、auth、loading-timing|17/18 通过，移动域名输入原断言按整行宽度计算，未计左标签列|
|system-settings-alignment 重跑|2/2 通过，检查 100px 起点、8px 按钮间隙与右边缘|
|mobile-topbar、plan-admin|10/10 通过，含新增的两种宽度骨架对照|
| `npm run check` |通过，退出码 0，208 个管理员动作，0 个未解决路由，98 条 lint 警告|
| `npm test` 全量 Vitest |146/146 文件通过，1124 用例通过，1 跳过，0 失败，370.08 秒|
