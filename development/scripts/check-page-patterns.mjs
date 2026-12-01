#!/usr/bin/env node
// check-page-patterns.mjs — PR 4 change check for the design-system page
// templates (plan §六静态检查). Default: check files changed relative to
// --base (default origin/main), including uncommitted and untracked files.
// Legacy files outside the change set never block.
//
//   npm run check:patterns              # changed files vs origin/main
//   npm run check:patterns -- --all     # whole tree (report only)
//   npm run check:patterns -- --report  # migration checklist, exit 0
//   npm run check:patterns -- --base main
//
// Exit 0: no violations. Exit 1: violations listed. Exit 2: usage/git error.
import { execFileSync } from 'node:child_process'
import { existsSync, readFileSync } from 'node:fs'
import { checkContent, classifyPageFile } from './page-pattern-rules.mjs'

function git(args) {
  return execFileSync('git', args, { encoding: 'utf8' })
}

function parseArgs(argv) {
  const options = { base: 'origin/main', all: false, report: false }
  for (let index = 0; index < argv.length; index += 1) {
    const arg = argv[index]
    if (arg === '--all') options.all = true
    else if (arg === '--report') options.report = true
    else if (arg === '--base') {
      options.base = argv[index + 1]
      index += 1
      if (!options.base) throw new Error('--base needs a ref')
    } else if (arg === '--help' || arg === '-h') {
      process.stdout.write('Usage: check-page-patterns.mjs [--base <ref>] [--all] [--report]\n')
      process.exit(0)
    } else throw new Error(`Unknown argument: ${arg}`)
  }
  return options
}

// Map unified-diff hunks to the 1-based line numbers added in the new file.
function addedLineNumbers(diffText) {
  const added = new Set()
  let next = 0
  for (const line of diffText.split('\n')) {
    const hunk = line.match(/^@@ -\d+(?:,\d+)? \+(\d+)(?:,\d+)? @@/)
    if (hunk) {
      next = Number(hunk[1])
      continue
    }
    if (next === 0) continue
    if (line.startsWith('+++') || line.startsWith('---')) continue
    if (line.startsWith('+')) {
      added.add(next)
      next += 1
    } else if (line.startsWith('-')) {
      // Removed line: new-file line number does not advance.
    } else {
      next += 1
    }
  }
  return added
}

function changedFiles(base) {
  const files = new Map()
  const tracked = git(['diff', '--name-only', base]).split('\n').map((line) => line.trim()).filter(Boolean)
  for (const path of tracked) {
    const diff = git(['diff', '-U0', base, '--', path])
    files.set(path, addedLineNumbers(diff))
  }
  const untracked = git(['ls-files', '--others', '--exclude-standard'])
    .split('\n').map((line) => line.trim()).filter(Boolean)
  for (const path of untracked) files.set(path, null)
  return files
}

function allSrcFiles() {
  return git(['ls-files', 'src'])
    .split('\n').map((line) => line.trim()).filter(Boolean)
    .map((path) => [path, null])
}

function main(argv) {
  const options = parseArgs(argv)
  let entries
  try {
    entries = options.all
      ? allSrcFiles()
      : [...changedFiles(options.base).entries()]
  } catch (cause) {
    process.stderr.write(`check-page-patterns: cannot list changed files (${cause.message})\n`)
    process.exitCode = 2
    return
  }

  if (options.report) {
    // --report always covers the whole migration list, not the change set.
    const pages = allSrcFiles()
      .map(([path]) => path)
      .filter((path) => path.startsWith('src/features/') && path.endsWith('.tsx'))
      .sort()
    let adopted = 0
    process.stdout.write('页面模板接入清单（旧页面迁移逐项打勾用）：\n')
    for (const path of pages) {
      const result = classifyPageFile({ path, content: readFileSync(path, 'utf8') })
      if (result.usesTemplate) adopted += 1
      process.stdout.write(`  [${result.usesTemplate ? 'x' : ' '}] ${path}\n`)
    }
    process.stdout.write(`已接入 ${adopted}/${pages.length} 个页面文件\n`)
    return
  }

  const violations = []
  for (const [path, changedLines] of entries) {
    if (!path.startsWith('src/') || !existsSync(path)) continue
    if (!/\.(tsx?|css)$/.test(path)) continue
    violations.push(...checkContent({ path, content: readFileSync(path, 'utf8'), changedLines }))
  }

  if (violations.length === 0) {
    process.stdout.write('check-page-patterns: 通过，未发现不符合模板的改动\n')
    return
  }
  for (const violation of violations) {
    process.stdout.write(`${violation.path}:${violation.line}: ${violation.rule}: ${violation.message}\n`)
  }
  process.stdout.write(`check-page-patterns: ${violations.length} 项违规\n`)
  process.exitCode = 1
}

try {
  main(process.argv.slice(2))
} catch (cause) {
  process.stderr.write(`check-page-patterns: ${cause.message}\n`)
  process.exitCode = 2
}
