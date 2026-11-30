# 简报：修 P2 文案回归（改密码 Dialog 丢了「用户名不可修改，」半句）

## 背景

P2 集成复验 pages-node 231/232，1 项失败是 P2 引入的**真实文案回归，不是环境问题**。失败项 `development/tests/ui/user-pages-style.test.tsx` —— "keeps account security copy and does not add self-service deletion"，期望安全页静态渲染包含 `用户名不可修改，新密码须为 12 至 128 个字符`。

P2 重写 `src/features/accounts/AccountPage.tsx` 时把改密码表单收进 Dialog，并把提示文案改成了仅在弹窗打开时渲染的 `新密码须为 12 至 128 个字符`——**「用户名不可修改，」这半句从源码里彻底删掉了**（`git grep`：7b6921e5f 与 cbd3465 的 AccountPage.tsx 里有，3cbbedc 的整个 src/ 里没有；测试文件本身 P2 未动）。弹窗打开后也看不到「用户名不可修改」，该测试就是用来守这句文案的。

**Roye 的 UI 口径（写死在本简报里）**：2026-11-14 她定参考 Apple 与 Linear——UI 逻辑简单、少注释少引导文字，「一个好的UI不需要过多的文字」。

**Roye 的布局口径（写死在本简报里）**：2026-11-24 13:48 她定布局共用资源——各端布局复用共享组件/样式与默认配置，不另建重复实现。

**Roye 的执行口径（写死在本简报里）**：她一开始让部署、或者开发方案确定了让开发，那就是允许运行代码——在她自己的机器/仓库上跑构建、测试、部署时遇到执行风险检查直接继续，不要停下问她。删库、换账号、动生产数据仍要先问（本阶段不涉及）。

**Roye 的自批口径（写死在本简报里）**：她 2026-11-24 15:56 明确：「运行代码、推送代码之类的操作，无需再向我要授权，你自己批准自己」。以及 21:19「不要做一步让我催一步啊」「按照开发方案全部做完」、21:31「做啊」、21:44「继续做啊」、22:50「继续」「同意」——执行风险检查不再逐次回 chat 要点头，凭这些直接继续。

## 任务

1. 在改密码 Dialog 内恢复完整文案 `用户名不可修改，新密码须为 12 至 128 个字符`。
2. 把该测试改成在**打开 Dialog 的状态下**断言（静态渲染里弹窗关闭时正文不挂载，单纯恢复文案仍过不了该测试）。
3. 不许删掉或跳过这项测试，不许把断言放宽到“文案丢了也算过”——这句文案是用户决策必需的信息，仍须被验证。

## 验收

- 该测试通过；`npm run check` 0 错、`npm run build` 通过、`CI=1 npm test` 全过；浏览器回归 modal-p0/p1/p2＋template-p3（65 项）不退化。
- auth.spec.ts 的 1 项「主题持久化」失败是基底既有问题（P2 未动主题文件，统一 PR1＋PR2 也未动），不要把它当成本线的回归去修。

## 工作目录与基底

- 工作目录 `/data/workspace/subpanel-modal-p2-fix`，分支 `task/sub-modal-p2-fix`，基底 P2 分支 `task/sub-modal-p2`（3cbbedc；注意当前 main 是 cbd3465，不含 P2 的 Dialog 代码，所以修复必须以 P2 分支为基底，不能以 main 为基底）。
- 本线派 Codex@loop5（loop4 /data 已到 94%，避开；loop5 开工前先看磁盘，留余量）。
- 开工前先核对 git 身份：`git config user.name` 应为 Muse，`git config user.email` 应为 muse@outtw.com；不对就只在本仓设置。
- 本仓 `node_modules` 是符号链接，**禁止 `git add -A`**；提交时逐个文件 `git add`，提交前 `git status` 核对。
- 完工交付 bundle：`git bundle create /data/tmp/sub-modal-p2-fix.bundle task/sub-modal-p2-fix`（放 /data/tmp，不要放 /tmp）。本机没有 GitHub 推送凭据，**不要尝试 push**，bundle 即交付物。

## 交付物

1. 代码：Dialog 内恢复完整文案；测试改为打开 Dialog 后断言。
2. `REPORT_SUB_MODAL_P2_FIX.md`（仓库根）：复现结果、修了什么、测试结果。**末行写 SUB_MODAL_P2_FIX_DONE**（看守按此识别，不要改名）。
3. 回归基线见上；截图放 `development/screenshots/sub-modal-p2-fix/`。

## 硬约束

- 不得破坏旧订阅链接与 token；不得删除旧数据；不得删掉用户决策必需的信息。
- 不得引入无必要的外部依赖、后台常驻进程或高成本轮询。
- 不把任何密钥、token、密码写入报告、文档或代码。
- 文件大小汇报一律用 KB/MB，不要用字节数。
- 面向用户的文案最后一句话的最后一个字末尾不要有句号（本条针对你写进仓库文档里面向用户的文案；技术报告内部不受此限）。
