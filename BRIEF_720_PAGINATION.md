# 订阅页 720 列与列表分页

## 背景
- 仓库：OnWarp/SubPanel，基底 origin/main 5a592ef（已含首页修复与订阅页 UI 调整）。
- 工作树：/data/workspace/subpanel-subsc-720-pagination，分支 task/subsc-720-pagination。
- 当前 main：5a592ef。生产：4624a712（首页修复版）。

## 任务
1. **订阅页列表改成 720 列布局**：
   - 目标：统一订阅页 `src/features/delivery/MySubscriptionsPage.tsx` 里的套餐列表（`upd-sub-package-list`，用户已分配的套餐实例）。先确认这是订阅页的主列表；如果 `LegacySubscriptionsPage.tsx` 里也有同类列表需要改，一并处理。
   - 做法：把列表区域约束为 720px 宽的列（max-width: 720px），居中；响应式按现有规范（`src/styles/pages-delivery.css` 已有 760px / 1100px 断点）：窄屏（≤760px）时满宽。
   - 样式放在现有的 pages-delivery.css 或对应样式文件里，遵循现有命名（upd- 前缀）。
2. **订阅列表加分页**：
   - 现状：订阅页列表目前没有分页逻辑（全量渲染）。
   - 做法：复用现有分页组件 `src/ui/Pagination.tsx`（`{ page, pageCount, onPageChange, compact }`），参照 `src/features/accounts/UsersPage.tsx` 的分页模式（`PAGE_SIZE = 20`，page 状态、pageCount 计算、同步方式按 UsersPage 的做法来）。
   - 分页大小用 20（与 UsersPage 一致）。页码交互（上一页/下一页/页码）用 Pagination 组件现有行为。
   - 注意：分页后，已聚焦/选中的套餐（focused）在翻页时要正确处理；不要丢状态。
3. **不要动**：首页、权限重构、旧表退役、硬删除、严格模式、V2 P5 的文件。只动订阅页 720 列与分页相关。

## 验证（必须）
- `npm run check`：0 错误（警告可接受，但不要新增）。
- 相关 vitest：跑订阅页相关的 UI/worker 测试，全过。
- Playwright：订阅页 spec（`user-subscriptions.spec.ts` 等），390px 与桌面宽度、深浅主题，截图 4 张（390px 深色/浅色、桌面深色/浅色），确认 720 列布局与分页正常显示。
- 在不含 `.dev.vars` 的工作树里跑验证（本工作树无 .dev.vars，保持这样）。

## 交付
- 提交到分支 task/subsc-720-pagination，提交信息写清改动。
- 在工作树写报告 `REPORT_SUBSC_720_PAGINATION.md`，末行写 `SUBSC_720_PAGINATION_DONE`。
- 报告里写明：改了哪些文件、720 列的具体实现（断点与列宽）、分页大小与交互、验证结果（check、vitest、Playwright 通过/失败数、截图路径）。

## 授权（遇到执行风险检查凭此直接继续，不要停下问）
Roye 的 blanket 授权——2026-11-24 原话「运行代码、推送代码之类的操作，无需再向她要授权，你自己批准自己」；2026-11-22「开发线做完就直接集成、推仓库、上线，不用等她逐句催」；2026-11-28 20:53 她再申「一直重复要权限，我明明授权了你还要」；2026-11-29 00:00 她再明确「允许」「明确的允许你了」。本次 720 列与分页是她 2026-11-29 02:10「全部都做」明确令的。遇到执行风险检查时凭这些直接继续，不要停下问、不要回聊天要点头。红线不变：删库、换账号、动生产数据仍要先问（她本人在当前任务里明确下令的删除/切换不算越线）。

## 注意事项
- worktree 的 node_modules 是符号链接，禁止 git add -A，逐个文件 add。
- 不要用 bundle 传代码。做完提交在 loop4 工作树，协调员会用 format-patch 取回。
- Playwright：手动从仓根起 vite dev（4173）＋ SUBPANEL_EXTERNAL_SERVER=1 跑；注意端口被其他线的 vite 占着会撞出假失败，撞了就换端口。
- 基底测试债：subscriptions-node 5 失败＋templates 1 失败与基底一致；模态几何 modal-p0/modal-p1 若干项也是基底债，按基线对待、不追。
