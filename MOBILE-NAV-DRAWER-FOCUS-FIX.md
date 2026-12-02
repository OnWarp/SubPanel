# 管理员移动端抽屉关闭后的焦点回落

## 基线实测

协调员在 `2e60702` 上运行的 `mobile-nav.spec.ts` 共 11 项通过、7 项失败，记录在 `/tmp/mobile-nav-baseline.log`。关闭按钮、遮罩、Esc 和同页链接均将焦点还给菜单按钮。七个跨页用例均已到达目标 URL，抽屉已隐藏，按钮的 `aria-expanded` 已变为 `false`。第 107 行定位到了带 `tabindex="-1"` 的 `main`，但直到超时仍显示 `inactive`。

基线日志记录了断言结果，未记录失败时的 `document.activeElement`、前后节点的身份或各提交阶段的时间点。以下时序由应用源码与本地 React DOM 实现确认。焦点最终是否停在 `body` 无法由该日志确定。

## 根因与时序

1. 打开抽屉时，`AppShell` 将菜单按钮写入 `drawerReturnFocus.current`，并把当前 location 保存为 `drawerLocation`。`Dialog` 的布局 effect 读取并保存当时的显式目标。
2. 跨页链接让路由照常更新，新的 location 使 `drawerOpen` 变为 `false`。`PageFrame` 的 `main` 以路径为 key，路径变化时旧节点被替换。React 在提交中运行旧布局 effect 的清理，`Dialog` 调用 `element.close()`，再排入恢复焦点的微任务。
3. 同一次提交中，新 `main` 的 ref 在子树布局阶段挂接，随后 `AppShell` 的布局 effect 把这个新节点写入 `drawerReturnFocus.current`。微任务在同步提交之后执行，此时新目标已可用，但旧代码仍把打开时快照传给 `restoreFocus`。
4. `restoreFocus` 优先尝试显式目标，再尝试打开前的焦点和所属菜单的触发元素。若旧目标仍可聚焦，函数会提前返回。兜底查询也依赖 DOM 中首个匹配元素，无法保证选中新页面的 `main`。这条路径没有把新 `main` 作为显式目标传入。

## 修复与文件

- `src/ui/Dialog.tsx` 增加 `readReturnFocusOnClose`。启用时，在原有清理微任务中读取 `returnFocusRef.current`，再调用 `restoreFocus`。默认仍在打开时保存目标，供 `ConfirmDialog` 和各页面的现有调用使用。
- `src/app/AppShell.tsx` 仅在管理员移动端抽屉启用该选项。跨页时沿用现有布局 effect 写入新 `main`，关闭按钮、遮罩、Esc 或同页链接仍通过 `closeDrawer` 指定菜单按钮。
- `MOBILE-NAV-DRAWER-FOCUS-FIX.md` 记录基线证据、时序和修复。

现有用例已定位到正确的 `main`，保留原断言。按工作约束，本次只做静态检查，修复后的浏览器验证由协调员在沙箱外执行。
