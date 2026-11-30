# 简报：订阅分发页「分享设置」拆分分组卡

- 引擎：Codex@loop4（Roye 定「多用 GPT」）
- 基线：origin/main = d66d851（派活时点；P3 集成线在途，交付前若 main 已推进，先把 main 合进本分支再交付）
- worktree：/data/workspace/subpanel-delivery-grouping
- 分支：task/delivery-settings-grouping
- 交付：bundle（/tmp/delivery-settings-grouping.bundle，须过 git bundle verify）＋报告在分支内；不要硬推远端

## 问题（Roye 2026-11-20 15:08 截图定案）

系统设置 · 订阅分发页的「分享设置」是一张大杂烩卡：总开关、创建权限、默认策略、数量限额全混在一张卡里，双列乱排，同类项还不相邻——两个「上限」被拆到左右两列。Roye 原话：「为什么功能卡片要混在一个里面」。

## 改动范围

只动订阅分发页（DeliverySection 及同页分享设置组件）的前端结构，把「分享设置」一张混合卡拆成三张分组卡。沿用现行口径：白色卡片、卡片头胶囊按钮、发丝线分隔，不许卡中卡。

三张分组卡（标题为新增组标题，文案口径见红线）：

1. **分享开关**：分享功能（总开关）、创建分享
2. **默认策略**：默认允许原始链接、默认要求登录、默认访问保护、公网基址（若现属此卡）
3. **分享限额**：单订阅分享上限、单用户有效分享上限、最长有效期（天）

## 字段归属核对（硬要求）

- 先以现行代码实际字段为准逐个核对归属：截图里出现的字段按上表归组；截图之外的同卡字段按语义归入三组之一，并在报告里逐个列明归到哪组。
- 字段一个不许丢、不许改名、不许改义。
- 组内相关项相邻排列；限额的三个数字框同组同列或对齐成行，不要再左右乱拆。

## 红线

- **零功能改动**：字段、默认值、保存接口、校验、权限语义全不变，只改分组与排版。
- 文案除新增组标题外一律不动；面向用户的文案最后一句话的最后一个字末尾不要有句号。
- 不动 TemplatesSection（P3 线在途）。
- 配色令牌不变（靛蓝 #5e6ad2、浅 #F5F5F7、深 #08090A）。
- 禁止 git add -A（node_modules 是符号链接），逐个 add 具体文件。

## 验收

- `npm run check`、vitest 全量、页面测试、`npm run build` 全过，计数不得低于基线（基线参照：check 0 错误、vitest 481、页面测试 189、build 过；P3 若已先行合入 main 并合进本分支，以合并后基线为准）。
- Codex 沙箱内 localhost socket 受限，Playwright/页面套件若跑不起来，如实记录并把可在沙箱内跑的门槛跑全，不要谎报。
- 窄屏 390 与桌面 1440 各截一张分发页图存报告目录自查：无贴边、无裁切、分组清楚。沙箱限制导致截图做不了时，在报告里写明原因与替代自查方式。
- 报告 REPORT_DELIVERY_GROUPING.md 放分支根目录，写清：字段归组清单（每个字段 → 归入哪组）、改动文件清单、验收实跑计数、截图自查结果。

## 收尾

- 提交到 task/delivery-settings-grouping（逐个 add），生成 bundle 到 /tmp/delivery-settings-grouping.bundle 并自验 git bundle verify。
- 最后一行输出完成标志：CODEX_DELIVERY_GROUP_DONE
