# SubPanel 弹窗重构 P3 交付报告

分支 `task/sub-modal-p3`，基底 `origin/main` `18fcaa25c`，提交 `4bc4483ae`

## 改动文件

- `src/ui/Dialog.tsx` 使用 VisualViewport 的尺寸和偏移，在 resize、scroll 或焦点变化时更新布局。滚动范围限于弹窗正文，关闭时恢复触发器焦点和打开前的页面滚动位置
- `src/styles/components.css` 统一弹窗安全区、移动端 16px 边距与圆角、视口高度上限、表单单列布局和 44px 触控目标。头尾固定在弹窗内部，复用双主题焦点、表面、文字与遮罩令牌
- `development/tests/browser/modal-p3.spec.ts` 增加 16 个 Chromium 用例
- `development/screenshots/sub-modal-p3/` 收录 8 张浅色、深色 APP 编辑弹窗截图

## 独立复验

| 命令或套件 | 结果 |
|---|---|
| `npm run check` | 成功，0 错误，66 条 lint 警告 |
| `npm run build` | 成功，保留构建工具的包体积提示 |
| `CI=1 npm test` | 68 个文件通过，588 项通过，4 项跳过 |
| `CI=1 npx vitest run --config development/vitest-pages-node.config.ts` | 15 个文件，235 项通过 |
| `CI=1 npx vitest run --config development/vitest.controls.config.ts` | 8 个文件，36 项通过 |
| Chromium 既有回归，浅色 | 57/65 通过，8 项已知 PR4 债务，无新增失败 |
| Chromium 既有回归，深色 | 57/65 通过，8 项已知 PR4 债务，无新增失败 |
| Chromium P3 专项 | 16/16 通过，浅色和深色各 8 项 |

既有回归覆盖 `modal-p0`（9）、`modal-p1`（9）、`modal-p2`（36）、`template-p3`（11）。每轮 8 项 PR4 已知债务对应 `modal-p1.spec.ts:201` × 3、`modal-p2.spec.ts:423` × 3、`template-p3.spec.ts:178` 与 `:285`

浏览器复验从空的本地 D1 状态应用 26 个迁移，写入 5 个模块就绪标志，并在同一执行会话内以 loopback、strictPort 启动 Vite Preview。既有回归每例超时设为 12 秒。Chromium Headless Shell 使用 Playwright 1.65.1 对应的浏览器版本

## P3 专项用例

- 两种主题分别覆盖 320、390、768、1024、1440、1920px。校验居中、高度上限、正文宽度、主按钮、移动端单列和触控尺寸、40% 遮罩、正文/次要文字及焦点环对比度与 reduced-motion。1024px 覆盖顶栏，1440px 覆盖侧栏
- 两种主题分别模拟键盘压缩可视视口和视口平移，检查活动输入框及 Footer 持续可达、正文滚动时头尾保持原位、键盘收起后几何恢复，以及关闭后触发器焦点和工作区滚动复原
- 两种主题分别执行 390×844 → 844×390 → 390×844，检查居中、主操作和草稿完整性。以 Chromium 的安全区模拟设置四边不对称 inset，验证可用区域与 Footer 内边距

## 截图

尺寸均为 CSS 像素，文件位于 `development/screenshots/sub-modal-p3/`

| 视口 | 浅色 | 深色 |
|---|---|---|
| 320×844 | `app-editor-320-light.png` | `app-editor-320-dark.png` |
| 390×844 | `app-editor-390-light.png` | `app-editor-390-dark.png` |
| 1024×844 | `app-editor-1024-light.png` | `app-editor-1024-dark.png` |
| 1440×844 | `app-editor-1440-light.png` | `app-editor-1440-dark.png` |

## 遗留

真机软键盘与 Safari 尚未验收。键盘结果来自 Chromium 的 VisualViewport 事件模拟，安全区来自 Chromium DevTools 协议模拟

## Bundle

- 文件 `/data/tmp/sub-modal-p3.bundle`
- SHA-256 `469b6e63e059d1a0f69672a3dbece6895b1427a32b0e6e03cc4b70441a4dff44`
- Git bundle 验证通过，包含 `task/sub-modal-p3` 提交和截图。本报告作为带校验值的独立交付文件
- 本地交付，未推送，未部署

SUB_MODAL_P3_DONE
