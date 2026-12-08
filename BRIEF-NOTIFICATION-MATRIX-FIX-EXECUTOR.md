# BRIEF — 通知策略矩阵三处 UI 修正（执行简报）

## 背景

通知中心重构 P0–P5 已全部上线（2026-12-08 03:33，main `33bca74`、生产 `4e534f6e`）。
Roye 2026-12-08 16:32–16:33 看了管理端「通知策略矩阵」截图，提了三处修正。
本线分支 `task/notification-matrix-fix`，基底 main `33bca74`，工作树 `/data/workspace/subpanel-notification-matrix-fix`。

## 三处修正（全部只改展示，不改后端策略数据）

### 1. 事务性事件不展示在矩阵里

- 事务性事件（`account.verification` 邮箱验证码、`account.password_reset` 密码重置，以及事件注册表里其他事务性事件）不能由管理员或用户控制（固定必达），不要出现在通知策略矩阵里。
- 管理端矩阵：去掉这些行。
- 用户端「账户设置 → 通知偏好」矩阵：如果也列了事务性事件，一并去掉。
- 后端不动：`notification_policies` 里事务性事件的策略仍为 required，数据库数据不改；只改前端展示。
- **必须按类型过滤，不要硬编码去掉两行**：事件注册表 `worker/notifications/core/events.ts` 里事务性事件已有 `kind: 'transactional'`（`account.verification` 约 95–99 行、`account.password_reset` 约 111–115 行），业务事件为 `kind: 'business'`。矩阵的事件来源按 `kind !== 'transactional'` 过滤，以后新增事务性事件也不应出现。
- 事务性行去掉后，管理端矩阵里原来针对事务性行的「必达（不可关）」分支（`NotificationCenterPage.tsx` 约 155 行）会变成死代码，一并清理。

### 2. 事件名下面的英文 key 不展示

- 矩阵里每个事件中文名下面显示的英文事件 key（`plan.created`、`user.registered`、`user_plan.assigned` 等）是代码里的标识符，不要写到前端上。
- 管理端矩阵与用户端偏好矩阵（如有）都去掉，只显示中文事件名。
- key 只留在代码与 API 里，前端不渲染。
- 代码位置：管理端矩阵在 `src/features/notifications/NotificationCenterPage.tsx` 约 146 行，事件列现在渲染为 `<strong>{event.title}</strong><span className="sp-hint-row">{event.id}</span>`——去掉下面那行英文 key，只留中文名。

### 3. 「类型」列去掉

- 矩阵的「类型」列（业务 / 事务性）没必要：事务性行去掉后剩下的全是业务事件，这一列不带任何信息。
- 管理端矩阵去掉该列；用户端偏好矩阵如有同类类型标识，一并去掉。
- 代码位置：`NotificationCenterPage.tsx` 约 147 行，`{ key: 'kind', header: '类型', render: event => event.kind === 'transactional' ? '事务性' : '业务' }`，整列删掉。

## 范围边界（不要多改）

- 只改策略矩阵（管理端）与通知偏好矩阵（用户端）的展示。
- 不要动：投递记录表里渲染的 event_key（那是记录标识，不是可配置矩阵）、模板标签页里模板下拉框的 `事件名（event.id）`、后端策略数据、`notification_policies` 表、事件注册表。
- 用户端偏好矩阵在 `src/features/user/notification-preferences.tsx`：它现在只渲染 `item.title`（约 216 行），没有英文 key 与类型列；重点核查它的事件列表里是否含事务性事件，含则按同样方式按 kind 过滤（看 API 返回里有没有 kind 字段，有则前端过滤；没有则核查 `/api/me/notifications/preferences` 的返回，必要时在该接口的事件列表层面过滤——只过滤返回给前端展示的列表，不改策略数据）。

## 验收

- `npm run check` 0 错误；`check:patterns` 通过。
- 全量 vitest 通过（既有失败须在干净基底 `33bca74` 复跑确认是既有还是新回归）。
- Playwright 通知相关 spec 通过：`notification-center`、`notifications`、`user-settings-stage4`（这些 spec 里如有断言矩阵含英文 key、类型列或事务性行的地方，同步更新断言）。
- Playwright 实际打开管理端矩阵页截图核对：无事务性行、无英文 key、无类型列；用户端偏好页同样截图核对。截图存工作树里备查，不要提交截图以外的测试产物。
- 前端文案：最后一句话末尾不要句号（Roye 2026-11-04 文案规范）。
- 本线无新迁移，不要加迁移；不要动生产数据。

## 完工要求（P1 教训，务必遵守）

- 完工必须提交并推送到远端分支 `task/notification-matrix-fix`，确认 `git status` 干净、远端分支已有提交，再写 DONE。
- 推送带 `GIT_SSH_COMMAND="ssh -i ~/.ssh/subpanel-deploy -o IdentitiesOnly=yes"`；提交邮箱用 noreply 地址 `92413270+chuyiyue@users.noreply.github.com`；禁止 `git add -A`，逐个文件 add（node_modules 是符号链接）。
- 报告写 `/data/workspace/subpanel-notification-matrix-fix/REPORT-NOTIFICATION-MATRIX-FIX.md`，末尾单独一行 `DONE-NOTIFICATION-MATRIX-FIX`。报告里写清：改了哪些文件、check / patterns / vitest / Playwright 的实测数字、矩阵页截图核对结果。

## 常设规则

- 运行代码、推送代码无需再向 Roye 要授权，自己批准自己；红线不变：删库、换账号、动生产数据仍要先问。本线不改生产数据、不补 cron trigger、不切 unified、不碰 Bot Token。
- Vibe CLI 按量计费，不用等额度、不用等重置。
- 时间一律新加坡时区；文件大小用 KB / MB。
- 生产 nodes 表当前是 0（Roye 本人删源级联所致），与本线无关，不要动；恢复节点须她点头。
- 验证环境要点：Playwright 登录须临时 `.dev.vars` 含全部 5 项密钥（`BOOTSTRAP_SECRET` 32 字符 hex、`DATA_ENCRYPTION_KEY`、`SESSION_KEY`、`P5_REDEMPTION_FINGERPRINT_KEY` 各 43 字符 base64url、`REDEMPTION_HMAC_KEYS` v1 单密钥 JSON）；`development/test-e2e.mjs` 现已由 `ensureDevVars()` 自动补齐；check 与 vitest 必须在删掉 `.dev.vars` 的工作树跑；vitest 必须走 `npm test`（`--config development/vitest.config.ts`）；Playwright 配置自带 webServer 的 cwd 是 `development/` 找不到 vite，手动从仓根起 vite dev 加 `SUBPANEL_EXTERNAL_SERVER=1`；test-e2e 写死 4173 端口，多线并行须各线用不同端口。
