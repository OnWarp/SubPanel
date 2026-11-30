# 简报：统一订阅与模板绑定重构整条链（PR1 预检 → PR2–PR6 逐段上线）

## 背景

Roye 2026-11-24 13:31 发来方案 ~/workspace/user/files/SubPanel-unified-subscription_1_pb0z.md（基于 main 7d5eb686）：一人一链、模板为唯一授权对象、绑定为唯一事实来源，6 个 PR。PR1 盘点预检＋目标 schema 起；**迁移为最难部分（计划限额 §5.1 为阻断项）**。目标仓库 onwarp/subpanel，生产 https://sub.warp.dpdns.org。

**Roye 2026-11-24 21:31 的令（写死在本简报里，整条链的授权）**：她等了一下午后连发四句——「做啊，为什么不做」「我都等了一下午了」「有什么问题你就问啊，给我选项让我决定啊」「装死是什么情况」。意思是：**立即开工，整条链做完；有问题就问、给选项让她决定；不要晾着不动**。凭她这句＋15:56 自批授权（「运行代码、推送代码之类的操作，无需再向我要授权，你自己批准自己」）直接走。

**教训（写死在本简报里）**：这次停了一下午，就是因为 13:32 问了一次「先开 PR1，还是先聊聊」、她没回，我就晾着了。以后：**有问题就问、给选项让她决定；停了就跟进，不要装死**。PR1 报告后若有阻塞决策（§5.1 限额无法满足、现有订阅映射不干净、迁移路径走不通等），带选项回本侧聊问她，不要默默停下；非阻塞问题自己定。

**Roye 的 UI 口径（写死在本简报里）**：2026-11-14 她定参考 Apple 与 Linear——UI 逻辑简单、少注释少引导文字，「一个好的UI不需要过多的文字」。

**Roye 的布局口径（写死在本简报里）**：2026-11-24 13:48 她定布局共用资源——各端布局复用共享组件/样式与默认配置，不另建重复实现。

**Roye 的执行口径（写死在本简报里）**：她一开始让部署、或者开发方案确定了让开发，那就是允许运行代码——在她自己的机器/仓库上跑构建、测试、部署时遇到执行风险检查直接继续，不要停下问她。删库、换账号、动生产数据仍要先问。

## 步骤

1. **先读方案全文**（~/workspace/user/files/SubPanel-unified-subscription_1_pb0z.md），再派线。注意方案基于 main 7d5eb686，现行 main 已推进（弹窗 P0/P1 在合），PR1 盘点以派线时 origin/main 实查为准。
2. **PR1（盘点预检＋目标 schema＋迁移报告）**：只读分析，不改业务代码、不动生产。交付：盘点现有订阅/模板/绑定到底能不能干净映射、目标 schema、迁移报告（含 §5.1 限额阻断项的结论）。工作目录 /data/workspace/subpanel-unified-pr1，分支 task/sub-unified-pr1，报告 REPORT_SUB_UNIFIED_PR1.md（仓库根），**末行写 SUB_UNIFIED_PR1_DONE**，bundle 放 /data/tmp/sub-unified-pr1.bundle。PR1 报告须经协调员复核（数字与结论逐项核对），再决定 PR2 怎么走。
3. **PR2–PR6 逐段实施**：PR1 报告确认迁移路径清晰后，按方案顺序逐段派线、集成、上线，每段汇报本侧聊后再开下一段。不要并行开多段。若 PR1 报告出阻塞决策，带选项回本侧聊问她，拿到她的决定再继续。
4. 每段简报从方案文件对应章节起草（写死四条口径），工作目录 /data/workspace/subpanel-unified-prN，分支 task/sub-unified-prN，bundle /data/tmp/sub-unified-prN.bundle，报告 REPORT_SUB_UNIFIED_PRN.md，末行 SUB_UNIFIED_PRN_DONE。

## 派线与集成通用规则

- 派 Codex@loop5（loop4 /data 已到 94%，避开；loop5 开工前先看磁盘，留余量）。Codex 默认模型 gpt-6.2-sol，`-s danger-full-access`；`codex exec` 的 `-p` 是 `--profile` 不是 prompt，验额用位置参数 `codex exec -s danger-full-access --skip-git-repo-check -m gpt-6.2-sol "PONG"`。派 Grok 一律 `--always-approve`。引擎分支必须推 GitHub（本线走 bundle→loop2 集成仓推，不直接推）。
- 集成仓 loop2 /data/workspace/subpanel-integ；临时分支 integ-<线> 从 origin/main 合并再推 main；机器间传文件经 hwsg /root/xfer 中转（scp 后 sha256 对照；scp 常被代理重置，备选 `cat 文件 | instabox exec --stdin` 直传并哈希复核）。instabox exec：~/workspace/tools/node_modules/.bin/instabox exec <box> --timeout 600 -- '<cmd>'（--timeout 在 -- 之前、上限 600、命令开头垫 echo、不转发本地 stdin；--background 与 --timeout 互斥）；instabox 长连接约 271 秒必断，长等待用远程后台跑＋短查询轮询。hwsg 脚本 ~/workspace/tools/hwsg_exec.py 用法是 `python3 hwsg_exec.py '<命令>' [超时秒]`，不要加 --command。
- **注意：弹窗重构链（P1–P4）正在同一台 loop5、同一 main 上跑**——每段集成前务必从 origin/main 重新同步再合并，推送冲突时重同步再推；不要动弹窗链的分支与 worktree。
- 本仓 `node_modules` 是符号链接，**禁止 `git add -A`**；提交时逐个文件 `git add`，提交前 `git status` 核对。
- 各线简报均写死不动 api.ts 缓存层与 public/_headers；布局主断点 768px；回归每轮跑 1440 与 390 两宽度（新线加 1024）。
- 生产 d1_migrations 表是空的，**禁用 `migrations apply --remote`**；迁移一律单文件 `wrangler d1 execute subpanel-d1 --remote --file=migrations/XXXX.sql`，执行前先备份 D1。
- 本地复验要点：vite preview/dev 不自动应用迁移，跑浏览器回归前须 `rm -rf .wrangler/state` → `npx wrangler d1 migrations apply subpanel-d1 --local` → 补 5 个 `*_d1_ready` 标志；vite preview 必须 `npx vite preview --port <p> --strictPort --host 127.0.0.1`；后台进程跨 instabox exec 调用不存活，preview 与脚本必须同一次 exec 内跑完。截图脚本跑完用 `git checkout -- development/screenshots/` 还原。

## 硬约束

- 旧订阅链接不得破坏；不得删除旧数据；迁移走 expand→backfill→compat→cutover→contract；保留手动创建。
- 不得引入无必要的外部依赖、后台常驻进程或高成本轮询。
- 不把任何密钥、token、密码写入报告、文档或代码。
- 文件大小汇报一律用 KB/MB，不要用字节数。
- 面向用户的文案最后一句话的最后一个字末尾不要有句号。
