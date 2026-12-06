# 执行简报：订阅页 UI 统一

## 任务（Roye 2026-12-06 23:19 截图投诉）

「我的订阅」页细节很乱：同样层次的按钮设计都不一样，布局散乱。

## 已定位的根因（2026-12-06 23:19 实查）

- `src/features/delivery/PackageSubscriptions.tsx:99`：`<Button variant={instanceId === null ? 'primary' : 'secondary'}>`——聚合订阅的「导入客户端」是 filled 橙色 primary，单个订阅的是描边 secondary，所以截图里两个同级「导入客户端」一个实心、一个描边
- `src/features/delivery/PackageSubscriptions.tsx:93`：复制链接文案按聚合/单个区分（`复制聚合链接` / `复制单独链接`），截图里一个灰字、一个橙字，样式也不统一
- 相关页：`src/features/delivery/MySubscriptionsPage.tsx`（订阅页）、`src/features/delivery/SubscriptionImports.tsx`（另有一处 `button secondary` 的「导入客户端」）

## 改法

- 同级按钮统一样式：聚合与单个订阅的「导入客户端」用同一个 variant；同级复制链接用同一个样式
- 整理两张卡（聚合卡、单个套餐卡）的布局：间距、对齐、信息层级一致；深色与浅色都顺眼
- 不改功能、不改订阅链接与导入流程，只统一视觉

## 验收

- 移动端与桌面端、深色与浅色截图各一张：同级按钮、复制链接样式一致，布局整齐
- `npm run check` 0 错误、`npm run check:patterns` 通过、受影响单测通过、全量 vitest 通过（删 `.dev.vars` 再跑）、相关 Playwright 通过
- 报告 `REPORT-SUBSCRIPTIONS-UI.md`（写在工作树顶层），末尾单独一行 `DONE-SUBSCRIPTIONS-UI`（只认末尾 3 行内精确匹配的单独一行，正文提到不算）

## 执行会话须知

- 分支 `task/subscriptions-ui`，基底 main ac442a3；工作树 `/data/workspace/subpanel-subscriptions-ui`
- 做完先在工作树内提交并推分支再停，不要只留在本地
- 接近回合上限时，在干净的点停下：更新报告、提交 WIP＋推分支，再停
- 不要 `--resume` 续跑；续跑一律开新会话，凭报告与 WIP 提交里的上下文继续
- 推送带 `GIT_SSH_COMMAND="ssh -i /data/home/.ssh/subpanel-deploy -o IdentitiesOnly=yes"`；提交邮箱用 noreply 地址 92413270+chuyiyue@users.noreply.github.com；禁止 `git add -A`，逐个文件 add
- Vibe CLI 按量计费，不用等额度、不用等重置。运行代码、推送代码无需再向 Roye 要授权，自己批准自己；红线不变：删库、换账号、动生产数据仍要先问
- Playwright 登录须临时 `.dev.vars`（含全部 5 项密钥：BOOTSTRAP_SECRET 32 字符 hex、DATA_ENCRYPTION_KEY、SESSION_KEY、P5_REDEMPTION_FINGERPRINT_KEY 各 43 字符 base64url、REDEMPTION_HMAC_KEYS v1 单密钥 JSON）；**check 与 vitest 必须在删掉 `.dev.vars` 的工作树跑**；vitest 必须走 `npm test`（--config development/vitest.config.ts）；Playwright 跑单 spec 须带 --config，手动从仓根起 vite dev＋`SUBPANEL_EXTERNAL_SERVER=1`（须 `--host 127.0.0.1`），端口避开 4173（test-e2e 写死 4173，多线并行须用不同端口）
- 新 worktree 没有 node_modules，先 `npm install` 建实目录再验证
- 本线只改前端展示，不动订阅链接、导入流程与生产 D1 数据
