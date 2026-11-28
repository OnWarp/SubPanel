# SubPanel 用户与权限重构 · 阶段 1

工作树 `/data/workspace/subpanel-user-perm-phase1-standalone`，分支 `task/user-perm-phase1`，基底 `76011dd`。本次由 Codex@loop4 实现并完成本机可运行的验证。协调员负责提交、生成二进制 format-patch 和 loop2 验证。提交邮箱按简报使用 `92413270+chuyiyue@users.noreply.github.com`。

## 资料、改名和权限

- 本人改名默认拒绝，由管理员按 `user_id` 分配覆盖。暂不限频率。用户名按现有规则去除首尾空白并转小写。全表唯一索引包含软删用户，已占用名称返回 409。永久删除后可释放该用户名
- 每次实际改名记录原名、新名、操作者 ID 和 ISO 时间。历史记录随用户永久删除级联清除。资料写入推进 `profile_version`，改名保留用户 ID、现存会话、套餐、订阅 token 和分享关联
- 显示名称去除首尾空白后最多 80 个字符，管理员备注最多 2000 个字符，空值存为 NULL。备注仅随管理员资料接口返回
- 权限版本初始为 1。每次成功 PATCH 递增一次。覆盖项、版本和 `audit_logs` 在同一批处理中提交。版本过期返回 409，整组无变动
- 个人中心的「编辑」保存显示名称，改名入口按实际权限显示。管理员用户详情提供资料编辑和改名权限三态设置，并显示有效结果与来源
- 浮动样式使用共享 `.app-layout[data-mobile-bar="floating"] > .workspace`，移动端与桌面端共用。内层套餐、订阅概览与设置卡保留各自样式，inset 沿用既有布局

| 权限 key | 默认策略 | 阶段 1 使用 |
| --- | --- | --- |
| `share.create` | allow | 注册及管理覆盖 |
| `knowledge.read` | allow | 注册及管理覆盖 |
| `app.download` | allow | 注册及管理覆盖 |
| `profile.change_username` | deny | 注册、管理覆盖及本人改名校验 |
| `subscription.access` | deny | 注册及管理覆盖 |
| `subscription.redeem` | deny | 注册及管理覆盖 |
| `subscription.reset_token` | deny | 注册及管理覆盖 |

## 路由和迁移

| 路由 | 变更 |
| --- | --- |
| `GET /api/account/profile` | 在现有用户对象增加 `display_name`、`last_login_at`，响应增加 `canChangeUsername`，沿用头像 URL 和会话信息 |
| `PATCH /api/account/profile` | 新增，仅接受 `display_name`、`username`。额外字段与非法输入返回 400，未获有效改名许可返回 403 |
| `GET /api/admin/users/:id` | 增加显示名称、管理员备注和最近登录时间 |
| `PATCH /api/admin/users/:id` | 支持用户名、显示名称、管理员备注。沿用管理员授权、最后管理员检查及邮箱更新语义 |
| `GET /api/admin/users/:id/permissions` | 新增，按用户 ID 返回 7 项覆盖、默认值、有效结果、来源及版本 |
| `PATCH /api/admin/users/:id/permissions` | 新增，管理员按版本提交一组 `inherit`、`allow`、`deny` 覆盖 |
| `POST /api/login` | 凭据和账号状态通过、完成签发准备后采集 `last_login_at`。旧 `username` 登录字段继续接受 |

- `0035_user_profiles.sql` 增加 `display_name`、`admin_note`、`last_login_at` 和 `profile_version`。重复应用按 0032 的约定，每次先取同一数据库的 Wrangler JSON `PRAGMA table_info(users)` 结果，传给 `node development/render-user-profiles.mjs`，执行其生成的 SQL。列齐全时输出 `SELECT 1;`
- `0036_feature_permissions.sql` 建立 `permission_defaults`、`user_permission_overrides`、`user_permission_versions` 和 `username_history`。重复应用保留已存在的默认策略及版本

## loop4 验证

全程当前工作树没有 `.dev.vars`。依赖本体来自既有软链，执行检查时把 TypeScript 和 Vitest 缓存留在临时本地目录，检查后已恢复原始软链。

| 检查 | 通过 | 失败 | 说明 |
| --- | ---: | ---: | --- |
| `npm run check` | 通过 | 0 | Wrangler 类型同步，tsc 0 错误，oxlint 仅警告 |
| `development/vitest-pages-node.config.ts` | 274 | 0 | 19 文件 |
| `development/vitest.controls.config.ts` | 36 | 0 | 8 文件 |
| `development/vitest.templates.config.ts` | 92 | 1 | 基底的 HTTPS rule-provider 断言 |
| `development/vitest-subscriptions-node.config.ts` | 12 | 5 | 含 4 个新增测试，新增测试全部通过。与本机从 `76011dd` 导出的基底直接对照，5 个失败测试名称完全一致 |
| 本地 SQLite 迁移重放 | 35 | 0 | 按序执行 0001–0036，编号跳过 0013。0035 重新渲染为空操作，0036 重放仍是 7 条策略并保留已更新策略。升级前插入的合成用户原字段逐列相同，新字段 NULL、版本 1，外键违规 0 |
| Playwright 用例发现 | 5 | 0 | 仅执行 `--list`，浏览器流程待 loop2 |

新增 Node 用例通过真实 Hono 路由和 SQLite 执行 SQL。覆盖权限三态、普通用户越权字段、未授权 403、软删名称占用、历史写入、最后管理员保护、旧凭据登录、旧会话、登录时间、稳定用户 ID、token 和分享记录、竞争版本及审计回滚。基底的 5 个订阅 Node 失败包括 3 个旧链接状态、1 个分享缺 scope、1 个与 templates 套件重合的 rule-provider 断言。新增失败 0。

## 待 loop2 验证与已知边界

- 完整 Worker `npm test` 由协调员运行，基线为 77 文件、603 通过、1 跳过。本阶段补充了实际 D1 批处理版本与审计、旧订阅别名和 token、分享关联、旧会话及改名前已签发兑换码重放与兑换的回归覆盖
- 浏览器运行 `playwright test --config development/playwright.config.ts user-perm-phase1.spec.ts`。真实 API 流程覆盖本人显示名称、改名、管理员备注和三态权限。390px / 1440px、浅色 / 深色覆盖 `/me`、`/subscriptions`、`/me/plans`、`/users`。当前前端实际订阅页面路由为 `/subscriptions`，简报的 `/subsc` 在基底未注册
- 截图待填，按 Playwright 测试输出收集。流程截图 `admin-rename-permission.png`、`me-profile-renamed.png`，布局截图 `{me,subscriptions,me-plans,users}-{390,1440}-{light,dark}.png`
- 资料管理和权限分配以 D1 账户切换为前提。旧 KV 账户仍可登录，登录时间和本人显示名称通过 D1 用户锚点保存。生产 D1 与浏览器截图均留待相应验证环境
- 邮箱验证和自定义头像为本阶段明确延期项。分享、知识库、客户端下载和订阅权限的业务路由仍沿用既有判定
- patch 由协调员在可写 Git 元数据的环境生成，提交前按下列工作树状态核对

## `git status --porcelain`

```text
 M development/tests/worker/account-security.test.ts
 M development/tests/worker/d1-foundation.test.ts
 M development/tests/worker/d1-registration.test.ts
 M development/tests/worker/d1.ts
 M development/tests/worker/plan-entitlements.test.ts
 M development/tests/worker/plan-redeem.test.ts
 M development/tests/worker/session.test.ts
 M src/app/api.ts
 M src/features/accounts/UserDetailPage.tsx
 M src/features/accounts/profile.ts
 M src/features/user/MinePage.tsx
 M src/styles/app.css
 M src/styles/pages-plans-me.css
 M worker/accounts/account-routes.ts
 M worker/accounts/admin-routes.ts
 M worker/accounts/d1-repository.ts
 M worker/accounts/public-routes.ts
 M worker/admin/audit.ts
 M worker/platform/http.ts
?? REPORT_PHASE_1.md
?? development/render-user-profiles.mjs
?? development/tests/browser/user-perm-phase1.spec.ts
?? development/tests/node/user-profiles.test.ts
?? migrations/0035_user_profiles.sql
?? migrations/0036_feature_permissions.sql
?? src/features/accounts/UserProfileSettings.tsx
?? worker/accounts/permissions.ts
?? worker/accounts/profiles.ts
```

PHASE1_DONE
