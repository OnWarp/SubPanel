#!/usr/bin/env node
// WCAG 2.2 relative luminance for the minimal modern palette in src/styles/tokens.css.
// Required pairs must meet their minimum.
//
//   node development/scripts/skin-contrast.mjs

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

const lightSurfaces = ['#FFFFFF', '#FAFAFA', '#F4F4F4', '#EDEDED', '#EFEFEF']
const darkSurfaces = ['#131313', '#1C1C1C', '#242424', '#292929', '#2E2E2E']

function mix(foreground, background, weight) {
  const channel = (hex, start) => Number.parseInt(hex.slice(start, start + 2), 16)
  const blend = (start) => Math.round(channel(foreground, start) * weight + channel(background, start) * (1 - weight))
  const hex = (value) => value.toString(16).padStart(2, '0')
  return `#${hex(blend(1))}${hex(blend(3))}${hex(blend(5))}`.toUpperCase()
}

const darkInfoSoft = mix('#8AA6D6', '#1C1C1C', 0.12)
const darkSuccessSoft = mix('#6FBF95', '#1C1C1C', 0.12)
const darkWarningSoft = mix('#D1A85C', '#1C1C1C', 0.12)
const darkDangerSoft = mix('#DE8C84', '#1C1C1C', 0.12)

const pairs = [
  { name: 'light text / surface', fg: '#111111', bg: '#FFFFFF', min: 4.5 },
  { name: 'light text / canvas', fg: '#111111', bg: '#FAFAFA', min: 4.5 },
  { name: 'light text / subtle', fg: '#111111', bg: '#F4F4F4', min: 4.5 },
  { name: 'light text / sunken', fg: '#111111', bg: '#EDEDED', min: 4.5 },
  { name: 'light muted / surface', fg: '#5C5C5C', bg: '#FFFFFF', min: 4.5 },
  { name: 'light muted / canvas', fg: '#5C5C5C', bg: '#FAFAFA', min: 4.5 },
  { name: 'light muted / subtle', fg: '#5C5C5C', bg: '#F4F4F4', min: 4.5 },
  { name: 'light muted / sunken', fg: '#5C5C5C', bg: '#EDEDED', min: 4.5 },
  { name: 'light faint / surface', fg: '#6B6B6B', bg: '#FFFFFF', min: 4.5 },
  { name: 'light faint / canvas', fg: '#6B6B6B', bg: '#FAFAFA', min: 4.5 },
  { name: 'light faint / subtle', fg: '#6B6B6B', bg: '#F4F4F4', min: 4.5 },
  { name: 'light accent text / surface', fg: '#2F4CC4', bg: '#FFFFFF', min: 4.5 },
  { name: 'light accent text / canvas', fg: '#2F4CC4', bg: '#FAFAFA', min: 4.5 },
  { name: 'light accent text / soft', fg: '#2F4CC4', bg: '#EFEFEF', min: 4.5 },
  { name: 'white / primary button', fg: '#FFFFFF', bg: '#111111', min: 4.5 },
  { name: 'white / primary hover', fg: '#FFFFFF', bg: '#2A2A2A', min: 4.5 },
  { name: 'white / primary active', fg: '#FFFFFF', bg: '#000000', min: 4.5 },
  { name: 'white / danger fill', fg: '#FFFFFF', bg: '#9C322A', min: 4.5 },
  { name: 'focus / surface', fg: '#3B5BDB', bg: '#FFFFFF', min: 3 },
  { name: 'focus / canvas', fg: '#3B5BDB', bg: '#FAFAFA', min: 3 },
  { name: 'control border / surface', fg: '#8A8A8A', bg: '#FFFFFF', min: 3 },
  { name: 'control border / canvas', fg: '#8A8A8A', bg: '#FAFAFA', min: 3 },
  { name: 'info text / soft', fg: '#2A4E8C', bg: '#F0F4FB', min: 4.5 },
  { name: 'success text / soft', fg: '#1F6642', bg: '#EFF6F1', min: 4.5 },
  { name: 'warning text / soft', fg: '#7A5310', bg: '#FAF5EA', min: 4.5 },
  { name: 'danger text / soft', fg: '#9C322A', bg: '#FCF1F0', min: 4.5 },
  { name: 'info text / surface', fg: '#2A4E8C', bg: '#FFFFFF', min: 4.5 },
  { name: 'success text / surface', fg: '#1F6642', bg: '#FFFFFF', min: 4.5 },
  { name: 'warning text / surface', fg: '#7A5310', bg: '#FFFFFF', min: 4.5 },
  { name: 'danger text / surface', fg: '#9C322A', bg: '#FFFFFF', min: 4.5 },
  { name: 'dark text / canvas', fg: '#F0F0F0', bg: '#131313', min: 4.5 },
  { name: 'dark text / surface', fg: '#F0F0F0', bg: '#1C1C1C', min: 4.5 },
  { name: 'dark text / raised', fg: '#F0F0F0', bg: '#242424', min: 4.5 },
  { name: 'dark text / subtle', fg: '#F0F0F0', bg: '#292929', min: 4.5 },
  { name: 'dark muted / canvas', fg: '#A6A6A6', bg: '#131313', min: 4.5 },
  { name: 'dark muted / surface', fg: '#A6A6A6', bg: '#1C1C1C', min: 4.5 },
  { name: 'dark muted / raised', fg: '#A6A6A6', bg: '#242424', min: 4.5 },
  { name: 'dark muted / subtle', fg: '#A6A6A6', bg: '#292929', min: 4.5 },
  { name: 'dark faint / canvas', fg: '#949494', bg: '#131313', min: 4.5 },
  { name: 'dark faint / surface', fg: '#949494', bg: '#1C1C1C', min: 4.5 },
  { name: 'dark faint / raised', fg: '#949494', bg: '#242424', min: 4.5 },
  { name: 'dark accent text / canvas', fg: '#A9BEF5', bg: '#131313', min: 4.5 },
  { name: 'dark accent text / surface', fg: '#A9BEF5', bg: '#1C1C1C', min: 4.5 },
  { name: 'dark accent text / raised', fg: '#A9BEF5', bg: '#242424', min: 4.5 },
  { name: 'dark accent text / soft', fg: '#A9BEF5', bg: '#2E2E2E', min: 4.5 },
  { name: 'dark primary label / primary', fg: '#131313', bg: '#F0F0F0', min: 4.5 },
  { name: 'dark primary label / hover', fg: '#131313', bg: '#FFFFFF', min: 4.5 },
  { name: 'dark primary label / active', fg: '#131313', bg: '#DCDCDC', min: 4.5 },
  { name: 'dark focus / surface', fg: '#8AA6F2', bg: '#1C1C1C', min: 3 },
  { name: 'dark control / canvas', fg: '#7E7E7E', bg: '#131313', min: 3 },
  { name: 'dark control / surface', fg: '#7E7E7E', bg: '#1C1C1C', min: 3 },
  { name: 'dark info / surface', fg: '#8AA6D6', bg: '#1C1C1C', min: 4.5 },
  { name: 'dark success / surface', fg: '#6FBF95', bg: '#1C1C1C', min: 4.5 },
  { name: 'dark warning / surface', fg: '#D1A85C', bg: '#1C1C1C', min: 4.5 },
  { name: 'dark danger / surface', fg: '#DE8C84', bg: '#1C1C1C', min: 4.5 },
  { name: 'dark info text / soft', fg: '#A8C0E6', bg: darkInfoSoft, min: 4.5 },
  { name: 'dark success text / soft', fg: '#8ED2AD', bg: darkSuccessSoft, min: 4.5 },
  { name: 'dark warning text / soft', fg: '#E0C084', bg: darkWarningSoft, min: 4.5 },
  { name: 'dark danger text / soft', fg: '#E7A59D', bg: darkDangerSoft, min: 4.5 },
]

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  let requiredFailures = 0
  process.stdout.write('minimal modern palette contrast (WCAG 2.2 relative luminance)\n\n')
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
