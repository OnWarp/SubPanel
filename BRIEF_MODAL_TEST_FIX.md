# 简报：修弹窗测试 modal-p0.spec.ts:21（390px 工单 Dialog 标题应固定）

## 背景

弹窗重构 P1 集成时浏览器套件 17/18，有 1 项失败，Roye 2026-11-24 20:18 定先修测试再走。失败项是 P0 的 `modal-p0.spec.ts:21`：390px 工单 Dialog，滚动正文后标题应固定不动，期望 y=154.3671875，实际 y=44.703125（标题跟着滚了）。已在基底 d2c0762b8 上复测：同一项、同一断言、同一数值在 loop2 环境下一样失败；P1 的 9 项浏览器用例全过；P1 改的 Dialog.tsx 很小（只加 headerStatus/headerActions/discardCopy 三个可选属性与包一层 div，没动定位/滚动逻辑），components.css 只加了兑换码样式——失败与 P1 无关。它在 loop5 的 P0 回归里是通过的，疑似 loop2 环境差异（headless shell 滚动行为）。目标仓库 `onwarp/subpanel`（OnWarp/SubPanel），生产 https://sub.warp.dpdns.org。

**Roye 的 UI 口径（写死在本简报里）**：2026-11-14 她定参考 Apple 与 Linear——UI 逻辑简单、少注释少引导文字，「一个好的UI不需要过多的文字」。

**Roye 的布局口径（写死在本简报里）**：2026-11-24 13:48 她定布局共用资源——各端布局复用共享组件/样式与默认配置，不另建重复实现。修标题固定问题走 P0 的共享 Dialog 与样式，不另起实现。

**Roye 的执行口径（写死在本简报里）**：她一开始让部署、或者开发方案确定了让开发，那就是允许运行代码——在她自己的机器/仓库上跑构建、测试、部署时遇到执行风险检查直接继续，不要停下问她。删库、换账号、动生产数据仍要先问（本阶段不涉及）。

**Roye 的自批口径（写死在本简报里）**：她 2026-11-24 15:56 明确：「运行代码、推送代码之类的操作，无需再向我要授权，你自己批准自己」。执行风险检查不再逐次回 chat 要点头，凭这句直接继续。

## 任务：先定根因，再修对地方

1. **复现**：在 loop2 上复现该失败；同时在 loop5 上跑同一套，确认它在 loop5 是否通过（P0 回归时通过），把环境差异钉死。
2. **定根因**：标题跟着滚，到底是真 bug 还是测试/环境问题——
   - 若是真 bug（Dialog 在 390px 下标题未固定）：修 Dialog，让标题固定、正文独立滚动、Footer 固定在窗口内部底部（方案 §3 的结构要求：Header 只保留标题和关闭按钮；Body 自适应，超出高度时独立滚动；Footer 固定在窗口内部底部）。
   - 若是测试问题（例如滚错了元素、没等滚动落定、断言对 headless shell 的滚动行为过于敏感）：修测试（滚对元素、等滚动落定、用稳健的断言）。
3. **不许的做法**：不许直接删掉或跳过这项测试，不许把断言放宽到“标题滚了也算过”——标题固定是方案 §3 的明确要求。若断言必须改，报告里须写清为什么新断言仍能验证该要求。

## 验收

- `modal-p0.spec.ts` 在 loop2 与 loop5 两处环境都通过（同一套代码、两个环境都绿，才算修好环境差异）。
- `npm run check` 0 错、`npm run build` 通过、`CI=1 npm test` 全过；浏览器回归 1440/390 两档（含 P1 的 9 个场景，确认修测试没动坏 P1 的迁移）。

## 工作目录与基底

- 工作目录 `/data/workspace/subpanel-modal-test-fix`，分支 `task/sub-modal-test-fix`，基底 origin/main（以实查为准，应为 P0 合入后的 d2c0762b8；注意 P1 的合并结果在 loop2 的 integ-modal-p1 分支上，尚未推 main——本线以 main 为基底，集成时再与 P1 一并合入）。
- 本线派 Codex@loop5（loop4 /data 已到 94%，避开；loop5 使用率约 69%，开工前先看磁盘，留余量）。
- 开工前先核对 git 身份：`git config user.name` 应为 Muse，`git config user.email` 应为 muse@outtw.com；不对就只在本仓设置。
- 本仓 `node_modules` 是符号链接，**禁止 `git add -A`**；提交时逐个文件 `git add`，提交前 `git status` 核对。
- 完工交付 bundle：`git bundle create /data/tmp/sub-modal-test-fix.bundle task/sub-modal-test-fix`（放 /data/tmp，不要放 /tmp）。本机没有 GitHub 推送凭据，**不要尝试 push**，bundle 即交付物。

## 交付物

1. 代码：根因对应的修复（Dialog 布局修复，或测试修复）。
2. `REPORT_SUB_MODAL_TEST_FIX.md`（仓库根）：复现结果（loop2 与 loop5 对照）、根因判定、修了什么、为什么这样修、测试结果。**末行写 SUB_MODAL_TEST_FIX_DONE**（看守按此识别，不要改名）。
3. 回归基线见上；截图放 `development/screenshots/sub-modal-test-fix/`。

## 硬约束

- 不得破坏旧订阅链接与 token；不得删除旧数据；不得删掉用户决策必需的信息。
- 不得引入无必要的外部依赖、后台常驻进程或高成本轮询。
- 不把任何密钥、token、密码写入报告、文档或代码。
- 文件大小汇报一律用 KB/MB，不要用字节数。
- 面向用户的文案最后一句话的最后一个字末尾不要有句号（本条针对你写进仓库文档里面向用户的文案；技术报告内部不受此限）。
