#!/usr/bin/env node
// WCAG 2.2 relative luminance for the Stripe palette in src/styles/tokens.css.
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
  return (Math.round(value * 100) / 100).toFixed(2)
}

const lightSurfaces = ['#FFFFFF', '#F6F9FC', '#EEF3F8', '#E8EEF6', '#D9E4F0']
const darkSurfaces = ['#16161D', '#1C1C28', '#21212E', '#2B2B3D', '#33334C']

const pairs = [
  { name: 'light text / surface', fg: '#0A2540', bg: '#FFFFFF', min: 4.5 },
  { name: 'light text / canvas', fg: '#0A2540', bg: '#F6F9FC', min: 4.5 },
  { name: 'light text / subtle', fg: '#0A2540', bg: '#EEF3F8', min: 4.5 },
  { name: 'light text / sidebar', fg: '#0A2540', bg: '#E8EEF6', min: 4.5 },
  { name: 'light muted / surface', fg: '#425466', bg: '#FFFFFF', min: 4.5 },
  { name: 'light muted / canvas', fg: '#425466', bg: '#F6F9FC', min: 4.5 },
  { name: 'light muted / subtle', fg: '#425466', bg: '#EEF3F8', min: 4.5 },
  { name: 'light muted / sidebar', fg: '#425466', bg: '#E8EEF6', min: 4.5 },
  { name: 'light faint / surface', fg: '#546275', bg: '#FFFFFF', min: 4.5 },
  { name: 'light faint / canvas', fg: '#546275', bg: '#F6F9FC', min: 4.5 },
  { name: 'light faint / subtle', fg: '#546275', bg: '#EEF3F8', min: 4.5 },
  { name: 'light faint / sidebar', fg: '#546275', bg: '#E8EEF6', min: 4.5 },
  { name: 'light faint / sidebar hover', fg: '#546275', bg: '#D9E4F0', min: 4.5 },
  { name: 'light accent text / surface', fg: '#524BE0', bg: '#FFFFFF', min: 4.5 },
  { name: 'light accent text / canvas', fg: '#524BE0', bg: '#F6F9FC', min: 4.5 },
  { name: 'light accent text / sidebar', fg: '#524BE0', bg: '#E8EEF6', min: 4.5 },
  { name: 'white / primary button', fg: '#FFFFFF', bg: '#635BFF', min: 4.5 },
  { name: 'white / primary hover', fg: '#FFFFFF', bg: '#5851EB', min: 4.5 },
  { name: 'white / primary active', fg: '#FFFFFF', bg: '#4F46E5', min: 4.5 },
  { name: 'focus ring / surface', fg: '#635BFF', bg: '#FFFFFF', min: 3 },
  { name: 'focus ring / canvas', fg: '#635BFF', bg: '#F6F9FC', min: 3 },
  { name: 'control border / surface', fg: '#7A8BA0', bg: '#FFFFFF', min: 3 },
  { name: 'control border / canvas', fg: '#7A8BA0', bg: '#F6F9FC', min: 3 },
  { name: 'info text / surface', fg: '#285C9C', bg: '#FFFFFF', min: 4.5 },
  { name: 'success text / surface', fg: '#17694B', bg: '#FFFFFF', min: 4.5 },
  { name: 'warning text / surface', fg: '#7A5200', bg: '#FFFFFF', min: 4.5 },
  { name: 'danger text / surface', fg: '#A81F40', bg: '#FFFFFF', min: 4.5 },
  { name: 'info text / canvas', fg: '#285C9C', bg: '#F6F9FC', min: 4.5 },
  { name: 'success text / canvas', fg: '#17694B', bg: '#F6F9FC', min: 4.5 },
  { name: 'warning text / canvas', fg: '#7A5200', bg: '#F6F9FC', min: 4.5 },
  { name: 'danger text / canvas', fg: '#A81F40', bg: '#F6F9FC', min: 4.5 },
  { name: 'dark text / canvas', fg: '#ECECF4', bg: '#16161D', min: 4.5 },
  { name: 'dark text / sidebar', fg: '#ECECF4', bg: '#1C1C28', min: 4.5 },
  { name: 'dark text / surface', fg: '#ECECF4', bg: '#21212E', min: 4.5 },
  { name: 'dark text / raised', fg: '#ECECF4', bg: '#2B2B3D', min: 4.5 },
  { name: 'dark text / subtle', fg: '#ECECF4', bg: '#33334C', min: 4.5 },
  { name: 'dark muted / canvas', fg: '#A9A9C2', bg: '#16161D', min: 4.5 },
  { name: 'dark muted / surface', fg: '#A9A9C2', bg: '#21212E', min: 4.5 },
  { name: 'dark muted / raised', fg: '#A9A9C2', bg: '#2B2B3D', min: 4.5 },
  { name: 'dark muted / subtle', fg: '#A9A9C2', bg: '#33334C', min: 4.5 },
  { name: 'dark faint / canvas', fg: '#A0A0BE', bg: '#16161D', min: 4.5 },
  { name: 'dark faint / surface', fg: '#A0A0BE', bg: '#21212E', min: 4.5 },
  { name: 'dark faint / raised', fg: '#A0A0BE', bg: '#2B2B3D', min: 4.5 },
  { name: 'dark faint / subtle', fg: '#A0A0BE', bg: '#33334C', min: 4.5 },
  { name: 'dark accent text / canvas', fg: '#9D99FF', bg: '#16161D', min: 4.5 },
  { name: 'dark accent text / surface', fg: '#9D99FF', bg: '#21212E', min: 4.5 },
  { name: 'dark accent text / raised', fg: '#9D99FF', bg: '#2B2B3D', min: 4.5 },
  { name: 'dark accent text / subtle', fg: '#9D99FF', bg: '#33334C', min: 4.5 },
  { name: 'dark focus / surface', fg: '#9D99FF', bg: '#21212E', min: 3 },
  { name: 'dark control border / surface', fg: '#8484A6', bg: '#21212E', min: 3 },
  { name: 'dark info / surface', fg: '#7CA9E0', bg: '#21212E', min: 4.5 },
  { name: 'dark success / surface', fg: '#4FBF93', bg: '#21212E', min: 4.5 },
  { name: 'dark warning / surface', fg: '#E0A84A', bg: '#21212E', min: 4.5 },
  { name: 'dark danger / surface', fg: '#F47896', bg: '#21212E', min: 4.5 },
  { name: 'dark info / subtle', fg: '#7CA9E0', bg: '#33334C', min: 4.5 },
  { name: 'dark success / subtle', fg: '#4FBF93', bg: '#33334C', min: 4.5 },
  { name: 'dark warning / subtle', fg: '#E0A84A', bg: '#33334C', min: 4.5 },
  { name: 'dark danger / subtle', fg: '#F47896', bg: '#33334C', min: 4.5 },
]

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  let requiredFailures = 0
  process.stdout.write('stripe palette contrast (WCAG 2.2 relative luminance)\n\n')
  for (const pair of pairs) {
    const ratio = contrast(pair.fg, pair.bg)
    const meets = ratio + 1e-9 >= pair.min
    if (!meets) requiredFailures += 1
    process.stdout.write(
      `${pair.name.padEnd(32)} ${pair.fg} / ${pair.bg}  ${formatRatio(ratio)}:1  need ≥${pair.min}:1  ${meets ? 'PASS' : 'FAIL'}\n`,
    )
  }
  process.stdout.write(`\nlight surfaces ${lightSurfaces.join(' ')}\n`)
  process.stdout.write(`dark surfaces ${darkSurfaces.join(' ')}\n`)
  process.stdout.write(
    requiredFailures === 0
      ? '\nrequired pairs: all pass\n'
      : `\nrequired pairs: ${requiredFailures} failed\n`,
  )
  process.exitCode = requiredFailures === 0 ? 0 : 1
}
