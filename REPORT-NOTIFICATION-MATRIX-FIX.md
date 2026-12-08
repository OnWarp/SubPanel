# REPORT — 通知策略矩阵三处 UI 修正（DONE）

- 分支：`task/notification-matrix-fix`（基底 main `33bca74`）
- 时间：2026-12-08（新加坡时区）
- 范围：只改前端展示，后端策略数据、`notification_policies` 表、事件注册表均未动；本线无新迁移

## 改动内容

### 1. 事务性事件不展示在矩阵里

- `src/features/notifications/NotificationCenterPage.tsx` `PoliciesTab`：事件来源改为 `(data.events ?? []).filter(event => event.kind !== 'transactional')`，按类型过滤而非硬编码两行，以后新增事务性事件也不会出现
- 事务性行去掉后，渠道单元格里的「必达（不可关）」分支成为死代码，一并删除
- 后端 `/api/admin/notifications/events` 仍返回全部事件（模板标签页需要事务性事件的模板），过滤只发生在策略矩阵前端
- 用户端核查：`/api/me/notifications/preferences`（`worker/notifications/core/routes.ts:160`）本就按 `event.kind !== 'business'` 过滤，事务性事件从未出现在用户偏好列表，无需改动；`notification-preferences.tsx` 也只渲染 `item.title`，无英文 key、无类型列

### 2. 事件名下面的英文 key 不展示

- 事件列由 `<div><strong>{title}</strong><span class="sp-hint-row">{event.id}</span></div>` 改为只渲染 `<strong>{event.title}</strong>`
- 投递记录表的 `event_key`、模板下拉框的 `事件名（event.id）` 按简报边界未动

### 3. 「类型」列去掉

- 删除 `{ key: 'kind', header: '类型', render: ... }` 整列

### 测试断言同步

- `development/tests/browser/notification-center.spec.ts`：原断言 `必达（不可关）` 可见改为不可见，新增断言矩阵无事务性行（`邮箱验证码`、`密码重置`）、无英文 key（`account.verification`、`account.password_reset`、`user_plan.assigned`）、无 `类型` 列头

## 改动文件

| 文件 | 改动 |
| --- | --- |
| `src/features/notifications/NotificationCenterPage.tsx` | 三处 UI 修正 + 死代码清理（+9 −5 行） |
| `development/tests/browser/notification-center.spec.ts` | 断言同步（+12 −2 行） |
| `screenshots/notification-matrix-fix/admin-policies-matrix.png` | 管理端矩阵页截图（68 KB） |
| `screenshots/notification-matrix-fix/user-notification-preferences.png` | 用户端偏好页截图（98 KB） |
| `BRIEF-NOTIFICATION-MATRIX-FIX-EXECUTOR.md` | 执行简报入库 |

提交：`e503050`，已推送到 `origin/task/notification-matrix-fix`（远端分支新建，含该提交）

## 验收实测

| 检查 | 结果 |
| --- | --- |
| `npm run check` | 0 错误（oxlint 91 warnings 0 errors，均为既有；wrangler types、tsc -b、三个 admin 检查脚本全过） |
| `npm run check:patterns` | 通过（「未发现不符合模板的改动」） |
| `npm test`（全量 vitest） | 118 个文件、915 passed + 1 skipped，0 失败 |
| Playwright `notification-center.spec.ts` | 单跑 3 passed |
| Playwright `notifications.spec.ts` | 单跑 1 passed |
| Playwright `user-settings-stage4.spec.ts` | 单跑 5 passed |

补充说明：

- 三个 spec 合跑（同一 runSuite、共享本地 D1）时 `notifications.spec.ts` 挂在 setup 断言（要求 201，实际 409，因 notification-center 先建了 admin）——已在干净基底 `33bca74` 复跑确认同样失败，属既有 spec 间串扰，非本线回归；项目自带 runner（`npm run test:e2e` 不带参数）本就是每个 spec 独立起服务与 DB，逐个单跑与 runner 语义一致
- 早期一次合跑与一次单跑中 `notification-center` 模板预览断言偶发失败一次（`unknown variable` 文本未出现），之后连续 4 次复跑（含干净基底对照）均稳定通过，未再复现，判定为环境偶发（当时刚跑完 220 秒全量 vitest）

## 截图核对结果

Playwright 实际打开页面截图（临时 spec，跑完已删，不入仓），同时带 DOM 断言核对：

- 管理端 `/notifications/policies`：矩阵只含业务事件行（发放套餐、套餐即将到期等），无 `邮箱验证码` / `密码重置` 事务性行、无任何英文事件 key、无 `类型` 列头、无「必达（不可关）」单元格——断言全过，截图存 `screenshots/notification-matrix-fix/admin-policies-matrix.png`
- 用户端 `/me/notifications`：偏好列表只显示中文事件名 × 渠道开关，无事务性事件、无英文 key——断言全过，截图存 `screenshots/notification-matrix-fix/user-notification-preferences.png`

## 完工确认

- `git status` 干净（working tree clean）
- 远端分支 `origin/task/notification-matrix-fix` 已有提交 `e503050`
- 提交邮箱 `92413270+chuyiyue@users.noreply.github.com`，逐个文件 add（未用 `git add -A`），推送带专用 SSH key
- 前端无新增文案；本线无新迁移、未动生产数据、未补 cron trigger、未切 unified、未碰 Bot Token

DONE-NOTIFICATION-MATRIX-FIX
