# SubPanel 通知一期交付报告

## 交付状态

Telegram 一期代码已实现并提交到 worktree 的 task/notification-phase1（基底 3e8dd39；内容与可写副本提交 98b9ea5 一致，另含浏览器用例修正）。作者与提交者均使用 92413270+chuyiyue@users.noreply.github.com。

验证缺口已在 loop1 沙箱外补跑：npm test 3 个用例通过，Playwright 通知设置冒烟 1/1 通过，npm run check 0 错误。分支待推送；随后 rebase 到含恢复提交的最新 main（dc3a769）再合 main、部署。

## 一期交付

- 新迁移 0045 创建连接、目标、规则、投递任务和摘要批次表。
- 登记九个事件键及其载荷版本、结果选项、可读模板字段、示例和 Telegram 默认模板。后台由登记项生成规则表单。
- Telegram 连接支持 Worker Secret 名称引用和 Bot 身份验证，同一连接可供多个聊天复用。目标验证绑定连接版本和目标地址版本。更换 Secret 引用、轮换凭据或修改目标地址后需要重新验证。数据库保存凭据摘要用于检测轮换。
- 「系统设置 → 通知」提供接收目标列表与详情、渠道连接、投递记录、固定文案测试发送、规则配置及示例预览。全局、目标和规则开关独立，正式发送默认关闭。
- 复用操作记录的事件入口接入 `plan.created` 和 `user.registered`。每个规则按目标和事件类型唯一；投递按事件 ID 与目标 ID 去重。事件快照只包含允许字段，套餐事件使用套餐 ID，注册事件使用注册方式。
- 投递使用短租约防止并发重复领取，记录成功、失败和取消。单轮处理最多 40 条待投递任务，待处理任务可由后续业务事件或已配置的 Worker 定时触发继续领取。测试发送需通过连接和目标验证，可独立于正式推送开关运行。

## 改动文件

| 文件 | 内容 |
| --- | --- |
| `migrations/0045_notification_tables.sql` | 五张通知表与投递索引 |
| `shared/notification-events.ts` | 事件登记、规则校验、模板渲染 |
| `worker/notifications/telegram.ts` | 渠道接口、Telegram 适配器、Secret 解析 |
| `worker/notifications/delivery.ts` | 按目标入队、去重、租约与即时投递 |
| `worker/notifications/routes.ts` | 管理员通知设置、验证、测试发送和规则接口 |
| `worker/activity/events.ts` | 复用操作记录入口发布两条业务事件 |
| `worker/app.ts`、`worker/index.ts` | 管理端路由与现有定时入口接线 |
| `src/app/data-cache.ts`、`src/app/navigation.ts` | 设置读取及通知导航 |
| `src/features/system/SystemPage.tsx`、`src/features/system/NotificationSection.tsx`、`src/styles/pages-system.css` | 通知设置界面 |
| `development/tests/worker/d1.ts`、`development/tests/worker/notifications.test.ts` | 空库迁移、登记、适配器及业务链路断言 |
| `development/tests/browser/notifications.spec.ts` | 通知设置浏览器冒烟 |
| `NOTIF_PHASE1_REPORT.md` | 本交付报告 |

## 验证结果

| 验证 | 结果 |
| --- | --- |
| `npm run check` | **通过**，退出 0。Wrangler 类型已同步，TypeScript 与 lint 共 0 错误，lint 输出 77 条其他文件警告。原 worktree 的共享依赖路径只读，检查在可写副本运行。 |
| `npm test -- notifications.test.ts` | **通过**，loop1 沙箱外实跑，1 个文件、3 个用例通过。 |
| Node Vitest + 本地 SQLite/KV 替身 | **通过**，运行同一通知测试文件，1 个文件、3 个用例通过。覆盖登记、模板字段、Telegram 替身、两条真实业务路由、跨目标投递、去重、默认关闭、凭据轮换与地址修改。命令为 `node node_modules/vitest/vitest.mjs run --config .wrangler/offline/vitest.config.mts`，配置仅存在于可写副本。 |
| 空库 SQLite 迁移 | **通过**，按序执行全部 44 个顶层迁移，0 失败。启用外键，`PRAGMA foreign_key_check` 返回空结果。 |
| `node development/test-e2e.mjs notifications.spec.ts` | **通过**，loop1 沙箱外实跑，1/1 通过。首跑失败系用例写法问题：项目 FormSelect 是自定义下拉（button + listbox），不是原生 select，用例原先用的 locator(`option`) 与 selectOption 找不到选项；已按 system-domains.spec.ts 的既有模式改为点开 combobox 再点 role=option，产品代码未动。 |
| `git diff --cached --check` | **通过**。 |

测试均通过替身模拟 Telegram，没有访问真实 Telegram Bot API。

## 二期范围与限制

- 订阅冷却和摘要投递、摘要封存及补发、套餐到期提醒 7/3/1 天调度。
- 邮件与 Webhook 渠道、429/退避/暂停目标的完整可靠性矩阵。签收不明确或租约超时的任务在一期标记为失败。
- 除两条已接通的业务链路外，其他事件仅登记。旧单 Telegram 配置迁移已跳过。
- Telegram 一期使用数字聊天 ID。浏览器与 Cloudflare D1 原生验证已在 loop1 沙箱外补跑通过。

NOTIF_PHASE1_DONE
