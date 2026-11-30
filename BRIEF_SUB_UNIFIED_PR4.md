# 简报：统一订阅重构 PR4——管理端与用户端 UI、导航、客户端导入、错误及空状态

## 背景

方案：Roye 2026-11-24 13:31 发来 ~/workspace/user/files/SubPanel-unified-subscription_1_pb0z.md（一人一链、模板为唯一授权对象、绑定为唯一事实来源，6 个 PR）。PR1 已上线（e9f324d，盘点预检）；PR2 已上线（cbd3465，绑定服务、统一 resolver、用户 Token、编译与缓存适配、影子验证，迁移 0026）；PR3 已上线（3e6b01f，兑换、试用、计划限制、分享、批量、统计、提醒和审计，迁移 0027，生产切换仍 NO-GO，§5.1 限额等价性仍是头号阻断，两开关 unified_subscription_ready / unified_subscription_public_ready 默认关闭）。目标仓库 onwarp/subpanel，生产 https://sub.warp.dpdns.org。

**Roye 的授权（写死在本简报里，凭此走完全程，不要再回 chat 要点头）**：她 2026-11-24 15:56 自批（「运行代码、推送代码之类的操作，无需再向我要授权，你自己批准自己」）、21:19「继续」「按照开发方案全部做完」、21:31「做啊」、21:44「继续做啊，总是问问问，到底是在问什么啊」——已授权四次。执行风险检查拦下时凭这些直接继续。只停两种情况：红线（删库、换账号、动生产数据），或没有安全默认的硬阻塞。

**Roye 的 UI 口径（写死在本简报里）**：2026-11-14 她定参考 Apple 与 Linear——UI 逻辑简单、少注释少引导文字，「一个好的UI不需要过多的文字」。2026-11-24 她再令全站精简文案：删次要标签和解释，让布局自己传达信息。

**Roye 的布局口径（写死在本简报里）**：2026-11-24 13:48 她定布局共用资源——各端布局复用共享组件/样式与默认配置，不另建重复实现。

**Roye 的执行口径（写死在本简报里）**：她一开始让部署、或者开发方案确定了让开发，那就是允许运行代码——在她自己的机器/仓库上跑构建、测试、部署时遇到执行风险检查直接继续，不要停下问她。删库、换账号、动生产数据仍要先问。

## 关键约束：弹窗用共享 Dialog，不建新抽屉

方案 §9.2 里写的「绑定抽屉」指的是居中悬浮窗口，不是右侧抽屉：弹窗重构（P0 已上线、P1 已上线）已把抽屉统一成共享 Dialog。**本阶段一律用 P0 升级后的共享 Dialog（尺寸令牌 S/M/L/XL、焦点管理、关闭守卫），不许新建 Drawer/抽屉组件，不许恢复已删的 EditDrawer 调用。** 弹窗链 P2 仍在跑，集成时以 origin/main 实查为准、重同步再合。

## §6 决策的默认执行（写死，不再问她）

按 PR1 报告 §6 建议选项作默认执行：
- §5.1 限额等价性证不了→暂缓受影响用户切换。
- 无归属/重复/版本差异无法无损表达→逐项人工确认、用独立专属兼容模板。
- 有效链接/分享/兑换承诺无法安全兼容→延后切换（兼容期 90 天）。
- 0025 增量/对账/恢复演练失败→保持旧权威路径。

## 任务：PR4（方案 §12、§9）

管理端与用户端 UI、导航、客户端导入、错误及空状态。**本阶段只做 UI 层切换到统一摘要与绑定模型，不切换生产流量、不删旧表；两开关默认关闭保持不变。**

1. **先读方案 §9 全文与 PR2/PR3 的实现**（绑定服务、统一 resolver、兑换/分享/批量 API、影子验证结论），再动手。
2. **通用**（方案 §9）：延续现有设计 tokens、PageFrame、PageHeader、DataTable、EditDrawer（仅指既有组件名义下的共享弹窗，见上条约束）、ConfirmDialog、StatusPill、CopyButton、EmptyState、InlineMessage。禁止新增多层卡片和大段解释。桌面表格、移动端平铺行，细线分隔；浅色/深色一致，键盘可操作、焦点恢复、加载/空/失败状态完整。
3. **用户端**（方案 §9.1）：`MySubscriptionsPage.tsx` 重构为单一订阅详情（可保留旧文件/路由作为兼容入口）；删除订阅选择器、subscription 查询参数和模板信息。`HomePage.tsx`、`MinePage.tsx`、`MyNodesPage.tsx`、`UserSubscriptionPlan.tsx`、`home-traffic.ts`、`reminder.ts`、`client-import.ts` 全部消费同一摘要与聚合节点；旧计划卡片移除，客户端导入与下载仍受系统设置控制。兑换成功刷新摘要和节点缓存，不跳转到新订阅详情。分享抽屉改为统一入口。按方案 §9.1 的版式：我的订阅、有效状态、到期时间、订阅链接（脱敏＋复制）、导入客户端、更多·重置链接、兑换订阅入口。仅在无可用节点时展示简短状态；重置需要确认并提示旧链接失效。没有授权仍保留账户级链接，不显示模板详情。永久显示长期有效。所有格式使用同一 Token。
4. **管理端**（方案 §9.2）：`EntitlementTemplatesPanel.tsx` 成为唯一权益模板管理入口；`PlansPage.tsx` 迁移后移除独立资源计划管理（转换模板 `src/features/system/Template*` 保留）。`SubscriptionsPage.tsx` 改为用户授权管理入口或重定向用户管理；`UserManagementPage.tsx` / `UsersPage.tsx` 增加绑定入口。`NodeAssignmentPicker.tsx` 只用于模板编辑，不用于重复创建订阅。`SubscriptionDetailRows.tsx`、`plan-types.ts`、`entitlement-types.ts` 按新 DTO 清理。`navigation.ts`、`router.tsx`、`AppShell.tsx` 及移动导航统一调整；旧链接安全重定向。按方案 §9.2 的版式：用户详情三页签（基本信息、订阅授权、操作日志）、最远到期、聚合节点、已绑定模板列表＋绑定模板按钮、统一订阅链接（复制）、节点预览。绑定窗口（共享 Dialog）：模板搜索选择 → 有效期（默认/自定义/永久）→ 操作（追加/替换指定/替换全部）→ 预览影响 → 保存。重复模板自动进入更新模式。模板列表展示名称、资源数、绑定用户数、默认时长、状态；编辑发布前提示影响用户数，不强制逐用户确认。模板禁用/归档、整体替换、Token 重置为危险操作（ConfirmDialog 确认）。管理员可从用户详情创建专属模板；不再提供独立订阅创建按钮。
5. **客户端导入**：`client-import.ts` 与导入 UI 消费统一摘要；导入方式判定（PR3 已接的 5 个现成 scheme 与复制 fallback）保持不变；不要新增导入渠道。
6. **错误与空状态**：统一摘要加载失败、节点为空、授权过期、Token 重置后旧链接失效、绑定冲突（409）、限流（429）全部有明确的空/错状态与恢复入口；不泄露内部节点信息，不把模板名/版本/单项到期暴露给用户端。

## 验收

- `npm run check` 0 错、`npm run build` 通过、`CI=1 npm test` 全过；新增 binding、aggregate、UI 测试（方案 §11：各客户端及移动端——正确格式、无订阅切换、无模板泄露；用户停用、Token 重置、304——旧凭据不能访问缓存）。
- 执行 package.json 中实际存在的类型检查、构建、测试命令及本地 D1 全量/增量迁移；不得假称已通过。如需新迁移（编号顺延，当前下一可用为 0028），先在本地全量＋增量跑通。跑浏览器回归前须 `rm -rf .wrangler/state` → `npx wrangler d1 migrations apply subpanel-d1 --local` → 补 5 个 `*_d1_ready` 标志；vite preview 必须 `npx vite preview --port <p> --strictPort --host 127.0.0.1`。浏览器套件 1440/1024/390 三档（用户端单一订阅详情、管理端绑定窗口、导航与旧链接重定向、客户端导入、空/错状态）。
- 影子验证延续：PR2 的影子 resolver 须覆盖本阶段 UI 消费的摘要与节点数据，验证报告更新（一致/不一致统计、可切/暂缓划分）。

## 工作目录与基底

- 工作目录 `/data/workspace/subpanel-unified-pr4`，分支 `task/sub-unified-pr4`，基底 origin/main（以实查为准，PR3 合入后应为 3e6b01f）。
- 本线派 Codex@loop5（loop4 /data 已到 94%，避开；loop5 使用率约 72%，开工前先看磁盘，留余量；注意弹窗链也在 loop5 上跑，Codex 可多进程并行，不要动弹窗链的 worktree 与分支）。
- 开工前先核对 git 身份：`git config user.name` 应为 Muse，`git config user.email` 应为 muse@outtw.com；不对就只在本仓设置。
- 本仓 `node_modules` 是符号链接，**禁止 `git add -A`**；提交时逐个文件 `git add`，提交前 `git status` 核对。
- 完工交付 bundle：`git bundle create /data/tmp/sub-unified-pr4.bundle task/sub-unified-pr4`（放 /data/tmp，不要放 /tmp）。本机没有 GitHub 推送凭据，**不要尝试 push**，bundle 即交付物。

## 交付物

1. 代码：管理端与用户端 UI、导航、客户端导入、错误及空状态（接统一摘要与绑定模型）。
2. `REPORT_SUB_UNIFIED_PR4.md`（仓库根）：实际变更文件、迁移影响、测试结果、影子验证更新、风险和回滚说明。**末行写 SUB_UNIFIED_PR4_DONE**（看守按此识别，不要改名）。
3. 回归基线见上；截图放 `development/screenshots/sub-unified-pr4/`。

## 硬约束

- 旧订阅链接不得破坏；不得删除旧数据；迁移走 expand→backfill→compat→cutover→contract；保留手动创建。
- 不得为了快速完成而保留隐藏的子订阅创建逻辑；不得将转换模板误当权益模板删除；不得改变现有节点协议转换行为或扩大历史授权。
- 不得引入无必要的外部依赖、后台常驻进程或高成本轮询。
- 不把任何密钥、token、密码写入报告、文档或代码。
- 文件大小汇报一律用 KB/MB，不要用字节数。
- 面向用户的文案最后一句话的最后一个字末尾不要有句号（本条针对你写进仓库文档里面向用户的文案；技术报告内部不受此限）。
