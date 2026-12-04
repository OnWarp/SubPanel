# P2 续跑检查点（Grok 额度耗尽停下，2026-12-05 约 02:50 SGT）

Grok@loop1 在执行中途报 402 Payment Required（Grok Build usage balance exhausted），进程已退出。未切 Codex，按简报停在检查点等协调员处理。未提交、未推送、未部署，未动生产。工作树无 .dev.vars。

## 已完成

- 探查结论：Worker 运行时可解压（DecompressionStream）但无图片解码 API（无 createImageBitmap / ImageDecoder / OffscreenCanvas），因此品牌图片改为纯代码校验与重编码。
- 新增依赖：jpeg-js 0.4.4（package.json + package-lock.json 已改，node_modules 实目录已装）。
- migrations/0054_site_assets.sql：新建 site_assets（id、storage_key、mime、size、hash、created_at；mime 仅 image/png 与 image/webp）；site_settings 加列 logo_asset_id、logo_dark_asset_id、favicon_asset_id、accent_color（空或 #RRGGBB 大写）、support_url、contact_email、footer_text、default_locale（默认 zh-CN）、indexing_enabled。无维护模式列。品牌字节设计存在 KV，键 site-asset:<hash>。未 apply --remote。
- shared/site-brand.ts（15 行）、worker/site/color.ts（47 行）、worker/site/image-codec.ts（515 行，待清理——Grok 自己注记需 clean 后再继续）。
- development/tests/worker/image-probe.test.ts（34 行）：探针单测，结论即上面那条。

## 未做（按简报顺序下一步）

1. 清理 image-codec.ts；写 AssetService 与 PublicSiteConfigService；管理端 POST /api/admin/site/assets；公开 GET /api/public/site（仅展示字段、ETag、短 TTL）。
2. 管理端四标签页（基本信息、域名管理复用 P1、品牌外观、高级设置仅默认语言与公开索引策略）；各标签独立保存、未保存提示、校验定位、保存后版本刷新；草稿预览（登录页、用户端导航、浏览器标题）。
3. 全站动态品牌接入登录、注册、用户端、管理端导航及页面标题，加载失败回退默认品牌；强调色对比度检测。
4. MCP 清单 fixture：P2 新增管理路由补记为未注册（不动 worker/mcp/ 注册表）。
5. 验证：npm run check（0 错误）、check:patterns、受影响单测（npm test）、Playwright P2 场景（截图 p2- 开头）；check 与 vitest 须在删 .dev.vars 的工作树跑；不要 apply --remote。
6. 写 REPORT-P2.md，末行 DONE-P2（仅真正完成时）。

## 注意事项

- 第一轮 Grok 会话（job 2fbb8d16）起步后约 18 分钟无任何文件改动、疑似卡住，已 kill；第二轮（job f91b0b4f，日志 /tmp/p2-grok2.log）正常推进到 402。续跑前建议先验 PONG 与额度。
- 迁移编号 0054 未撞号（0052 MCP 阶段 3、0053 P1 已占）。
- 维护模式整个留给 P3；旧面板域名入口不移除；不支持自定义 CSS 与第三方统计脚本；SVG 不开放；无安全下载能力则禁用 URL 导入。
