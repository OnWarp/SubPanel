import { apiError } from '../platform/api-error.js'

const MIN_ACCENT_CONTRAST = 3
const WHITE = '#FFFFFF'

function invalid(message: string) {
  return apiError(400, 'VALIDATION_FAILED', message, { field: 'accentColor' })
}

function channel(value: number): number {
  const normalized = value / 255
  return normalized <= 0.04045 ? normalized / 12.92 : ((normalized + 0.055) / 1.055) ** 2.4
}

export function luminance(hex: string): number {
  const red = Number.parseInt(hex.slice(1, 3), 16)
  const green = Number.parseInt(hex.slice(3, 5), 16)
  const blue = Number.parseInt(hex.slice(5, 7), 16)
  return 0.2126 * channel(red) + 0.7152 * channel(green) + 0.0722 * channel(blue)
}

export function contrastRatio(left: string, right: string): number {
  const lighter = Math.max(luminance(left), luminance(right))
  const darker = Math.min(luminance(left), luminance(right))
  return (lighter + 0.05) / (darker + 0.05)
}

export function normalizeAccent(value: string): string {
  const trimmed = value.trim()
  if (trimmed === '') return ''
  const match = /^#([0-9a-fA-F]{3}|[0-9a-fA-F]{6})$/u.exec(trimmed)
  if (!match) throw invalid('强调色必须是十六进制颜色')
  const hex = match[1].length === 3 ? match[1].split('').map((item) => item + item).join('') : match[1]
  const normalized = `#${hex.toUpperCase()}`
  if (contrastRatio(normalized, WHITE) < MIN_ACCENT_CONTRAST) {
    throw invalid('强调色与白色文字的对比度不足')
  }
  return normalized
}

export function shadeAccent(hex: string, amount: number): string {
  const mix = (channelValue: number) => Math.max(0, Math.min(255, Math.round(channelValue * (1 - amount))))
  const red = mix(Number.parseInt(hex.slice(1, 3), 16))
  const green = mix(Number.parseInt(hex.slice(3, 5), 16))
  const blue = mix(Number.parseInt(hex.slice(5, 7), 16))
  return `#${[red, green, blue].map((item) => item.toString(16).padStart(2, '0')).join('')}`
}
