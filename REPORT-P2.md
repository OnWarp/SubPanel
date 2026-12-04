# REPORT-P2

P2 在 `task/subpanel-site-settings-p2` 工作树实现。本次验证使用本地 D1 与 KV，既有面板域名入口保留。工作树未提交、未推送、未部署。

## 1 · 后端服务与接口

- `0054_site_assets.sql` 扩展站点单例并保存品牌资源元数据。图片字节写入现有 `DATA` KV 的 `site-asset:<sha256>` 键，公开取图 URL 按编码后内容寻址。上传本身不改变公开引用，保存品牌配置后立即切换引用。
- `POST /api/admin/site/assets?kind=logo|logoDark|favicon` 接收图片字节，沿用管理员鉴权、同源检查、审计和 `no-store`。PNG、JPEG、WebP 按实际格式解码并重新编码为无元数据的 PNG。Favicon 也接受 PNG 封装或支持的 DIB 格式 ICO。Logo 的上传与编码输出上限为 2 MiB，Favicon 为 512 KiB。解码还限制边长、总像素与 PNG 解压字节数。WebP 使用随 Worker 打包的 jSquash WASM 解码器。 [jSquash Worker 支持](https://github.com/jamsinclair/jSquash/blob/main/README.md#usage-in-cloudflare-workers)
- `SiteSettingsService` 统一校验并保存字段。管理端 PATCH 保留 version / If-Match 的 409 / 412 语义。资源引用及回滚保留期在 D1 批处理中更新。未引用资源自上传或解除引用起保留 30 天，现有定时任务分批清理，已引用资源继续保留。
- `GET /api/public/site` 显式投影名称、简称、描述、图像 URL、强调色、公开客服信息、语言、索引策略与维护状态。内部域名、版本、操作者与存储键均不在投影中。浏览器按 ETag 校验，共享缓存 TTL 为 15 秒。内容 URL 使用不可变缓存。公开投影读取 D1，无 Worker 内存配置缓存。

## 2 · 管理端四标签页

- 系统设置新增「站点设置」。基本信息、品牌外观、高级设置分别保存自身改动。域名管理嵌入 P1 的面板与订阅域名管理，原订阅分发页面仍提供既有域名和订阅平台功能。
- 草稿跨标签保留，离开页面时确认。校验定位到具体控件，失败保留输入。保存成功刷新版本，冲突时可载入新版并保留草稿，再重新确认保存。
- 基本信息与品牌外观提供登录页、深色用户导航、浏览器标题预览。预览使用当前草稿及本地图片，保存后才发布。桌面并列显示，移动端纵向排列。

## 3 · 全站品牌

- 前端启动时从公开接口加载品牌。登录、注册、用户端和管理员导航共用配置，站点名和图标同步进入浏览器标题栏。深色 Logo 缺失或加载失败时按普通 Logo、内置图像的顺序回退。站点接口和 Favicon 失败均有内置回退。
- 成功保存后当前标签页重新验证，并通知同源标签页。页面恢复可见时也重新验证。强调色与白字至少达到 4.5:1，危险、警告与成功色沿用既有语义色。
- 高级设置中的默认语言用于文档语言。现有界面文案沿用仓库提供的中文。索引策略控制登录、注册的 HTML 响应及 robots.txt，私有页面保持 noindex。
- 邮件可通过服务读取站点名和由 `SiteUrlService` 生成的绝对 Logo URL。邮件模板接入和维护行为归 P3，P2 的公开维护状态为 `false`。

## 4 · MCP 清单

管理路由清单将 `POST /api/admin/site/assets` 记录为未注册动作 `site_assets_upload`。MCP 能力注册留给后续阶段。

## 5 · 验收

- Playwright 两个场景均通过，覆盖四标签、字段错误定位、离开确认、跨标签草稿、并发冲突、版本刷新、图片上传替换、公开字段白名单、草稿隔离、管理员与用户视图、登录与注册、深色与移动端、接口及资源失败回退。
- 本地新 Worker 进程读取同一份持久状态。公开配置保持一致，条件请求返回 304，已发布 Logo、深色 Logo、Favicon 的响应字节与 URL 中的 SHA-256 一致。实际 Cloudflare 跨区传播列入生产验证。
- 截图位于 `development/screenshots/subpanel-site-settings/`，共 7 张 `p2-*.png`。

## 生产侧待办与范围

1. 协调员先将 `0054_site_assets.sql` 应用到生产 D1，再发布 Worker。迁移是增量变更，旧 Worker 可忽略新增列。发布回滚保留 D1 数据和 KV 图片。
2. 发布后跨区域请求公开配置与新的哈希图片，验证 ETag、KV 传播及登录、注册、管理端、用户端和订阅下载。生产发布和跨区域验证由协调员执行。
3. P3 接续维护模式、邮件模板集成、部署侧公开缓存及 MCP 能力注册。URL 导入保持禁用，品牌上传不开放 SVG、自定义 CSS 或第三方统计脚本。

## 6 · 续跑收尾验证（执行代理复核，2026-12-05 SGT）

Codex 会话在验证收尾时额度耗尽退出（276,093 tokens），报告第 1–5 节为其所写；以下为执行代理在同一工作树、无代码改动下重新跑的全链验证：

- `npm run check`：退出 0（wrangler types --check、check-admin-actions、tsc、oxlint 0 errors、79 warnings；无 .dev.vars 下跑）
- `npm run check:patterns`：退出 0，通过，未发现不符合模板的改动
- `npm test -- site-settings site-domains-p1 admin-route-inventory image-probe d1-foundation d1-registration d1-domains site-settings-migration`：退出 0，8 文件 76 通过
- Playwright `node development/test-e2e.mjs development/tests/browser/site-settings-p2.spec.ts`：退出 0，2 passed（21.2s）；4173 端口复跑前空闲；跑完已删 .dev.vars
- 工作树无提交、无推送、无部署，未动生产；`.dev.vars` 已删

DONE-P2
