# SubPanel · DESIGN.md（Stripe 金融精密派）

> 本文件是现行视觉规范。亮色是冰蓝底、垂直参考线、斜切紫青光带、悬浮瓷白卡和条纹靛紫。暗色保留本征灰阶梯，强调色换成靛紫系。布局、文案和功能不因换肤而改。

## 0. 一页纸

| 项 | 规范 |
| --- | --- |
| 页面底 | `#F6F9FC`（`--color-canvas`），上铺极淡垂直网格和斜切紫青光带 |
| 卡片 | `#FFFFFF`，1px 边 `#E3E8EE`，冷蓝弥散阴影 `--shadow-float` |
| 正文 | `#0A2540` 深海军蓝，字重 400；500 只给按钮、表头、徽章、激活导航 |
| 强调 | 填充 `#635BFF`；小号文字 `#524BE0`（亮）/ `#9D99FF`（暗） |
| 圆角 | 卡片与控件 10px；小元素 6px；胶囊只给头像、开关、进度和状态点 |
| 字体 | Plus Jakarta Sans 自托管拉丁可变子集；中文走系统字体栈；代码 JetBrains Mono；数字 `tabular-nums` |
| 暗色 | `#16161D` → `#21212E` → `#2B2B3D` → `#33334C`。不加网格，不加光带 |
| 加载 | 字体打进构建产物。CSP 是 `default-src 'self'`，不引外部 CDN |

三条边界：① 色值只定义在 `src/styles/tokens.css`；② 阴影只用 `--shadow-float` / `--shadow-panel`；③ 不改信息架构、路由、权限和文案。

## 1. 入口

- React 19 + React Router 7 + Vite。样式入口 `src/main.tsx`：`fonts.css` → JetBrains Mono → `tokens.css` → `app.css` 及各页样式。不要调整 import 顺序。
- 没有 Tailwind。组件在 `src/ui/*`，页面模板在 `src/ui/patterns/`。新页面先选模板，视觉只改 token 和共享样式。
- 主题：`public/theme-init.js` 写 `<html data-theme>`，默认亮色。暗色覆盖在 `:root[data-theme='dark']`。
- 站点可保存自定义强调色，写入 `--site-accent`。未设置时回落到 `#635BFF`。

## 2. 亮色 token

```css
--color-canvas: #F6F9FC;
--color-surface: #FFFFFF;
--color-surface-subtle: #EEF3F8;
--color-shell-sidebar: #E8EEF6;
--color-shell-sidebar-hover: #D9E4F0;
--color-text: #0A2540;
--color-text-muted: #425466;
--color-text-faint: #546275;
--color-border: #E3E8EE;
--color-border-strong: #C5CED8;
--color-border-control: #7A8BA0;
--color-primary: #635BFF;
--color-primary-hover: #5851EB;
--color-primary-active: #4F46E5;
--color-accent-text: #524BE0;
--color-primary-contrast: #FFFFFF;
--color-focus: #635BFF;
--color-dialog-overlay: rgb(10 37 64 / 0.45);
--shadow-float: 0 18px 40px -16px rgb(10 37 64 / 0.16), 0 8px 18px -10px rgb(50 50 93 / 0.12);
--shadow-panel: 0 28px 56px -18px rgb(10 37 64 / 0.22), 0 12px 28px -12px rgb(50 50 93 / 0.16);
```

语义色保持成功、警告、危险、信息四组，文字色在白卡和冰蓝底上均 ≥4.5:1：

| 角色 | 填充 | 文字 |
| --- | --- | --- |
| 信息 | `#2F6DB5` | `#285C9C` |
| 成功 | `#1A7F5A` | `#17694B` |
| 警告 | `#946200` | `#7A5200` |
| 危险 | `#C42A4F` | `#A81F40` |

软底继续用 `color-mix`，基底是 `--color-surface`。

`#635BFF` 作 14px 文字贴在 `#F6F9FC` 上是 4.45:1，不够正文。小号链接、图标旁文字用 `--color-accent-text`。实心按钮用 `#635BFF` 底加白字，对比 4.70:1。

## 3. 暗色 token

阶梯不变：页面 `#16161D`，侧栏 `#1C1C28`，卡片 `#21212E`，浮层 `#2B2B3D`，悬浮 `#33334C`。

```css
--color-text: #ECECF4;
--color-text-muted: #A9A9C2;
--color-text-faint: #A0A0BE;
--color-border: rgb(234 234 246 / 0.10);
--color-border-strong: rgb(234 234 246 / 0.20);
--color-border-control: #8484A6;
--color-primary: #635BFF;
--color-primary-hover: #5851EB;
--color-primary-active: #4F46E5;
--color-accent-text: #9D99FF;
--color-focus: #9D99FF;
--color-dialog-overlay: rgb(10 10 17 / 0.62);
--shell-atmosphere: none;
```

按钮填充仍是 `#635BFF`（白字 4.70:1）。`#635BFF` 贴在 `#21212E` 上只有 3.38:1，所以暗色文字和图标用 `#9D99FF`。暗色阴影改为黑弥散，不再用冷蓝。

取舍：暗色不画网格线，也不画渐变光带。本征灰上的浅线会发灰，长列表更吵。阶梯本身已经把背景、卡片和浮层分开。

## 4. 壳层光带

光带和网格只在亮色，纯 CSS，画在 `body::before`（`position: fixed`，不跟滚动内容走）。侧栏用同一张 `--shell-atmosphere`，`background-attachment: fixed`，参考线与页面对齐。

- 网格：每 80px 一条 1px 线，`rgb(10 37 64 / 0.07)`
- 光带：左上靛紫径向、右上青径向，加 118° 紫到青的斜向渐变，峰值透明度约 0.18

悬浮工作区背景保持透明，让光带从壳层透出。内嵌底栏模式的工作区保留不透明的冰蓝底，并铺同一张光带。登录、注册、分享页走 `.auth-page`，背景透明，白卡是 `.auth-panel`。

## 5. 字体

Plus Jakarta Sans 是 OFL 字体，文件在 `src/assets/fonts/plus-jakarta-sans-latin-wght-normal.woff2`（约 27KB，拉丁与数字，字重 200–800）。`@font-face` 在 `src/styles/fonts.css`，`unicode-range` 只覆盖拉丁，中文落到：

`PingFang SC`、`Hiragino Sans GB`、`Microsoft YaHei`、`Noto Sans CJK SC`、`Source Han Sans SC`

`html` 设置 `font-variant-numeric: tabular-nums`。`font` 简写会清掉这个特性，所以它写在简写后面。代码、链接、令牌继续 `--font-mono`。

## 6. 层级

瓷白卡和浮层在 `tokens.css` 末尾接收阴影，业务样式表不写阴影长度：

- `--shadow-float`：登录卡、数据区、对象卡、内容区、统计卡容器、用户首页卡、底栏
- `--shadow-panel`：对话框、菜单、下拉、toast

用户页把若干区块改成透明通栏时，同时写 `box-shadow: none`。首页并排统计格也不单独浮起。

桌面顶栏仍是白底 48px。侧栏比页面底深一档（`#E8EEF6`），右边 1px `#E3E8EE`。激活项左侧 3px 靛紫条。

## 7. 组件口径

按钮、输入、表格、弹窗的结构和尺寸不动。只换它们读到的 token：

| 控件 | 口径 |
| --- | --- |
| 主按钮 | 底 `#635BFF`，字白，悬停 `#5851EB`，按下 `#4F46E5` |
| 次按钮 | 白底，边 `#C5CED8` |
| 输入 | 白底，边 `#7A8BA0`（白底 3.48:1，冰蓝底 3.30:1），焦点环 `#635BFF` |
| 表格 | 外框白卡；表头用 canvas 冰蓝，数字右对齐且等宽 |
| 对话框 | 亮色白底，暗色 `#2B2B3D`，阴影用 `--shadow-panel` |

过程时间线五点（`--tl-*`）仍只作步骤圆点，不是品牌色，也不作按钮。

## 8. 对比度

算法是 WCAG 2.2 相对亮度。复核命令：`node development/scripts/skin-phase6-contrast.mjs`。

| 组合 | 比值 | 门槛 |
| --- | --- | --- |
| `#0A2540` / `#FFFFFF` | 15.54 | 4.5 |
| `#0A2540` / `#F6F9FC` | 14.70 | 4.5 |
| `#425466` / `#FFFFFF` | 7.80 | 4.5 |
| `#425466` / `#F6F9FC` | 7.38 | 4.5 |
| `#546275` / `#FFFFFF` | 6.21 | 4.5 |
| `#546275` / `#F6F9FC` | 5.88 | 4.5 |
| `#546275` / `#D9E4F0` | 4.82 | 4.5 |
| `#524BE0` / `#FFFFFF` | 6.10 | 4.5 |
| `#524BE0` / `#F6F9FC` | 5.77 | 4.5 |
| `#FFFFFF` / `#635BFF` | 4.70 | 4.5 |
| `#FFFFFF` / `#5851EB` | 5.54 | 4.5 |
| `#FFFFFF` / `#4F46E5` | 6.29 | 4.5 |
| `#635BFF` / `#FFFFFF`（焦点环，非文字） | 4.70 | 3 |
| `#7A8BA0` / `#FFFFFF` | 3.48 | 3 |
| `#7A8BA0` / `#F6F9FC` | 3.30 | 3 |
| `#ECECF4` / `#16161D` | 15.32 | 4.5 |
| `#ECECF4` / `#21212E` | 13.52 | 4.5 |
| `#ECECF4` / `#2B2B3D` | 11.79 | 4.5 |
| `#ECECF4` / `#33334C` | 10.40 | 4.5 |
| `#A9A9C2` / `#21212E` | 6.92 | 4.5 |
| `#A9A9C2` / `#33334C` | 5.32 | 4.5 |
| `#A0A0BE` / `#33334C` | 4.81 | 4.5 |
| `#9D99FF` / `#21212E` | 6.38 | 4.5 |
| `#9D99FF` / `#33334C` | 4.91 | 4.5 |
| `#285C9C` `#17694B` `#7A5200` `#A81F40` / 白 | 6.77 / 6.65 / 6.92 / 7.16 | 4.5 |
| `#7CA9E0` `#4FBF93` `#E0A84A` `#F47896` / `#21212E` | 6.51 / 6.97 / 7.47 / 6.03 | 4.5 |
| `#F47896` / `#33334C` | 4.64 | 4.5 |

`#635BFF` 作文字贴在 `#F6F9FC` 上是 4.45:1，因此不拿它当小号正文。

## 9. 已退役

不再使用暖石底 `#F7F7F4`、暖边、暖黑 `#26251E`，也不再使用品牌橙 `#F54E00` 及其悬停 `#DE4700`、文字橙 `#C43D00`、暗色橙 `#FF6A2B`。零阴影规则一并退役：卡片和浮层恢复冷蓝或暗色弥散阴影。

历史报告（`REPORT*.md`、`PLAN.md`、`docs/`）可以保留旧描述，不作为现行规范。
