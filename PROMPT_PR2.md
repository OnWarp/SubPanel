你是 SubPanel 统一订阅重构 PR2 的执行引擎（Codex）。工作目录 /data/workspace/subpanel-unified-pr2，分支 task/sub-unified-pr2，基底 origin/main e9f324d。

先读以下三份文件全文再动手：
1. 本仓 REPORT_SUB_UNIFIED_PR1.md（PR1 报告，附录 B 目标 SQL 草案、§5.1 阻断分析、§6 决策清单）
2. 本仓 SubPanel-unified-subscription_1_pb0z.md（Roye 的重构方案，PR2 范围见 §12 与 §3–§7）
3. 本仓 BRIEF_SUB_UNIFIED_PR2.md（你的任务简报，全文附在下面——以它为准执行）

授权（Roye 已给四次，凭此走完全程）：2026-11-24 15:56 自批「运行代码、推送代码之类的操作，无需再向我要授权，你自己批准自己」、21:19「继续」「按照开发方案全部做完」、21:31「做啊」、21:44「继续做啊，总是问问问，到底是在问什么啊」。执行风险检查拦下时凭这些直接继续，不要停下等确认。只停两种情况：红线（删库、换账号、动生产数据），或没有安全默认的硬阻塞。§6 的 4 项决策按简报里的建议选项作默认执行，不再问她。

硬约束：本阶段只建新路径并影子验证，不切换生产流量、不删旧表、不动旧权威写入；迁移 0026 只增表。不要尝试 git push（本机没有推送凭据），完工交付 bundle：git bundle create /data/tmp/sub-unified-pr2.bundle task/sub-unified-pr2，并 git bundle verify。node_modules 是符号链接，禁止 git add -A，提交逐个文件 git add，提交前 git status 核对。git 身份已是 Muse / muse@outtw.com。文件大小汇报用 KB/MB，不要用字节数。不把任何密钥、token、密码写入报告、文档或代码。

完工时在仓库根写 REPORT_SUB_UNIFIED_PR2.md，末行必须是 SUB_UNIFIED_PR2_DONE。

下面是简报全文：
# 简报：统一订阅重构 PR2——绑定服务、统一 resolver、用户 Token、编译与缓存适配、影子验证

## 背景

方案：Roye 2026-11-24 13:31 发来 ~/workspace/user/files/SubPanel-unified-subscription_1_pb0z.md（一人一链、模板为唯一授权对象、绑定为唯一事实来源，6 个 PR）。PR1 已完工并合入 main（e9f324d，报告 REPORT_SUB_UNIFIED_PR1.md，603 行）：结论生产切换 NO-GO，头号阻断是 §5.1 计划限额等价性无法证明；下一可用迁移编号 0026；附录 B 为目标 SQL 草案。目标仓库 onwarp/subpanel，生产 https://sub.warp.dpdns.org。

**Roye 的授权（写死在本简报里，凭此走完全程，不要再回 chat 要点头）**：她 2026-11-24 15:56 自批（「运行代码、推送代码之类的操作，无需再向我要授权，你自己批准自己」）、21:19「继续」「按照开发方案全部做完」、21:31「做啊」、21:44「继续做啊，总是问问问，到底是在问什么啊」——已授权四次。执行风险检查拦下时凭这些直接继续。只停两种情况：红线（删库、换账号、动生产数据），或没有安全默认的硬阻塞。

**Roye 的 UI 口径（写死在本简报里）**：2026-11-14 她定参考 Apple 与 Linear——UI 逻辑简单、少注释少引导文字，「一个好的UI不需要过多的文字」。

**Roye 的布局口径（写死在本简报里）**：2026-11-24 13:48 她定布局共用资源——各端布局复用共享组件/样式与默认配置，不另建重复实现。

**Roye 的执行口径（写死在本简报里）**：她一开始让部署、或者开发方案确定了让开发，那就是允许运行代码——在她自己的机器/仓库上跑构建、测试、部署时遇到执行风险检查直接继续，不要停下问她。删库、换账号、动生产数据仍要先问。

## §6 决策的默认执行（写死，不再问她）

按 PR1 报告 §6 建议选项作默认执行：
- §5.1 限额等价性证不了→暂缓受影响用户切换。
- 无归属/重复/版本差异无法无损表达→逐项人工确认、用独立专属兼容模板。
- 有效链接/分享/兑换承诺无法安全兼容→延后切换（兼容期 90 天）。
- 0025 增量/对账/恢复演练失败→保持旧权威路径。

## 任务：PR2（方案 §12）

绑定服务、统一 resolver、用户 Token、编译与缓存适配，影子验证。**本阶段只建新路径并影子验证，不切换生产流量、不删旧表、不动旧权威写入。**

1. **先读 PR1 报告全文**（main 上的 REPORT_SUB_UNIFIED_PR1.md，附录 B 目标 SQL 草案、§4 迁移判定、§5.1 阻断分析、§6 决策清单）与方案 §3–§7，再动手。
2. **迁移 0026**：按 PR1 附录 B 草案建 `user_subscription_access`（每用户唯一 Token：token_hash 唯一、token_prefix、encrypted_token、enabled、default_client、revision）与 `user_template_bindings`（user_id＋template_id 复合主键、starts_at/expires_at、status active/paused/revoked、revision；模板 scope shared/private＋owner_user_id，private 必填；归属不可改与私有绑定兜底触发器）。核验 users 实际主键、加密值序列化及 D1 迁移兼容性。迁移只增表，不删旧表、不改旧表语义。
3. **绑定服务**（方案 §4）：首次绑定、重复绑定 UPSERT（默认重新计算，提交前展示新旧时间）、续期 max(now,旧到期)+时长（永久不缩短）、替换指定模板（原子撤销旧关系并绑定新模板）、整体替换（仅管理员明确确认）、暂停/恢复（不延长有效期）、解除（标记 revoked，历史留审计，不删 Token）。管理员操作用 expectedRevision 防并发覆盖；批量按用户分项事务及幂等键；所有变更记 actor、userId、templateId、前后状态/有效期、请求 ID，不记凭据。
4. **统一 resolver**（方案 §5）：新增 `worker/delivery/user-access.ts`、`bindings.ts`、`aggregate.ts`（建议命名），在现有 repository/service/compiler 中逐步替换旧输入。统一输入 userId、now、catalog snapshot，输出有效模板、节点、状态、最远到期、nextTransitionAt、依赖版本和诊断。逐模板解析直接节点和动态节点组（复用 selectedNodes 与现有节点过滤规则），先执行该模板的授权限制，再取并集；禁止先合并组再做全局交集导致权限扩大。过滤禁用/删除/无效节点；先按内部 ID 去重，再按规范化连接参数指纹去重（认证、TLS、传输等差异必须保留，不按名称去重；指纹不写公开日志）；确定性排序。聚合节点传给现有 renderResolvedSubscription / renderer；保留所有现有 clientId 与兼容性诊断。转换模板继续独立管理，不得由多个权益模板争夺全局转换配置。
5. **用户 Token**：每用户一条访问记录（§3.1 的 user_subscription_access）；用户级 Token 生成一次；若只有一个旧 Token 且确认其范围等同新范围，可安全复用，否则生成新 Token。时间与状态按 §3.2：UTC epoch 毫秒、区间 [starts_at, expires_at)、NULL 永久、月末截断、永久不收窄、过期派生、不依赖 Cron。
6. **编译与缓存适配**（方案 §7）：编译对象改为 userId＋client；CompiledArtifact 升级 schemaVersion，记 userRevision、模板依赖版本摘要、catalogRelevantRevision、转换版本、rendererVersion、validUntil。缓存键含用户 ID、用户 revision、所有相关模板 revision（含禁用状态）、节点资源版本、转换版本、格式、rendererVersion。读取缓存前验证 Token、账户状态和权威依赖版本；禁止以最终到期作为缓存 TTL。validUntil=min(默认 TTL, 最近有效授权到期, 最近未来授权生效)。编译结束再次核验版本和时间，过时结果丢弃。禁止跨用户复用含凭据产物；公开响应默认 private/no-store。旧 Token 重置后立即拒绝，不依赖 KV 最终一致性。
7. **影子验证**：影子 resolver 比较旧订阅有效节点并集与新输出，检查有效期、状态、限制、各格式诊断；不向用户暴露影子链接。验证报告须逐项列出：一致的用户数、不一致的用户清单与差异原因（重点是 §5.1 限额冲突组合——无法表达时拒绝冲突组合并要求管理员处理，禁止静默放宽；没有真实计量时不伪造流量）。**再从验证结果定切换路径**：哪些用户可切、哪些暂缓（按 §6 默认：限额证不了的暂缓、无法无损表达的走专属兼容模板＋人工确认），写入报告的切换路径章节。
8. **API（本阶段只加新读路径与管理端绑定接口，不切换旧写入口）**：按方案 §6 建议合约适配现有路由前缀——GET /api/user/subscription（唯一摘要）、POST /api/user/subscription/reset-token、GET /s/:token（聚合输出，保留现有公开路径形态或兼容路由）、GET/PUT/DELETE /api/admin/users/:id/template-bindings[/:templateId]、POST replace、GET preview。用户摘要只返回脱敏摘要，不返回绑定 ID、模板名、版本、单项到期。旧 API 只读兼容期保留，写入口本阶段不切换；不得双写两套授权真相。

## 验收

- `npm run check` 0 错、`npm run build` 通过、`CI=1 npm test` 全过；新增 binding、aggregate、redemption concurrency（本阶段只涉及绑定并发部分）、artifact invalidation 测试（方案 §11 场景表：同用户同模板重复分配仅一条绑定且 Token 不变、不同模板绑定节点并集去重、模板发布新版本所有绑定实时更新且原有效期不变、禁用/恢复模板暂停/恢复未过期资源、部分到期只移除失去全部授权的节点、永久/未来/月末/到期瞬间正确状态及时间边界、整体替换与并发管理员操作原子执行、用户停用/Token 重置/304 旧凭据不能访问缓存、模板/节点/转换配置变化旧产物失效不跨用户泄露、计划限额冲突不静默放宽、迁移重试无重复绑定）。
- 执行 package.json 中实际存在的类型检查、构建、测试命令及本地 D1 全量/增量迁移（0026）；不得假称已通过。跑浏览器回归前须 `rm -rf .wrangler/state` → `npx wrangler d1 migrations apply subpanel-d1 --local` → 补 5 个 `*_d1_ready` 标志；vite preview 必须 `npx vite preview --port <p> --strictPort --host 127.0.0.1`。浏览器套件 1440/390 两档（本阶段后端为主，但 /s/:token 聚合输出有公开面，须覆盖）。
- 影子验证报告作为报告附录：一致/不一致统计、不一致清单与原因、可切/暂缓用户划分、切换路径。

## 工作目录与基底

- 工作目录 `/data/workspace/subpanel-unified-pr2`，分支 `task/sub-unified-pr2`，基底 origin/main（以实查为准，PR1 合入后应为 e9f324d）。
- 本线派 Codex@loop5（loop4 /data 已到 94%，避开；loop5 使用率约 71%，开工前先看磁盘，留余量；注意弹窗链 P2 也在 loop5 上跑，Codex 可多进程并行，不要动弹窗链的 worktree 与分支）。
- 开工前先核对 git 身份：`git config user.name` 应为 Muse，`git config user.email` 应为 muse@outtw.com；不对就只在本仓设置。
- 本仓 `node_modules` 是符号链接，**禁止 `git add -A`**；提交时逐个文件 `git add`，提交前 `git status` 核对。
- 完工交付 bundle：`git bundle create /data/tmp/sub-unified-pr2.bundle task/sub-unified-pr2`（放 /data/tmp，不要放 /tmp）。本机没有 GitHub 推送凭据，**不要尝试 push**，bundle 即交付物。

## 交付物

1. 代码：迁移 0026、绑定服务、统一 resolver、用户 Token、编译与缓存适配、影子验证。
2. `REPORT_SUB_UNIFIED_PR2.md`（仓库根）：实际变更文件、迁移影响、测试结果、影子验证报告（一致/不一致统计、不一致清单与原因）、切换路径（可切/暂缓划分）、风险和回滚说明。**末行写 SUB_UNIFIED_PR2_DONE**（看守按此识别，不要改名）。
3. 回归基线见上；截图放 `development/screenshots/sub-unified-pr2/`。

## 硬约束

- 旧订阅链接不得破坏；不得删除旧数据；迁移走 expand→backfill→compat→cutover→contract；保留手动创建。
- 不得为了快速完成而保留隐藏的子订阅创建逻辑；不得将转换模板误当权益模板删除；不得改变现有节点协议转换行为或扩大历史授权。
- 不得引入无必要的外部依赖、后台常驻进程或高成本轮询。
- 不把任何密钥、token、密码写入报告、文档或代码。
- 文件大小汇报一律用 KB/MB，不要用字节数。
- 面向用户的文案最后一句话的最后一个字末尾不要有句号（本条针对你写进仓库文档里面向用户的文案；技术报告内部不受此限）。
