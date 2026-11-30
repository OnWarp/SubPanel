# 重派附注（2026-11-20）：按钮遮罩线改派 loop5

本附注与 BRIEF_BUTTON_HOVER_MASK.md 一起读，冲突处以本附注为准。

- **原派活作废**：本线此前在 loop4 因 /tmp 满盘 ENOSPC 死亡，worktree 未动、无提交、无 bundle、无报告，本次干净重开。
- **机器**：loop5（不再是 loop4）。worktree：/data/workspace/subpanel-button-hover-mask，分支 task/button-hover-mask（不变）。
- **新基线**：origin/main = **59466921**（原简报的 8b52c572 作废）。该基线已包含权益×订阅合并（user_entitlements 已并入订阅、权益接口已移除、迁移至 0018）与 P3 模板 UI。交付前先 fetch 并合入最新 main；分组线也在重派中（只动 DeliverySection 页面结构，与本线范围不重叠），若冲突涉及本线文件，停下在报告里写明。
- **目录纪律（硬要求）**：loop5 的 /tmp 同样是 2.0 GB tmpfs，上次两条线就死在这里。本线一切构建、交付、临时目录一律放 /data：bundle 改放 **/data/button-hover-mask.bundle**（出包后 git bundle verify 自验、输出写进报告）；需要临时克隆提交时也在 /data 下做。**严禁往 /tmp 拷 node_modules 或整仓**。
- **依赖**：node_modules 已在主克隆 /data/workspace/subpanel/node_modules 实装（404 MB），并符号链接进本 worktree，直接可用，不要重装、不要拷走。**禁止 git add -A**（会把符号链接当目录提交），逐个 add 具体文件。
- **范围不变**：只动共享按钮/控件样式与确有问题的组件样式；不改 DeliverySection 页面结构（分组线在改）；先复现定位（文件＋选择器）再修，复现不出不要乱改。
- **验收基线**：check / vitest / 页面测试 / build 的计数以 59466921 现行基线实跑为准，只增不减；沙箱限制跑不了的如实记录，不谎报。
- 完成标志不变：报告最后一行输出 CODEX_BUTTON_MASK_DONE。
