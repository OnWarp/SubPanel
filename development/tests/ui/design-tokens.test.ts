// 换肤 Phase 7 守护：src/styles/*.css 不得回潮硬编码视觉。
//
// 口径（断言前先处理，再逐条核对）：
// - 扫描目录 src/styles/，只读 *.css，排除 tokens.css。色值、圆角、字重、阴影的
//   定义允许留在 tokens.css；其它样式表只能引用变量。
// - 块注释 /* ... */ 先整段挖掉，但保留换行，行号仍与源文件对齐。注释里的
//   示例色值、旧阴影、旧字重不记为残留。CSS 没有 // 行注释，不剥离 //，
//   避免误伤 url() 或 content。
// - 十六进制：注释剥离后，出现 #[0-9a-fA-F]{3,8} 且后面是词边界即失败
//   （#rgb / #rgba / #rrggbb / #rrggbbaa，以及 5、7 位也算，宁严勿漏）。
// - box-shadow：声明值去掉首尾空白后，只有 none，或 none !important，才允许。
//   其它值（长度、颜色、多层、var()）都失败。没有 box-shadow 声明则通过。
// - font-weight：只禁数值字面量 ≥ 600（600/700/800/900 以及 650 这类）。
//   var(--weight-heading) 等 var(--weight-...) 引用允许；400、500 允许。
//   bold / bolder 不是数值字面量，本用例不判，验收清单另查。
import { readdirSync, readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'

const stylesDir = new URL('../../../src/styles/', import.meta.url)

function stripBlockComments(css: string) {
  return css.replace(/\/\*[\s\S]*?\*\//g, comment => comment.replace(/[^\n]/g, ' '))
}

function lineOf(css: string, index: number) {
  return css.slice(0, index).split('\n').length
}

const files = readdirSync(stylesDir)
  .filter(name => name.endsWith('.css') && name !== 'tokens.css')
  .sort()

describe('design token guard', () => {
  it('reads every stylesheet in src/styles except tokens.css', () => {
    expect(files.length).toBeGreaterThan(0)
    expect(files).not.toContain('tokens.css')
    expect(files).toContain('app.css')
    expect(files).toContain('components.css')
  })

  it('has no hex colors, non-none box-shadow, or font-weight literals >= 600', () => {
    const violations: string[] = []
    for (const name of files) {
      const css = stripBlockComments(readFileSync(new URL(name, stylesDir), 'utf8'))
      for (const match of css.matchAll(/#[0-9a-fA-F]{3,8}\b/g)) {
        violations.push(`${name}:${lineOf(css, match.index ?? 0)}: hex ${match[0]}`)
      }
      for (const match of css.matchAll(/box-shadow\s*:\s*([^;}{]+)/gi)) {
        const value = match[1].trim()
        if (!/^none(?:\s*!important)?$/i.test(value)) {
          violations.push(`${name}:${lineOf(css, match.index ?? 0)}: box-shadow: ${value}`)
        }
      }
      for (const match of css.matchAll(/font-weight\s*:\s*([0-9]+(?:\.[0-9]+)?)/gi)) {
        const weight = Number(match[1])
        if (weight >= 600) {
          violations.push(`${name}:${lineOf(css, match.index ?? 0)}: font-weight ${match[1]}`)
        }
      }
    }
    expect(violations).toEqual([])
  })
})
