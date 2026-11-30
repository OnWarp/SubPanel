# BRIEF — CORE-B 订阅闭环（续跑，Codex@loop5 接手）

## 背景
本线原由 Grok 在 loop2 施工，2026-11-22 因 Grok Build 额度耗尽（402）中断，现改派你（Codex@loop5）原地续跑。工作目录 /data/workspace/subpanel-core-b，分支 task/core-b-subscriptions，HEAD 5ad3954 是 Grok 全部未提交改动的 WIP 提交（19 个文件：14 改＋5 新增，含 worker/delivery/lifecycle.ts、fetch-stats.ts、links.ts 与 development/tests/worker/subscription-lifecycle.test.ts）。

先读三样再动手：
1. 本目录 BRIEF_CORE_B.md（原简报，范围与红线以它为准，随本简报一同下发）
2. PROGRESS-1B.md（Grok 的进度记录）
3. `git show --stat HEAD` 与各改动文件的实际内容，弄清已做到哪一步

## Grok 中断时的状态（原话）
「The node subscription suite is still red because public pulls and share preview hit D1 before the old row-only checks. I'll inspect those paths and restore the short-circuit before continuing verification.」
即：节点订阅套件仍红，公共拉取与分享预览在旧的行级检查之前就打了 D1，需要恢复短路逻辑。先修这个，再继续全量验证。

## 范围与红线（与原简报一致，重申关键项）
- 范围：计划 §2 全部（状态统一 CORE-01、订阅管理补齐、链接与域名）＋ CORE-02 平台能力标注落地 ＋ §5.3 拉取统计最小版。先核基线清单再补缺口，不重复造已有能力；已完成的部分不要重做，验证通过即可。
- **本线不新增 D1 迁移**；必须改表就停下写进报告。
- 不改现有 URL 与用户 token 语义；不动 api.ts 缓存层既有失效规则（除非为「缓存不绕过授权」修复且在报告中说明）；不碰 cron 与到期提醒。
- trafficGb/deviceLimit 只标注「配额定义／未强制执行」，不许伪造流量数字。
- 面向用户的文案最后一句话末尾不加句号。
- 提交时逐个文件 add，**禁止 git add -A**（node_modules 处理小心）；git 身份已配好（Muse / muse@outtw.com），开工先核一遍。

## 基线说明
本分支基底 a4fabff3。注意：主线 main 已前进到 58e8248（CORE-C 来源与节点已合入，Worker 套件 525 项）。**不要 rebase、不要合 main**，集成由我方处理；本分支上验收口径为基底的既有套件全绿（Worker 518、页面 228、controls 36、subscriptions 14、templates 93）＋本线新增测试全过，最终数字以实测为准写进报告。

## 验收门槛
- npm run check 0 错、build 通过；既有套件全绿且新增状态/权限/链接回归测试计入 Worker 套件；既有四支回归脚本（test-mobile-bar-inset、test-layout-switch-split、test-design-v2-p3、test-home-traffic，需要时先起 vite preview 端口 4182）全过。
- 截图：创建向导、订阅详情、批量工具栏在 1440/390px 各 1 张，存 development/screenshots/core-b/ 随提交进仓（development/test-core-b-screenshots.mjs 是 Grok 留的脚本，可沿用修正）。
- 完工后把分支提交齐整（可多个逻辑提交），生成 bundle：`git bundle create /data/tmp/core-b-subscriptions.bundle task/core-b-subscriptions`（交付物放 /data/tmp，不要放 /tmp）。
- 报告写到仓库根 REPORT_CORE_B.md：基线核查清单（已实现/缺失）、改动摘要、测试结果（各项实测数字）、未做项，**末行写 GROK_CORE_B_DONE**（标志名沿用原线，看守按此识别，不要改名）。
