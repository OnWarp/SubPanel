import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it } from 'vitest'
import { PlanGroupChangePreview } from '../../../src/features/plans/PlanEditor'

const names = new Map([
  ['a', '节点组 A'],
  ['b', '节点组 B'],
  ['c', '节点组 C'],
])

function render(previousGroupIds: string[], groupIds: string[]) {
  return renderToStaticMarkup(<PlanGroupChangePreview previousGroupIds={previousGroupIds} groupIds={groupIds} groupNames={names} />)
}

describe('plan group change preview', () => {
  it('renders nothing when the groups are unchanged', () => {
    const html = render(['a', 'b'], ['a', 'b'])
    expect(html).toBe('')
    expect(html).not.toContain('节点组变更预览')
    expect(html).not.toContain('保留节点组')
  })

  it('renders added, kept and removed rows when groups change in both directions', () => {
    const html = render(['a', 'b'], ['b', 'c'])
    expect(html).toContain('节点组变更预览')
    expect(html).toContain('<dt>新增节点组</dt><dd>节点组 C</dd>')
    expect(html).toContain('<dt>保留节点组</dt><dd>节点组 B</dd>')
    expect(html).toContain('<dt>移除节点组</dt><dd>节点组 A</dd>')
    expect(html).not.toContain('无')
  })

  it('omits an empty added row when groups are only removed', () => {
    const html = render(['a', 'b'], ['b'])
    expect(html).toContain('<dt>移除节点组</dt><dd>节点组 A</dd>')
    expect(html).toContain('<dt>保留节点组</dt><dd>节点组 B</dd>')
    expect(html).not.toContain('新增节点组')
    expect(html).not.toContain('无')
  })

  it('shows only the added row for a new plan', () => {
    const html = render([], ['a', 'b'])
    expect(html).toContain('<dt>新增节点组</dt><dd>节点组 A、节点组 B</dd>')
    expect(html).not.toContain('保留节点组')
    expect(html).not.toContain('移除节点组')
    expect(html).not.toContain('无')
  })

  it('renders nothing for a new plan before any group is selected', () => {
    expect(render([], [])).toBe('')
  })
})
