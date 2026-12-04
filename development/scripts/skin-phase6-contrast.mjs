#!/usr/bin/env node
// DESIGN.md §4 / 附录 C dark-theme contrast check.
// WCAG 2.2 relative luminance. No dependencies.
// Required pairs must meet their minimum.
//
//   node development/scripts/skin-phase6-contrast.mjs

import { pathToFileURL } from 'node:url'

function srgbChannel(byte) {
  const value = byte / 255
  return value <= 0.03928 ? value / 12.92 : ((value + 0.055) / 1.055) ** 2.4
}

function luminance(hex) {
  const normalized = hex.replace('#', '')
  const red = Number.parseInt(normalized.slice(0, 2), 16)
  const green = Number.parseInt(normalized.slice(2, 4), 16)
  const blue = Number.parseInt(normalized.slice(4, 6), 16)
  return 0.2126 * srgbChannel(red) + 0.7152 * srgbChannel(green) + 0.0722 * srgbChannel(blue)
}

export function contrast(foreground, background) {
  const left = luminance(foreground)
  const right = luminance(background)
  const lighter = Math.max(left, right)
  const darker = Math.min(left, right)
  return (lighter + 0.05) / (darker + 0.05)
}

function formatRatio(value) {
  return (Math.round(value * 10) / 10).toFixed(1)
}

const pairs = [
  {
    name: 'text / canvas',
    token: '--color-text / --color-canvas',
    fg: '#EDECE6',
    bg: '#1A1915',
    min: 4.5,
    claimed: 14.6,
    gate: true,
  },
  {
    name: 'muted / surface',
    token: '--color-text-muted / --color-surface',
    fg: '#A7A6A0',
    bg: '#22211C',
    min: 4.5,
    claimed: 6.6,
    gate: true,
  },
  {
    name: 'accent text / surface',
    token: '--color-accent-text / --color-surface',
    fg: '#FF6A2B',
    bg: '#22211C',
    min: 4.5,
    claimed: 5.6,
    gate: true,
  },
  {
    name: 'control border / surface',
    token: '--color-border-control / --color-surface',
    fg: '#7D7C77',
    bg: '#22211C',
    min: 3,
    claimed: 3.9,
    gate: true,
  },
  {
    name: 'info text / surface',
    token: '--color-info-text / --color-surface',
    fg: '#7CA9E0',
    bg: '#22211C',
    min: 4.5,
    claimed: null,
    gate: true,
  },
  {
    name: 'success text / surface',
    token: '--color-success-text / --color-surface',
    fg: '#4FBF93',
    bg: '#22211C',
    min: 4.5,
    claimed: null,
    gate: true,
  },
  {
    name: 'warning text / surface',
    token: '--color-warning-text / --color-surface',
    fg: '#E0A84A',
    bg: '#22211C',
    min: 4.5,
    claimed: null,
    gate: true,
  },
  {
    name: 'danger text / surface',
    token: '--color-danger-text / --color-surface',
    fg: '#F26B8A',
    bg: '#22211C',
    min: 4.5,
    claimed: null,
    gate: true,
  },
  {
    name: 'text-faint / canvas',
    token: '--color-text-faint / --color-canvas',
    fg: '#83827D',
    bg: '#1A1915',
    min: 4.5,
    claimed: null,
    gate: true,
    note: 'WCAG AA normal-text target set at 4.5:1; required gate',
  },
  {
    name: 'white / primary',
    token: '--color-primary-contrast / --color-primary',
    fg: '#FFFFFF',
    bg: '#F54E00',
    min: 3,
    claimed: null,
    gate: true,
  },
]

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  let requiredFailures = 0
  process.stdout.write('skin-phase6 contrast (WCAG 2.2 relative luminance)\n\n')

  for (const pair of pairs) {
    const ratio = contrast(pair.fg, pair.bg)
    const shown = formatRatio(ratio)
    const meets = ratio + 1e-9 >= pair.min
    if (pair.gate && !meets) requiredFailures += 1
    const status = pair.gate
      ? (meets ? 'PASS' : 'FAIL')
      : `REPORT ${meets ? 'meets' : 'below'} ${pair.min}:1`
    const claimed = pair.claimed == null ? '' : `  §4 ${pair.claimed.toFixed(1)}`
    const note = pair.note ? `  (${pair.note})` : ''
    process.stdout.write(
      `${pair.name.padEnd(26)} ${pair.fg} / ${pair.bg}  ${shown}:1  need ≥${pair.min}:1  ${status}${claimed}${note}\n`
      + `  ${pair.token}\n`,
    )
  }

  process.stdout.write(
    requiredFailures === 0
      ? '\nrequired pairs: all pass\n'
      : `\nrequired pairs: ${requiredFailures} failed\n`,
  )
  process.exitCode = requiredFailures === 0 ? 0 : 1
}
