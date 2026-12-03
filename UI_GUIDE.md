# UI_GUIDE.md — SubPanel 页面模板与组件使用指南

新页面先在这里选模板，不要从空白页开始拼。模板只定结构与状态，业务逻辑（取数、权限、草稿、保存、版本冲突）始终在业务侧。

## 视觉规范以 DESIGN.md 为准

颜色、字号、间距、圆角、交互状态与触控尺寸以 [DESIGN.md](DESIGN.md) 为准。公共组件查 §7，过程时间线查 §8。CTA 使用 `Button`，同一视图区域最多保留一个实心橙色主操作。状态文字与边框使用语义 token。

## 按任务找模板

| 你要做的页面 | 用这个模板 | 最小示例 | 真实调用 |
| --- | --- | --- | --- |
| 管理一批对象：搜索、筛选、翻页、批量操作 | 列表管理页 `ListPage` + `ListResults`（`src/ui/patterns/ListPage.tsx`） | `src/ui/patterns/__examples__/ListExample.tsx` | `/users`（`src/features/accounts/UserManagementPage.tsx` + `UsersPage.tsx`） |
| 改一组配置：分组字段、保存、重试、恢复默认 | 设置页 `SettingsPage` + `SettingsSection`（`src/ui/patterns/SettingsPage.tsx`，组合 PR 2 的 `SettingsSection` / `SettingsActionBar`） | `src/ui/patterns/__examples__/SettingsExample.tsx` | `/system/user-navigation` 的用户移动端底栏区（`src/features/system/UserNavigationSection.tsx`，经 patterns `SettingsSection` + PR 2 `SettingsActionBar`）；整页壳 `SettingsPage` 的第二个真实调用是 `/me/:section`（`src/features/user/MinePage.tsx` 的 `MineSettingsPage`，PR 4 接入，带返回入口 `leading`） |
| 看一个对象的详情：状态、属性、次要操作 | 详情页 `DetailPage` + `DetailAttributes`（`src/ui/patterns/DetailPage.tsx`） | `src/ui/patterns/__examples__/DetailExample.tsx` | `/me/plans/:instanceId`（`src/features/plans/MyPlanDetailPage.tsx`） |

示例挂在仅开发环境可见的路由 `/__examples/patterns/:pattern`（`src/ui/patterns/__examples__/PatternExamples.tsx`，`src/app/router.tsx` 用 `import.meta.env.DEV` 守门，不进正式导航）。示例用 `?state=` 切换边界状态：列表 `loading` / `empty` / `error`；设置 `error` / `conflict` / `readonly`；详情 `expired`。

## 最小可运行示例

### 列表管理页

```tsx
import { BatchToolbar } from '../../ui/BatchToolbar'
import { Button } from '../../ui/Button'
import { EmptyState } from '../../ui/EmptyState'
import { FilterBar } from '../../ui/FilterBar'
import { SearchInput } from '../../ui/SearchInput'
import { ListPage, ListResults } from '../../ui/patterns/ListPage'

// state 由业务侧按取数阶段给：loading（初次加载）/ refreshing（更新中保留旧列表）
// error（加载失败，可重试）/ empty（全空或筛选无结果）/ ready
<ListPage title="通知规则" actions={
  <Button variant="primary" size="page" onClick={createRule}>创建通知规则</Button>
}>
  <ListResults
    state={failed
      ? { kind: 'error', message: '加载通知规则失败', onRetry: retry }
      : rows.length === 0
        ? { kind: 'empty', content: <EmptyState title={query ? '暂无匹配规则' : '暂无通知规则'} /> }
        : { kind: 'ready' }}
    filters={<FilterBar>
      <SearchInput label="搜索规则" value={query} onChange={setQuery} />
    </FilterBar>}
    selection={<BatchToolbar selectedCount={selected} totalCount={rows.length}
      onSelectAll={selectAll} onClear={clearSelection}
      actions={[{ key: 'enable', label: '启用规则', onClick: enableSelected }]} />}
    table={{ columns, rows, rowKey: row => row.id, rowActions,
      pagination: { compact: true, page, pageCount, onPageChange } }}
  />
</ListPage>
```

要点：`BatchToolbar` 在选中数为 0 时自己返回 null，不用业务侧再包一层条件；更新中（`refreshing`）旧列表保留，表格只标记 `aria-busy`；全空与筛选无结果用不同的空态文案。

### 设置页 / 设置分区

```tsx
import { Button } from '../../ui/Button'
import { Input } from '../../ui/Controls'
import { FormField, FormGroup } from '../../ui/FormField'
import { InlineMessage } from '../../ui/InlineMessage'
import { SettingsActionBar } from '../../ui/SettingsActionBar'
import { SettingsPage, SettingsSection } from '../../ui/patterns/SettingsPage'

<SettingsPage title="通知设置">
  <SettingsSection title="邮件通知"
    onSubmit={event => { event.preventDefault(); void save() }}
    feedback={result === 'error' && <InlineMessage tone="error">保存失败，请重试</InlineMessage>}
    actions={<SettingsActionBar>
      <Button variant="primary" size="page" type="submit"
        loading={saving} disabled={readOnly || !dirty}>保存设置</Button>
    </SettingsActionBar>}>
    <FormGroup title="收件人">
      <FormField label="收件地址" hint="接收通知的邮箱地址">{control =>
        <Input {...control} required type="email" value={address}
          readOnly={readOnly} disabled={saving} onChange={...} />}
      </FormField>
    </FormGroup>
  </SettingsSection>
</SettingsPage>
```

要点：未修改、只读、保存中时保存按钮禁用；保存失败保留草稿，按钮文案变“重试保存”，反馈区获焦方便键盘重试；冲突时展示对方已更新的值并提供“保留草稿并继续编辑”，焦点回到被改字段。读写权限由业务侧决定，模板只按 `readOnly` / `disabled` 渲染。

设置区的唯一实现是 PR 2 抽出的 `SettingsSection`（`src/ui/SettingsActionBar.tsx`：标题 + 错误/状态反馈 + 重试）；patterns 的 `SettingsSection` 只是它的薄组合——表单式设置页多传 `onSubmit` / `feedback` / `actions`（保存区用 PR 2 的 `SettingsActionBar` 渲染），非表单分区（如用户导航）只传 `title` / `error` / `status` / `onRetry` / `children`，在内部自行排 `SettingsActionBar` 行。不要另抽一套操作区或再写一个设置分区。

### 详情页

```tsx
import { Button } from '../../ui/Button'
import { ConfirmDialog } from '../../ui/ConfirmDialog'
import { Section } from '../../ui/Section'
import { StatusBadge } from '../../ui/StatusBadge'
import { DetailAttributes, DetailPage } from '../../ui/patterns/DetailPage'

<DetailPage title={rule.name}
  back={<Button as="link" variant="ghost" to="/rules">返回通知规则</Button>}
  status={<StatusBadge tone={expired ? 'muted' : 'success'}>{expired ? '已过期' : '生效中'}</StatusBadge>}>
  <Section title="规则属性">
    <DetailAttributes items={[{ id: 'frequency', label: '频率', value: '每周' }]} />
  </Section>
  <div className="content-page-actions">
    <Button ref={trigger} variant="danger" onClick={() => setOpen(true)}>撤销规则</Button>
  </div>
  <ConfirmDialog open={open} title="撤销通知规则" description="撤销后，这条规则将停止发送通知。"
    confirmLabel="确认撤销" danger returnFocusRef={trigger}
    onClose={() => setOpen(false)} onConfirm={revoke} />
</DetailPage>
```

要点：长名称自动换行（标题 `white-space: normal` + `overflow-wrap: anywhere`）；空属性不渲染空 `<dl>`，显示“暂无属性”；过期时危险操作置为不可用；弹窗关闭后焦点回到触发按钮（`Dialog` 经 `returnFocusRef` 恢复，见 `src/ui/focus-field.ts` 的 `restoreFocus`）。

## 页面规则

- **一个页面最多一个主要提交动作。** 主操作放页头 `actions`（列表）或设置操作区 `SettingsActionBar`（设置）；其余操作用次要按钮或行操作。
- **按钮用动词说明实际结果**，如“分配套餐”“保存设置”“创建通知规则”，不要用“确定”“提交”“操作”。
- **同用途优先用现有组件。** 原生 HTML 只用于正确的语义结构；已封装的交互控件由业务代码通过 props 设置状态。
- **异步写操作防止重复触发。** 保存中禁用提交按钮并标记 `loading`；失败后仍可编辑和重试。
- **字段错误靠近输入框，整页读取错误提供重试。** 设置反馈就地显示；列表加载失败用 `ErrorState` + 重试。
- **手机控件能换行，操作不依赖悬停。** 320px 最窄布局无横向溢出；767/768px 外壳切换时主操作、分页和弹窗确认可点击。
- **常规模板优先做到无需新增页面 CSS。** 二维码、节点预览、底栏模拟等专用结构可以有局部 CSS，限定到功能根节点，复用已有变量。
- **扩展顺序：** 查已有组件 → 查模板 → 在业务模块实现专用组件 → 出现稳定的第二个使用方再考虑提升为公共组件。新增公共变体需说明使用场景、默认行为和现有调用兼容性。

## 组件索引

### 页面模板（`src/ui/patterns/`）

| 组件 | 使用场景 | 默认行为 | 现有调用兼容性 |
| --- | --- | --- | --- |
| `ListPage` | 列表管理页外壳：标题 + 主操作 + 内容区 | `PageContainer width="list"` + 工作区 `PageHeader`；`navigation` 插槽放模块标签等；`actions` 放主操作 | `/users` 由 `PageContainer` + `PageHeader` 手工组合迁移而来，视觉结构不变 |
| `ListResults` | 列表的结果区：筛选 + 批量操作 + 表格/空态/失败 + 分页 | `loading` 只给表格 `aria-busy`；`refreshing` 保留旧行；`error` 只渲染 `ErrorState`，不渲染表格；`empty` 渲染空态并保留分页与汇总 | `/users` 的 `UsersDirectory` 迁移而来；筛选无结果与全空的空态文案现在区分（见下） |
| `SettingsPage` | 设置页外壳：标题 + 分区 | `PageContainer width="form"` + 工作区 `PageHeader`；可选 `leading` 放返回入口 | PR 4 起第二个真实调用：`/me/:section`（`MineSettingsPage`）；正式设置页为多分区 `SystemPage`，其分区走 `SettingsSection` |
| `SettingsSection`（patterns） | 一个设置分区：分组字段 + 就地反馈 + 保存操作区 | 组合 PR 2 的 `SettingsSection`；表单式多传 `onSubmit` / `feedback` / `actions`，非表单只传 `title` / `error` / `status` / `onRetry` / `children` | `/system/user-navigation` 的用户移动端底栏区（试点，只换 import 来源，渲染 DOM 不变）；示例设置页 |
| `SettingsActionBar`（PR 2，`src/ui/SettingsActionBar.tsx`） | 设置操作区：一行可换行的按钮组 | `display: flex; flex-wrap: wrap; gap: --space-2`；本身不决定按钮语义 | 试点全部操作行（保存/恢复默认、添加板块、排序图标、冲突处理）；示例设置页保存区 |
| `SettingsIconButton`（PR 2） | 设置行内的图标按钮（上移/下移/移除） | `icon-button` + 窄屏/粗指针下触控区 44px；必须带 `aria-label` | 试点排序行 |
| `SettingsConfirmation`（PR 2） | 设置页离开确认弹窗 | 复用 `Dialog` + `SettingsActionBar`；取消按钮初始获焦 | 试点离开确认 |
| `DetailPage` | 详情页外壳：返回入口 + 名称 + 关键状态 + 分区属性 + 次要操作 | `PageContainer width="detail"` + 内联 `PageHeader`（`leading` 放返回入口，`status` 放关键状态） | `/me/plans/:id` 迁移而来；状态徽标从详情区头部移到页头状态位（有意变更） |
| `DetailAttributes` | 分区属性列表 | 有属性渲染 `DetailList`；无属性渲染“暂无属性”提示，不出空 `<dl>` | `/me/plans/:id` 迁移而来 |

### 模板复用的基础组件（`src/ui/`）

| 组件 | 使用场景 | 默认行为 |
| --- | --- | --- |
| `PageContainer` | 页面宽度：`list` 1440 / `detail` 1200 / `form` 840 | 模板已按类型选好宽度，业务页不用再选 |
| `PageHeader` | 页标题；`placement="workspace"` 为工作区标题，`"inline"` 为页内标题 | 一页一个主标题；详情页用 `leading` 放返回入口、`status` 放关键状态 |
| `Section` | 分区标题 + 内容 | 分区之间用已有分隔线 |
| `FilterBar` | 搜索与筛选行 | 可换行；`onReset` 放重置 |
| `DataTable` | 数据列表 | `loadingLabel` 初次加载；`refreshingLabel` 更新中保留旧行；`empty` 为行空态；`pagination` + `summary` 放页脚 |
| `Pagination` | 翻页 | `compact` 用于列表页脚 |
| `BatchToolbar` | 选中后的批量操作 | 选中数为 0 时返回 null；`role="toolbar"`，`aria-label="批量操作"` |
| `EmptyState` / `ErrorState` / `LoadingState` | 空态 / 读取失败（带重试）/ 加载中 | `ErrorState` 渲染 `role="alert"` + 重试按钮 |
| `DetailList` / `StatGroup` | 属性键值列表 / 状态摘要 | `DetailList` 按 `items` 渲染 `<dl>` |
| `Button` | 全部按钮 | `primary` / `secondary` / `ghost` / `danger` / `loading`；`loading` 时禁用并标记 busy |
| `ConfirmDialog` / `Dialog` | 危险操作确认 / 弹窗 | 关闭后经 `returnFocusRef` 恢复焦点，触发按钮已卸载时回退到页标题；`Esc` 关闭 |
| `FormField` / `FormGroup` / `FormActions` / `Input` | 设置字段、分组、操作区 | 错误靠近输入框；`FormActions` 为操作区容器 |
| `InlineMessage` | 就地反馈 | `tone` 为 `error` / `warning` / `success` |
| `StatusBadge` | 关键状态 | `tone` 按语义选 |
| `RowActions` | 手机行操作 | 折叠进“更多操作”菜单，触屏与键盘可达 |

## 过程时间线

`Timeline` 接收有序的 `steps` 与列表的 `aria-label`。每一步提供唯一 `key`、可见的 `label`、圆点 `kind` 和读屏状态 `state`。用 `meta` 传入实际的计数或时间。

```tsx
import { Timeline } from '../../ui/Timeline'

{current?.status === 'running' && (
  <Timeline aria-label="当前拉取进度" steps={[{
    key: current.id,
    label: '运行中',
    kind: 'read',
    state: 'active',
    meta: `${current.completed}/${current.total}`,
  }]} />
)}
```

按 §8.2 用 `thinking` 表示排队、`read` 表示拉取、`grep` 表示解析、`edit` 表示写入、`done` 表示结束。失败步骤用 `danger`，跳过步骤用空心 `skipped`。仅根据已返回的数据排列步骤。五色只用于过程圆点，常规状态继续用 `StatusBadge`。首个接入点是 `/dashboard`。

## 本线引入的行为变化（迁移时已知）

- `/users`：更新中新增 `refreshing` 阶段，旧列表保留、`aria-busy` 标记；全空与筛选无结果的空态文案现在区分（以前筛选无结果且总数为 0 时显示“暂无用户，请先创建邀请”，现在显示“暂无匹配用户”）；其余行为不变。
- `/me/plans/:id`：状态徽标从详情区头部（`.upd-plan-detail-head`，已删除）移到页头状态位；其余行为不变。
- `/system/user-navigation`（设置试点补全）：`UserNavigationSection` 的 `SettingsSection` 改为从 patterns 模板引入，`SettingsActionBar` / `SettingsIconButton` / `SettingsConfirmation` 仍用 PR 2 的抽取；渲染 DOM 不变，4 张用户导航基准图不动。
- `Dialog`：焦点恢复逻辑从组件内移到 `src/ui/focus-field.ts` 的 `restoreFocus`，行为不变；`ConfirmDialog` 复用同一逻辑。
- `ListResults` / `SettingsSection` / `DetailPage` 均不导入业务类型、Worker API、管理员会话或导航配置；依赖方向为业务页 → 页面组合 → 基础组件 → 样式变量。

## 测试

- 单元：`development/tests/ui/page-patterns.test.tsx`（5 项：加载/空态/失败、刷新保留旧行与长名称、未修改与只读保存禁用、过期详情与空属性、焦点恢复与回退），跑 `npm test -- --project ui development/tests/ui/page-patterns.test.tsx`。
- 浏览器：`development/tests/browser/design-system-pr3.spec.ts`（8 项：列表四态与分页刷新、设置失败保留草稿与键盘重试、只读与冲突、详情过期与确认及焦点恢复、320/767/768/1440 四档响应式），跑 `development/playwright.config.ts`；试点回归跑 PR 2 的 `development/tests/browser/settings-controls.spec.ts`。
- 视觉基准：`development/design-system-pr1/baseline.spec.ts`，12 张图；`/users` 与 `/me/plans/:id` 的 8 张因模板迁移有意变更，`/system/user-navigation` 的 4 张为 PR 2 已更新的版本，本线不动。
