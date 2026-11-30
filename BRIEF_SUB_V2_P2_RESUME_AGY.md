# 续跑简报：SubPanel 订阅系统 V2 —— P2 节点组与模板版本（agy 接手）

## 任务性质

你是接手，不是开工。P2 已由 Codex 在 loop4 上做到收尾验证阶段，因 ChatGPT 账号额度耗尽退出；你的工作是**在原地把剩下的收尾做完并交付**，不是重做 P2。先读本简报，再读工作目录里的 `BRIEF_SUB_V2_P2.md`（原 P2 简报，范围以它为准）、`PLAN.md`（重点 §2.2、§2.6、§3.1、§6.4–6.5、§11 P2、§14.5、§15.1–15.2），以及仓库里的 `docs/subscription-v2-current-state.md`、`REPORT_SUB_V2_P0.md`、`REPORT_SUB_V2_P1.md`、`docs/subscription-v2-p1-compatibility.md`。

## 续跑起点（已核实的状态）

- 工作目录 `/data/workspace/subpanel-sub-v2-p2`，分支 `task/sub-v2-p2`，基底 P1 提交 e928880；当前 HEAD 是 WIP 提交 `6200d88`（"WIP: subscription V2 P2 (agy resume point)"，41 个文件，+2284/−147），工作区干净。
- **已完成的部分**：订阅模板实体与不可变版本、模板 CRUD、模板创建订阅（统一创建表单模板模式）、节点组动态引用、模板列表/编辑 UI 均已写好；`npm run build` 通过；最后一次 `vitest` 全绿（62 个文件 / 536 项）；P1 兼容性捕获完成（18 outputs / 18 conditional responses）；迁移文件 `migrations/0022_subscription_v2_p2.sql` 已写好并通过 dry-run（见 `docs/subscription-v2-p2-dry-run.json`），**但未上生产**；浏览器截图 5 张在 `development/screenshots/sub-v2-p2/`。
- 关键新文件：`migrations/0022_subscription_v2_p2.sql`、`src/features/delivery/EntitlementTemplatesPanel.tsx`、`src/features/delivery/NodeAssignmentPicker.tsx`、`src/features/delivery/entitlement-types.ts`、`worker/delivery/entitlement-templates.ts`、`worker/delivery/entitlement-template-routes.ts`、`shared/subscription-duration.ts`、`development/tests/worker/subscription-v2-p2.test.ts`、`development/scripts/subscription-v2-p2-migration.py`。
- **没有的东西**：`REPORT_SUB_V2_P2.md` 还没写；bundle 还没打；提交只有一个 WIP 提交，未整理。
- `node_modules` 是指向 `/data/workspace/subpanel-p4-prep/node_modules` 的符号链接（package.json 与 package-lock.json 与 P4 准备线完全一致，复用无风险），**禁止 `git add -A`**；提交时逐个文件 `git add`，提交前 `git status` 核对。本克隆的 git 身份尚未设置，提交前只在本仓设置：`git config user.name Muse`，`git config user.email muse@outtw.com`，不要改成别的。本机没有 GitHub 推送凭据，**不要尝试 push**，bundle 即交付物。

## 剩余工作（只做这些）

1. 复核 WIP 状态：跑 `npm run check`（0 错）、`npm run build`、`CI=1 npm test` 全过；按原简报做回归（模板修改不回写旧订阅、节点组变更按策略生效、旧链接与既有转换格式回归；桌面 1440px、笔记本 1024px、移动 390px 视觉回归）。缺什么补什么，但不要扩大范围。
2. 写 `REPORT_SUB_V2_P2.md`（仓库根）：做了什么、改了哪些文件、迁移说明、测试结果（check/build/vitest 数字）、回归结果、风险与回滚步骤。**末行写 SUB_V2_P2_DONE**（看守按此识别，不要改名）。
3. 把分支提交整理干净：WIP 提交可以保留为一个提交，或按逻辑拆成 2–3 个提交；不要把调试垃圾、临时文件带进提交。提交信息写清楚改了什么。
4. 打 bundle：`git bundle create /data/tmp/sub-v2-p2.bundle task/sub-v2-p2`（放 /data/tmp，不要放 /tmp）。打完记 sha256 与大小，写进报告。

## 迁移红线

- 迁移 `0022` **只写文件、本地 `--local` 验证与 dry-run**，**不要在开发机上对生产 D1 执行任何写操作**。
- 生产 D1 的 `d1_migrations` 表是空的，**禁用 `migrations apply --remote`**；生产迁移由集成方先备份生产 D1 再单文件 `wrangler d1 execute --remote --file` 执行，与你无关。

## 范围红线（原简报的硬约束，续跑同样有效）

- **新模板 = 订阅计划 = 订阅模板**（管期限、流量、节点策略等权益配置，新建独立实体 `entitlement_templates` / `entitlement_template_versions`，不扩展 `plans`）。**老模板 = Mihomo 规则模板**（legacy `subscription_templates` / `subscription_template_versions` 与 CORE-D 的 `conversion_*`），**原样保留不动，P2 不碰**。
- 模板修改不回写既有订阅：改模板产生不可变新版本，已有订阅与已生成兑换码绑定旧版本；停用模板禁止新建发放与新生成兑换码，但不撤销已创建订阅；模板删除用软删除/归档，存在关联记录的不可硬删除。
- 节点组与订阅模板分离：模板里的节点组 ID 在实例中保留**动态引用**（组变了，引用它的订阅输出跟着变），直接选的节点是订阅独立分配记录（快照）；删组前检查引用数量，不许悬空引用；处理空组、禁用节点、删除节点、重复节点、排序、组与直接节点重叠去重。
- 模板创建订阅复用 P1 的统一 `createSubscription` 核心逻辑，不要另写一套落库规则；统一创建表单顶部 segmented control「使用模板 | 手动创建」；覆盖后标记「已自定义」，仍保留来源版本。
- 导航：**不增加一级侧栏入口**。模板放在现有「订阅管理」下的二级页签「订阅模板」。**兑换码是 P3 的事，P2 只留导航位置，不要做兑换功能**。
- 不做 sing-box 完整编译、不做增量失效、不做流量计量；不改 `plans` 表、api.ts 缓存层与 public/_headers；不动订阅域名与主域名策略。
- 不得破坏旧订阅链接与 token；不得删除旧数据；不得仅通过前端限制保证业务规则（所有权、到期、配额都由服务端验证）。不把任何密钥、token、密码写入报告、文档或代码。文件大小汇报一律用 KB/MB，不要用字节数。面向用户的文案最后一句话的最后一个字末尾不要有句号。

## 模型（钉死）

- 只用 Gemini 自带模型：`gemini-3.8-flash-medium`。**绝对不许用 Claude / Opus / GPT-OSS**——那是 agy 的第三方模型额度，Roye 2026-11-03 已定不许用。
- 本次派发命令已钉死该模型；你执行过程中如需换模型，只能在 Gemini 3.8 Flash 的 High/Medium/Low 三档内选，不许切到任何第三方模型。

## Roye 的执行批准（写死在本简报里）

这是她自己的机器和仓库：开发、构建、测试时遇到执行风险检查直接继续，不要停下问她。她一开始让部署、或者开发方案确定了让开发，那就是允许运行代码。删库、换账号、动生产数据仍要先问（本阶段不涉及删库、不动生产）。

## 交付物

1. 代码（WIP 之上的收尾补完）。
2. `REPORT_SUB_V2_P2.md`，末行 `SUB_V2_P2_DONE`。
3. bundle `/data/tmp/sub-v2-p2.bundle`（task/sub-v2-p2），附 sha256 与大小。
