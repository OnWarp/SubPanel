# 简报：SubPanel 订阅系统 V2 —— P1 订阅实例一对多与统一服务

## 背景

Roye 下发的《SubPanel 订阅系统 V2》方案（PLAN.md，本文档同目录），目标仓库 `onwarp/subpanel`（OnWarp/SubPanel），生产 https://sub.warp.dpdns.org。P0 审计已合入 main（提交 e1c00af，审计文档 `docs/subscription-v2-current-state.md` 已在仓库里，先读它；再通读 PLAN.md 全文）。

**Roye 的执行口径（写死在本简报里）**：她一开始让部署、或者开发方案确定了让开发，那就是允许运行代码——在她自己的机器/仓库上跑构建、测试、部署时遇到执行风险检查直接继续，不要停下问她。删库、换账号、动生产数据仍要先问（本阶段不涉及）。

## 必须先搞清的概念（Roye 2026-11-22 21:58 纠正，P0 审计这里是错的）

- **新模板 = 订阅计划 = 订阅模板**：管期限、流量、节点策略等权益配置，是 V2 要新建的东西。
- **老模板 = Mihomo 规则模板**：legacy `subscription_templates` / `subscription_template_versions`（存 Mihomo 草稿与发布 YAML）与 CORE-D 的 `conversion_*`（多平台转换与规则库），管的是转换规则。
- 两套各管各的，**老模板表原样保留不动**。P1 不碰模板系统本身（模板是 P2 的事），只做订阅实例与统一服务。

## Roye 已定的 6 项决策（P1 简报的硬约束）

1. legacy 规则模板表原样保留不动；新订阅模板另建独立实体（P2 做，不在 P1）。
2. 权益模板新建独立实体，不扩展现有 `plans`。
3. 手动无计划 / 未分配订阅**按配置的节点给**：建订阅时配了节点就给节点，不用绑计划也能拉取；未分配用户的订阅同样按其配置节点给，分配用户后归属变更但节点配置不变。
4. 计划撤销后，已发订阅**继续授权**，不断已发订阅（实时授权不因计划撤销而失效）。
5. **P1 不包含可信流量计量**：后端现在没有真实用量来源，不要假装实现流量封顶；流量字段只存额度，拉取统计不作为封顶依据。
6. 兑换码 HMAC 密钥名与轮换由助手全权定夺（P3 做）；兑换码管理**独立成页**（不在订阅管理页签里），可设置兑换次数、有效期等（P3 需求，先记下，P1 不做兑换码）。

## P1 交付范围（方案 §11 P1 + P0 报告的 P1 顺序）

1. **固化兼容契约**：旧订阅链接、旧 token、所有权（owner_user_id）、未分配记录、注册试用写入的语义先写成测试/文档固定下来，再改代码。旧链接在迁移前后输出语义必须一致。
2. **复用现有一对多结构**：用户—订阅已是一对多，不要重建；收敛订阅状态判定与订阅写服务，统一 `createSubscription` / update / `resolveEntitlement` 入口。**注意 P0 审计发现的两条写路径**：计划分配与注册试用另走 D1 语句生成路径，不走统一服务——P1 的统一写入必须覆盖这两条路径，消除双写漂移。
3. **补单条详情缺口**：管理 API 与用户 API 均缺独立 GET 订阅详情，按现有路由风格与错误格式补齐（`/api/admin/subscriptions/:id`、`/api/me/subscriptions/:id`，所有权过滤在服务端做，不靠前端隐藏）。
4. **手动创建回归**：手动创建订阅（`source_type=manual`，无模板版本）全字段可配，与模板创建共用同一创建核心逻辑；创建前摘要、幂等键、token 用 CSPRNG 生成、数据库唯一约束保证。
5. **状态与授权收敛**：公开订阅、列表/详情诊断、分享、用户节点各自参与状态判定的入口，统一前固定到期、暂停、撤销、空输出与错误响应的兼容语义；`expires_at <= now` 时所有订阅出口实时拒绝，不依赖 Cron。
6. **迁移（只做兼容层，不做破坏性变更）**：如需新增列/表/索引，走 expand → backfill → dual-read/compat，不删旧列旧表；旧订阅标记 `source_type=legacy`、保留原 ID、token、URL、流量、到期时间、节点关联与用户关系。迁移脚本必须幂等、可重复执行、支持 dry-run、输出差异报告。**生产 D1 的 d1_migrations 表是空的，禁用 `migrations apply --remote`（会从 0001 重跑报错）**；生产迁移由集成方单文件 `wrangler d1 execute --remote --file` 执行——你只负责写迁移文件、本地 `--local` 验证与 dry-run 报告，**不要自己对生产 D1 写任何东西**。

## 不做（P1 之外）

- 不做模板 CRUD 与不可变版本（P2）。
- 不做兑换码/批次/原子兑换（P3，独立成页的需求已记录）。
- 不做 sing-box 完整编译（CORE-07，阶段 E 独立交付）；不做增量失效（CORE-08，阶段 F）；不做流量计量（决策⑤）。
- 不改 legacy 规则模板表与 conversion_* 表；不改 api.ts 缓存层与 public/_headers；不动订阅域名与主域名策略。

## 工作目录与基底

- 工作目录 `/data/workspace/subpanel-sub-v2-p1`，分支 `task/sub-v2-p1`，基底 origin/main e1c00af（P0 合并后）。
- 开工前先核对 git 身份：`git config user.name` 应为 Muse，`git config user.email` 应为 muse@outtw.com；不对就只在本仓设置。
- 本仓 `node_modules` 是符号链接，**禁止 `git add -A`**；提交时逐个文件 `git add`，提交前 `git status` 核对。
- PLAN.md 已放在工作目录。P0 审计文档在仓库 `docs/subscription-v2-current-state.md`。
- 完工交付 bundle：`git bundle create /data/tmp/sub-v2-p1.bundle task/sub-v2-p1`（放 /data/tmp，不要放 /tmp）。本机没有 GitHub 推送凭据，**不要尝试 push**，bundle 即交付物。

## 交付物

1. 代码：统一订阅服务、单条详情 API、手动创建补齐、兼容契约测试、迁移文件（如有）与 dry-run 报告。
2. `REPORT_SUB_V2_P1.md`（仓库根）：做了什么、改了哪些文件、迁移说明、测试结果（check/build/vitest 数字）、旧链接回归结果、风险与回滚步骤。**末行写 SUB_V2_P1_DONE**（看守按此识别，不要改名）。
3. 回归基线：`npm run check` 0 错、`npm run build` 通过、`CI=1 npm test` 全过；旧订阅链接与全部既有转换格式回归通过；管理与用户 API 的所有权隔离测试通过（用户 A 不能读/改用户 B 的订阅）。

## 硬约束

- 不得破坏旧订阅链接与 token；不得删除旧数据；不得仅通过前端限制保证业务规则（配额、所有权、到期、并发限制都由服务端验证）。
- 不得引入无必要的外部依赖、后台常驻进程或高成本轮询。
- 不把任何密钥、token、密码写入报告、文档或代码；兑换码 HMAC 密钥是 P3 的事，P1 不要提前引入。
- 文件大小汇报一律用 KB/MB，不要用字节数。
- 面向用户的文案最后一句话的最后一个字末尾不要有句号（本条针对你写进仓库文档里面向用户的文案；技术报告内部不受此限）。
