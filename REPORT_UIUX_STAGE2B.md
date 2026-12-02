# SubPanel UI/UX 阶段二追加 · 等待加载动画

## 选型

17 项中选 #10 **Motion**，使用主包 `motion` 的 `motion/mini` 入口。阶段一评估的是短促的入场和反馈，阶段二已把 Dialog 与 Toast 收敛到 160ms 和 `cubic-bezier(.2,.7,.3,1)`。本轮处理持续时间未知的等待，Mini 的循环、错峰和取消足以实现共享指示器

- **兼容性**　`package.json` 声明 React 和 React DOM `^19.2.7`、Vite `^8.3.8`、TypeScript `~6.0.2`、Cloudflare Vite 插件 `^1.70.1`、Wrangler `^4.166.0`。npm 公开版本为 `14.14.0`，上游清单的 React 和 React DOM 可选 peer 均为 `^18.0.0 || ^19.0.0`，官方安装指南支持 React 18.2+ 和 Vite。包自带 TypeScript 声明，所选 Mini 入口使用浏览器元素。需 React 19.3 的 AnimateView 是独立入口。公开要求中未发现所选入口与项目栈冲突，实际安装后的 TS 6、Vite 8 构建未核实。[npm 版本](https://www.npmjs.com/package/motion?activeTab=versions) · [上游包清单](https://github.com/motiondivision/motion/blob/main/packages/motion/package.json) · [官方安装指南](https://motion.dev/docs/react-installation)
- **体积**　官方文档给出的 `animate` 体积量级为 Mini 3.2 kB、Hybrid 22 kB。3.2 kB 只用于评估所选入口的成本，磁盘安装体积和本项目压缩产物增量均未实测。单个指示器只需要 Mini 的 DOM 样式动画，完整入口的成本没有相应收益。[Motion animate 文档](https://motion.dev/docs/animate)
- **Workers**　Mini 通过浏览器 Web Animations API 执行，动画由 React effect 启动，所选用法无需 Node 服务端依赖或额外 Vite 插件。依据公开入口和现有 `vite.config.ts`，预计可沿用 React 与 Cloudflare 插件，接入后仍需验证 Worker 和客户端的实际构建。[Motion animate 文档](https://motion.dev/docs/animate) · [官方安装指南](https://motion.dev/docs/react-installation)
- **Sonner** 面向通知，当前 Toast 已承担相应职责
- **Magic UI** 偏展示与营销光效，与长期等待时需要的低干扰反馈不符
- **Emil Kowalski Skills** 提供动效原则，阶段二已经采用其入场收敛思路

## 等待状态清单

| 等待状态 | 落点与取舍 |
| --- | --- |
| 会话首屏与重新初始化 | 落点。 `session.tsx` 提供 bootstrap 等待状态，`router.tsx` 原来只显示“正在加载”。沿用原分支与公开分享例外，在原状态区域加入指示器 |
| 管理外壳首屏 | 落点。 `admin-layout.tsx` 等待本地管理偏好时原来只显示“正在加载”。与会话首屏复用同一呈现 |
| 用户首页、节点、套餐、账户 | 落点。 `LoadingState` 覆盖首页服务摘要与用户占位、节点列表与订阅节点、套餐列表卡片与详情、账户资料、用户详情与操作日志 |
| 订阅、分享、兑换 | 落点。覆盖新旧订阅、聚合套餐订阅、用户授权、管理分享列表、分享弹窗、公开分享页、兑换批次详情与订阅模板，以及授权模板和版本历史 |
| 工单、知识库、公告、客户端 | 落点。覆盖用户和管理工单列表及详情、知识库访问检查与搜索、文章与管理分类、用户和管理公告、用户 APP、管理客户端列表及客户端下载设置 |
| 其他管理区块 | 落点。覆盖活动详情及记录设置、通知设置、注册设置、白名单、邮件设置、服务健康、系统状态和分享设置 |
| 表格首载和刷新 | 非落点。 `DataTable` 首载保留状态标签、`aria-busy` 和三行占位，刷新保留现有行与刷新播报。包括 `ListPage/ListResults` 的用户列表、套餐和兑换码、个人兑换历史及管理兑换批次、授权、操作记录、邀请码、节点、节点组与来源列表 |
| 其他骨架和已有进度 | 非落点。个人中心资料及套餐概览、管理总览和域名设置的局部骨架用于保留内容位置。总览节点拉取、批处理及授权批任务保留实际进度和计数 |
| 文本等待、静默等待 | 非落点。注册准备、套餐详情或汇总的文本状态、来源差异与规则预览、历史任务及来源结果、二维码、模板预览／版本选择／附加配置、用户导航和首页快捷入口设置等沿用原地反馈。后台请求、现有内容上的静默刷新以及开发示例的 `Suspense fallback={null}` 沿用各自呈现 |
| 按钮内等待 | 非落点。 `Button loading` 保留唯一的 `.sp-spinner`、禁用和 `aria-busy`，覆盖保存、发送、分享验证、重试和分页等操作；减弱动效仍为 1.6s。使用文字反馈的普通按钮、提交和确认也沿用现状，避免动作反馈与页面加载混淆 |

## 逐项交付

- `src/ui/LoadingState.tsx` 提取共享装饰指示器。区块仍使用 `role="status"` 和 `aria-live="polite"`，首屏仍为原 `main` 与 `role="status"`，指示器对辅助技术隐藏，所有原加载文案与触发条件保留
- `src/styles/components.css` 将原共享加载条替换为三枚 6px 的靛蓝圆点，间距 5px，沿用浅 `#F5F5F7`、深 `#08090A` 画布。圆点纵向缩放从 1 到 1.55 再回到 1，逐段使用 `cubic-bezier(.2,.7,.3,1)`，每次循环 1.2s，相邻圆点错开 120ms，亮度恒定
- 新指示器通过 `matchMedia('(prefers-reduced-motion: reduce)')` 在首次渲染时判断是否播放，并响应运行中设置变化。减弱模式立即取消播放并显示静态圆点，卸载时取消动画并移除监听。有浏览器不提供 Web Animations API 时同样显示静态圆点
- `src/app/router.tsx` 与 `src/app/admin-layout.tsx` 各替换一个首屏等待呈现。会话、请求、缓存、路由、权限和管理偏好初始化沿用原逻辑
- `development/tests/browser/ui-ux-repo-optimization.spec.ts` 末尾的用例复用原 mock，在两种主题分别挂起 bootstrap 和首页摘要响应，检查状态文案、区块礼貌播报、装饰元素隐藏、旧样式消失、三个靛蓝圆点可见、减弱模式立即停播与恢复，以及摘要等待结束。既有截图逻辑和 mock 数据沿用原样

## 安装、产物与后续验证

- 执行了一次 `npm install motion`，npm 请求 `registry.npmjs.org/motion` 时返回 `getaddrinfo EAI_AGAIN`，依赖未安装，未重试或切换源。npm 在失败前移除了本地依赖软链接，已重新链接到本机现有依赖目录以继续检查。 `package.json`、`package-lock.json` 未出现变化，新增第三方依赖产物为 0，当前实现自身的产物增量未测
- 当前用原生 Web Animations API 实现 Mini 的调用形状。执行代理在可访问 registry 的环境运行 `npm install motion` 后，在 `src/ui/LoadingState.tsx` 删除本地 `animate` 函数并加入 `import { animate } from 'motion/mini'` 即可接通，现有关键帧、过渡参数和取消调用可复用。入口只引入 Mini，首屏直接用到共享组件，因此采用静态导入时 Mini 会进入首屏模块图。若实测首屏增量超出预算，可进一步把 Mini 设为客户端动态导入，在模块到达前保留静态圆点
- 由执行代理完成接入后的 `npm run build`，在同一基底与依赖环境下比较客户端首屏 JS 原始及 gzip 体积，并确认 Worker 构建。 `wrangler.jsonc` 与 `.dev.vars` 未改动
- `npm run check` 在 Wrangler 4.166.0 阶段停止，报告 `worker-configuration.d.ts` 过期，与阶段二结果一致。默认 Wrangler 日志目录另有只读文件系统错误。前端 TypeScript 和新增浏览器 spec 的独立类型检查通过，`npm run lint` 通过且仍报告既有警告，`git diff --check` 通过
- 本地未启动 Vite 或 Playwright。由执行代理在沙箱外运行 `SHOT_SUFFIX=after node development/test-e2e.mjs ui-ux-repo-optimization.spec.ts` 并补对照截图。等待中截图可用相同 bootstrap 与首页摘要数据在前后版本挂起这两条请求后分别采集，保留既有截图用例

分支 `task/ui-ux-repo-optimization`  
基底提交 `7d92cfca9f145cbf210a50f0a4d8b3c0883d9ff1`
