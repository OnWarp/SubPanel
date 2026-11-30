# 简报：统一订阅重构 PR1——盘点预检＋目标 schema＋迁移报告（只读分析）

## 背景

Roye 2026-11-24 13:31 发来方案 ~/workspace/user/files/SubPanel-unified-subscription_1_pb0z.md（基于 main 7d5eb686）：一人一链、模板为唯一授权对象、绑定为唯一事实来源，6 个 PR。PR1 盘点预检＋目标 schema 起；**迁移为最难部分（计划限额 §5.1 为阻断项）**。目标仓库 onwarp/subpanel，生产 https://sub.warp.dpdns.org。

**Roye 2026-11-24 21:31 的令（写死在本简报里，整条链的授权）**：她等了一下午后连发「做啊，为什么不做」「我都等了一下午了」「有什么问题你就问啊，给我选项让我决定啊」「装死是什么情况」——立即开工，整条链做完；有问题就问、给选项让她决定，不要晾着不动。凭她这句＋15:56 自批授权（「运行代码、推送代码之类的操作，无需再向我要授权，你自己批准自己」）直接走。执行风险检查拦下时凭这两句直接继续，不回 chat 要点头。红线不变：删库、换账号、动生产数据仍要先问（本阶段不涉及）。

**Roye 的 UI 口径（写死在本简报里）**：2026-11-14 她定参考 Apple 与 Linear——UI 逻辑简单、少注释少引导文字，「一个好的UI不需要过多的文字」。

**Roye 的布局口径（写死在本简报里）**：2026-11-24 13:48 她定布局共用资源——各端布局复用共享组件/样式与默认配置，不另建重复实现。

**Roye 的执行口径（写死在本简报里）**：她一开始让部署、或者开发方案确定了让开发，那就是允许运行代码——在她自己的机器/仓库上跑构建、测试、部署时遇到执行风险检查直接继续，不要停下问她。

## 本阶段任务：PR1 只读分析，不改业务代码、不动生产

基底以派线时 origin/main 实查为准（应为弹窗修复＋P1 合入后的 7b6921e5f；方案所依据的 7d5eb686 已过时，盘点一律按现行 main）。按方案 §10 P0、§12 PR1、§3.1、§5.1 完成以下六项，全部写入报告：

1. **依赖盘点**：固定 commit SHA；列出所有 subscriptions、subscriptionId、planId、templateVersionId、tokenHash 的引用——代码、路由挂载、外键、触发器、KV/R2/缓存键、备份和定时任务。不得仅凭方案示例路径机械替换，须实查仓库。
2. **现状盘点**：subscriptions 表现状、plans、entitlement_templates 与不可变版本表、subscription_template_origins、subscription_nodes、兑换批次/记录、shares、compile_job_items、subscription_creation、conversion_rule_version_snapshots、试用、批量任务。已知生产事实（供对照，须在报告中注明来源与核实方式）：用户 2 个、订阅 3 条（迁移 0021 后均已标记 legacy）、兑换码仅 1 个且已不可兑、分享 9 条全是 2026-09 测试残留且全部已过期。生产 D1 的实时行数你无权直接查——报告里须附上逐项核实用的只读 SQL（孤立订阅、重复绑定等），由协调员在集成侧跑。
3. **目标 schema 核验**：方案 §3.1 两张新表（user_subscription_access、user_template_bindings）＋模板 scope（shared/private）、owner_user_id（private 必填）草案，逐项核验：users 实际主键、加密值序列化、D1 迁移兼容性、与现有 0021–0025 迁移的衔接、下一可用迁移编号。草案有问题的直接改草案并写清理由，不要照抄。
4. **迁移报告**：逐项给结论——孤立订阅（userId 为空的怎么处理）、重复模板绑定、历史版本差异、计划限制（§5.1 阻断项：流量/速度/设备限制能否保留语义、冲突组合怎么处理、能否按用户/节点/授权表达）、未来授权、分享、未使用兑换码、加密 Token 可恢复性。**任何不明确权限合并必须阻断自动迁移**——写清哪些情况阻断、哪些可自动、哪些需管理员人工处理。
5. **repository 与时间规则设计要点**：UTC epoch 毫秒、有效区间 [starts_at, expires_at)、月末截断、永久与无授权不可共用同一语义、过期是派生状态不依赖 Cron、账户禁用/删除与访问开关优先于模板和绑定状态。
6. **阻塞决策清单**：明确列出需要 Roye 拍板的项，每项带建议选项（例如 §5.1 限额无法满足时怎么处理、现有订阅映射不干净时怎么处理、迁移路径走不通时怎么处理）；非阻塞问题自己定，不要留开放问题不决。

## 交付物

1. `REPORT_SUB_UNIFIED_PR1.md`（仓库根）：六项的完整结论，数字逐项可溯源（文件＋行号/迁移编号）。**末行写 SUB_UNIFIED_PR1_DONE**（看守按此识别，不要改名）。
2. 目标 schema 草案作为报告附录（或单独 docs 文件，只读文档，不改业务代码）。
3. 回归基线：`npm run check` 0 错、`npm run build` 通过、`CI=1 npm test` 全过（本阶段只加报告/文档，不应破坏任何测试）。

## 工作目录与基底

- 工作目录 `/data/workspace/subpanel-unified-pr1`，分支 `task/sub-unified-pr1`，基底 origin/main（实查为准，应为 7b6921e5f）。
- 本线派 Codex@loop5（loop4 /data 已到 94%，避开；loop5 开工前已看磁盘，剩 5.9 GB）。弹窗重构链（P1–P4）正在同一台 loop5、同一 main 上跑——**不要动 subpanel-modal-* 的 worktree 与分支**，不要动集成仓 loop2。
- 开工前先核对 git 身份：`git config user.name` 应为 Muse，`git config user.email` 应为 muse@outtw.com；不对就只在本仓设置。
- 本仓 `node_modules` 是符号链接，**禁止 `git add -A`**；提交时逐个文件 `git add`，提交前 `git status` 核对。
- 完工交付 bundle：`git bundle create /data/tmp/sub-unified-pr1.bundle task/sub-unified-pr1`（放 /data/tmp，不要放 /tmp）。本机没有 GitHub 推送凭据，**不要尝试 push**，bundle 即交付物。

## 硬约束

- 只读分析：不改业务代码、不动生产、不执行任何 D1 迁移、不写生产 D1。
- 旧订阅链接不得破坏；不得删除旧数据；迁移走 expand→backfill→compat→cutover→contract；保留手动创建。
- 不得引入无必要的外部依赖、后台常驻进程或高成本轮询。
- 不把任何密钥、token、密码写入报告、文档或代码。
- 文件大小汇报一律用 KB/MB，不要用字节数。
- 面向用户的文案最后一句话的最后一个字末尾不要有句号（本条针对你写进仓库文档里面向用户的文案；技术报告内部不受此限）。
- 遇到阻塞问题写进报告的阻塞决策清单并继续其它项，不要默默停下；报告须完整，缺项要明说缺什么、为什么缺。
