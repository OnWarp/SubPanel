# SubPanel · DESIGN.md（简约现代）

> 现行视觉规范。亮色是近白页面底、纯白卡面、近黑正文与发丝边框；主按钮是近黑实心白字，链接、选中与焦点共用一个克制的蓝色强调。分层靠边框与留白，阴影只留给浮层。暗色是中性灰阶梯，不带蓝紫。布局、文案和功能不因换肤而改。

## 0. 一页纸

| 项 | 规范 |
| --- | --- |
| 页面底 | `#FAFAFA`（`--color-canvas`）。壳层不画网格线、不画渐变光带 |
| 卡片 | `#FFFFFF`，1px `#EBEBEB`，圆角 12px，无阴影 |
| 侧栏 | 桌面白卡，外边距 12px，圆角 12px，无阴影 |
| 正文 | `#111111`。标题 600，Auth 标题 650，指标 600，按钮与标签 600 |
| 主按钮 | 近黑实心 `#111111` 配白字（18.88:1） |
| 强调 | 单一克制蓝 `#3B5BDB`：链接文字 `#2F4CC4`，选中底 `#EFEFEF`，焦点环 `#3B5BDB` |
| 圆角 | 4 / 6 / 8 / 10 / 12 / 14。控件 8，菜单 10，卡片与侧栏 12，Auth 14 |
| 字体 | Plus Jakarta Sans variable，自托管 latin + latin-ext。中文走系统栈。数字 `tabular-nums` |
| 暗色 | `#131313` → `#191919` → `#1C1C1C` → `#242424` → `#292929`。暗色主按钮反白 |

三条边界：① 色值只定义在 `src/styles/tokens.css`；② 只有浮层用 `--shadow-float`，卡片、侧栏、表格、按钮的阴影一律 `none`；③ 不改信息架构、路由、权限和文案。

## 1. 入口

- React 19 + React Router 7 + Vite。样式入口 `src/main.tsx`：`fonts.css` → JetBrains Mono → `tokens.css` → `app.css` 及各页样式。不要调整 import 顺序。
- 主题：`public/theme-init.js` 写 `<html data-theme>`，默认亮色。暗色覆盖在 `:root[data-theme='dark']`。
- 站点设置保存的强调色现在会派生并作用到壳层：`--site-accent` / `--site-accent-hover` / `--site-accent-active`。默认（空值）不发布任何变量，壳层用内置强调色。色值合法性、白字 4.5:1 下限仍由服务端 `worker/site/color.ts` 校验。渲染侧派生规则见第 9 节。

## 2. 亮色 token

```css
--color-canvas: #FAFAFA;
--color-surface: #FFFFFF;
--color-surface-subtle: #F4F4F4;
--color-surface-sunken: #EDEDED;
--color-code-bg: #F7F7F7;
--color-shell-sidebar: #FFFFFF;
--color-shell-sidebar-hover: #F4F4F4;
--color-text: #111111;
--color-text-muted: #5C5C5C;
--color-text-faint: #6B6B6B;
--color-border: #EBEBEB;
--color-border-strong: #DCDCDC;
--color-border-control: #8A8A8A;
--color-primary: #111111;
--color-primary-hover: #2A2A2A;
--color-primary-active: #000000;
--color-primary-soft: #EFEFEF;
--color-primary-contrast: #FFFFFF;
--color-accent: #3B5BDB;
--color-accent-text: #2F4CC4;
--color-focus: #3B5BDB;
--focus-ring: color-mix(in srgb, var(--color-focus) 22%, transparent);
--shadow-focus: 0 0 0 3px rgb(59 91 219 / 0.22);
--shadow-card: none;
--shadow-panel: none;
--shadow-float: 0 8px 24px rgb(17 17 17 / 0.10), 0 2px 6px rgb(17 17 17 / 0.06);
--shadow-primary: none;
--shadow-control: none;
```

语义色（保留语义、降饱和）：

| 角色 | 填充 | 文字 | 软底 |
| --- | --- | --- | --- |
| 信息 | `#4A78C2` | `#2A4E8C` | `#F0F4FB` |
| 成功 | `#2E8757` | `#1F6642` | `#EFF6F1` |
| 警告 | `#B07818` | `#7A5310` | `#FAF5EA` |
| 危险 | `#C0453B` | `#9C322A` | `#FCF1F0` |

过程时间线五点同样收素：思考 `#6B6B6B`、读取 `#3B5BDB`、检索 `#8A8A8A`、编辑 `#2E8757`、完成 `#B07818`。

## 3. 暗色 token

本征灰阶梯，逐级提亮，不带蓝紫：

| 层 | 色值 |
| --- | --- |
| 页面底 `--color-canvas` | `#131313` |
| 侧栏 `--color-shell-sidebar` | `#191919` |
| 卡片 `--color-surface` | `#1C1C1C` |
| 浮层 `--color-surface-raised` | `#242424` |
| 悬浮态 `--color-surface-subtle` | `#292929` |
| 选中底 `--color-primary-soft` | `#2E2E2E` |

```css
--color-text: #F0F0F0;
--color-text-muted: #A6A6A6;
--color-text-faint: #949494;
--color-border: rgb(255 255 255 / 0.09);
--color-border-strong: rgb(255 255 255 / 0.18);
--color-border-control: #7E7E7E;
--color-primary: #F0F0F0;
--color-primary-hover: #FFFFFF;
--color-primary-active: #DCDCDC;
--color-primary-soft: #2E2E2E;
--color-primary-contrast: #131313;
--color-accent: #8AA6F2;
--color-accent-text: #A9BEF5;
--color-focus: #8AA6F2;
--shadow-focus: 0 0 0 3px rgb(138 166 242 / 0.30);
--shadow-float: 0 10px 28px rgb(0 0 0 / 0.50), 0 2px 8px rgb(0 0 0 / 0.36);
```

暗色主按钮是浅灰实心配近黑字（16.30:1）。状态色 `#8AA6D6` / `#6FBF95` / `#D1A85C` / `#DE8C84`，软底是这些颜色以 12% 混入 `#1C1C1C`。暗色不纯黑：最低一层是 `#131313`。

## 4. 壳层

页面底是纯色 `#FAFAFA`，`--shell-atmosphere: none`。不画垂直参考线，不画斜切渐变光带，没有 `background-image`。桌面侧栏是白卡（外边距 12px、圆角 12px、发丝边框、无阴影），工作区与侧栏之间只有留白和画布色差。顶栏 48px，桌面为画布色 80% 加 10px 模糊，`prefers-reduced-transparency` 时去掉模糊。

## 5. 字体

Plus Jakarta Sans，OFL，自托管（保留）：

- `src/assets/fonts/plus-jakarta-sans-latin-wght-normal.woff2`
- `src/assets/fonts/plus-jakarta-sans-latin-ext-wght-normal.woff2`

取舍：本轮的视觉语言靠字重与字号层级、留白和边框立住，不需要换字体族；Plus Jakarta Sans 的字宽紧凑、中宫开放，在 14px 正文和 24px 标题之间切换时字面差异小，且已经配好中文回退栈（`Noto Sans CJK SC`、`Noto Sans SC`、`PingFang SC`、`Hiragino Sans GB`、`Microsoft YaHei UI`、`Microsoft YaHei`、`Source Han Sans SC`）。换成 Inter 或系统栈会缩小与中文回退的字重差，收益不明显。数字继续 `tabular-nums`，代码继续 JetBrains Mono。

字重层级：正文 400，标签/次级标题 500，标题与按钮 600，页面标题 600，Auth 标题 650，指标 600。不再出现 700/750。

## 6. 层级与组件

- 卡片、数据区、表格、侧栏、Auth 面板：发丝边框 + 留白，`box-shadow: none`。
- `--shadow-float`：对话框、菜单、下拉、toast、移动底栏，一层柔和中性阴影。
- 悬停不位移、不加阴影，只换底色（`--color-surface-subtle`）或描边（`--color-border-strong`）。
- 选中态：表格勾选行与导航激活项用 `--color-primary-soft`（`#EFEFEF`），文字用 `--color-text` 或 `--color-accent-text`；激活导航左侧不再有 3px 色条。
- 圆角全站统一：控件与输入 8px，行内 chip 4px，菜单 10px，卡片/表格/侧栏/空状态 12px，弹窗 12px，Auth 14px，头像与状态胶囊 999px。焦点环 3px `--focus-ring`，不额外加圆角。
- 间距节奏只用 4/8 倍数：`--space-1` 4、`--space-2` 8、`--space-3` 12、`--space-4` 16、`--space-5` 24、`--space-6` 32、`--space-7` 48。卡片内边距 24，模块间 16，页内边距 `clamp(16px, 2.5vw, 24px)`。

## 7. 对比度

算法是 WCAG 2.2 相对亮度。复核：`node development/scripts/skin-contrast.mjs`（60 组，全部通过）。

| 组合 | 比值 | 门槛 |
| --- | --- | --- |
| `#111111` / `#FFFFFF` | 18.88 | 4.5 |
| `#111111` / `#FAFAFA` | 18.09 | 4.5 |
| `#5C5C5C` / `#FFFFFF` | 6.69 | 4.5 |
| `#5C5C5C` / `#FAFAFA` | 6.41 | 4.5 |
| `#5C5C5C` / `#F4F4F4` | 6.08 | 4.5 |
| `#5C5C5C` / `#EDEDED` | 5.71 | 4.5 |
| `#6B6B6B` / `#FFFFFF` | 5.33 | 4.5 |
| `#6B6B6B` / `#FAFAFA` | 5.11 | 4.5 |
| `#6B6B6B` / `#F4F4F4` | 4.85 | 4.5 |
| `#2F4CC4` / `#FFFFFF` | 7.11 | 4.5 |
| `#2F4CC4` / `#FAFAFA` | 6.82 | 4.5 |
| `#2F4CC4` / `#EFEFEF` | 6.19 | 4.5 |
| `#FFFFFF` / `#111111` | 18.88 | 4.5 |
| `#FFFFFF` / `#2A2A2A` | 14.35 | 4.5 |
| `#FFFFFF` / `#000000` | 21.00 | 4.5 |
| `#FFFFFF` / `#9C322A` | 7.23 | 4.5 |
| `#3B5BDB` / `#FFFFFF` | 5.67 | 3 |
| `#8A8A8A` / `#FFFFFF` | 3.45 | 3 |
| `#2A4E8C` / `#F0F4FB` | 7.42 | 4.5 |
| `#1F6642` / `#EFF6F1` | 6.30 | 4.5 |
| `#7A5310` / `#FAF5EA` | 6.29 | 4.5 |
| `#9C322A` / `#FCF1F0` | 6.54 | 4.5 |
| `#F0F0F0` / `#131313` | 16.30 | 4.5 |
| `#F0F0F0` / `#1C1C1C` | 14.95 | 4.5 |
| `#F0F0F0` / `#242424` | 13.62 | 4.5 |
| `#F0F0F0` / `#292929` | 12.77 | 4.5 |
| `#A6A6A6` / `#1C1C1C` | 7.00 | 4.5 |
| `#A6A6A6` / `#292929` | 5.98 | 4.5 |
| `#949494` / `#1C1C1C` | 5.62 | 4.5 |
| `#949494` / `#242424` | 5.12 | 4.5 |
| `#A9BEF5` / `#1C1C1C` | 9.23 | 4.5 |
| `#A9BEF5` / `#2E2E2E` | 7.35 | 4.5 |
| `#131313` / `#F0F0F0` | 16.30 | 4.5 |
| `#131313` / `#DCDCDC` | 13.55 | 4.5 |
| `#8AA6F2` / `#1C1C1C` | 7.16 | 3 |
| `#7E7E7E` / `#1C1C1C` | 4.20 | 3 |
| `#8AA6D6` `#6FBF95` `#D1A85C` `#DE8C84` / `#1C1C1C` | 6.90 / 7.76 / 7.68 / 6.65 | 4.5 |

弱文字 `#6B6B6B` 在最深一层 `#EDEDED` 上是 4.55:1，暗色 `#949494` 在悬浮底 `#292929` 上是 4.80:1，均为兜底值，主路径不把弱文字放在该层。

## 8. 已退役

- 冰蓝底 `#F6F9FC`、`#F2F6FA`、`#E8EFF6`，垂直网格线背景（120px / 480px，移动 72px / 288px），斜切紫青极光渐变（`--shell-atmosphere` 的旧值）。
- 靛紫主色 `#635BFF` 及悬停 `#5851DF`、按下 `#4F46D9`、软底 `#ECEBFF`，暗色 `#8B85FF` / `#9A95FF` / `#2D2B52`。
- 深海军蓝文字 `#0A2540`、`#425466`、`#697386`，蓝灰边框 `#E3E8EE` / `#D0D9E3` / `#7A8699`。
- 冷蓝弥散阴影（`rgb(10 37 64 / ...)`、`rgb(50 50 93 / ...)`、`rgb(99 91 255 / ...)`）以及卡片/面板/主按钮阴影。
- 暗色蓝紫阶梯 `#16161D` / `#21212E` / `#2B2B3D` / `#33334C`。
- 更早的暖石底 `#F7F7F4`、暖黑 `#26251E`、品牌橙 `#F54E00` / `#DE4700` / `#C43D00` / `#FF6A2B` / `#FF5F14` 保持退役。

历史报告（`REPORT*.md`、`PLAN.md`、`docs/`、`development/screenshots/`）保留当时的记录，不作为现行规范。

## 9. 站点自定义强调色

- 空值：不发布任何 `--site-accent*` 变量，壳层用内置的 `--color-accent`（`#3B5BDB` / 暗色 `#8AA6F2`）。
- 合法自定义色：保持色相，若与白字对比度低于 4.5:1 则以 6% 步长向黑色压暗（最多 24 步）。派生三个值：`--site-accent`（派生底色）、`--site-accent-hover`（向黑 12%）、`--site-accent-active`（向黑 24%）。服务端 `normalizeAccent` 已保证白字 4.5:1，因此派生通常不改色。
- 旧靛紫值（`#635BFF`、`#5851DF`、`#4F46D9`、`#8B85FF`、`#9A95FF`、`#ECEBFF`）视为 retired，渲染时不发布变量，回落到内置强调色；保存的数据不改写。

## 管理员控制台页面组织

- 桌面主导航按工作域分组，保留账户菜单里的顶部导航偏好。工作区标题与页面标题各占一层，搜索入口聚焦该页已有的筛选输入框。
- 资源概览以可点击卡片进入对应列表与预设筛选。运行状态和最近拉取并列，窄屏依次堆叠。
- 列表把已有搜索、筛选和新增操作组织在工具栏，行操作沿用三点菜单；分页和结果计数紧跟结果。详情展示返回路径、名称、状态和已有操作，按标签或属性行组织内容。
- 设置与通知分区采用左导航和右工作区，窄屏分区入口置于正文前。表单反馈靠近字段，保存入口置于卡片底部，危险操作区使用独立边框。
- 移动端悬浮底栏提供高频入口，完整目录从底部弹出。分组、图标与宽触控行沿用个人中心的信息层级。
