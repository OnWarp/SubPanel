// page-pattern-rules.mjs — Pure rules for the PR 4 page-pattern check (plan §六).
//
// No I/O in this module: the CLI (check-page-patterns.mjs) owns git and the
// filesystem, so vitest can cover every rule without either. Rules only ever
// apply to *changed* lines (or, with --all, to the whole file); untouched
// legacy code never blocks a change.
//
// `changedLines` is a Set of 1-based line numbers, or null to scan all lines.
export const TEMPLATE_IMPORT = /from\s+['"][^'"]*ui\/patterns\//
export const PAGE_SHELL = /<(PageContainer|PageHeader)(\s|>|\/)/
export const BUTTON_CLASS = /className=\s*["']button\b/
export const BARE_HEX_COLOR = /#[0-9a-fA-F]{3,8}\b/
export const TOKENS_CSS = 'src/styles/tokens.css'

export function isPageFile(path) {
  return path.startsWith('src/features/') && (path.endsWith('.tsx') || path.endsWith('.ts'))
}

export function isUiCodeFile(path) {
  return path.startsWith('src/') && (path.endsWith('.tsx') || path.endsWith('.ts'))
}

export function isBusinessCssFile(path) {
  return path.startsWith('src/') && path.endsWith('.css') && path !== TOKENS_CSS
}

function firstShellLine(content) {
  const lines = content.split('\n')
  for (let index = 0; index < lines.length; index += 1) {
    if (PAGE_SHELL.test(lines[index])) return index + 1
  }
  return 1
}

// One violation per rule per file: the check names the file and the first
// offending line; the author fixes the file and re-runs.
export function checkContent({ path, content, changedLines = null }) {
  const violations = []
  const lines = content.split('\n')
  const inScope = (lineNumber) => changedLines === null || changedLines.has(lineNumber)

  if (isPageFile(path) && PAGE_SHELL.test(content) && !TEMPLATE_IMPORT.test(content)) {
    violations.push({
      path,
      line: firstShellLine(content),
      rule: 'use-template',
      message: '新页面须选用三类模板（ListPage / SettingsPage / DetailPage），不要手工组合 PageContainer / PageHeader；见 UI_GUIDE.md“按任务找模板”',
    })
  }

  if (isUiCodeFile(path)) {
    lines.forEach((text, index) => {
      if (inScope(index + 1) && BUTTON_CLASS.test(text)) {
        violations.push({
          path,
          line: index + 1,
          rule: 'no-handwritten-button',
          message: '不要手写 button 类名，改用公共 Button 组件（src/ui/Button.tsx）',
        })
      }
    })
  }

  if (isBusinessCssFile(path)) {
    lines.forEach((text, index) => {
      if (inScope(index + 1) && BARE_HEX_COLOR.test(text)) {
        violations.push({
          path,
          line: index + 1,
          rule: 'no-bare-color',
          message: '业务 CSS 不要写裸色值，复用 src/styles/tokens.css 已有的变量；缺失语义时先增补 token',
        })
      }
    })
  }

  return violations
}

export function classifyPageFile({ path, content }) {
  return { path, usesTemplate: TEMPLATE_IMPORT.test(content) }
}
