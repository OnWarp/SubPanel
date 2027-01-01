# SubPanel 个人中心

分支 `task/profile-center-redo`，基线 `origin/main` `5f371424`

## 同系项目盘点

以本机 checkout 为依据。下表的字段和行为来自对应实现，生产运行状态未逐个核实

| 项目 | 本地出处 | 已有实现 |
| --- | --- | --- |
| OpenMos | `openmos-integ` `5dd1538`，`public/settings.js` 的 `sessionMeta`、`sessionRow`、`sessionsPanel`，`src/account-http.ts`、`src/session.ts`、`migrations/0026_session_ip.sql` | 个人设置中显示登录用户名与会话数。会话签发时存 UA 和 IP，API 另有创建、到期、当前标记。界面解析设备、浏览器和系统，显示登录时间及 IP，有当前会话徽章、逐条撤销、撤销其他和刷新。该会话实现未见地点、最近活动或带成功失败详情的登录历史 |
| Folder | `folder` `ef283aa`，`app/components/ProfileMenu.vue`、`app/pages/settings.vue`、`server/api/auth/login.post.ts`、`server/api/auth/logout.post.ts` | 头像菜单提供设置、语言、主题和退出。设置页含 WebDAV 凭据与偏好管理。登录为管理员密码加用户会话 Cookie。未找到个人登录设备、浏览器、系统、IP、地点、登录或最近活动时间、到期、当前会话标记、逐条或批量撤销和登录历史界面 |
| OnPush | `onpush` `9334af4`，`app/(console)/profile/profile-manager.tsx`、`app/(console)/profile/page.tsx`、`app/api/profile/sessions/route.ts`、`lib/session-store.ts`、`lib/user-agent.ts` | 头像、名称、用户名、邮箱、登录方式与密码分区。会话存 UA 和 IP，解析设备、浏览器和系统，API 返回创建、最近活动、到期及当前标记，界面展示登录时间、最近活动、IP、当前标记和撤销操作。支持逐条撤销和撤销其他。未找到该个人中心的地点或成功失败登录历史 |
| inSMS | 检查 `/data/workspace` 及其子目录 | 未找到该项目的 checkout |
| auth | `auth-workers/repo` `2955126ce0`，`web/packages/accounts/services/sessions.ts`、`web/apps/locker/src/components/sidebar/LockerSessionsDrawer.tsx`、`LockerAccountDrawer.tsx`、`web/apps/photos/src/components/sidebar/account/SessionsSettings.tsx` | 独立账户和活动会话入口，换邮箱与改密码前重新认证。会话响应包含 UA、可读 UA、IP、创建时间、最近使用时间及当前标记，界面按最近使用排序、显示设备信息并支持确认后单条终止。所查响应未提供独立浏览器、系统、地点或过期字段，所查界面未见一键撤销其他或成功失败登录历史 |

## SubPanel 原状

- `src/features/accounts/AccountPage.tsx` 用 `ProfileCard` 展示头像、显示名或用户名、角色、邮箱与注册时间。个人资料和密码区主要是操作按钮，`AdminAccountSecurity.tsx` 的会话行只有当前或其他设备、签发时间、到期时间，最近登录逐行显示时间
- `migrations/0086_admin_sessions.sql` 只有会话 ID、用户 ID、会话版本、签发及到期秒数。`worker/accounts/public-routes.ts` 登录时用 CF IP 计限流，更新 `last_login_at` 并记成功活动。`worker/activity/events.ts` 可按活动日志配置采集 IP，默认关闭。账户会话没有保存 UA、IP 或 `request.cf` 地理信息，失败登录未进入本人历史
- `worker/accounts/account-routes.ts` 的会话接口返回本人的其他会话 ID 与签发、到期时间，当前行使用空 ID；可逐条撤销。历史接口仅查本人的成功 `admin.login` 活动。改密已校验当前密码、升会话版本并重发当前 Cookie。邮箱变更后端已有密码和新邮箱验证码校验，成功后升版本。首次绑定后端两步都要求当前密码，原表单在首次绑定时省略了密码。显示名已有本人的 PATCH 和外壳刷新

## 实施与复用

- 个人资料按 OnPush `profile-manager.tsx` 的资料、登录方式和密码分区组织，使用 SubPanel 的 `SettingsPage`、`Section`、`Avatar`、胶囊按钮和状态徽章。管理员资料展示头像、显示名、角色、用户名、注册时间、单行邮箱与验证状态
- 登录会话参考 OpenMos `public/settings.js` 的当前标记、缺失 IP 文案、两类撤销操作和到期数据，参考 OnPush `lib/user-agent.ts` 的识别顺序及 `lib/session-store.ts` 的最近活动节流，参考 auth 的 `LockerSessionsDrawer.tsx` 用最近使用时间辅助辨认会话。会话按当前优先、最近活动其次排序；在内容卡中用分隔线组织列表
- 最近登录保留原先的 SubPanel 时间线，独立补充设备、浏览器、系统、IP、地点和结果。最多 20 条、近 30 天。能够归属管理员账号的失败分为认证失败、账户停用和账户来源限流。全局来源限流仍在账号查询前执行，因此不归属到某个账号
- 邮箱和密码借鉴 auth `LockerAccountDrawer.tsx` 的账户二次验证入口和 OnPush 的横向表单行，沿用 SubPanel 的 `Dialog`、`FormField`、`ConfirmDialog` 和气泡反馈。首次绑定与更换均提交当前密码，验证码由现有服务校验。显示名称可保存或清空
- 批量撤销在同一 D1 批次推进本人会话版本并登记当前的替换会话，旧版无数据库会话行的 Cookie 也失效。单条撤销保留本人、有效版本、有效期限和当前会话保护。新增 IP 与 UA 解析结果只由管理员本人账户接口返回，沿用 API 的 `no-store`

## 迁移

`0087_admin_session_details.sql` 在最大编号 0086 后增加可空的设备、浏览器、系统、IP、国家、城市和最近活动字段，并建立独立的 `admin_login_history`。历史会话空值显示「未记录」，旧成功登录复用原活动时间。新登录从 UA 识别设备信息，仅保存解析结果；IP 取校验后的 `CF-Connecting-IP`，地点取 `request.cf.country` 和 `request.cf.city`。已验证的管理员访问每五分钟最多更新一次最近活动，旧会话只在发生真实活动后获得时间。定时清理过期会话和超过 30 天的独立登录记录

## 本地清理

经 `git status` 和 `origin/main` 祖先关系核对后清理 `openmos-microcopy` 与 `subpanel-distribution-plan-flow`，另删除可重建的 `/tmp/playwright-transform-cache-1000`。主仓与有改动的工作树保留

## 截图

本地 Chromium 使用测试账户、测试邮箱和保留网段地址。全页截图展开内部滚动区，弹层截图保持实际视口与悬浮位置

| 宽度 | 个人中心全页 | 登录会话 | 修改密码 | 更换邮箱 |
| --- | --- | --- | --- | --- |
| 390px | [全页](shots-profile/390-profile.png) | [会话](shots-profile/390-sessions.png) | [密码](shots-profile/390-password.png) | [邮箱](shots-profile/390-email.png) |
| 768px | [全页](shots-profile/768-profile.png) | [会话](shots-profile/768-sessions.png) | [密码](shots-profile/768-password.png) | [邮箱](shots-profile/768-email.png) |
| 1280px | [全页](shots-profile/1280-profile.png) | [会话](shots-profile/1280-sessions.png) | [密码](shots-profile/1280-password.png) | [邮箱](shots-profile/1280-email.png) |
| 1920px | [全页](shots-profile/1920-profile.png) | [会话](shots-profile/1920-sessions.png) | [密码](shots-profile/1920-password.png) | [邮箱](shots-profile/1920-email.png) |

## 验证

- `npm run check` 通过，仓库的 lint 警告仍有输出
- 全量 `npm test -- --reporter=verbose` 通过，157 个文件通过，1514 项通过、1 项跳过
- Chromium 相关回归共 7 项通过。新增个人中心用例覆盖显示名保存、实时及历史会话、失败登录、逐条及批量撤销、改密失败和成功、其他会话失效、换邮箱的错密码与错验证码、四档弹层和无横向溢出。其余用例覆盖原账户安全流程、三档邮箱验证码弹层和两档手机侧栏
- Playwright 邮件发送步骤使用本地 D1 验证码夹具，密码和验证码错误及确认请求走真实 Worker。Worker 的 `d1-profile.test.ts` 另用邮件捕获器覆盖真实发送路径至传输边界
- 迁移由 Playwright 在临时本地 D1 全量应用。类型检查与 Vitest 在无 `.dev.vars` 的工作树运行，浏览器的临时 `.dev.vars` 已删除
