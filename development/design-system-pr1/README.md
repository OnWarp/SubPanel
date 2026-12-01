# PR 1 视觉基准

基底为 46f650d4e9765638fd7d486f88867fb80976ad7d。测试使用正式路由、外壳和样式，浏览器拦截只读 API。其他 API 请求和外源请求会触发失败。

| 样本 | 路径与角色 | 固定状态 |
| --- | --- | --- |
| 用户管理列表 | /users，管理员 | 管理员、启用用户和停用用户各一条。全部状态、第一页、未选中 |
| 用户导航设置 | /system/user-navigation，管理员 | 版本 7，已保存默认顺序。知识库启用、下载停用，保存禁用 |
| 套餐详情 | /me/plans/baseline-plan，普通用户 | 已激活且有效，管理员分配，一组节点，关闭共享、无成员 |

视口为 390 × 844、1440 × 900，DPR 1，各取浅深色。日期固定为北京时间 2026-12-01 12:00，浏览器 locale 为 zh-CN，时区 Asia/Shanghai，减弱动效，截图关闭动画和光标。截图取工作区顶部。工作区独立滚动，layout.json 另记录滚动后的主操作边界和中心点命中。

## 本地及 CI 复核

使用 Debian 13 Linux x64、默认 Fontconfig 和原应用字体栈，安装 fonts-dejavu-core 与 fonts-noto-cjk，以测试记录的字体校验和为准。锁文件固定 Playwright 1.65.1，使用其 Chromium 159.0.8154.6。CI 使用相同环境，保留 test-results/design-system-pr1/ 的测量和失败差异产物。

从仓库根目录执行，保持终端一运行。

```sh
npm ci
npx playwright install chromium
CLOUDFLARE_INCLUDE_PROCESS_ENV=true npx wrangler d1 migrations apply subpanel-d1 --local
pr1_secret() { node --input-type=module -e 'import {randomBytes} from "node:crypto"; process.stdout.write(randomBytes(32).toString("base64url"))'; }
export BOOTSTRAP_SECRET="$(pr1_secret)" SESSION_KEY="$(pr1_secret)" DATA_ENCRYPTION_KEY="$(pr1_secret)"
SUBPANEL_EXTERNAL_SERVER=1 CLOUDFLARE_INCLUDE_PROCESS_ENV=true npm run dev -- --host 127.0.0.1 --port 4173 --strictPort
```

终端二执行以下命令。若 4173 被占用，启动时改用 4174 或 4175，并在终端二设置 SUBPANEL_BASELINE_PORT 为同一端口。

```sh
SUBPANEL_EXTERNAL_SERVER=1 npx playwright test --config development/design-system-pr1/playwright.config.ts
```

首次采集或批准修改时，每次生成一个候选。命令把图写入测试产物目录。

```sh
SUBPANEL_EXTERNAL_SERVER=1 SUBPANEL_BASELINE_CANDIDATE=users-390-light.png npx playwright test --config development/design-system-pr1/playwright.config.ts --grep 'users-390-light[.]png$'
```

由 Roye 审阅每张图及测量信息。说明差异后把该图复制到本 README 同目录下的 baselines/。对比模式要求图已存在，禁止自动更新，并检查像素和 PNG 字节。候选全部审核后两次运行全矩阵复核。
