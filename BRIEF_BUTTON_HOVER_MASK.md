# BRIEF：按钮 hover/点按遮罩修复线（task/button-hover-mask）

基线：origin/main = 8b52c572（派活时实测；P3 已合入。交付前先 fetch 并合入最新 main——分发设置分组线在途，其改动只在 DeliverySection 页面结构，与本线范围不重叠，合入应无冲突；若有冲突且涉及本线文件，停下在报告里写明）

## 问题（Roye 2026-11-20 15:10 原话）

「移动到按钮点的时候有一层遮罩」——指针/手指移到按钮上（hover/点按）时，按钮上会出现一层多余的遮罩/蒙层。场景大概率是管理端（她刚看完系统设置·订阅分发页，又在手机上操作）。**不要预设根因：先复现定位，再动手修。**

## 排查方向（以实测为准）

1. 按钮 `:hover`/`:active` 样式叠了半透明层（`::before`/`::after` overlay、双重 background、rgba 蒙层）
2. 触摸端 `:hover` 粘滞，点后遮罩不消
3. 悬浮底栏/浮层面板的 backdrop 或渐变遮罩盖到内容按钮上
4. 菜单/弹窗打开时的 scrim 残留

复现方法：在本地 dev/Playwright 里对管理端主要页面（系统设置各页签、订阅分发页、概览、各列表页）逐个 hover/点按按钮复现，截图存证，定位到具体 CSS/组件（文件＋选择器）后再动手。复现不出来就不要乱改——把逐页逐按钮的排查结果写进报告。

## 范围

- **只动共享按钮/控件样式与确有问题的组件样式**
- **不改 DeliverySection 的页面结构**（分组线正在改，两线不得同改一处）。若根因恰在分发页专属样式里：先停下，在报告里写明根因与建议改法，等分组线落地后再合，**不要硬改**
- 不动功能、文案、路由、接口

## 修法口径

- hover/点按反馈只许是轻微底色变化，不许有盖在文字/图标之上的蒙层
- 触摸端点后不许残留 hover 态
- 修完用 Playwright 对同一批页面、同一批按钮复验：hover 前/中/后截图对比入报告，确认遮罩消失，且其他状态（禁用、选中、危险）不受影响

## 验收

- `npm run check`、vitest 全量、页面测试、`npm run build` 全过，计数不低于基线
- REPORT_BUTTON_HOVER_MASK.md（放分支根目录）：写清根因（文件＋选择器）、改法、复验截图清单

## 交付

- 分支 task/button-hover-mask，worktree /data/workspace/subpanel-button-hover-mask
- **禁止 `git add -A`**（node_modules 是符号链接，add -A 会把链接当目录提交），逐个 add 改动文件
- loop4 的 Codex 沙箱可能写不了 worktree 的 git 元数据：commit 若失败，就把改动同步到 /tmp 下的克隆里 commit，再从克隆出 bundle，不要硬推远端
- 交付走 bundle：`git bundle create /tmp/button-hover-mask.bundle task/button-hover-mask ^origin/main`（或含基线的完整范围），出包后 `git bundle verify` 自验，把 verify 输出写进报告
- 全部完成并出包后，在最后一行输出完成标志：CODEX_BUTTON_MASK_DONE
