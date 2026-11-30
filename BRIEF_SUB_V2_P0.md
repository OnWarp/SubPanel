# 简报：SubPanel 订阅系统 V2 —— P0 仓库审计（只审计，不写功能代码）

## 背景

Roye 下发《SubPanel 订阅系统 V2：架构重构与完整开发实施方案》（PLAN.md，本文档同目录），目标仓库 `onwarp/subpanel`（GitHub 公开仓库 OnWarp/SubPanel），生产 https://sub.warp.dpdns.org。

**关键前提**：这份方案是作者在没读过仓库源码的情况下写的，里面所有表名、目录、路由、框架名都是“目标设计与可执行验收规范”，不代表仓库真实情况。你的任务是按方案 §1 做 P0 审计，产出真实映射，指出方案与现实的冲突。**未完成审计不得执行任何破坏性迁移；本阶段只审计，不改功能代码、不动生产数据、不执行任何迁移。**

## 工作目录与基底

- 工作目录 `/data/workspace/subpanel-sub-v2-p0`，分支 `task/sub-v2-audit`，基底 origin/main 最新（2026-11-22 已合入 CORE-D，合并提交 9f1aaa1）。
- 开工前先核对 git 身份：`git config user.name` 应为 Muse，`git config user.email` 应为 muse@outtw.com；不对就用 `git config user.name Muse && git config user.email muse@outtw.com` 在本仓设置（只设本仓）。
- 本仓 `node_modules` 是符号链接，**禁止 `git add -A`**；提交时逐个文件 `git add`，提交前 `git status` 核对。
- PLAN.md 已放在工作目录（`/data/workspace/subpanel-sub-v2-p0/PLAN.md`，读全文，52,820 字节）。先通读全文再动手。

## 已知现状（审计起点，须逐项核实，不要照抄）

- 技术栈（待核实）：TypeScript + Vite 前端 SPA，Cloudflare Workers 后端（Hono），D1 为主存储，KV 为辅；包管理器 npm；测试 vitest + Playwright；wrangler 配置 wrangler.jsonc。
- 生产 D1 `subpanel-d1`（d8360141-8f44-4550-8656-5931231bb020），KV DATA；生产 d1_migrations 表是空的，迁移一律单文件 `wrangler d1 execute --remote --file` 执行，禁用 `migrations apply --remote`（本阶段不需要执行任何迁移，只需核实机制）。
- 订阅模型（待核实）：subscriptions 表已有 userId、planId、groupIds、token、expiresAt、流量字段；创建走统一 `createSubscription` 服务；订阅状态判定在 worker/delivery/lifecycle.ts（pending/active/disabled/expired/revoked/owner_unavailable/no_plan/no_groups/no_nodes/incompatible）；拉取统计、令牌、批量换计划等在 CORE-B 已做。
- 模板模型（重点核实，方案 §2.2/§3 的映射关键）：旧模板系统 subscription_templates + subscription_template_versions（legacy）；**2026-11-22 刚上线的 CORE-D（阶段 D，CORE-05/06）新增 conversion_profiles / conversion_profile_versions / conversion_bindings / conversion_rule_sources（迁移 0020），Mihomo 模板已支持 mode: rule、策略组、规则库、草稿预览/发布/回退**。审计必须说清：方案里的 subscription_templates / subscription_template_versions 对应的是旧 legacy 表还是 CORE-D 的 conversion_* 表，两者关系是什么，哪些已实现、哪些没有。
- 节点与分组（待核实）：nodes 表、groups 表（CORE-C 后分组支持动态规则 AND+正则、match_rules；节点存储键带来源范围）；订阅通过 groupIds 选组，也支持直接节点；节点来源同步、租约、失败退避在 CORE-C 已做。
- 订阅转换（待核实）：Mihomo 是唯一完整规则配置输出（mode: rule、proxies、proxy-groups、rules、MATCH）；sing-box 目前只有模型与占位，完整编译是 CORE-07（阶段 E，未做）；Surge/Loon/Quantumult X 目前仅节点订阅。
- 兑换码：**目前仓库里没有兑换码/批次系统**（待核实确认），是 V2 新增的最大一块。
- 用户模型（待核实）：users 表（D1，accounts_d1_ready 标志控制 D1/KV 后端切换）；用户与订阅是一对多（userId 外键）；管理员 alone；登录会话、RBAC、审计日志现有实现位置待查。
- 域名：面板域名 sub.warp.dpdns.org；订阅域名策略、多域名、主订阅域名待核实。
- 在途计划（必须在审计中说明重叠与冲突）：《SubPanel 核心功能完善开发方案》阶段 A–H 已完成 A/B/C/D；排队中的有 E（CORE-07 sing-box 完整编译）、F（CORE-08 增量失效）、G 高级运营、H 流量配额路径（待 Roye 选，现行只展示额度）。V2 的 P1/P2 与 E/F 有重叠可能，审计要明确指出哪些工作已由 CORE 线完成、哪些重复、哪些冲突，并给出推荐顺序（不要擅自决定砍掉 CORE 排队项，只报告）。

## P0 交付物

1. `docs/subscription-v2-current-state.md`（仓库内，提交进分支）：按方案 §1 的 10 行核查表逐项写实：工程结构、数据存储、用户模型、订阅模型、节点与节点组、订阅转换、域名、前端 UI、安全、测试与部署。每项写“现状是什么（文件/表/路由/命令）”，不要写目标。
2. “现有实体/路由 → V2 目标实体/路由”映射表（放在同一文档内）：逐个映射方案 §3.1、§4.2、§15.2、§15.3 里的实体与 API，标注三类：已存在（给出现实位置）、部分存在（差什么）、不存在（需新建）。方案里示例的表名/路由凡与现实不符，一律以现实为准并在表中注明偏差。
3. 冲突与风险清单（同一文档内）：方案假设与现实冲突的地方（至少覆盖：模板双系统 legacy vs conversion_*、兑换码缺失、sing-box 未实现、流量无真实计量——后端无真实已用流量数据、订阅状态多判定入口）；以及 V2 与 CORE 排队项（E/F/G/H）的重叠；以及 P1 实施前必须 Roye 拍板的事（例如：是否保留 legacy 模板表、兑换码密钥放哪个 Workers secret、流量计量是否纳入 P1）。
4. `REPORT_SUB_V2_P0.md`（仓库根）：审计摘要——基底 HEAD、审计时间、映射表要点、冲突清单、P1 建议（先做什么、后做什么、需要 Roye 定的事）。**末行写 SUB_V2_P0_DONE**（看守按此识别，不要改名）。
5. 回归基线（只读验证，不改代码）：`npm run check` 与 `npm run build` 能通过记下结果；`npm test`（vitest）跑一遍记通过数；任一失败只记录，不修复（P0 不修代码）。

## 硬约束

- 不写功能代码，不改 worker/src 业务逻辑，不执行任何 D1 迁移（本地也不执行写操作；只读查询本地 D1 如需验证表结构可用 `--local` 读；不要往生产 D1 发任何写请求，读生产也尽量避免——以仓库代码为准）。
- 不删除、不重命名任何文件；不碰生产配置与 secrets；不把任何密钥、token、密码写入报告或文档。
- 每阶段单独 PR 的约定本阶段不适用（P0 只有审计文档）；但分支必须推到远端，交付 bundle：`git bundle create /data/tmp/sub-v2-p0-audit.bundle task/sub-v2-audit`（交付物放 /data/tmp，不要放 /tmp）。
- 完工后把分支提交齐整（可多个逻辑提交），生成 bundle，报告写到仓库根 REPORT_SUB_V2_P0.md。
- 文件大小汇报一律用 KB/MB，不要用字节数。
- 面向用户的文案最后一句话的最后一个字末尾不要有句号（本条针对你写进仓库文档里面向用户的文案；技术报告内部不受此限）。
