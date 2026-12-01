// Unit tests for the PR 4 page-pattern check rules (plan §六).
// The rules module is pure: no git, no filesystem, so every case below is a
// string in / string out. Run: npx vitest run --config development/vitest.controls.config.ts
import { describe, expect, it } from 'vitest'
import { checkContent, classifyPageFile } from '../../scripts/page-pattern-rules.mjs'

const pageWithTemplate = `
import { SettingsPage } from '../../ui/patterns/SettingsPage'
export function Page() { return <SettingsPage title="设置">x</SettingsPage> }
`

const pageHandBuilt = `
import { PageContainer } from '../../ui/PageContainer'
import { PageHeader } from '../../ui/PageHeader'
export function Page() { return <PageContainer width="form"><PageHeader title="设置" /></PageContainer> }
`

describe('use-template', () => {
  it('passes a page that renders through a pattern template', () => {
    expect(checkContent({ path: 'src/features/user/MinePage.tsx', content: pageWithTemplate })).toEqual([])
  })

  it('fails a changed page that hand-builds PageContainer / PageHeader', () => {
    const violations = checkContent({ path: 'src/features/user/NewPage.tsx', content: pageHandBuilt })
    expect(violations).toHaveLength(1)
    expect(violations[0].rule).toBe('use-template')
    expect(violations[0].path).toBe('src/features/user/NewPage.tsx')
  })

  it('does not flag hand-built shells outside src/features', () => {
    expect(checkContent({ path: 'src/ui/patterns/SettingsPage.tsx', content: pageHandBuilt })).toEqual([])
  })

  it('does not flag a page file that renders no shell at all', () => {
    expect(checkContent({ path: 'src/features/user/helper.ts', content: 'export const x = 1\n' })).toEqual([])
  })
})

describe('no-handwritten-button', () => {
  it('fails added lines with a hand-written button class', () => {
    const violations = checkContent({
      path: 'src/features/user/NewPage.tsx',
      content: '<button className="button primary" onClick={save}>保存</button>\n',
      changedLines: new Set([1]),
    })
    expect(violations.map((violation) => violation.rule)).toEqual(['no-handwritten-button'])
  })

  it('ignores button classes on lines outside the change set', () => {
    const violations = checkContent({
      path: 'src/features/user/OldPage.tsx',
      content: '<button className="button primary">旧按钮</button>\n',
      changedLines: new Set([2]),
    })
    expect(violations).toEqual([])
  })

  it('passes the public Button component usage', () => {
    expect(checkContent({
      path: 'src/features/user/NewPage.tsx',
      content: '<Button variant="primary" onClick={save}>保存</Button>\n',
    })).toEqual([])
  })
})

describe('no-bare-color', () => {
  it('fails added lines with a bare hex color in business CSS', () => {
    const violations = checkContent({
      path: 'src/features/user/new-page.css',
      content: '.new-page { color: #5e6ad2; }\n',
      changedLines: new Set([1]),
    })
    expect(violations.map((violation) => violation.rule)).toEqual(['no-bare-color'])
  })

  it('exempts the token definitions in tokens.css', () => {
    expect(checkContent({
      path: 'src/styles/tokens.css',
      content: ':root { --content-primary: #5e6ad2; }\n',
      changedLines: new Set([1]),
    })).toEqual([])
  })

  it('passes CSS that only references variables', () => {
    expect(checkContent({
      path: 'src/features/user/new-page.css',
      content: '.new-page { color: var(--content-primary); }\n',
    })).toEqual([])
  })
})

describe('classifyPageFile', () => {
  it('marks template imports as adopted and hand-built shells as pending', () => {
    expect(classifyPageFile({ path: 'src/features/a.tsx', content: pageWithTemplate }).usesTemplate).toBe(true)
    expect(classifyPageFile({ path: 'src/features/b.tsx', content: pageHandBuilt }).usesTemplate).toBe(false)
  })
})
