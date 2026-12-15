# SubPanel · DESIGN.md（Stripe 金融精密派）

> 现行视觉规范，对齐方案的推荐项。亮色是冰蓝底、垂直参考线、斜切紫青光带、白色悬浮卡和条纹靛紫。暗色保留本征灰四级阶梯，并使用同一套光带的暗色透明度。布局、文案和功能不因换肤而改。

## 0. 一页纸

| 项 | 规范 |
| --- | --- |
| 页面底 | `#F6F9FC`（`--color-canvas`）。桌面垂直参考线 120px / 主线 480px，移动 72px / 288px |
| 卡片 | `#FFFFFF`，1px `#E3E8EE`，圆角 14px，`--shadow-card` |
| 侧栏 | 桌面白卡，外边距 14px，圆角 16px，`--shadow-panel` |
| 正文 | `#0A2540`。标题 650，Auth 标题 750，指标 700，按钮与标签 600 |
| 强调 | 填充严格 `#635BFF`。小字链接 `#5851DF`（亮）/ `#9A95FF`（暗）。v1 不接受自定义强调色覆盖 |
| 圆角 | 6 / 9 / 10 / 12 / 14 / 16 / 18。控件 10，卡片 14，弹窗与侧栏 16，Auth 18 |
| 字体 | Plus Jakarta Sans variable，自托管 latin + latin-ext。中文走系统栈。数字 `tabular-nums` |
| 暗色 | `#16161D` → `#21212E` → `#2B2B3D` → `#33334C`。侧栏与卡片同为 `#21212E`。光带保留 |

三条边界：① 色值只定义在 `src/styles/tokens.css`；② 阴影只用 `--shadow-card` / `--shadow-panel` / `--shadow-float` / `--shadow-primary`；③ 不改信息架构、路由、权限和文案。

## 1. 入口

- React 19 + React Router 7 + Vite。样式入口 `src/main.tsx`：`fonts.css` → JetBrains Mono → `tokens.css` → `app.css` 及各页样式。不要调整 import 顺序。
- 主题：`public/theme-init.js` 写 `<html data-theme>`，默认亮色。暗色覆盖在 `:root[data-theme='dark']`。
- 站点设置仍可保存强调色，但不写入生产数据的迁移。渲染时旧橙系（`#F54E00`、`#DE4700`、`#C43D00`、`#FF6A2B`、`#FF5F14`，以及色相 12°–48° 的高饱和橙）发布为锁定的 `#635BFF`。其它自定义色暂不作用到壳层，等强调色派生再开放。

## 2. 亮色 token

```css
--color-canvas: #F6F9FC;
--color-surface: #FFFFFF;
--color-surface-subtle: #F2F6FA;
--color-surface-sunken: #E8EFF6;
--color-shell-sidebar: #FFFFFF;
--color-shell-sidebar-hover: #F2F6FA;
--color-text: #0A2540;
--color-text-muted: #425466;
--color-text-faint: #697386;
--color-border: #E3E8EE;
--color-border-strong: #D0D9E3;
--color-border-control: #7A8699;
--color-primary: #635BFF;
--color-primary-hover: #5851DF;
--color-primary-active: #4F46D9;
--color-primary-soft: #ECEBFF;
--color-accent-text: #5851DF;
--color-primary-contrast: #FFFFFF;
--color-focus: #635BFF;
--shadow-focus: 0 0 0 3px rgb(99 91 255 / 0.24);
--shadow-card: 0 1px 2px rgb(10 37 64 / 0.04), 0 4px 16px rgb(50 50 93 / 0.05);
--shadow-panel: 0 1px 2px rgb(10 37 64 / 0.04), 0 8px 24px rgb(50 50 93 / 0.07);
--shadow-float: 0 8px 16px rgb(10 37 64 / 0.06), 0 24px 56px rgb(50 50 93 / 0.16);
--shadow-primary: 0 1px 2px rgb(10 37 64 / 0.10), 0 6px 16px rgb(99 91 255 / 0.22);
```

语义色：

| 角色 | 填充 | 文字 | 软底 |
| --- | --- | --- | --- |
| 信息 | `#2E90FA` | `#1849A9` | `#EFF8FF` |
| 成功 | `#12B76A` | `#067647` | `#ECFDF3` |
| 警告 | `#F79009` | `#B54708` | `#FFFAEB` |
| 危险 | `#F04438` | `#B42318` | `#FEF3F2` |

`#635BFF` 作 14px 文字贴在 `#F6F9FC` 上是 4.45:1，不够正文。小号链接用 `#5851DF`（画布 5.43:1，白底 5.74:1）。实心按钮白字对 `#635BFF` 是 4.70:1。

## 3. 暗色 token

阶梯不变：页面 `#16161D`，卡片与侧栏 `#21212E`，浮层 `#2B2B3D`，悬浮 `#33334C`。禁用与骨架用 `#1B1B26`，不作为页面层级。

```css
--color-text: #ECECF4;
--color-text-muted: #A9A9C2;
--color-text-faint: #9494B8;
--color-border: rgb(234 234 246 / 0.10);
--color-border-strong: rgb(234 234 246 / 0.20);
--color-border-control: #8484A6;
--color-primary: #635BFF;
--color-primary-hover: #5851DF;
--color-primary-active: #4F46D9;
--color-primary-soft: #2D2B52;
--color-accent-text: #9A95FF;
--color-focus: #8B85FF;
--shadow-focus: 0 0 0 3px rgb(139 133 255 / 0.32);
```

按钮填充仍是 `#635BFF`。暗色文字和图标用 `#9A95FF`。状态色 `#7CA9E0` / `#4FBF93` / `#E0A84A` / `#F26B8A`，软底是这些颜色以 14% 混入 `#21212E`。

## 4. 壳层光带

网格和极光画在 `body::before`（`position: fixed`，不跟滚动）。卡片、侧栏、表格、弹窗是不透明表面，网格只出现在间隙里。

- 亮色细线 `rgb(10 37 64 / 0.035)`，主线 `0.045`。暗色细线 `rgb(180 184 255 / 0.045)`，主线 `0.06`。
- 亮色光斑峰值：靛紫 0.11、青 0.085、底部靛紫 0.06，斜切 118°。暗色对应 0.18、0.08、0.10。
- 移动端间距 72px，青色光斑移到右上，角度 108°，透明度约为桌面的 80%。
- 不使用 `background-attachment: fixed`，不用大面积 `filter: blur()`。顶栏 10px 模糊，弹窗遮罩 2px 模糊。`prefers-reduced-transparency` 时去掉这两处模糊。

## 5. 字体

Plus Jakarta Sans，OFL。文件：

- `src/assets/fonts/plus-jakarta-sans-latin-wght-normal.woff2`（27348 字节）
- `src/assets/fonts/plus-jakarta-sans-latin-ext-wght-normal.woff2`（21728 字节）

`@font-face` 在 `src/styles/fonts.css`，`font-display: swap`，字重 200–800。中文栈：`Noto Sans CJK SC`、`Noto Sans SC`、`PingFang SC`、`Hiragino Sans GB`、`Microsoft YaHei UI`、`Microsoft YaHei`、`Source Han Sans SC`。

`html` 在 `font` 简写之后设置 `font-variant-numeric: tabular-nums`。代码继续用 JetBrains Mono。

## 6. 层级与组件

- `--shadow-card`：数据区、对象卡、内容区、统计卡、总览卡、用户首页卡
- `--shadow-panel`：侧栏、登录/分享 Auth 面板。可点击卡片悬停升到这一级，不位移
- `--shadow-float`：对话框、菜单、下拉、toast、移动底栏
- `--shadow-primary`：未禁用的主按钮

顶栏仍是 48px。桌面顶栏为画布色 80% 加 10px 模糊。激活导航是 `#ECEBFF` 底、`#5851DF` 字、左侧 3px `#635BFF`。过程时间线五点改为冷色：靛紫、青、蓝灰、绿、琥珀。

## 7. 对比度

算法是 WCAG 2.2 相对亮度。复核：`node development/scripts/skin-phase6-contrast.mjs`。

| 组合 | 比值 | 门槛 |
| --- | --- | --- |
| `#0A2540` / `#FFFFFF` | 15.54 | 4.5 |
| `#0A2540` / `#F6F9FC` | 14.70 | 4.5 |
| `#425466` / `#FFFFFF` | 7.80 | 4.5 |
| `#425466` / `#F6F9FC` | 7.38 | 4.5 |
| `#697386` / `#FFFFFF` | 4.78 | 4.5 |
| `#697386` / `#F6F9FC` | 4.52 | 4.5 |
| `#5851DF` / `#FFFFFF` | 5.74 | 4.5 |
| `#5851DF` / `#F6F9FC` | 5.43 | 4.5 |
| `#5851DF` / `#ECEBFF` | 4.89 | 4.5 |
| `#FFFFFF` / `#635BFF` | 4.70 | 4.5 |
| `#FFFFFF` / `#5851DF` | 5.74 | 4.5 |
| `#FFFFFF` / `#4F46D9` | 6.54 | 4.5 |
| `#FFFFFF` / `#B42318` | 6.57 | 4.5 |
| `#7A8699` / `#FFFFFF` | 3.69 | 3 |
| `#1849A9` / `#EFF8FF` | 7.62 | 4.5 |
| `#067647` / `#ECFDF3` | 5.40 | 4.5 |
| `#B54708` / `#FFFAEB` | 5.20 | 4.5 |
| `#B42318` / `#FEF3F2` | 6.05 | 4.5 |
| `#ECECF4` / `#16161D` | 15.32 | 4.5 |
| `#ECECF4` / `#21212E` | 13.52 | 4.5 |
| `#ECECF4` / `#2B2B3D` | 11.79 | 4.5 |
| `#A9A9C2` / `#21212E` | 6.92 | 4.5 |
| `#9494B8` / `#21212E` | 5.44 | 4.5 |
| `#9494B8` / `#2B2B3D` | 4.74 | 4.5 |
| `#9A95FF` / `#21212E` | 6.14 | 4.5 |
| `#9A95FF` / `#2D2B52` | 5.14 | 4.5 |
| `#8484A6` / `#21212E` | 4.41 | 3 |
| `#7CA9E0` `#4FBF93` `#E0A84A` `#F26B8A` / `#21212E` | 6.51 / 6.97 / 7.47 / 5.48 | 4.5 |

`#635BFF` 作文字贴在 `#F6F9FC` 上是 4.45:1，因此不拿它当小号正文。`#9494B8` 在悬浮底 `#33334C` 上是 4.18:1，弱文字不放在这一层上。`#F26B8A` 在 14% 软底上实测约 4.49:1，卡片上是 5.48:1。

## 8. 已退役

不再使用暖石底 `#F7F7F4`、暖边、暖黑 `#26251E`，也不再使用品牌橙 `#F54E00` 及其悬停 `#DE4700`、文字橙 `#C43D00`、暗色橙 `#FF6A2B`、`#FF5F14`。零阴影规则一并退役。

历史报告（`REPORT*.md`、`PLAN.md`、`docs/`）可以保留旧描述，不作为现行规范。

## 管理员控制台页面组织

- 桌面主导航按工作域分组，保留账户菜单里的顶部导航偏好。工作区标题与页面标题各占一层，搜索入口聚焦该页已有的筛选输入框。
- 资源概览以可点击卡片进入对应列表与预设筛选。运行状态和最近拉取并列，窄屏依次堆叠。
- 列表把已有搜索、筛选和新增操作组织在工具栏，行操作沿用三点菜单；分页和结果计数紧跟结果。详情展示返回路径、名称、状态和已有操作，按标签或属性行组织内容。
- 设置与通知分区采用左导航和右工作区，窄屏分区入口置于正文前。表单反馈靠近字段，保存入口置于卡片底部，危险操作区使用独立边框。
- 移动端悬浮底栏提供高频入口，完整目录从底部弹出。分组、图标与宽触控行沿用个人中心的信息层级。
