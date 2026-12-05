# SubPanel 站点设置 P3 验收

工作树 `/data/workspace/subpanel-site-settings-p3`，分支 `task/subpanel-site-settings-p3`，基底 `a6b4896`。以执行简报 §4 和其中列出的设计 §11 场景为验收清单。此工作区没有简报所指的 `workspace/user/files/SubPanel-Site-Settings.md` 原件。

## §4.1 维护模式

| 验收项 | 结果 |
| --- | --- |
| 迁移与默认值 | 本地 D1 应用新增的 `0055_site_maintenance.sql`。停用为默认状态，提示默认为「站点正在维护，请稍后再试。」。服务和数据库将提示限制为 500 字符，服务拒绝 HTML、控制字符和脚本式输入。 |
| 高级设置、确认与版本 | Playwright 验证开启前的影响确认和连续两次保存后的版本递增。过长提示、缺少确认和版本冲突由 Worker 测试覆盖。保存沿用 P2 的失败后保留草稿和冲突后重载逻辑。 |
| 用户、恢复入口、订阅 | Playwright 中公开用户页面和用户 API 返回 503 并带 `Retry-After: 60`，健康检查和登录页返回 200。维护前后下载同一个有效订阅，得到相同内容。独立会话能在维护期间登录管理员、打开高级设置。关闭后，匿名用户页面恢复 200。Worker 测试另覆盖普通用户会话和越权 PATCH。 |
| 公开状态与持久化 | 公开接口返回真实布尔值及纯文本提示。关停后重启本地 Worker，提示仍保留。两个独立本地 Worker 读取同一份持久状态时，公开投影与 ETag 一致，条件请求返回 304。 |
| 后台及回调 | 维护门禁只在 Worker 的 HTTP 路由内执行。订阅及分享导出、健康检查、实例标识、域名回调、管理员 API、MCP 和账户恢复入口保留各自的原有路径与鉴权。定时任务和队列仍由原有入口处理。 |

## §4.2 公开配置与缓存

- 保留 P2 的只读展示投影、内容 ETag、15 秒通用共享缓存头和管理员响应 `no-store`。公开投影只新增 `maintenanceMessage`，不含版本、操作者与域名准入配置。
- `CDN-Cache-Control: no-cache` 让遵守该头的 CDN 在复用响应前重新校验。新配置写入后旧 ETag 得到 200 和新内容，新 ETag 得到 304。沿用浏览器保存事件与同源标签间通知。Cloudflare Cache Rules 仍可覆盖响应策略，现网规则需在发布后实测。 [Cloudflare CDN-Cache-Control](https://developers.cloudflare.com/cache/concepts/cdn-cache-control/)
- 域名启停和主域配置变更在同一 D1 事务更新准入 revision，域名门禁每次请求读取该 revision。现有并发与旧域名测试覆盖版本冲突、域名切换和订阅 token 不变。
- 两个独立本地 Worker 从同一持久 KV 读取普通 Logo、深色 Logo 和 Favicon，均核对 URL 中的 SHA-256。Cloudflare 实际跨区域 ETag、KV 传播及边缘刷新仍待 P3 发布后验收。这次未发生产缓存清除请求。

## §4.3 邮件品牌

- 验证码、到期提醒、群发模板和测试邮件接入 `mailBrand()`。更换邮箱通知也用站点品牌。HTML 邮件使用配置域名生成绝对 Logo URL，未配置站点域名时显示站点名。自定义模板管理、发件人、渠道和开关保留在原模块。
- Worker 测试验证新站点名和绝对 Logo URL 进入邮件、特殊字符被转义。Playwright 在原模板编辑器保存和读取 `{{site_name}}`、`{{logo_url}}`。未实际发送生产邮件。

## §4.4 MCP 能力注册

- 开工前及实现后只读核对第 2 轮 `development/tests/fixtures/admin-tools.json`。已覆盖的站点设置及域名工具均保留第 2 轮归属。本分支注册其未覆盖的 `site_assets_upload`、`system_domains_platform_inventory_list`、`system_domains_configuration_update`、`system_domains_check_create`、`system_domains_removal_ticket_create`、`system_domains_retire_create`。
- P3 专有维护动作 `site_maintenance_update` 单独授权，避免同第 2 轮的 `site_settings_update` 重名。通过统一动作注册表接入 HTTP 和 MCP，维护写入共用原站点配置版本和审计。审批与写入在同一 D1 事务中完成。
- Agent 开启维护需取得预览，由人类管理员会话批准，再提交绑定 grant、操作者、配置版本和参数的五分钟一次性审批。Worker 测试覆盖无权限、伪造 Web 确认、批准前提交、参数篡改、成功执行、重放和审计。配置切换、停用域名也走面板审批。
- 工具快照和 HTTP 映射已同步。两条分支合流后，应保留双方目录、路由、审批和 fixture 条目，并重新生成快照、复跑 inventory。P3 的域名和站点动作使用独立源码文件，避免覆盖第 2 轮动作文件。

## §4.5 / 设计 §11 场景

| 场景 | 本期证据 |
| --- | --- |
| 域名切换、旧链接、删除最后可用域名、并发冲突 | `d1-domains.test.ts`、`site-domains-p1.test.ts` 验证本地换域、旧订阅链接和 token、准入规则、主域保护、并发冲突。P1 的持久化和旧入口证据见 [REPORT-P1.md](REPORT-P1.md)。 |
| 未知 Host、伪造代理头、SSRF、越权、CSRF、开放重定向 | 本地 `site-domains-p1.test.ts`、`site-settings.test.ts` 验证探针拒绝、Host 门禁、可信代理、伪造 Origin、越权写入及安全重定向。 |
| Logo/Favicon、多端、深色模式、资源失败回退 | P2 两个 Playwright 场景在本分支通过，包含登录、注册、管理和用户页面、移动端、深色图及图像和公开配置请求失败回退。原截图和更多细节见 [REPORT-P2.md](REPORT-P2.md)。 |
| 维护、公开投影、缓存、重启 | P3 Playwright 检查维护开关全流程及缓存响应，Worker 测试检查展示字段和版本，双本地 Worker 检查重启后的 ETag 和 KV 图像。 |
| HTTP 与 MCP 一致性 | API 与工具共用运行器、校验和下层服务，inventory 双向核对已挂载路由和工具定义；审批用例检查副作用、作用范围和审计。 |
| 旧入口移除前生产核验 | 只读访问 `sub.warp.dpdns.org`。首页、接受 HTML 的登录页、bootstrap、公开站点接口和健康检查返回 200；匿名站点管理接口 401，`/mcp` 404。未使用生产账号、订阅凭证或邮箱，真实登录、订阅下载及邮件生成链接的签收仍待生产核验。旧入口保留。 |

## 验证记录

- `npm install` 在 P3 创建真实 `node_modules` 目录，含 MCP SDK。分支不包含依赖目录。
- Playwright P2 与 P3 联跑 4 项通过。新增截图位于 [development/screenshots/subpanel-site-settings](development/screenshots/subpanel-site-settings/)。
- `npm run check`、`npm run check:patterns` 和本地 `npm run build` 通过。检查无错误，保留仓库已有告警。
- 首轮受影响单测 44 项通过。最终 MCP 专项复跑 17 项通过，覆盖实际 SDK 发现和维护审批。
- 全量 Vitest 和 Playwright 在运行。Vitest 的工作树全程没有 `.dev.vars`。Playwright 全量使用相同代码快照的临时目录、独立的本地域名解析和 4187 端口。

未合并主干、未部署、未连接生产 D1。生产验收待协调员部署后执行。
