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

const lightSurfaces = ['#FFFFFF', '#F6F9FC', '#F2F6FA', '#E8EFF6', '#ECEBFF']
const darkSurfaces = ['#16161D', '#21212E', '#2B2B3D', '#33334C', '#2D2B52']

function mix(foreground, background, weight) {
  const channel = (hex, start) => Number.parseInt(hex.slice(start, start + 2), 16)
  const blend = (start) => Math.round(channel(foreground, start) * weight + channel(background, start) * (1 - weight))
  const hex = (value) => value.toString(16).padStart(2, '0')
  return `#${hex(blend(1))}${hex(blend(3))}${hex(blend(5))}`.toUpperCase()
}

const darkInfoSoft = mix('#7CA9E0', '#21212E', 0.14)
const darkSuccessSoft = mix('#4FBF93', '#21212E', 0.14)
const darkWarningSoft = mix('#E0A84A', '#21212E', 0.14)

const pairs = [
  { name: 'light text / surface', fg: '#0A2540', bg: '#FFFFFF', min: 4.5 },
  { name: 'light text / canvas', fg: '#0A2540', bg: '#F6F9FC', min: 4.5 },
  { name: 'light text / subtle', fg: '#0A2540', bg: '#F2F6FA', min: 4.5 },
  { name: 'light text / sunken', fg: '#0A2540', bg: '#E8EFF6', min: 4.5 },
  { name: 'light muted / surface', fg: '#425466', bg: '#FFFFFF', min: 4.5 },
  { name: 'light muted / canvas', fg: '#425466', bg: '#F6F9FC', min: 4.5 },
  { name: 'light muted / subtle', fg: '#425466', bg: '#F2F6FA', min: 4.5 },
  { name: 'light faint / surface', fg: '#697386', bg: '#FFFFFF', min: 4.5 },
  { name: 'light faint / canvas', fg: '#697386', bg: '#F6F9FC', min: 4.5 },
  { name: 'light accent text / surface', fg: '#5851DF', bg: '#FFFFFF', min: 4.5 },
  { name: 'light accent text / canvas', fg: '#5851DF', bg: '#F6F9FC', min: 4.5 },
  { name: 'light accent text / soft', fg: '#5851DF', bg: '#ECEBFF', min: 4.5 },
  { name: 'white / primary button', fg: '#FFFFFF', bg: '#635BFF', min: 4.5 },
  { name: 'white / primary hover', fg: '#FFFFFF', bg: '#5851DF', min: 4.5 },
  { name: 'white / primary active', fg: '#FFFFFF', bg: '#4F46D9', min: 4.5 },
  { name: 'white / danger fill', fg: '#FFFFFF', bg: '#B42318', min: 4.5 },
  { name: 'focus / surface', fg: '#635BFF', bg: '#FFFFFF', min: 3 },
  { name: 'focus / canvas', fg: '#635BFF', bg: '#F6F9FC', min: 3 },
  { name: 'control border / surface', fg: '#7A8699', bg: '#FFFFFF', min: 3 },
  { name: 'control border / canvas', fg: '#7A8699', bg: '#F6F9FC', min: 3 },
  { name: 'info text / soft', fg: '#1849A9', bg: '#EFF8FF', min: 4.5 },
  { name: 'success text / soft', fg: '#067647', bg: '#ECFDF3', min: 4.5 },
  { name: 'warning text / soft', fg: '#B54708', bg: '#FFFAEB', min: 4.5 },
  { name: 'danger text / soft', fg: '#B42318', bg: '#FEF3F2', min: 4.5 },
  { name: 'info text / surface', fg: '#1849A9', bg: '#FFFFFF', min: 4.5 },
  { name: 'success text / surface', fg: '#067647', bg: '#FFFFFF', min: 4.5 },
  { name: 'warning text / surface', fg: '#B54708', bg: '#FFFFFF', min: 4.5 },
  { name: 'danger text / surface', fg: '#B42318', bg: '#FFFFFF', min: 4.5 },
  { name: 'dark text / canvas', fg: '#ECECF4', bg: '#16161D', min: 4.5 },
  { name: 'dark text / surface', fg: '#ECECF4', bg: '#21212E', min: 4.5 },
  { name: 'dark text / raised', fg: '#ECECF4', bg: '#2B2B3D', min: 4.5 },
  { name: 'dark text / subtle', fg: '#ECECF4', bg: '#33334C', min: 4.5 },
  { name: 'dark muted / canvas', fg: '#A9A9C2', bg: '#16161D', min: 4.5 },
  { name: 'dark muted / surface', fg: '#A9A9C2', bg: '#21212E', min: 4.5 },
  { name: 'dark muted / raised', fg: '#A9A9C2', bg: '#2B2B3D', min: 4.5 },
  { name: 'dark muted / subtle', fg: '#A9A9C2', bg: '#33334C', min: 4.5 },
  { name: 'dark faint / canvas', fg: '#9494B8', bg: '#16161D', min: 4.5 },
  { name: 'dark faint / surface', fg: '#9494B8', bg: '#21212E', min: 4.5 },
  { name: 'dark faint / raised', fg: '#9494B8', bg: '#2B2B3D', min: 4.5 },
  { name: 'dark accent / canvas', fg: '#9A95FF', bg: '#16161D', min: 4.5 },
  { name: 'dark accent / surface', fg: '#9A95FF', bg: '#21212E', min: 4.5 },
  { name: 'dark accent / raised', fg: '#9A95FF', bg: '#2B2B3D', min: 4.5 },
  { name: 'dark accent / soft', fg: '#9A95FF', bg: '#2D2B52', min: 4.5 },
  { name: 'dark focus / surface', fg: '#8B85FF', bg: '#21212E', min: 3 },
  { name: 'dark control / canvas', fg: '#8484A6', bg: '#16161D', min: 3 },
  { name: 'dark control / surface', fg: '#8484A6', bg: '#21212E', min: 3 },
  { name: 'dark info / surface', fg: '#7CA9E0', bg: '#21212E', min: 4.5 },
  { name: 'dark success / surface', fg: '#4FBF93', bg: '#21212E', min: 4.5 },
  { name: 'dark warning / surface', fg: '#E0A84A', bg: '#21212E', min: 4.5 },
  { name: 'dark danger / surface', fg: '#F26B8A', bg: '#21212E', min: 4.5 },
  { name: 'dark info / soft', fg: '#7CA9E0', bg: darkInfoSoft, min: 4.5 },
  { name: 'dark success / soft', fg: '#4FBF93', bg: darkSuccessSoft, min: 4.5 },
  { name: 'dark warning / soft', fg: '#E0A84A', bg: darkWarningSoft, min: 4.5 },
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
