# SubPanel 严格模式交付报告

执行者 Codex@loop4，分支 `task/strict-mode`，基底 `5a592efbf7cb6b043c276a530fb7a2812f114f9a`。配置启用 `REQUIRE_WORKER_SECRETS=true`，通过 `REMOTE_FETCH_GATEWAY` 绑定独立 Worker `subpanel-fetch-gateway`。

## 网关与初始白名单

- `https://raw.githubusercontent.com`
- `https://cdn.jsdelivr.net`
- `https://niva.fyi`

前两项来自规则库的固定源站（`worker/templates/rule-library.ts` 的 `TRUSTED_ORIGINS`）；第三项是生产 D1 唯一远程目录源（`sources` 表 `src_18`，名称 NIVA）的 origin。清单由协调员于 2026-11-29 从生产 `subpanel-d1` 只读枚举完成：`sources` 共 4 行（manual 3、remote 1）；`subscription_templates` 表在生产 D1 不存在；`conversion_rule_sources` 为 0 行。NIVA 的 URL 以密文存于 `sources.encrypted_url`，协调员在 hwsg 授权环境中以内存解密后仅提取 origin，未输出完整订阅 URL、未打印任何密钥值、未写入生产数据。新增来源与重定向目标必须先加入白名单，否则请求在接触源站前被阻断。

网关仅通过私有 service binding 访问。它以 HTTPS DNS 查询核验每跳 A、AAAA 及返回的 CNAME，拒绝保留地址、无地址、冲突、循环与超长链。每次请求重新检查，并用 12 秒期限与 5 MiB 响应上限处理上游。它保留重定向状态与 Location，由应用逐跳复核来源并在切换 origin 时去掉请求头。上游错误保留 HTTP 状态，网关失败返回通用 502。

网关使用原 URL 主机名建立 HTTPS 请求，保留 SNI 和证书校验。Workers fetch 会独立解析目标，无法为任意外部 origin 固定已查验的 IP，因此预检与实际连接之间存在 DNS 重绑定窗口。此实现采用简报允许的 DNS 预检方案。若部署要求达到运维文档 §8-4 的连接 IP 固定标准，须先使用能固定 IP 并对原主机名校验 TLS 的出站代理。[Cloudflare Request 文档](https://developers.cloudflare.com/workers/runtime-apis/request/#incomingrequestcfproperties)

## 严格模式代码检查

| 路径 | 检查结果 |
| --- | --- |
| `worker/delivery/repository.ts` | 已检查，无改动。D1 就绪分支先执行，正常写入会传递 policy 和额外语句。D1 未就绪时保留 409 保护，部署前需确认 `system_settings` 的 `delivery_d1_ready`。 |
| `worker/accounts/email.ts` | 已检查，无改动。严格模式只从 D1 读取发件地址，部署配置优先提供发件地址及传输凭据。 |
| `worker/system/mail-settings.ts` | 已检查，无改动。严格模式拒绝写入非空的 `smtpPassword` 和 `resendApiKey`。空值原本就不写入。 |
| `worker/delivery/artifacts.ts` | 已检查，无改动。严格模式使用独立的加密制品缓存键。旧明文缓存会自然过期，首次访问会重建加密制品。 |
| `worker/platform/crypto.ts` | 已检查，无改动。严格模式要求两项密钥。缺失或格式无效时返回固定错误 `Crypto material is corrupt`，错误不含密钥内容。 |

## 验证

验证环境无 `.dev.vars`。测试密钥在进程内随机生成，未写入任何提交文件。未连接生产网关。

| 验证 | 基底 5a592ef | 本分支 |
| --- | --- | --- |
| `npm run check` | — | 0 错误，78 条 lint 警告（协调员在 loop4 工作树独立复验） |
| Worker＋UI Vitest 全量 | 77 文件，611 通过，1 跳过 | 79 文件，628 通过，1 跳过（新增 2 文件 17 用例，0 回归；基底在 loop2 同机复跑对照） |
| 新增用例 | — | 17 通过（网关 15 项＋严格模式 2 项） |
| 原生 `workerd test` 冒烟 | — | 通过（Codex 实测：缺任一密钥报错，生成密钥后订阅 token 加解密通过；真实本地 Worker service binding 以替身源站验证了允许及拒绝的 origin） |
| 网关 Wrangler deploy dry run | — | 通过（Codex 实测） |
| Playwright 定向用例（auth、user-subscriptions、template-p3、admin-frontend，系统 Chromium） | 3 通过、3 失败、19 未跑 | 3 通过、3 失败、19 未跑（与基底逐项一致，0 回归） |

Playwright 说明：3 项失败在基底与本分支完全相同，均为环境性失败——本地全新 D1 状态下 `/api/setup` 在两侧都返回 500（经 curl 直测复现，`/api/bootstrap` 200 正常），测试因此停在 `/setup` 未完成初始化；与严格模式开关无关。390px/桌面深浅主题截图未能取得（初始化失败导致关键路径未跑通），待可在本地正常初始化的环境补跑。

Codex 会话在沙箱内跑 Vitest/Playwright 时曾被 `listen 127.0.0.1 EPERM` 与 `uv_interface_addresses EPERM` 阻断，那是 Codex 沙箱（bubblewrap）的限制；协调员在沙箱外复跑后全量 Vitest 与 Playwright 均可正常启动，上述数字为沙箱外复验结果。

## 部署与回滚

1. 在可正常运行本地网络的环境补跑完整 Worker Vitest 与 Playwright 定向用例。确认 D1 迁移已完成，并备好上一稳定 Worker 版本。若线上邮件功能依赖 D1 凭据，切换前配置 `SMTP_URL` 或 `RESEND_API_KEY`，并验证发件地址。
2. 先用 `npx wrangler deploy --config gateway/wrangler.jsonc` 部署 `subpanel-fetch-gateway`。保持 workers.dev 和预览 URL 关闭。
3. 协调员从现用 KV `system:crypto` 原样导入 `DATA_ENCRYPTION_KEY` 和 `SESSION_KEY`。使用能同批配置两项密钥的部署流程，避免只配置其中一项的版本接管流量。
4. 补齐 `REMOTE_FETCH_ORIGINS` 后部署 SubPanel。复测旧登录会话与订阅链接、制品缓存重建、定向目录与模板导入、同步失败时保留上次成功内容，以及对未批准来源的阻断。
5. 紧急回滚可把 `REQUIRE_WORKER_SECRETS` 改回 `"false"` 并重新部署，网关绑定可以保留。此时两项 Worker 密钥如仍配置，将继续优先使用。要恢复 KV 取密钥，切换到两项密钥都未配置且开关为 `"false"` 的稳定版本。回滚后复测访问权限、登录、旧订阅与缓存重建。

`CATALOG_ENCRYPT_AT_REST` 留给后续两阶段兼容部署。生产数据与密钥未变更。

## 交接

分支 `task/strict-mode`，基底 `5a592ef`。Codex 会话因沙箱限制无法写入原工作树的 Git 元数据（worktree 的 gitdir 在工作树目录之外），提交改由协调员在 loop4 原工作树落盘；`format-patch` 由协调员生成并经 loop2 推 GitHub。

STRICT_MODE_DONE
