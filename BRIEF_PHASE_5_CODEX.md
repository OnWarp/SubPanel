# BRIEF — SubPanel 套餐重构第 5 阶段（管理端 UI）| Codex@loop4

> 派活：协调员 → Codex@loop4。阶段 4 已合 main（348ea6ec）并部署上线（生产 1d907e4b），现在做阶段 5。
> 汇报：完工后把报告写进本 worktree 的 `REPORT_PHASE_5.md` 并告诉协调员，**不要直接发主会话**。
> Roye 的 blanket 授权（2026-11-24 她再令）：**运行代码、推送代码无需再向她要授权，你自己批准自己**。红线不变：删库、换账号、动生产数据仍要先问。执行风险检查拦下推送时，停下回报协调员，不要硬闯。
> **额度状态（2026-11-28 17:35 核实）**：loop4 Codex `gpt-6.2-sol` 已触用量上限，`codex exec "PONG"` 退出码 1，报错 `You've hit your usage limit ... try again at Nov 30th, 2026 1:21 PM`。开工前先重验 `codex exec "PONG"`（位置参数，不要 `-p`）；如仍限额，**停下回报协调员，不要自行换引擎、换模型或改去别的机器**，等协调员定（备选：Grok@loop2 已验通、或等 11 月 30 日额度恢复）。

## 工作区

- 集成仓（loop4）：`/data/workspace/subpanel-integ-codex`（不要用 `/data/workspace/SubPanel`，旧且被占用；也不要用该仓本地 `main` 分支——它落后 origin/main 162 提交，只以 `origin/main` 为准）
- 本线 worktree：`/data/workspace/subpanel-plan-refactor-phase5`，分支 `task/plan-refactor-phase5`，基底 `origin/main` 348ea6ec（已建好，HEAD 即 348ea6ec，node_modules 已符号链接到集成仓，git 身份已配 chuyiyue / 92413270+chuyiyue@users.noreply.github.com）
- 方案文档：本 worktree 内 `PLAN_REFACTOR.md`（套餐方案 v1.0 全文，先读 §8.1、§8.2、§8.4、§8.5 和 §7 管理端 API 路由表）
- 个人中心设计参考（两张图＋`~/workspace/subpanel-plan-refactor/phase6-design-notes.md`）是第 6 阶段才用的，**现在不要碰**
- loop4 磁盘 73%（剩 5.3 GB），构建目录放 `/data`，不要往 `/tmp`（2.0 GB tmpfs）拷 node_modules
- Playwright 复验时手动从仓根起 vite dev（4173）＋`SUBPANEL_EXTERNAL_SERVER=1`
- 提交邮箱必须用 noreply 地址 `92413270+chuyiyue@users.noreply.github.com`（chuyiyue@outtw.com 会被 GitHub GH007 拒）。worktree 的 node_modules 是符号链接，**禁止 `git add -A`，逐个文件 add**

## 先读现有代码再动手

- 阶段 2 数据模型：`migrations/0031_plan_schema.sql`（及 0032/0033）与 `worker/plans/repository.ts`
- 阶段 3 权益层：`worker/plans/entitlements.ts`、`service.ts`、`tokens.ts`（套餐服务、实例生命周期、独立/聚合 token、订阅输出）
- 阶段 4 兑换层：`worker/plans/redeem.ts`、`redeem-limits.ts`、`routes.ts`、`docs/plan-redeem-api.md`
- 现有管理端页面结构、路由、组件库、设计 token；现有后台鉴权守卫与 CSRF 写法
- **先盘点哪些管理端 API 已有**（阶段 3/4 已建的），缺的按 §7 路由表补齐后端再接 UI

## 阶段 5 范围：方案 §12 第 5 项＋§8 前端

### 管理端 API（§7 路由表；已有则复用，缺的补齐）

- `GET/POST /admin/plans`、`GET/PATCH/DELETE /admin/plans/:id`、`POST /admin/plans/:id/duplicate`、`GET /admin/plans/:id/users`
- `GET/POST /admin/users/:id/plans`、`PATCH /admin/user-plans/:id`、`POST /admin/user-plans/:id/renew`、`POST /admin/user-plans/:id/pause` 或 `resume`、`DELETE /admin/user-plans/:id`、`POST /admin/user-plans/:id/reset-token`、`POST /admin/users/:id/reset-aggregate-token`
- `GET/POST /admin/redeem-codes`、`PATCH /admin/redeem-codes/:id`、`GET /admin/redeem-codes/:id/redemptions`
- 全部管理员路由校验管理员角色；列表支持分页、搜索、状态筛选；响应包含计算状态、实际有效期、节点数和来源，不返回无关敏感字段；写操作沿用 CSRF 防护；审计记录分配、撤销、token 重置、套餐范围修改，不记录明文秘密

### 套餐管理（§8.1）

- 列表：搜索、状态筛选；列：名称、节点组、默认有效期、用户数、状态
- 新建/编辑：名称、描述、可搜索多选节点组、有效期预设/自定义/永久、启用状态、备注；实时展示去重节点数及空节点组警告
- 详情分概览、节点组、已分配实例，支持从详情分配用户；菜单含编辑、复制、启停、归档，危险操作显示影响实例数量并确认
- 节点组详情展示引用套餐，删除被引用组前必须处理关联，不能静默造成套餐空组

### 用户管理（§8.2）

- 用户详情新增/重构「套餐」区，顶部显示聚合订阅状态及复制入口，列表列套餐名称、来源、生效/到期时间、状态、节点数及操作
- 添加套餐弹窗：选已有套餐、默认或自定义有效期、备注；允许重复添加同款套餐
- 行菜单提供复制链接、续期、暂停/恢复、修改有效期、重置 token、撤销
- 批量分配必须逐用户明确成功或失败，避免重复提交

### 兑换码管理（§8.4）

- 列表：脱敏码、套餐、授予时长、已用/总次数、兑换截止时间、状态、操作
- 生成弹窗：套餐选择、数量、使用次数、有效期覆盖、备注；生成结果支持一次性复制/导出
- 详情展示兑换记录及关联用户套餐；废弃旧订阅模板选择器

### 菜单与路由（§8.5）

- 保留节点管理、节点组、套餐管理、用户管理、兑换码、系统设置；旧订阅分组、模板、分配页面合并至对应新页面；旧后台 URL 可重定向，但不能与公开订阅路由混淆。保留其他原有功能入口

## UI 口径

- 延续 Vercel 风格（页面标题、简短操作栏、数据表格、详情抽屉或独立详情页；减少嵌套卡片、重复标签、无意义统计及大面积彩色背景）
- 保留现有侧栏、移动端底栏、深浅色主题、设计 token 和组件库；**不得为了本次重构替换整个 UI 框架**
- 文案保持克制（2026-11-28 文案精简口径）：冗余文字直接删，必要长注释折叠进圆圈叹号 ⓘ 图标（复用现有 Tooltip/Popover）；面向用户的文案最后一句末尾不要句号

## 测试（必须全覆盖）

- `npm run check` 0 错误；全量 vitest 通过
- 管理端页面 Playwright 390px 宽度无溢出、关键操作可达；深浅色、键盘操作覆盖
- 鉴权测试：非管理员拒绝管理端 API 与页面
- **不得通过删除测试掩盖回归**
- 验收对照方案 §11：同一用户两次同款套餐得两个实例与两个独立 token；套餐停用/归档语义；重置独立 token 不影响聚合、重置聚合不影响独立；节点组变更实时影响输出

## 迁移与生产红线

- 如需新迁移：用下一个号 **0034**（0031–0033 已在生产 D1），附回滚脚本；先备份、增量、幂等、dry-run；先在本地 D1 演练
- **不要直接动生产 D1，只读盘点可以**。未完成迁移验证时不删旧数据、不宣称生产可用

## 推送

- loop4 无推送密钥（`~/.ssh/subpanel-deploy` 只在 loop2）。做完后把分支打成 bundle 传到 loop2（instabox pull/push），在 loop2 克隆里 fetch 核对，再用 `GIT_SSH_COMMAND="ssh -i ~/.ssh/subpanel-deploy -o IdentitiesOnly=yes"` 推送。如推送被执行风险检查拦下，停下回报协调员，不要硬闯
- `BRIEF_PHASE_5_CODEX.md`、`REPORT_PHASE_5.md`、`PLAN_REFACTOR.md` 是 worktree 本地工作文件，**不要提交进分支**

## 交付

- 前后端代码、API 文档（更新 `docs/plan-redeem-api.md` 或新增管理端 API 文档）、自动化测试、已知限制清单
- 报告 `REPORT_PHASE_5.md`：分支、提交号、文件清单（带大小 KB/MB）、`npm run check` 与全量 vitest 结果、Playwright 结果（390px 无溢出）、推送状态（已推上远端或被拦下，bundle 位置）
