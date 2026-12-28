# SubPanel

基于 Cloudflare Workers、D1 和 KV 的套餐与订阅分发面板。支持多来源导入、节点整理、分组编排、多用户订阅和常见客户端格式输出。

[![Deploy to Cloudflare](https://deploy.workers.cloudflare.com/button)](https://deploy.workers.cloudflare.com/?url=https://github.com/kadidalax/SubPanel)

## 分发操作指南

- 管理员从[配置产品、发放与异常处理](docs/plan-admin-api.md)开始，批量制码见[套餐兑换](docs/plan-redeem-api.md)。
- 用户可查看[开通、换地区与订阅导入](docs/plan-user-api.md)。各指南也列出了对应接口。

自动开通默认关闭。面板未提供支付收款或自动充值，本月收入未知，显示为「—」。

## 功能

- 来源：手动录入、本地文件、HTTPS 远程订阅和手动同步。
- 导入：URI、Base64、v2rayN/v2rayNG、Mihomo/Clash、sing-box、SIP008、Surge、Loon、Quantumult X。
- 管理：节点搜索与筛选、启停、保留、分组包含/排除和节点排序。
- 分发：Mihomo、sing-box、Surge、Loon、Quantumult X、v2rayN、NekoBox、Shadowrocket 和通用 URI。
- 账户：单管理员、多普通用户、邀请注册、密码管理和订阅令牌重置。
- 界面：响应式管理面板、浅色/深色/跟随系统主题。

## 一键部署

点击上方 **Deploy to Cloudflare**，登录 Cloudflare 并授权仓库。Cloudflare 会自动构建 Worker、上传静态资源并创建 `DATA` KV 绑定，不需要配置环境变量或 Secret。

部署完成后打开 Worker 地址。首次访问会进入管理员创建页，请设置管理员用户名和至少 12 位的密码。系统创建管理员后会永久关闭初始化入口。

## Cloudflare 面板关联 GitHub

需要由 Cloudflare 在每次推送后自动部署时：

1. 打开 Cloudflare Dashboard 的 **Workers & Pages**。
2. 选择 **Create application**，然后选择 **Import a repository**。
3. 授权 GitHub 并选择 `kadidalax/SubPanel`。
4. 生产分支填写 `main`，根目录保持 `/`。
5. 构建命令填写 `npm run build`。
6. 部署命令填写 `npx wrangler deploy`。
7. 不添加环境变量，保存并开始部署。

仓库中的 [`wrangler.jsonc`](wrangler.jsonc) 已包含静态资源、KV、Cron 和可观测性配置。后续推送到 `main` 会触发新的生产部署。

## 本地开发

要求 Node.js LTS、npm 和可用的 Cloudflare 账号。

```powershell
npm ci
npm run dev
```

打开终端显示的本地地址，首次访问时创建管理员。本地 KV 数据保存在 `.wrangler/`，不需要 `.env` 或 `.dev.vars`。

## 新功能先查重

新增功能前先按 `docs/duplicate-prevention.md` 做四路检索（页面 / API / 表 / Admin Action），确认没有既有系统再新建；同一个功能只允许一个可写入口、一套路由、一份数据。改完在 `docs/feature-map.md` 登记功能 · 入口 · 数据表 · 动作映射。

## 新页面先选模板

新页面不要从空白页开始拼。先读 `UI_GUIDE.md` 的“按任务找模板”表，按页面任务选模板：

| 你要做的页面 | 用这个模板 |
| --- | --- |
| 管理一批对象：搜索、筛选、翻页、批量操作 | 列表管理页 `ListPage` + `ListResults`（`src/ui/patterns/ListPage.tsx`） |
| 改一组配置：分组字段、保存、重试、恢复默认 | 设置页 `SettingsPage` + `SettingsSection`（`src/ui/patterns/SettingsPage.tsx`） |
| 看一个对象的详情：状态、属性、次要操作 | 详情页 `DetailPage` + `DetailAttributes`（`src/ui/patterns/DetailPage.tsx`） |

最小可运行示例在 `src/ui/patterns/__examples__/`（`ListExample.tsx`、`SettingsExample.tsx`、`DetailExample.tsx`），开发环境下可直接打开路由 `/__examples/patterns/:pattern` 查看，`?state=` 切换边界状态（列表 `loading` / `empty` / `error`；设置 `error` / `conflict` / `readonly`；详情 `expired`）。示例路由仅开发环境可见，不进正式导航。

页面规则摘要（完整版见 `UI_GUIDE.md`，含组件索引）：一个页面最多一个主要提交动作；按钮用动词说明实际结果（如“保存设置”，不要用“确定”“提交”）；异步写操作要防重复触发，失败后仍可编辑和重试；字段错误靠近输入框，整页读取错误提供重试；320px 最窄布局无横向溢出；常规模板优先做到无需新增页面 CSS。

改动检查：`npm run check:patterns` 检查本次改动是否选用模板、有无手写按钮类名与业务 CSS 裸色值；`npm run check` 跑完整类型与 lint 检查。

## 验证与部署

```powershell
npm run check
npm test
npm run test:e2e
npm run deploy
```

也可以只验证部署包：

```powershell
npm run build
npx wrangler deploy --dry-run
```

健康检查接口：`/api/health`。远程来源刷新 Cron 为每 15 分钟执行一次，每次最多刷新一个到期来源。KV 为最终一致存储，订阅令牌重置或远程刷新可能需要短暂时间在所有地区生效。

## 技术栈

- React 19、React Router、Vite
- Hono、Cloudflare Workers、Workers KV
- TypeScript、Zod、Vitest、Playwright

## 说明

- 单实例只允许一个管理员。
- Catalog 最多保存 100 个逻辑节点。
- 首次初始化采用先到先得；部署后应立即创建管理员。
- 项目按当前实现提供，不承诺所有客户端私有字段都能无损输出；无法输出的内容会在兼容诊断中说明。
