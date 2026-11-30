# BRIEF — SubPanel 核心计划阶段 E（CORE-07）Codex 续跑

## 停线经过（agy 两轮都因 Gemini 额度耗尽退出）
- 2026-11-23 08:51 agy2（HOME=/data/home/agy2）启动，09:08 退出：429 RESOURCE_EXHAUSTED "Individual quota reached"，约 158 小时后恢复（约 11-29）。
- 2026-11-23 09:17 换 agy 主账号（HOME=/data/home/agy）续跑，10:56 同样退出：429 RESOURCE_EXHAUSTED，Resets in 166h19m59s，约 11-30 恢复。
- 2026-11-23 21:20 实测 Codex 已恢复：loop5 上 `codex exec -s danger-full-access --skip-git-repo-check "Reply with exactly: PONG"` 回 PONG，模型 gpt-6.2-sol，codex-cli 0.169.0。本线改由 Codex@loop5 续跑。

## WIP 现状（已提交，不是从零开始）
- 工作目录 /data/workspace/subpanel-core-e，分支 task/core-e，基底 origin/main 4aeeacb（不要 rebase、不要合 main）。
- WIP 提交 6f258c7（2026-11-23 21:22 CST，loop3 打包转移到 loop5，sha256 逐跳核对一致）：20 个文件，+1397/-164。
  - 12 个已改文件（+639/-164）：worker/renderers/singbox.ts（+527 行，核心）、worker/renderers/index.ts（-135 行，sing-box 逻辑已抽出）、worker/delivery/compiler.ts、repository.ts、routes.ts、worker/public-subscriptions.ts、worker/renderers/model.ts、worker/templates/repository.ts、routes.ts、src/features/system/TemplatePreview.tsx、development/tests/worker/delivery-api.test.ts、templates.test.ts。
  - 8 个新增文件：BRIEF_CORE_E.md（本任务简报，已在仓库根）、development/tests/worker/singbox-compiler.test.ts（202 行）、development/verification/core-e-singbox.json、development/verification/singbox/setup-singbox.sh、development/verification/test-min.json、test-full.json、test-protocols.json、test-ruleset.json。
- 已跑到编译验证环节：/data/tmp 下的 test-min/full/protocols/ruleset.json 是 agy 退出前 02:43–02:45 UTC 生成的验证产物，已随 WIP 提交进 development/verification/。
- **验证二进制被排除在转移之外**（共约 138 MB）：development/verification/mihomo/bin/mihomo（约 60 MB）、development/verification/singbox/bin/sing-box（约 78 MB）。loop5 上重新获取：sing-box 用 development/verification/singbox/setup-singbox.sh（下载官方 sing-box v1.14.4，带 sha256 校验）；mihomo 用 development/verification/mihomo/setup-mihomo.sh。不要把二进制提交进仓库。

## 续跑要求
- **接 WIP 继续做，不要从头重做**。先读仓库根的 BRIEF_CORE_E.md（全文任务定义），按它完成剩余任务：任务一 sing-box 原生完整配置编译、任务二其他平台分级支持与兼容矩阵、任务三实机导入验证、任务四转换诊断、任务五规则集来源与安全。
- 验收（全部以实测为准写进报告，不要抄旧数字）：
  - `npm run check` 0 错、build 通过；既有套件全绿；新增功能有自己的测试并全过。
  - 回归脚本：test-mobile-bar-inset、test-layout-switch-split、test-design-v2-p3、test-home-traffic、test-core-b-screenshots、test-core-c、test-core-d 全过；新增 `development/test-core-e.mjs`（真实本地 Worker 与 D1，覆盖 sing-box 完整配置编译、导入校验、版本发布与回滚、其他平台分级标注），1440px 与 390px 通过。
  - 截图：新页面与改动页 1440px 与 390px 各 1 张，存 `development/screenshots/core-e/` 随提交进仓。
- 迁移：如需新表，新增 `migrations/0023_core_e_singbox.sql`（0022 已被订阅 V2 P2 占用），**只写进仓库，不执行生产应用**（生产 D1 的 d1_migrations 表是空的，`wrangler d1 migrations apply --remote` 会从 0001 重跑报错；集成方处理）。先评估能否复用 0020 已有的表与 CHECK 约束而不新增迁移；要新增必须说明理由。本地全新库正向应用全部迁移（含 0023，如有）必须通过。
- 完工交付：
  - 报告写到仓库根 REPORT_CORE_E.md（基线核查、改动摘要分节、能力矩阵、迁移与回滚、测试结果、未做项——明确增量失效归 CORE-08），**末行必须是 AGY_CORE_E_DONE（不要改名，看守按此识别）**。
  - 生成 bundle：`git bundle create /data/tmp/core-e.bundle task/core-e`（交付物放 /data/tmp，不要放 /tmp）。
  - 分支提交齐整（可多个逻辑提交）。
- 红线（BRIEF_CORE_E.md 原文）：不改订阅状态机、来源同步、节点/分组逻辑；不碰 cron 与到期提醒调度；api.ts 缓存层与 public/_headers 不许动；不做流量与设备配额强制执行；不把来源 URL、敏感 Headers、完整 Token 输出到公开日志；不为 UI 改造重写业务页面或改变双布局；面向用户的文案最后一句话末尾不加句号；远程模板/规则导入只许管理员点击时单次抓取，不做自动循环探测。

## 执行批准（Roye 已定，写死）
这是她自己的机器和仓库，开发、构建、测试时遇到执行风险检查直接继续，不用停下问她。删库、换账号、动生产数据仍要先问，不在此列。

## Git 与环境规则
- git 身份已设为 Muse / muse@outtw.com（不要改成 chuyiyue@outtw.com，那个会被 GitHub GH007 拒）。提交逐个文件 add，**禁止 git add -A**（worktree 的 node_modules 是符号链接，add -A 会把它提交进仓库，以前因此污染过 main）。
- 构建/交付目录放 /data，不放 /tmp（loop5 的 /tmp 同样是 2.0 GB tmpfs）。
- node_modules 是指向 /data/workspace/subpanel-sub-v2-p1/node_modules 的符号链接（共享依赖，只读对待，不要改 P1 线的目录）。若依赖缺失，跑 `npm ci`（会把链接替换成本地安装），不要往共享目录里写。
- **不要碰生产**：不部署、不执行生产 D1、不改看守 cron。完工后只等集成方处理，不要自己推 main 或部署。
