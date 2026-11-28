# 订阅页 720 列与分页

分支 `task/subsc-720-pagination`，基底 `5a592ef`。

## 改动

- `src/features/delivery/MySubscriptionsPage.tsx` 是 `/subscriptions` 的主入口，其中 `upd-sub-package-list` 展示已分配的套餐实例。`LegacySubscriptionsPage.tsx` 用下拉选择器切换旧订阅，没有同类套餐实例列表。
- `src/styles/pages-plans-me.css` 将包含标题、套餐列表和分页的 `upd-sub-packages` 设为 `width: 100%`、`max-width: 720px` 和 `margin-inline: auto`。视口宽度 ≤760px 时取消最大宽度，填满内容区。1100px 处仍按内容区可用宽度收缩，最大宽度为 720px。
- 套餐列表参照 `UsersPage` 维护当前页并在总页数缩减时修正页码。每页 20 条，超过一页时复用 `Pagination` 的上一页、下一页和数字页码交互。`?subscription=` 深链打开目标套餐所在页，手动翻页保留 URL 中的目标，返回目标所在页后恢复高亮。
- `development/tests/browser/user-subscriptions.spec.ts` 新增 23 条套餐的用例，覆盖 20/3 条分布、深链定位、翻页后高亮、单页隐藏分页，以及桌面和 390px 在深浅主题下的列宽、居中和横向溢出检查。

## 验证

工作树始终没有 `.dev.vars`，保留了 `node_modules` 符号链接。因共享依赖目录只读，使用当前源码与可写依赖副本重跑，验证副本也没有 `.dev.vars`。

- `npm run check` 通过，0 错误。与基底相同的 78 条警告，新增 0 条。
- Vitest `vitest-pages-node` 通过，19 个文件、274 个测试通过，0 失败。
- Vitest `vitest-subscriptions-node` 8 通过、5 失败。Vitest `vitest.templates` 92 通过、1 失败。两个套件的失败用例均与基底复跑结果一致，模板用例出现在两个套件中。
- 全量 Worker Vitest 启动受阻，0 个测试执行，77 个测试文件的 Worker 启动报错。沙箱拒绝在 `127.0.0.1` 监听。
- 从仓根手动尝试启动 Vite 4173，Cloudflare 插件读取网络接口时收到权限错误。使用 `SUBPANEL_EXTERNAL_SERVER=1` 运行 `user-subscriptions.spec.ts` 和 `plan-user.spec.ts`，0 通过、2 失败、5 未运行。Chromium 在页面加载前因套接字权限退出。
- 四张截图路径已写入 Playwright 用例。因浏览器启动受阻，本次实际生成 0 张，布局及分页仍待浏览器验证。
  - `screenshots/subsc-720-pagination/mobile-dark.png`
  - `screenshots/subsc-720-pagination/mobile-light.png`
  - `screenshots/subsc-720-pagination/desktop-dark.png`
  - `screenshots/subsc-720-pagination/desktop-light.png`

## 交付状态

代码和报告已写入指定工作树。逐个文件运行 `git add` 时，Git 无法在只读的共享 Git 目录创建 `index.lock`，因此目标分支尚未生成提交。

SUBSC_720_PAGINATION_DONE
