# REPORT-P0-EXECUTOR

P0 站点配置已落在工作树 `task/subpanel-site-settings-p0`（基底 `e683bfb`），未提交、未推送、未部署。没有改生产 Worker、生产 D1 或生产密钥。

## 改了什么

复用现有 `worker/domains/`，没有另做一套域名系统。新增单例 `site_settings` 和迁移账本 `site_domain_migrations`。未建 `site_assets`。管理接口只有 `GET` / `PATCH /api/admin/site/settings`。公开配置接口、四标签页、品牌资产、维护模式、自定义 CSS、第三方统计都没做。旧域名管理路由保留。

| 文件 | 变化 |
| --- | --- |
| `migrations/0051_site_settings.sql` | 新建。幂等加表、账本、按条件回填协议和路径前缀。 |
| `worker/site/settings-service.ts` | 新建。校验、version / If-Match、旧配置只读回退、主域名指针语句。 |
| `worker/site/urls.ts` | 新建。`panelUrl`、`subscriptionUrl`、`publicAssetUrl`。 |
| `worker/site/routes.ts` | 新建。管理员 GET/PATCH，成功写审计 `site.settings.update`。 |
| `worker/site/redirect.ts` | 新建。站内相对路径或允许主机，拒绝开放重定向。 |
| `worker/domains/domain-service.ts` | `getOrigin` / `build*Url` 改走 URL 服务。`setPrimary` 与自动主域名同步 `site_settings`。不再写 `primary_*` 旧键。 |
| `worker/domains/host-gate.ts` | 业务路由前的 Host 门禁保留。`X-Forwarded-Host` 仅在 `cf-connecting-ip` 命中 `trusted_proxies` 时采用。 |
| `worker/domains/routes.ts` | 域名探针改用同一套 Host 解析。 |
| `worker/app.ts` | 挂载 `/api/admin` 站点设置路由。 |
| `worker/admin/audit.ts` | 该 PATCH 跳过通用审计，避免和显式审计各写一条。 |
| `worker/platform/api-error.ts` | 状态码增加 412。 |
| `worker/accounts/public-routes.ts` | 邀请链接只跳到站内 `/register?inviteCode=`。 |
| `worker/mcp/oauth.ts` | OAuth 回跳只允许该客户端已登记的主机。 |
| `src/features/shares/share-link.ts` | 绝对分享链接只来自已配置基址；没有配置时用相对路径。配置基址上的路径前缀保留。 |
| `development/tests/worker/site-settings.test.ts` | 新建。校验、并发、URL、Host、重定向。 |
| `development/tests/worker/site-settings-migration.test.ts` | 新建。幂等、路径前缀、待核验不切断入口。 |
| `development/tests/browser/site-settings-p0.spec.ts` | 新建。旧面板、新配置优先、缺行回退、订阅路由仍在。 |
| `development/screenshots/subpanel-site-settings/*.png` | Playwright 截图。 |
| `INVENTORY-P0.md` | 现状盘点。 |

未改邮件和界面里的 “SubPanel” 字样，也没改 `index.html` 标题。那些留给后续品牌阶段，现有用例仍断言这几个字。

工作树里原先就有未跟踪的 `BRIEF-P0.md`、`BRIEF-P0-EXECUTOR.md`、`BRIEF-P0-GROK.md`、`DESIGN-SITE-SETTINGS.md`。这次没有改它们。

## 迁移与幂等

`migrations/0051_site_settings.sql` 在 0050 之后。本地 `wrangler d1 migrations apply --local` 已执行到 0051，状态成功。

- `CREATE TABLE` / `CREATE INDEX` 使用 `IF NOT EXISTS`。
- 单例和账本使用 `INSERT OR IGNORE`。重复执行不增加行，也不改已有账本状态。
- 协议和 `base_path` 只在 `version = 1`、`updated_by IS NULL`、`base_path = ''`、`protocol = 'https'`，且解析出的主机等于已选订阅域时写入。管理员保存过之后不再回填。
- 已验证且有 `verified_at` 的绑定记为 `migrated`。无法证明已接入的记为 `pending`。不改 `domains` / `domain_bindings` 的 `enabled` 和 `verification_status`，所以迁移不会切断当前入口。
- 路径前缀写在账本的 `base_path`。不能证明主机属于当前订阅域时，路径留在账本，不写进单例，也不新建绑定。
- 没有外键指向 `domain_bindings`，删除域名不会被新表挡住。
- 文件头注释写明回滚前要导出旧表、旧键和新表快照。SQL 不删除旧表和旧键。
- 单测里的 `applyMigrations()` 故意不包含 0051，避免改掉基础表清单断言。需要 0051 的测试自行执行这份 SQL，并再执行一次证明幂等。

node:sqlite 按文件名顺序执行 `0001`–`0051` 成功，再执行一次 0051 仍然是一行 `site_settings`。

## 盘点

详见 `INVENTORY-P0.md`。要点：主域名以 `domain_bindings.is_primary` 为准；`primary_panel_domain_id` 与 `primary_subscription_domain_id` 是遗留只读键；订阅链接经 `DomainService.getOrigin` 拼 `/s/{token}` 或 `/sub/{token}`；邮件正文没有面板或订阅绝对地址；`wrangler.jsonc` 没有自定义 routes，种子主机名是 `sub.warp.dpdns.org`。

## 新旧配置对照

| 项 | 旧 | 新 |
| --- | --- | --- |
| 面板主域 | `domain_bindings` 中 purpose=`panel` 且 `is_primary=1` | `site_settings.primary_domain_id`。id 无效时回退到 `is_primary`，再回退遗留键。缺行时 `source=legacy`。 |
| 订阅主域 | purpose=`subscription` 的 `is_primary` | `site_settings.subscription_domain_id`，回退规则同上。 |
| 协议 | 生成链接固定 `https` | 单例 `protocol`，默认 `https`。只有已证明的分享基址是 `http` 且主机就是所选订阅域时写成 `http`。 |
| 路径前缀 | 生成链接没有前缀 | `base_path`，默认空。上述已证明的分享基址才把路径写入单例。 |
| 站点名称 / 简称 / 描述 | 界面和邮件写死 SubPanel | 单例字段。界面和邮件仍用旧文案。 |
| 写入 | `setPrimary` 只改 `is_primary` | 设置 PATCH 是站点字段的写入源，并在同一版本条件里提升 `is_primary`。`setPrimary` 只作为适配器同步指针。遗留 `primary_*` 键停止写入。 |
| Host | 用请求 URL 的主机。不信任 `X-Forwarded-Host` | 相同。仅当 `trusted_proxies` 含精确的 `cf-connecting-ip` 时才采用转发主机。该列不出现在 P0 API 里，默认空。 |
| 并发 | 无 | 必须带 `version` 或 `If-Match`。不一致 400。If-Match 过期 412。仅 body 版本过期 409。不会静默覆盖。 |
| 重定向 | 邀请链接固定相对路径；OAuth 回到已登记 URI | 经 `safeRedirectTarget`。相对路径或允许主机，拒绝 `//`、反斜杠和其它主机。 |

绝对链接不读取请求 Host。`publicAssetUrl` 使用面板源，没有单独的资源域名。

路由没有改到 base path 下面。默认 `base_path` 为空，现有 `/login`、`/s/{token}`、`/sub/{token}` 保持原样。只有单例里真有前缀时，新生成的绝对链接才会带上它。

## 验证

`.dev.vars` 在 check 和 vitest 期间不存在。Playwright 使用临时 `.dev.vars`，结束后已删除。Playwright 从仓根起 vite，`--host 127.0.0.1 --port 4175 --strictPort`。4173 未占用，仍选用 4175，避免和别的线抢 4173。本地 D1 先清 `.wrangler/state`，再应用 0001–0051，并写入 `development/test-e2e.mjs` 里的 7 个就绪标志。

| 命令 | 结果 |
| --- | --- |
| `npm run check` | 退出码 0。wrangler types、admin actions、tsc、oxlint 均通过。oxlint 0 error，77 条既有 warning，没有本次新增文件的告警。最终树上又跑过一次。 |
| `npm run check:patterns` | 通过。 |
| 站点与域名单测 | `site-settings` 4、`site-settings-migration` 2、`d1-domains` 21、`d1-foundation` 11、`d1-registration` 19，均通过。 |
| `npm test` | 98 个文件通过，762 通过，1 跳过，共 763。退出码 0。配置为 `development/vitest.config.ts`。 |
| Playwright `site-settings-p0.spec.ts` | 3 通过（13.9s）。 |

截图：

- `development/screenshots/subpanel-site-settings/01-old-panel-login.png`
- `development/screenshots/subpanel-site-settings/02-old-panel-dashboard.png`
- `development/screenshots/subpanel-site-settings/03-settings-preferred.png`
- `development/screenshots/subpanel-site-settings/04-legacy-fallback.png`

浏览器走了登录、仪表盘导航、读取并 PATCH 站点名、确认订阅路由返回 `SUBSCRIPTION_NOT_FOUND` 且没有 Location、删掉单例后回退到遗留主域并再次打开仪表盘。

## 未解决与交给协调员

- 合并前需要协调员相对当前 main 做变基。不要在这条线提交或部署。生产 D1 不要由执行引擎应用 0051。
- 应用生产迁移前，先看 `share_settings.publicBaseUrl`。若它的主机就是订阅主域且带路径，0051 会把该路径写入 `base_path`，此后新生成的绝对链接会带前缀，而 Worker 路由仍在根路径。当前保存校验拒绝带路径的分享基址，默认迁移结果是空前缀。
- `trusted_proxies` 只在库里，不在 P0 API。需要代理信任时要另开管理入口。
- 界面标题、Logo、邮件里的 SubPanel 仍是字面量。动态品牌、维护模式、公开配置接口不在本次。
- 协调员补记：本条已过时。协调员已删掉共享目录里的 SDK 符号链接，并在本工作树执行 `npm install` 按 lockfile 补装（npm 把本工作树的 node_modules 符号链接换成了 969MB 实目录，SDK 已按锁文件装好；`git status` 无 lockfile 改动）。集成仓共享目录仍缺 SDK，下条用集成工作树的线仍需先 npm install。

DONE-P0
