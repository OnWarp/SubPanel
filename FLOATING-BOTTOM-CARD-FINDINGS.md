# 用户端悬浮模式底层容器排查

## 定位

[src/app/AppShell.tsx](src/app/AppShell.tsx) 在用户端根节点 `.app-layout` 写入 `data-mobile-bar="floating"`，并将 `PageFrame` 和 `UserMobileDock` 渲染为同级。底层大卡是 [src/ui/PageFrame.tsx](src/ui/PageFrame.tsx) 中的 `.workspace`，其中的 `.workspace-content` 是页面滚动区。各页面自己的业务卡片位于滚动区内。

## 未铺满与边缘观感

- 根据 [src/styles/app.css](src/styles/app.css) 与 [src/styles/tokens.css](src/styles/tokens.css) 的层叠计算，修复前 390 × 844 的浮动容器为 374 × 828，四边各留 8 px。桌面在侧栏后的可用网格列内，容器上、右、下各留 14 px。留白来自 `.workspace` 的外边距和对应减去外边距的高度。该容器随网格列或移动端块级空间拉伸，没有自身的最大宽度。滚动区的 padding 用于正文排版。
- 浮动规则本来就将 `.workspace` 的边框、圆角、背景和投影分别设为 `0`、`0`、`transparent`、`none`，也没有容器边缘的遮罩或渐变。外边距露出外层画布，遇到顶栏或有独立底色的内容区时会形成色差边线。移动端底部实际的模糊投影来自同级 `.dock` 的两层 `box-shadow`，其半透明背景还使用 `backdrop-filter: blur(18px)`。该效果属于悬浮导航。
- 本次依据源码层叠和尺寸计算定位，截图与浏览器 computed style 实测由协调员执行。

## 定性与修复

**实现缺陷。** 早期 [REPORT_MOBILE_BAR_FIX.md](REPORT_MOBILE_BAR_FIX.md) 明确保留了浮动面板的 8 px 外边距。随后简报记录的 11 月 29 日决定要求所有采用该布局的页面去大卡。阶段一提交 `7e8eded` 已去除共享容器的卡片装饰，却沿用了旧面板的外边距和减高规则。现将用户端浮动容器拉伸至可用区域边界，桌面侧栏列及其网格间距继续由原布局控制。移动端随滚动区向下延伸增加同等的底栏预留，使正文和工单编辑器维持原来的底栏净距。悬浮导航投影沿用原样。

[阶段一 Playwright 用例](development/tests/browser/user-perm-phase1.spec.ts) 在 390 px 和 1440 px、浅色和深色下断言 `/me`、`/subscriptions`、`/me/plans` 的浮动容器边缘与可用区域对齐，并沿用无边框和无投影断言。[底栏回归脚本](development/test-mobile-bar-inset.mjs) 更新了浮动容器几何预期，继续独立校验内嵌容器的 8 px 底部间隙和悬浮底栏的投影。本工作树未运行测试、开发服务器或 Playwright。
