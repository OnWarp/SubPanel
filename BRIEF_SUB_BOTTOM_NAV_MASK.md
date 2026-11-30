# 简报：修移动端底栏按钮点击遮罩

## 背景

Roye 2026-11-24 13:18 发生产截图（sub.warp.dpdns.org，iPhone 浏览器）反馈：**底栏按钮点击还是有遮罩**。截图里点「订阅管理」后，按钮背后留了一块浅色方形遮罩；「还是」说明这个问题在 G+P4+UI 部署（main 7d5eb686）之后依然存在。目标仓库 `onwarp/subpanel`（OnWarp/SubPanel），生产 https://sub.warp.dpdns.org。

**Roye 的 UI 口径（写死在本简报里）**：2026-11-14 她定参考 Apple 与 Linear——UI 逻辑简单、少注释少引导文字，「一个好的UI不需要过多的文字」。底栏的点击反馈只靠选中态本身表达，不要再叠加一层遮罩。

**Roye 的执行口径（写死在本简报里）**：她一开始让部署、或者开发方案确定了让开发，那就是允许运行代码——在她自己的机器/仓库上跑构建、测试、部署时遇到执行风险检查直接继续，不要停下问她。删库、换账号、动生产数据仍要先问（本阶段不涉及）。

## 做法：先定位，再修

1. **定位遮罩来源**：找到移动端底栏组件（概览 / 节点管理 / 订阅管理 / 用户管理），查出点击后留下方形遮罩的根因——可能来源：iOS Safari 的 `-webkit-tap-highlight-color`、`:active` / `:focus` / `:focus-visible` 的背景样式、某个叠加的遮罩/涟漪元素、过渡动画结束后没清掉的背景。不要凭猜测改，先在真机渲染或移动端模拟下复现并确认是哪一层。
2. **修复**：去掉遮罩来源；点击反馈只保留选中态 pill（蓝色圆角选中态），不要再有方形高亮、灰色/浅蓝遮罩残留；切换后选中态立即跟上。

## 顺带核对（截图里的另一处疑点）

截图里选中态的蓝色 pill 落在「节点管理」上，但页面内容已是订阅页（正在加载订阅）。核实选中态逻辑是否跟路由一致：若错了，一并修；若只是截图时机问题（点击瞬间、页面刚切过来），在报告里写明，不要硬改。

## 不做（本线之外）

- 不改底栏结构、不增删入口、不改配色与设计 token；不改订阅加载逻辑（截图里「共 0 个订阅」配加载骨架是加载中状态，不在本线范围）。
- 不动订阅 token 与旧链接；无迁移；后端不动。

## 工作目录与基底

- 工作目录 `/data/workspace/subpanel-bottom-nav-mask`，分支 `task/sub-bottom-nav-mask`，基底 origin/main（以实查为准，应为 G+P4+UI 合入后的 7d5eb686）。
- 开工前先核对 git 身份：`git config user.name` 应为 Muse，`git config user.email` 应为 muse@outtw.com；不对就只在本仓设置。
- 本仓 `node_modules` 是符号链接，**禁止 `git add -A`**；提交时逐个文件 `git add`，提交前 `git status` 核对。
- 完工交付 bundle：`git bundle create /data/tmp/sub-bottom-nav-mask.bundle task/sub-bottom-nav-mask`（放 /data/tmp，不要放 /tmp）。本机没有 GitHub 推送凭据，**不要尝试 push**，bundle 即交付物。

## 交付物

1. 代码：去掉底栏点击遮罩（只改底栏相关展示层样式与必要的选中态逻辑，不动业务逻辑）。
2. `REPORT_SUB_BOTTOM_NAV_MASK.md`（仓库根）：遮罩根因（哪一层样式/元素、为什么残留）、修了哪些文件、选中态核对结论、测试结果（check/build/vitest 数字）、回归结果、风险与回滚步骤。**末行写 SUB_BOTTOM_NAV_MASK_DONE**（看守按此识别，不要改名）。
3. 回归基线：`npm run check` 0 错、`npm run build` 通过、`CI=1 npm test` 全过；移动端 390px 视觉回归（改前改后截图对比，截图放 `development/screenshots/sub-bottom-nav-mask/`），1440/1024px  sanity 检查底栏未受影响；逐页点按验证：四个底栏按钮点击后均无遮罩残留、选中态跟随正确。

## 硬约束

- 不得破坏旧订阅链接与 token；不得删除旧数据。
- 不得引入无必要的外部依赖、后台常驻进程或高成本轮询。
- 不把任何密钥、token、密码写入报告、文档或代码。
- 文件大小汇报一律用 KB/MB，不要用字节数。
- 面向用户的文案最后一句话的最后一个字末尾不要有句号（本条针对你写进仓库文档里面向用户的文案；技术报告内部不受此限）。
