# 重派附注（2026-11-20）：分组线改派 loop5

本附注与 BRIEF_DELIVERY_SETTINGS_GROUPING.md 一起读，冲突处以本附注为准。

- **原派活作废**：本线此前在 loop4 因 /tmp 满盘 ENOSPC 死亡，无提交、无 bundle、无报告，本次干净重开。
- **机器**：loop5（不再是 loop4）。worktree：/data/workspace/subpanel-delivery-grouping，分支 task/delivery-settings-grouping（不变）。
- **新基线**：origin/main = **59466921**（原简报的 d66d851 作废）。该基线已包含权益×订阅合并：user_entitlements 已并入订阅、权益接口已移除、迁移至 0018。交付前若 main 再推进，先合 main 再交付。
- **目录纪律（硬要求）**：loop5 的 /tmp 同样是 2.0 GB tmpfs，上次两条线就死在这里。本线一切构建、交付、临时目录一律放 /data：bundle 改放 **/data/delivery-settings-grouping.bundle**（出包后 git bundle verify 自验、输出写进报告）；需要临时克隆提交时也在 /data 下做。**严禁往 /tmp 拷 node_modules 或整仓**。
- **依赖**：node_modules 已在主克隆 /data/workspace/subpanel/node_modules 实装（404 MB），并符号链接进本 worktree，直接可用，不要重装、不要拷走。**禁止 git add -A**（会把符号链接当目录提交），逐个 add 具体文件。
- **代码现状**：分发设置页若因权益×订阅合并有结构变化，以现行代码（59466921）为准；分组目标、三组划分、零功能改动等红线不变。
- **验收基线**：check / vitest / 页面测试 / build 的计数以 59466921 现行基线实跑为准（合并后计数可能与原简报参照不同），只增不减原则不变；沙箱限制跑不了的如实记录，不谎报。
- 完成标志不变：报告最后一行输出 CODEX_DELIVERY_GROUP_DONE。
