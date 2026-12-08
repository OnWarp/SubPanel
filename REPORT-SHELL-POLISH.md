# REPORT — 壳圆角与背景色统一（task/shell-polish-radii-bg）

基底 main `aa99c72`。范围：PC 端应用壳与通用组件的样式 token 与引用，亮/暗两套主题；未改布局、功能、路由，移动端抽屉/底栏/顶栏未动（渲染值全部与改前一致）。品牌色不变：暖石底色系、主色 `#F54E00`。

## 1. 圆角 token 盘点（改前 → 改后）

改前全站共 14 个 radius token，其中 11 个取值同为 10px、混用在同类元素上。改后收敛为三档 scale（DESIGN.md §6.3 基线：10px 主档、6px 小元素、999px 仅胶囊类）：

| Token | 改前取值 | 改后 | 说明 |
| --- | --- | --- | --- |
| `--radius-md` | 10px | 10px（保留，主档） | 卡片/面板/弹窗/下拉/菜单/按钮/输入/工作区外框统一用此档 |
| `--radius-sm` | 6px | 6px（保留） | 小元素：侧栏项、徽章、行内代码等 |
| `--radius-pill` | 999px | 999px（保留） | 仅头像、开关、进度条、状态点 |
| `--radius-ctl` / `--radius-control` / `--radius-field` / `--radius-card` / `--radius-card-lg` / `--radius-inset` / `--radius-dock` / `--radius-sheet` / `--radius-panel` / `--radius-shell` / `--radius-page-panel` | 全部 10px | 删除定义，122 处引用全部改为 `var(--radius-md)` | 消除并行 token |
| `components.css` 内硬编码 `border-radius: 999px`（提示按钮） | 999px | `var(--radius-pill)` | 纳入 token |

改后全站 radius 引用只剩三种：`var(--radius-md)` 122 处、`var(--radius-sm)` 17 处、`var(--radius-pill)` 5 处；`grep` 无任何已删 token 残留。裸值 `border-radius` 剩余只有 `0`、`50%`（状态点，符合 §6.3）与移动端底栏 `.nav-dock .dock-item` 的 8px（移动端底栏，本次不动）。

## 2. 背景 token 盘点（改前 → 改后，每层一档）

壳分层目标：侧栏一档、内容区一档、卡片一档，顶栏与卡片同色（二选一已达成）。亮/暗两套主题同步收敛：

| 层 | Token | 亮色改前 → 改后 | 暗色改前 → 改后 |
| --- | --- | --- | --- |
| 内容区（页面/body/工作区） | `--color-canvas` | `#F7F7F4` → 不变 | `#1A1915` → 不变 |
| 侧栏底 | `--color-shell-sidebar` | `#EFEEE9` → 不变 | `#141310` → 不变 |
| 侧栏悬停 | `--color-shell-sidebar-hover` | `#E7E5DC` → 不变 | `#201F18` → 不变 |
| 卡片/顶栏（PC ≥768px 顶栏为白色表面 = 卡片档） | `--color-surface` | `#FFFFFF` → 不变 | `#22211C` → 不变 |
| 悬停底 | `--color-surface-subtle` | `#F2F1EC` → 不变 | `#2B2A24` → 不变 |
| 按压/禁用底 | `--color-canvas-sunken` | `#EFEEE9` → `var(--color-shell-sidebar)`（别名收敛，同值） | `#141310` → `var(--color-shell-sidebar)`（同值） |
| 顶栏分层（浮层） | `--color-surface-raised` | `#FFFFFF` → `var(--color-surface)`（别名收敛，同值） | `#22211C` → `var(--color-surface)`（同值） |
| 链接条/代码底 | `--color-code-bg` | `var(--color-canvas)` → 不变 | 同上 |
| `-1` / `-2` 历史别名 | `--color-surface-1` / `-2` | 保留为 `var(--color-surface)` / `var(--color-surface-raised)` 别名 | 同上 |

整页实际底色只剩三档主色 + 悬停/按压派生档，亮暗各一套对应值；所有取值与改前完全一致，零视觉漂移。`user-perm-phase1.spec.ts` 的悬浮模式断言（`.workspace` transparent / border 0 / radius 0）未受影响。

## 3. 「鑫格」小框核实结论

结论：**不是页面元素，是 Roye 浏览器自身的浮层（翻译/输入法类扩展弹窗），无需处理**。依据：全工作树（src/public/worker/development）搜索「鑫格」零命中（仅简报自身提及）；本次 Playwright 实截的系统设置页（`development/screenshots/shell-nowdex/system-settings-light.png`）左上角 logo 处无任何小框。

## 4. 验证数字

- `npm run check`：0 错误（wrangler types --check + 三个 admin 脚本 + tsc -b + oxlint，91 个既有 warning，0 error）。
- `npm run check:patterns`：通过，未发现不符合模板的改动。
- `npm test`（vitest，`development/vitest.config.ts`）：118 个文件全过，915 passed / 1 skipped / 0 failed。
- Playwright（每 spec 独立 D1，`node development/test-e2e.mjs <spec>`，4173 端口）：
  - shell-nowdex-shots.spec.ts 2 passed（含 PC 壳亮/暗契约断言 + 截图）
  - admin-frontend.spec.ts 20 passed（含顶栏 48px 断言）
  - user-perm-phase1.spec.ts 5 passed（含悬浮/inset 工作区断言）
  - modal-p1.spec.ts 9 passed（弹窗尺寸档）
  - topbar-fill.spec.ts 1 passed；system-settings-alignment.spec.ts 2 passed；notification-center.spec.ts 3 passed；settings-controls.spec.ts 4 passed
  - 移动端未回归：mobile-nav.spec.ts 19 passed；mobile-topbar.spec.ts 4 passed；admin-mobile-drawer.spec.ts 2 passed
  - 合计 71 passed / 0 failed。
- 截图清单（1440×900，与 `roye-shell-screenshot.png` 逐项对照）：`development/screenshots/shell-nowdex/` 下 dashboard-light/dark、system-settings-light/dark、notification-center-light/dark 共 6 张。对照结论：侧栏暖灰一档、内容区 canvas 一档、卡片/顶栏 surface 一档，层次清晰；同级元素（卡片、输入框、下拉、按钮、菜单、工作区外框）圆角一致 10px，小元素 6px，指示条 999px，无参差不齐。
- 改动面：24 个 CSS 文件，纯 token 定义与引用替换（124 insertions / 132 deletions），无任何非 CSS 文件改动。

DONE-SHELL-POLISH
