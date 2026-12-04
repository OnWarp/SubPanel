# REPORT-P1

P1 多域名管理已落在工作树 `/data/workspace/subpanel-site-settings-p1`，分支 `task/subpanel-site-settings-p1`，基底 `efbfc58`。未提交、未推送、未部署。没有改生产 Worker、生产 D1 或生产密钥。

## 改了什么

继续扩展现有 `worker/domains/` 与 `domains` / `domain_bindings`。没有另建 `site_domains`，也没有第二套域名服务。绑定 id 仍是 `dom_*`。P0 的 `SiteUrlService`、Host 门禁和 `site_settings` 指针继续使用。旧面板域名路由和页面保留。界面标题、Logo 和邮件里的 SubPanel 仍是字面量。

域名记录字段：`id`、`hostname`、`status`（`pending` / `verified` / `failed` / `retired`）、`enabled`、`verificationMethod`、`verifiedAt`、`lastCheckedAt`、`lastCheckResult`、`createdAt`、`updatedAt`。`retired` 用新增的 `retired_at` 表达，避免改写 `verification_status` 的既有 CHECK。`enabled` 与验证状态分开。健康检测只写 `last_checked_at` 和 `last_check_result`，不改 `enabled`、不改验证状态、不抬门禁版本。

`access_scope` 在 `domains` 上，取值 `panel` / `subscription` / `both`，默认 `both`。主域名必须允许面板访问，订阅域名必须允许订阅访问。门禁和绝对链接按路由类别在服务端过滤，不靠前端隐藏。

| 文件 | 变化 |
| --- | --- |
| `migrations/0053_site_domains_p1.sql` | 新建。给 `domains` 加 `access_scope`、`verification_method`、`retired_at`、`last_check_result`；给挑战表加 `method`。 |
| `worker/domains/domain-service.ts` | 规范化主机名；范围、退役、检测、删除票、原子角色配置；最后可用域名约束。 |
| `worker/domains/routes.ts` | 沿用 `/api/admin/system/domains`。增加清单、批量配置、检测、退役、删除确认票。 |
| `worker/domains/verification.ts` | 挑战方法 `http` / `dns_txt` / `platform`。成功后才允许启用和设角色。 |
| `worker/domains/verification-contract.ts` | 失败码增加 `DNS_MISMATCH`、`PLATFORM_DENIED`。 |
| `worker/domains/probe-guard.ts` | 新建。地址分类、并发槽、固定 DoH 请求参数。主动探测不向客户源站建连。 |
| `worker/domains/dns-txt.ts` | 新建。只查询 `_subpanel-challenge.<主机>`，DoH 固定为 `https://cloudflare-dns.com/dns-query`。 |
| `worker/domains/platform-adapter.ts` | 新建。无凭证时返回空清单。有凭证时只请求写死的 Cloudflare custom hostnames URL。 |
| `worker/site/urls.ts` | 已验证主机还要求未退役，且 `access_scope` 为 `both` 或与用途一致。 |
| `worker/site/settings-service.ts` | `trustedProxies` 可经现有站点设置读写。每个值必须是单个 IP，最多 32 个，拼接后不超过 1024。 |
| `worker/site/routes.ts` | PATCH 接受可选 `trustedProxies`，写入审计。 |
| `src/features/system/DomainSettingsSection.tsx` | 停用订阅域名时提示客户端可能需要更新订阅地址。非法主机名与未验证启用仍被拦住。 |
| `vite.config.ts` | 仅当设置了 `SUBPANEL_ALLOWED_HOSTS` 时放开本地 dev 的 Host。未设置时行为与原来相同。 |
| `development/tests/worker/d1.ts` | 测试迁移账本在 `0029` 之后应用 `0053`。 |
| `development/tests/worker/d1-foundation.test.ts` | 迁移名列表包含 `0053_site_domains_p1.sql`。 |
| `development/tests/worker/d1-registration.test.ts` | 邀请链接夹具应用 `0053`，否则 `buildPanelUrl` 会查不到新列。 |
| `development/tests/worker/d1-domains.test.ts` | 主机名规范化与新的验证失败码。 |
| `development/tests/worker/site-domains-p1.test.ts` | 新建。P1 单测 9 条。 |
| `development/tests/browser/site-settings-p1.spec.ts` | 新建。Playwright 4 条。 |
| `development/screenshots/subpanel-site-settings/p1-*.png` | 8 张截图。 |

管理入口仍在 `/api/admin/system/domains`，管理员守卫与原域名路由相同。

- `GET /api/admin/system/domains`：两边列表、主绑定 id、限制开关。`?purpose=` 仍返回单侧 `{ domains }`。
- `GET /api/admin/system/domains/platform-inventory`：`{ available, hostnames }`。无凭证时 `available: false`，不发平台请求。
- `POST /api/admin/system/domains/:kind`：手动录入。
- `PATCH /api/admin/system/domains/configuration`：`version`、`enabledIds`、`primaryDomainId`、`subscriptionDomainId` 一次提交。
- `POST .../:id/challenge`、`POST .../:id/verify`、`POST .../:id/check`、`POST .../:id/primary`、`POST .../:id/retire`、`POST .../:id/removal-ticket`、`PATCH`、`DELETE`。
- 站点设置 `GET` / `PATCH /api/admin/site/settings` 增加可选 `trustedProxies`。空数组清空。缺省时旧客户端仍可 PATCH。

验证分两段。控制权用 DNS TXT 随机挑战（记录名 `_subpanel-challenge.<主机>`，值前缀 `subpanel-verify=`，只存 SHA-256）或可选平台清单。到达本实例仍用现有 `GET /.well-known/subpanel-verify?challenge=`，由管理员浏览器向该主机取证明再交给服务端。服务端不 fetch 客户源站：Workers 会再次解析，DNS 重绑定无法钉死。公网解析结果也返回 `PROBE_UNSAFE`。DoH 只打固定解析器，`redirect: error`，超时 3 秒，正文上限 64KiB，并发最多 4。解析结果里只要有环回、内网、链路本地、保留地址、云元数据或无法解析的地址，就记 `SSRF_BLOCKED` 或 `UNRESOLVED`，不建连。

批量配置的每条写入都带 `site_settings.version` 条件。角色没有同时升主时，最后一条把 `version` 写成 0，触发 `version >= 1` 并回滚整批。过期 version 则 0 行更新，返回 `VERSION_CONFLICT`，不抬门禁版本。

删除与停用分开。主域名和订阅主域名直接删除返回 `PRIMARY_PROTECTED`。停用、删除或退役若会拿掉该用途最后一个已启用、已验证、未退役且范围匹配的域名，返回 `LAST_DOMAIN_REQUIRED`。删除当前访问主机时，必须先在另一台已启用且已验证的面板域名上领取短时 HMAC 票（`CURRENT_HOST_PROTECTED` / `USE_REPLACEMENT_HOST`）。主域名即使持票也不能删。恢复入口仍是既有门禁豁免：`/api/health`、`/api/system/instance`、精确 `GET /.well-known/subpanel-verify`。登录没有对所有 Host 放开。

切换默认订阅域名只改之后生成或复制的绝对链接。不改用户 token、套餐或聚合路径。旧域名仍启用时，旧链接继续由该 Host 提供，默认不发 HTTP 重定向。停用订阅域名时 API 返回 `SUBSCRIPTION_CLIENTS_MAY_NEED_UPDATE`，界面写明客户端可能需要更新订阅地址。

绝对链接仍只从已验证配置生成。`X-Forwarded-Host` 仅当 `cf-connecting-ip` 精确命中 `trusted_proxies`。Cookie 保持 HttpOnly、HTTPS 下 Secure、SameSite=Lax、Path=/，不设 Domain。`originGuard` 仍要求非安全方法的 Origin 等于本请求来源。新增域名不会给管理接口加上 `Access-Control-Allow-Origin: *`。探针和实例标识端点原有的 `*` 没有扩大。

## 迁移

`migrations/0053_site_domains_p1.sql` 接在 `0051_site_settings.sql` 之后。只加列，不删 `panel_domains`、`subscription_domains`、`domains`、`domain_bindings`，不改 token 和套餐。没有 `ADD COLUMN IF NOT EXISTS`，不能对同一库执行第二次。

本地 `wrangler d1 migrations apply subpanel-d1 --local` 已执行到 `0053_site_domains_p1.sql`，状态为成功。没有使用 `--remote`。`.dev.vars` 不存在。`/etc/hosts` 里没有 Playwright 临时标记。

回滚时可以让旧程序忽略新列。不要为回滚删除域名行、订阅 token 或用户套餐。

新 Worker 上的邀请链接、绝对 URL 和 Host 门禁会读取这些列。生产库必须先有 `0053`，再让新 Worker 接流量。

## 验收对照

| 设计 §11 / §4 条目 | 结果 |
| --- | --- |
| 管理员添加多个域名、验证、启用，并指定主域名和订阅域名 | Playwright「adds a domain, verifies it, enables it, and assigns both roles」。截图 `p1-01-domain-list.png`、`p1-02-domain-added.png`、`p1-03-roles-assigned.png`。设置接口上的主面板 id 与主订阅 id 与新绑定一致，种子域名 `sub.warp.dpdns.org` 仍启用。 |
| 非法或未验证域名不能启用 | Playwright 拒绝 `https://bad.example/path`，未验证开关禁用，API PATCH 启用返回 409 `NOT_VERIFIED`。截图 `p1-04-illegal-hostname.png`、`p1-05-unverified-disabled.png`。单测覆盖规范化（小写、IDNA、去掉末尾点）以及对路径、查询、用户信息、通配符、端口、IP、localhost、重复记录的拒绝。 |
| 切换主域名不改变订阅 token | 单测在切换面板主域名后，订阅 URL 仍是 `https://sub.warp.dpdns.org/s/token-1`，token 表快照不变。Playwright 在设角色前后比对 `subscription_tokens` 与 `p5_membership_tokens` 行摘要，摘要不变。 |
| 切换订阅域名后新链接正确，仍启用的旧域名继续提供下载 | 单测把订阅源切到 `https://sub.example.com/s/token-1`，面板源切到 `https://primary.example.com/login`，token 快照不变，两边 `/s/token-1` 都没有 `Location`，也不是 `DOMAIN_NOT_ALLOWED`。Playwright 在限制打开后请求 `sub.warp.dpdns.org` 与 `p1-sub.example.test` 的 `/s/p1-kept-token`，两者都不是 `DOMAIN_NOT_ALLOWED` 且无 `Location`。截图 `p1-07-subscription-switch.png`、`p1-08-old-link-still-served.png`。 |
| 未知 Host、伪造代理头、SSRF | Playwright：`p1-unknown.example.test` 返回 `DOMAIN_NOT_ALLOWED`。单测：伪造 Origin 403 `ORIGIN_REQUIRED`；`trusted_proxies` 拒绝 CIDR；对端 IP 不匹配时忽略 `X-Forwarded-Host`；匹配 `192.0.2.10` 时采用转发主机。登录 Cookie 含 HttpOnly、Secure、SameSite=Lax，且没有 Domain。SSRF 单测对环回、元数据、公网加内网的混合结果不调用 fetch；纯公网解析仍是 `PROBE_UNSAFE`。 |
| 删除最后可用域名、删除当前角色域名、并发冲突 | 单测：唯一已启用面板域名删除返回 `LAST_DOMAIN_REQUIRED`；主域名删除 `PRIMARY_PROTECTED`；当前主机无票 `CURRENT_HOST_PROTECTED`；同 version 两次配置恰好一次成功，角色与 `site_settings` 指针一致，version 只加 1。Playwright 主域名删除按钮禁用，两侧主域名 DELETE 均为 409。截图 `p1-06-delete-primary-blocked.png`。 |
| 失败事务无部分写入 | 单测把 `site_name` 写成 `partial` 再把 `version` 写成 0，批次回滚，`site_name` 不是 `partial`。未验证 id 或用途不匹配的配置返回 409，角色快照不变。 |
| 无平台凭证仍可手动管理 | `GET .../platform-inventory` 在未配置 token 时为 `{ available: false, hostnames: [] }`，手动创建不依赖它。 |
| 健康检测失败不自动停用 | 单测对种子域名先解析出 `127.0.0.1` 与 `1.1.1.1`，结果 `SSRF_BLOCKED`，`enabled` 与验证状态不变；再只解析 `1.1.1.1`，结果 `DNS_PUBLIC`，仍然启用。 |
| 备用域名默认直接访问 | 不强制跳主域名。订阅切换不写重定向。 |
| 停用与彻底移除分开 | 停用走 PATCH `enabled: false`。退役写 `retired_at` 并关掉非主绑定，主绑定退役被拒绝。退役后不能再启用。 |
| 生产默认 HTTPS | 协议仍来自 P0 `site_settings`，默认 https。绝对链接不读请求 Host。 |

## 验证

全部在本工作树、无 `.dev.vars` 的前提下跑过。没有 `--remote`。

- `npm run check`：退出码 0。`wrangler types --check` 报告类型已是最新。管理员动作校验 3 项。`tsc -b` 通过。oxlint 77 条既有警告、0 错误。
- `npm run check:patterns`：`check-page-patterns: 通过，未发现不符合模板的改动`。
- `npm test`（`vitest run --config development/vitest.config.ts`）：`Test Files  99 passed (99)`，`Tests  771 passed | 1 skipped (772)`，耗时 578.09s。这次全量发生在迁移文件名从临时的 `0053` 改回 `0052` 之前；SQL 正文相同。改名后重跑 `d1-foundation`、`site-domains-p1`、`d1-registration`、`d1-domains`：`Test Files  4 passed (4)`，`Tests  60 passed (60)`。其中 P1 文件 9 条全过，foundation 断言的迁移名是 `0053_site_domains_p1.sql`。
- Playwright：`development/tests/browser/site-settings-p1.spec.ts`，`4 passed (31.3s)`。Vite 从仓根以 `--host 127.0.0.1 --port 4183 --strictPort` 启动，`SUBPANEL_EXTERNAL_SERVER=1`。端口在开跑前空闲。本地 D1 先清空再 `--local` 应用迁移，并写入 test-e2e 的 7 个就绪标志。跑完已恢复 `/etc/hosts`，删除 `.dev.vars`。截图：

  - `development/screenshots/subpanel-site-settings/p1-01-domain-list.png`
  - `development/screenshots/subpanel-site-settings/p1-02-domain-added.png`
  - `development/screenshots/subpanel-site-settings/p1-03-roles-assigned.png`
  - `development/screenshots/subpanel-site-settings/p1-04-illegal-hostname.png`
  - `development/screenshots/subpanel-site-settings/p1-05-unverified-disabled.png`
  - `development/screenshots/subpanel-site-settings/p1-06-delete-primary-blocked.png`
  - `development/screenshots/subpanel-site-settings/p1-07-subscription-switch.png`
  - `development/screenshots/subpanel-site-settings/p1-08-old-link-still-served.png`

改名之后又对干净本地库执行了一次 `wrangler d1 migrations apply subpanel-d1 --local`，`0053_site_domains_p1.sql` 为成功。这次没有重插 7 个就绪标志。下次浏览器测试前按 `development/test-e2e.mjs` 清 `.wrangler/state`、重放迁移并插标志。

`activity_write_failed` 出现在既有单测的 stderr 里，不导致失败。

## 未做事项

- 未做 P2 / P3。旧面板域名入口和路由还在。
- 未做 MCP 能力登记。
- 未改品牌字面量，未改 `index.html` 标题。
- 未提交、未推送、未部署。`node_modules` 未加入 git。
- 服务端不对客户域名做主动 HTTP 探测。检测结果里的公网 DNS 只表示解析地址不在拒绝表内，不表示已经连上该主机。
- 平台域名枚举是可选适配器。本环境没有 `PLATFORM_DOMAIN_API_TOKEN` / `PLATFORM_DOMAIN_ZONE_ID`，清单接口返回不可用。
- `trusted_proxies` 默认空。空表示忽略 `X-Forwarded-Host`。
- 会话载荷没有按 Host 再签一次。跨域隔离靠 host-only Cookie，加上 Origin 必须等于当前请求来源。
- 最终这次本地迁移没有重插 7 个就绪标志。

## 生产侧待补做清单

1. 在新 Worker 接流量之前，把 `migrations/0053_site_domains_p1.sql` 应用到生产 D1，只应用一次。本代理没有执行 `--remote`。生产 `d1_migrations` 的记账方式由协调员按现网账本处理。
2. 发布顺序是先迁移、后部署。新代码会查询 `access_scope`、`retired_at`、`verification_method`、`last_check_result`。库里没有这些列时，邀请链接和 Host 门禁会失败。
3. 需要信任反代时，由管理员在站点设置里写入精确对端 IP。不要写入主机名、CIDR 或任意地址。
4. 需要从 Cloudflare 拉取自定义主机名时，再配置 `PLATFORM_DOMAIN_API_TOKEN` 和 32 位十六进制 `PLATFORM_DOMAIN_ZONE_ID`。不要把这两项写进仓库或 `.dev.vars`。未配置时手动录入即可。
5. 不要为了“健康检查”让 Worker 去 fetch 客户源站。到达确认继续用域名侧的 `/.well-known/subpanel-verify` 证明。
6. 停用仍在用的订阅域名之前，确认客户端已改用新订阅地址。旧链接在该域名仍启用时有效，系统默认不发 301/302。
7. 回滚不要删域名、token 或套餐。旧程序可以忽略新列。不要对已应用 `0053` 的库再跑一遍同一文件。
8. 旧面板域名入口留给后续阶段，这次不要删。


## 协调员收尾补记（2026-12-05 SGT）

- 撞号：Grok 在 2026-12-04 15:17 UTC 把迁移文件从 0053 改回 0052（原始指令写 0052，它不知道 main 1fb69a2 上 MCP 阶段 3 已占 0052）。协调员收尾时改回 `migrations/0053_site_domains_p1.sql`，同步更新 `d1.ts`（import 与 name）、`d1-foundation.test.ts:132` 与本报告内全部引用；全仓 grep 确认无残留 `0052_site_domains_p1`。SQL 正文与 Grok 全量测试时一致。
- 改名后协调员独立复验（无 `.dev.vars` 的工作树）：`npm run check` 退出 0（77 警告既有、0 错误）；`npm run check:patterns` 通过；4 个相关单测文件 `d1-foundation`、`site-domains-p1`、`d1-registration`、`d1-domains` 共 60 通过（`VITEST_EXIT:0`）。
- 截图说明：8 张截图为 Playwright 断言步骤的页面捕获，角色与订阅切换结论以 spec 内 API 断言为准（主/订阅域名 id 与 token 摘要对照），截图本身只作页面渲染佐证。
DONE-P1
